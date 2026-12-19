import test from "node:test";
import assert from "node:assert/strict";
import type { APIGatewayProxyEvent } from "aws-lambda";
import {
  BatchWriteCommand,
  GetCommand,
  QueryCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import { GetSecretValueCommand } from "@aws-sdk/client-secrets-manager";
import { handleGetAggregateSeriesRequest } from "../infrastructure/functions/handlers/get-aggregate-series";
import { handleGetAlertsRequest } from "../infrastructure/functions/handlers/get-alerts";
import { handleGetStationDetailRequest } from "../infrastructure/functions/handlers/get-station-detail";
import { handleGetStationHistoryRequest } from "../infrastructure/functions/handlers/get-station-history";
import { handleGetStationsRequest } from "../infrastructure/functions/handlers/get-stations";
import { runOpenAQIngestion } from "../infrastructure/functions/handlers/ingest-openaq";
import type { AwsClientLike } from "../infrastructure/functions/lib/aws-clients";
import {
  batchWriteIdempotent,
  buildMeasurementPartitionKey,
  buildMeasurementSortKey,
  computeExpiresAtEpoch,
  DynamoBatchWriteError,
  dynamoItemToStation,
  measurementToDynamoItem,
  normalizeCityName,
  queryAllPages,
  stationToDynamoItem,
} from "../infrastructure/functions/lib/dynamo-keys";
import { buildCorsHeaders } from "../infrastructure/functions/lib/http-response";
import { clearSecretCache, getOpenAQSecret } from "../infrastructure/functions/lib/secrets";
import { openaqAdapter } from "../src/lib/openaq-adapter";
import type { OpenAQLocation } from "../src/types/openaq";

function makeApiEvent(options?: {
  method?: string;
  path?: string;
  pathParameters?: Record<string, string> | null;
  queryStringParameters?: Record<string, string> | null;
  headers?: Record<string, string>;
}): APIGatewayProxyEvent {
  return {
    body: null,
    headers: options?.headers ?? { origin: "http://localhost:3000" },
    multiValueHeaders: {},
    httpMethod: options?.method ?? "GET",
    isBase64Encoded: false,
    path: options?.path ?? "/stations",
    pathParameters: options?.pathParameters ?? null,
    queryStringParameters: options?.queryStringParameters ?? null,
    multiValueQueryStringParameters: null,
    stageVariables: null,
    requestContext: {} as APIGatewayProxyEvent["requestContext"],
    resource: options?.path ?? "/stations",
  };
}

class InMemoryDynamoMock implements AwsClientLike {
  readonly stations = new Map<string, Record<string, unknown>>();
  readonly measurements = new Map<string, Record<string, unknown>>();
  readonly commands: string[] = [];
  simulateUnprocessedOnce = false;

  async send(command: unknown): Promise<unknown> {
    if (command instanceof GetCommand) {
      this.commands.push("GetCommand");
      const key = command.input.Key as Record<string, unknown>;
      const id = String(key.stationId);
      return { Item: this.stations.get(id) };
    }

    if (command instanceof QueryCommand) {
      this.commands.push(`QueryCommand:${command.input.IndexName ?? "BASE"}`);
      const table = command.input.TableName;
      const vals = (command.input.ExpressionAttributeValues ?? {}) as Record<
        string,
        unknown
      >;
      const limit = command.input.Limit;
      const startKey = command.input.ExclusiveStartKey as
        | { offset?: number }
        | undefined;
      const startIdx = typeof startKey?.offset === "number" ? startKey.offset : 0;

      let matched: Record<string, unknown>[] = [];
      if (table === "ClearAirStations") {
        const all = Array.from(this.stations.values());
        if (command.input.IndexName === "CityObservedIndex") {
          matched = all.filter((s) => s.city === vals[":city"]);
        } else {
          matched = all.filter((s) => s.countryCode === vals[":cc"]);
        }
        matched.sort((a, b) =>
          String(b.lastObservedAtKey ?? "").localeCompare(
            String(a.lastObservedAtKey ?? "")
          )
        );
      } else if (table === "ClearAirMeasurements") {
        const pk = String(vals[":pk"]);
        const startSk = String(vals[":startSk"] ?? "");
        const endSk = String(vals[":endSk"] ?? "\uffff");
        matched = Array.from(this.measurements.values())
          .filter(
            (m) =>
              m.stationPollutantKey === pk &&
              String(m.observedAtSensorKey) >= startSk &&
              String(m.observedAtSensorKey) <= endSk
          )
          .sort((a, b) =>
            String(a.observedAtSensorKey).localeCompare(
              String(b.observedAtSensorKey)
            )
          );
      }

      const endIdx =
        limit !== undefined ? Math.min(matched.length, startIdx + limit) : matched.length;
      const pageItems = matched.slice(startIdx, endIdx);
      const hasMore = endIdx < matched.length;

      return {
        Items: pageItems,
        LastEvaluatedKey: hasMore ? { offset: endIdx } : undefined,
      };
    }

    if (command instanceof BatchWriteCommand) {
      this.commands.push("BatchWriteCommand");
      const reqItems = command.input.RequestItems ?? {};
      const unprocessed: Record<string, unknown[]> = {};

      for (const [tableName, requests] of Object.entries(reqItems)) {
        const list = requests ?? [];
        for (let idx = 0; idx < list.length; idx++) {
          const item = list[idx]?.PutRequest?.Item as
            | Record<string, unknown>
            | undefined;
          if (!item) continue;

          if (this.simulateUnprocessedOnce && idx === 0) {
            this.simulateUnprocessedOnce = false;
            unprocessed[tableName] = [list[idx]];
            continue;
          }

          if (tableName === "ClearAirStations") {
            this.stations.set(String(item.stationId), item);
          } else {
            const k = `${item.stationPollutantKey}|${item.observedAtSensorKey}`;
            this.measurements.set(k, item);
          }
        }
      }

      return { UnprocessedItems: unprocessed };
    }

    if (command instanceof UpdateCommand) {
      this.commands.push("UpdateCommand");
      const key = command.input.Key as Record<string, unknown>;
      const id = String(key.stationId);
      const current = { ...(this.stations.get(id) ?? { stationId: id }) };
      const names = (command.input.ExpressionAttributeNames ?? {}) as Record<
        string,
        string
      >;
      const values = (command.input.ExpressionAttributeValues ?? {}) as Record<
        string,
        unknown
      >;
      const expr = (command.input.UpdateExpression ?? "").replace(/^SET\s+/i, "");

      for (const clause of expr.split(",").map((c) => c.trim()).filter(Boolean)) {
        const ifNotExistsMatch = /^(#\w+)\s*=\s*if_not_exists\((#\w+),\s*(:\w+)\)$/.exec(
          clause
        );
        if (ifNotExistsMatch) {
          const attr = names[ifNotExistsMatch[1]];
          const val = values[ifNotExistsMatch[3]];
          if (current[attr] === undefined) {
            current[attr] = val;
          }
          continue;
        }
        const assignMatch = /^(#\w+)\s*=\s*(:\w+)$/.exec(clause);
        if (assignMatch) {
          const attr = names[assignMatch[1]];
          current[attr] = values[assignMatch[2]];
        }
      }

      this.stations.set(id, current);
      return { Attributes: current };
    }

    throw new Error("Unsupported mock DynamoDB command");
  }
}

function makeMockOpenAQLocation(
  id: number,
  city = "New Delhi",
  observedAt = "2026-12-19T10:00:00Z",
  pm10ObservedAt: string | null = observedAt
): OpenAQLocation {
  return {
    id,
    name: `Station ${id}`,
    locality: city,
    country: { id: 9, name: "India", code: "IN" },
    provider: { id: 70, name: "CPCB" },
    owner: { id: 80, name: "DPCC" },
    coordinates: { latitude: 28.55 + id * 0.0001, longitude: 77.24 },
    datetimeLast: { utc: observedAt },
    sensors: [
      {
        id: id * 10 + 1,
        name: "pm25 µg/m³",
        parameter: { id: 2, name: "pm25", units: "µg/m³" },
        latest: { value: 65.5, datetime: { utc: observedAt } },
      },
      {
        id: id * 10 + 2,
        name: "pm10 µg/m³",
        parameter: { id: 1, name: "pm10", units: "µg/m³" },
        latest: pm10ObservedAt
          ? { value: 132.0, datetime: { utc: pm10ObservedAt } }
          : undefined,
      },
    ],
  };
}

test("DynamoDB key generation, missing-value preservation, 90-day TTL, and idempotent batch writes", async () => {
  const obs1 = "2026-12-19T10:15:00.000Z";
  const obs2 = "2026-12-19T10:45:00.000Z"; // second reading in the same hour

  assert.equal(
    buildMeasurementPartitionKey("openaq-2860223", "pm25"),
    "openaq-2860223#pm25"
  );
  const sk1 = buildMeasurementSortKey(obs1, 9320367, "9320367-1");
  const sk2 = buildMeasurementSortKey(obs2, 9320367, "9320367-2");
  assert.notEqual(sk1, sk2);
  assert.equal(sk1 < sk2, true);

  const expectedTtl = Math.floor(Date.parse(obs1) / 1000) + 90 * 86400;
  assert.equal(computeExpiresAtEpoch(obs1, 90), expectedTtl);

  // Missing reading remains null and is never coerced to 0
  const missingItem = measurementToDynamoItem(
    {
      id: "m-miss",
      stationId: "openaq-2860223",
      pollutant: "pm25",
      value: null,
      unit: "µg/m³",
      observedAt: obs1,
      isMissing: true,
      isSimulated: false,
      openaqLocationId: 2860223,
      openaqSensorId: 9320367,
    },
    "2026-12-19T11:00:00.000Z"
  );
  assert.equal(missingItem.value, null);
  assert.equal(missingItem.isMissing, true);
  assert.equal(missingItem.observedAt, obs1);
  assert.equal(missingItem.ingestedAt, "2026-12-19T11:00:00.000Z");

  // Deduplicates duplicate PK|SK items and retries UnprocessedItems
  const ddb = new InMemoryDynamoMock();
  ddb.simulateUnprocessedOnce = true;
  const writeRes = await batchWriteIdempotent(
    ddb,
    "ClearAirMeasurements",
    [
      missingItem as unknown as Record<string, unknown>,
      missingItem as unknown as Record<string, unknown>,
    ],
    (item) => `${item.stationPollutantKey}|${item.observedAtSensorKey}`
  );
  assert.equal(writeRes.writtenCount, 1);
  assert.equal(writeRes.unprocessedCount, 0);
  assert.equal(writeRes.hadPartialFailure, false);
  assert.equal(ddb.measurements.size, 1);
});

test("Secrets Manager helper caches valid key, rejects placeholder, and never exposes secrets", async () => {
  clearSecretCache();

  const placeholderClient: AwsClientLike = {
    async send(cmd) {
      assert.equal(cmd instanceof GetSecretValueCommand, true);
      return {
        SecretString: JSON.stringify({
          OPENAQ_API_KEY: "PLACEHOLDER_ONLY",
          OPENAQ_BASE_URL: "https://api.openaq.org/v3",
        }),
      };
    },
  };

  await assert.rejects(
    () => getOpenAQSecret({ secretsClient: placeholderClient }),
    /PLACEHOLDER_ONLY/
  );

  let fetchCalls = 0;
  const validClient: AwsClientLike = {
    async send() {
      fetchCalls += 1;
      return {
        SecretString: JSON.stringify({
          OPENAQ_API_KEY: "mock-secret-key-xyz",
          OPENAQ_BASE_URL: "https://api.openaq.org/v3/",
        }),
      };
    },
  };

  const first = await getOpenAQSecret({
    secretsClient: validClient,
    nowMs: 1_000_000,
  });
  const second = await getOpenAQSecret({
    secretsClient: validClient,
    nowMs: 1_060_000,
  });
  assert.equal(first.apiKey, "mock-secret-key-xyz");
  assert.equal(first.baseUrl, "https://api.openaq.org/v3");
  assert.equal(second.apiKey, "mock-secret-key-xyz");
  assert.equal(fetchCalls, 1);
  clearSecretCache();
});

test("Ingestion Lambda handles normalization, bounded concurrency, duplicate runs, and partial station errors", async () => {
  clearSecretCache();
  const ddb = new InMemoryDynamoMock();
  const secretsClient: AwsClientLike = {
    async send() {
      return {
        SecretString: JSON.stringify({
          OPENAQ_API_KEY: "mock-ingest-key",
          OPENAQ_BASE_URL: "https://api.openaq.org/v3",
        }),
      };
    },
  };

  let activeFetches = 0;
  let maxConcurrentFetches = 0;
  const locations = [
    makeMockOpenAQLocation(2860223, "New Delhi", "2026-12-19T11:00:00Z", "2025-01-13T23:00:00Z"),
    makeMockOpenAQLocation(8039, "Bengaluru", "2026-12-19T10:30:00Z"),
    makeMockOpenAQLocation(8118, "Hyderabad", "2026-12-19T10:00:00Z"),
    makeMockOpenAQLocation(9999, "Pune", "2026-12-19T09:30:00Z"), // fails /latest cleanly
  ];

  const mockFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    activeFetches += 1;
    maxConcurrentFetches = Math.max(maxConcurrentFetches, activeFetches);
    await new Promise((r) => setTimeout(r, 15));
    activeFetches -= 1;

    if (url.includes("/locations?iso=IN")) {
      return new Response(JSON.stringify({ results: locations }), { status: 200 });
    }
    if (url.endsWith("/locations/9999/latest")) {
      return new Response(JSON.stringify({ message: "Upstream glitch" }), {
        status: 500,
      });
    }
    const latestMatch = /\/locations\/(\d+)\/latest/.exec(url);
    if (latestMatch) {
      const id = Number(latestMatch[1]);
      return new Response(
        JSON.stringify({
          results: [
            {
              sensorsId: id * 10 + 1,
              locationsId: id,
              value: id === 2860223 ? 94.5 : 42.1,
              datetime: { utc: "2026-12-19T11:00:00Z" },
            },
          ],
        }),
        { status: 200 }
      );
    }
    if (url.includes("/measurements")) {
      return new Response(
        JSON.stringify({
          results: [
            {
              value: 52.3,
              parameter: { id: 2, name: "pm25", units: "µg/m³" },
              period: {
                datetimeFrom: { utc: "2026-12-19T09:00:00Z" },
                datetimeTo: { utc: "2026-12-19T10:00:00Z" },
              },
            },
            {
              value: 61.7,
              parameter: { id: 2, name: "pm25", units: "µg/m³" },
              period: {
                datetimeFrom: { utc: "2026-12-19T10:00:00Z" },
                datetimeTo: { utc: "2026-12-19T10:30:00Z" },
              },
            },
          ],
        }),
        { status: 200 }
      );
    }
    throw new Error(`Unexpected URL in test: ${url}`);
  }) as typeof fetch;

  const summary1 = await runOpenAQIngestion({
    ddb,
    secretsClient,
    fetcher: mockFetch,
    now: () => Date.parse("2026-12-19T11:15:00Z"),
    targetStationCount: 30,
  });

  assert.equal(summary1.status, "partial_success");
  assert.equal(summary1.catalogLocationsCount, 4);
  assert.equal(summary1.enrichedStationsCount, 3);
  assert.equal(summary1.failedStations.length, 1);
  assert.equal(summary1.failedStations[0].stationId, "openaq-9999");
  assert.equal(maxConcurrentFetches <= 3, true);
  assert.equal(ddb.stations.size, 4);
  const countBeforeRepeat = ddb.measurements.size;
  assert.equal(countBeforeRepeat > 0, true);

  // Re-running identical ingestion must remain idempotent (zero duplicate rows)
  const summary2 = await runOpenAQIngestion({
    ddb,
    secretsClient,
    fetcher: mockFetch,
    now: () => Date.parse("2026-12-19T11:20:00Z"),
    targetStationCount: 30,
  });
  assert.equal(summary2.status, "partial_success");
  assert.equal(ddb.measurements.size, countBeforeRepeat);
  clearSecretCache();
});

test("Ingestion Lambda handles HTTP 429 Retry-After gracefully without discarding prior data", async () => {
  clearSecretCache();
  const ddb = new InMemoryDynamoMock();
  const secretsClient: AwsClientLike = {
    async send() {
      return {
        SecretString: JSON.stringify({
          OPENAQ_API_KEY: "mock-ingest-key",
          OPENAQ_BASE_URL: "https://api.openaq.org/v3",
        }),
      };
    },
  };

  const mockFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/locations?iso=IN")) {
      return new Response(
        JSON.stringify({
          results: [
            makeMockOpenAQLocation(2860223, "New Delhi", "2026-12-19T11:00:00Z"),
            makeMockOpenAQLocation(8039, "Bengaluru", "2026-12-19T10:30:00Z"),
          ],
        }),
        { status: 200 }
      );
    }
    if (url.includes("/locations/8039/latest")) {
      return new Response(JSON.stringify({ message: "Too Many Requests" }), {
        status: 429,
        headers: { "retry-after": "35" },
      });
    }
    if (url.includes("/locations/2860223/latest")) {
      return new Response(
        JSON.stringify({
          results: [
            {
              sensorsId: 28602231,
              locationsId: 2860223,
              value: 88,
              datetime: { utc: "2026-12-19T11:00:00Z" },
            },
          ],
        }),
        { status: 200 }
      );
    }
    return new Response(JSON.stringify({ results: [] }), { status: 200 });
  }) as typeof fetch;

  const summary = await runOpenAQIngestion({
    ddb,
    secretsClient,
    fetcher: mockFetch,
    now: () => Date.parse("2026-12-19T11:15:00Z"),
  });

  assert.equal(summary.status, "partial_rate_limited");
  assert.equal(summary.rateLimited, true);
  assert.equal(summary.retryAfterSeconds, 35);
  assert.equal(ddb.stations.size, 2);
  clearSecretCache();
});

test("Read Lambdas serve stations, cities, detail, history, aggregate, alerts, and validate parameters", async () => {
  const ddb = new InMemoryDynamoMock();
  const nowIso = "2026-12-19T11:00:00.000Z";
  const nowMs = Date.parse(nowIso);

  const stDelhi = openaqAdapter.normalizeLocation(
    makeMockOpenAQLocation(2860223, "New Delhi", "2026-12-19T10:45:00Z", "2025-01-13T23:00:00Z")
  );
  stDelhi.latestPm25 = 94.5;
  stDelhi.pm25ObservedAt = "2026-12-19T10:45:00Z";
  stDelhi.latestPm10 = 238.03;
  stDelhi.pm10ObservedAt = "2025-01-13T23:00:00Z";
  stDelhi.latestMeasurements = [
    {
      id: "m-2860223-pm25",
      stationId: stDelhi.id,
      pollutant: "pm25",
      value: 94.5,
      unit: "µg/m³",
      observedAt: "2026-12-19T10:45:00Z",
      isMissing: false,
      isSimulated: false,
      openaqLocationId: 2860223,
      openaqSensorId: 28602231,
    },
  ];

  const stBlr = openaqAdapter.normalizeLocation(
    makeMockOpenAQLocation(8039, "Bengaluru", "2026-12-19T10:30:00Z")
  );
  stBlr.latestPm25 = 24.0;
  stBlr.pm25ObservedAt = "2026-12-19T10:30:00Z";

  ddb.stations.set(
    stDelhi.id,
    stationToDynamoItem(stDelhi, nowIso) as unknown as Record<string, unknown>
  );
  ddb.stations.set(
    stBlr.id,
    stationToDynamoItem(stBlr, nowIso) as unknown as Record<string, unknown>
  );

  // Two sub-hourly readings in 10:00 UTC hour + one earlier reading
  for (const [obs, val, sid] of [
    ["2026-12-19T09:15:00.000Z", 50, 28602231],
    ["2026-12-19T10:15:00.000Z", 80, 28602231],
    ["2026-12-19T10:45:00.000Z", 100, 28602231],
  ] as const) {
    const rec = measurementToDynamoItem(
      {
        id: `m-${obs}`,
        stationId: stDelhi.id,
        pollutant: "pm25",
        value: val,
        unit: "µg/m³",
        observedAt: obs,
        isMissing: false,
        isSimulated: false,
        openaqLocationId: 2860223,
        openaqSensorId: sid,
      },
      nowIso
    );
    ddb.measurements.set(
      `${rec.stationPollutantKey}|${rec.observedAtSensorKey}`,
      rec as unknown as Record<string, unknown>
    );
  }

  // 1. GET /cities & GET /stations with pagination & city index
  const citiesRes = await handleGetStationsRequest(
    makeApiEvent({ path: "/cities" }),
    { ddb }
  );
  assert.equal(citiesRes.statusCode, 200);
  assert.deepEqual(JSON.parse(citiesRes.body), [
    "All Cities",
    "Bengaluru",
    "New Delhi",
  ]);
  assert.equal(citiesRes.headers?.["Access-Control-Allow-Origin"], "http://localhost:3000");

  const page1 = await handleGetStationsRequest(
    makeApiEvent({
      path: "/stations",
      queryStringParameters: { limit: "1", paginated: "true" },
    }),
    { ddb }
  );
  assert.equal(page1.statusCode, 200);
  const p1Body = JSON.parse(page1.body) as {
    items: Array<{ id: string }>;
    nextCursor: string | null;
  };
  assert.equal(p1Body.items.length, 1);
  assert.ok(p1Body.nextCursor);

  const page2 = await handleGetStationsRequest(
    makeApiEvent({
      path: "/stations",
      queryStringParameters: {
        limit: "1",
        cursor: p1Body.nextCursor!,
        paginated: "true",
      },
    }),
    { ddb }
  );
  assert.equal(page2.statusCode, 200);
  assert.equal(JSON.parse(page2.body).items[0].id, stBlr.id);

  const badCursor = await handleGetStationsRequest(
    makeApiEvent({
      path: "/stations",
      queryStringParameters: { cursor: "!!!not-valid-base64-json!!!" },
    }),
    { ddb }
  );
  assert.equal(badCursor.statusCode, 400);

  // 2. GET /stations/{stationId} & GET /measurements/latest
  const detailRes = await handleGetStationDetailRequest(
    makeApiEvent({
      path: "/stations/2860223",
      pathParameters: { stationId: "2860223" },
    }),
    { ddb }
  );
  assert.equal(detailRes.statusCode, 200);
  assert.equal(JSON.parse(detailRes.body).id, "openaq-2860223");

  const notFoundRes = await handleGetStationDetailRequest(
    makeApiEvent({
      path: "/stations/openaq-999999",
      pathParameters: { stationId: "openaq-999999" },
    }),
    { ddb }
  );
  assert.equal(notFoundRes.statusCode, 404);

  const latestRes = await handleGetStationDetailRequest(
    makeApiEvent({
      path: "/measurements/latest",
      queryStringParameters: { stationId: "openaq-2860223" },
    }),
    { ddb }
  );
  assert.equal(latestRes.statusCode, 200);
  assert.equal(JSON.parse(latestRes.body)[0].value, 94.5);

  // 3. GET /stations/{stationId}/history (sub-hourly aggregation + null gaps + validation)
  const historyRes = await handleGetStationHistoryRequest(
    makeApiEvent({
      path: "/stations/openaq-2860223/history",
      pathParameters: { stationId: "openaq-2860223" },
      queryStringParameters: { pollutants: "pm25", hours: "6" },
    }),
    { ddb, now: () => nowMs }
  );
  assert.equal(historyRes.statusCode, 200);
  const histBody = JSON.parse(historyRes.body) as {
    hourly: Array<{ pm25: number | null; pm10: number | null }>;
  };
  assert.equal(histBody.hourly.length, 6);
  // 10:15 (80) + 10:45 (100) -> 90.0 average for 10:00 slot
  assert.equal(histBody.hourly[histBody.hourly.length - 1].pm25, 90);
  assert.equal(histBody.hourly[histBody.hourly.length - 2].pm25, 50);
  assert.equal(histBody.hourly[0].pm25, null);

  const badPollutant = await handleGetStationHistoryRequest(
    makeApiEvent({
      path: "/stations/openaq-2860223/history",
      pathParameters: { stationId: "openaq-2860223" },
      queryStringParameters: { pollutants: "co2" },
    }),
    { ddb }
  );
  assert.equal(badPollutant.statusCode, 400);

  // 4. GET /measurements/aggregate
  const aggRes = await handleGetAggregateSeriesRequest(
    makeApiEvent({
      path: "/measurements/aggregate",
      queryStringParameters: { city: "New Delhi", rangeHours: "6" },
    }),
    { ddb, now: () => nowMs }
  );
  assert.equal(aggRes.statusCode, 200);
  const aggBody = JSON.parse(aggRes.body) as Array<{ pm25: number | null }>;
  assert.equal(aggBody.length, 6);
  assert.equal(aggBody[aggBody.length - 1].pm25, 90);

  const badRange = await handleGetAggregateSeriesRequest(
    makeApiEvent({
      path: "/measurements/aggregate",
      queryStringParameters: { rangeHours: "12" },
    }),
    { ddb }
  );
  assert.equal(badRange.statusCode, 400);

  // 5. GET /alerts (fresh critical PM2.5 + stale PM10 data_delay advisory, never live pollution alert for stale PM10)
  const alertsRes = await handleGetAlertsRequest(
    makeApiEvent({ path: "/alerts" }),
    { ddb, now: () => nowMs }
  );
  assert.equal(alertsRes.statusCode, 200);
  const alerts = JSON.parse(alertsRes.body) as Array<{
    id: string;
    category: string;
    severity: string;
  }>;
  assert.equal(
    alerts.some(
      (a) =>
        a.id === "openaq-pm25-openaq-2860223" &&
        a.category === "pollution_threshold" &&
        a.severity === "critical"
    ),
    true
  );
  assert.equal(
    alerts.some(
      (a) =>
        a.id === "openaq-stale-pm10-openaq-2860223" &&
        a.category === "data_delay"
    ),
    true
  );
  assert.equal(
    alerts.some((a) => a.id === "openaq-pm10-openaq-2860223"),
    false
  );

  // Verify no DynamoDB full-table Scans occurred across any read handler
  assert.equal(
    ddb.commands.some((c) => c.toLowerCase().includes("scan")),
    false
  );

  // Confirm queryAllPages supports multi-page DynamoDB Query loops
  const multiPage = await queryAllPages<Record<string, unknown>>(ddb, {
    TableName: "ClearAirStations",
    IndexName: "CatalogPartitionIndex",
    KeyConditionExpression: "countryCode = :cc",
    ExpressionAttributeValues: { ":cc": "IN" },
    Limit: 1,
  });
  assert.equal(multiPage.items.length, 2);
});

test("Fix 1 & Fix 6: Ingestion preserves prior telemetry on /latest failures, stations outside top 30, and deduplicates 429 cooldown logs", async () => {
  clearSecretCache();
  const ddb = new InMemoryDynamoMock();
  const secretsClient: AwsClientLike = {
    async send() {
      return {
        SecretString: JSON.stringify({
          OPENAQ_API_KEY: "mock-ingest-key",
          OPENAQ_BASE_URL: "https://api.openaq.org/v3",
        }),
      };
    },
  };

  // Seed existing enriched station #2 (fails /latest) and #4 (outside top 2 targetStationCount)
  const seedStation = (
    id: number,
    city: string,
    pm25: number,
    obs: string
  ) => {
    const st = openaqAdapter.normalizeLocation(
      makeMockOpenAQLocation(id, city, obs)
    );
    st.latestPm25 = pm25;
    st.pm25ObservedAt = obs;
    st.latestMeasurements = [
      {
        id: `seed-${id}`,
        stationId: st.id,
        pollutant: "pm25",
        value: pm25,
        unit: "µg/m³",
        observedAt: obs,
        isMissing: false,
        isSimulated: false,
        openaqLocationId: id,
        openaqSensorId: id * 10 + 1,
      },
    ];
    ddb.stations.set(
      st.id,
      stationToDynamoItem(st, "2026-12-19T09:00:00Z") as unknown as Record<
        string,
        unknown
      >
    );
  };

  seedStation(101, "Delhi", 81.2, "2026-12-19T08:00:00Z"); // in top 2, /latest fails with 500
  seedStation(102, "Mumbai", 44.7, "2026-12-19T07:00:00Z"); // outside top 2

  const locations = [
    makeMockOpenAQLocation(100, "Bengaluru", "2026-12-19T11:00:00Z"), // in top 2, succeeds
    makeMockOpenAQLocation(101, "Delhi", "2026-12-19T10:30:00Z"), // in top 2, /latest fails 500
    makeMockOpenAQLocation(102, "Mumbai", "2026-12-19T09:00:00Z"), // outside top 2
  ];
  // Clear location latest on raw OpenAQ /locations response to prove DynamoDB seed isn't wiped
  locations[1].sensors[0].latest = null;
  locations[2].sensors[0].latest = null;

  const mockFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/locations?iso=IN")) {
      return new Response(JSON.stringify({ results: locations }), { status: 200 });
    }
    if (url.endsWith("/locations/100/latest")) {
      return new Response(
        JSON.stringify({
          results: [
            {
              sensorsId: 1001,
              locationsId: 100,
              value: 55.4,
              datetime: { utc: "2026-12-19T11:00:00Z" },
            },
          ],
        }),
        { status: 200 }
      );
    }
    if (url.endsWith("/locations/101/latest")) {
      return new Response(JSON.stringify({ message: "Server Error" }), {
        status: 500,
      });
    }
    return new Response(JSON.stringify({ results: [] }), { status: 200 });
  }) as typeof fetch;

  const summary = await runOpenAQIngestion({
    ddb,
    secretsClient,
    fetcher: mockFetch,
    now: () => Date.parse("2026-12-19T11:15:00Z"),
    targetStationCount: 2,
  });

  assert.equal(summary.status, "partial_success");
  assert.equal(summary.enrichedStationsCount, 1);
  assert.equal(summary.stationsCatalogUpdated, 2);

  // Station 101 (/latest failed) and Station 102 (outside top 2) MUST retain prior telemetry!
  const stored101 = dynamoItemToStation(ddb.stations.get("openaq-101")!);
  assert.equal(stored101.latestPm25, 81.2);
  assert.equal(stored101.latestMeasurements?.length, 1);

  const stored102 = dynamoItemToStation(ddb.stations.get("openaq-102")!);
  assert.equal(stored102.latestPm25, 44.7);
  assert.equal(stored102.latestMeasurements?.length, 1);

  // Fix 6: 429 across multiple queued stations records only 1 rate-limit entry
  let active = 0;
  let maxConcurrent = 0;
  const manyLocations = [201, 202, 203, 204, 205].map((id) =>
    makeMockOpenAQLocation(id, "Delhi", "2026-12-19T11:00:00Z")
  );
  const mock429Fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    active += 1;
    maxConcurrent = Math.max(maxConcurrent, active);
    await new Promise((r) => setTimeout(r, 10));
    active -= 1;

    if (url.includes("/locations?iso=IN")) {
      return new Response(JSON.stringify({ results: manyLocations }), {
        status: 200,
      });
    }
    if (url.endsWith("/locations/201/latest")) {
      return new Response(
        JSON.stringify({
          results: [
            {
              sensorsId: 2011,
              locationsId: 201,
              value: 71.0,
              datetime: { utc: "2026-12-19T11:00:00Z" },
            },
          ],
        }),
        { status: 200 }
      );
    }
    return new Response(JSON.stringify({ error: "Rate limited" }), {
      status: 429,
      headers: { "retry-after": "45" },
    });
  }) as typeof fetch;

  const rateLimitSummary = await runOpenAQIngestion({
    ddb,
    secretsClient,
    fetcher: mock429Fetch,
    now: () => Date.parse("2026-12-19T11:20:00Z"),
    targetStationCount: 5,
  });

  assert.equal(rateLimitSummary.status, "partial_rate_limited");
  assert.equal(rateLimitSummary.rateLimited, true);
  assert.equal(rateLimitSummary.retryAfterSeconds, 45);
  assert.equal(rateLimitSummary.failedStations.length, 1);
  assert.equal(maxConcurrent <= 3, true);
  clearSecretCache();
});

test("Fix 2: Aggregate series aligns stations with 1h, 2h, and 3h observation lags by exact UTC hour", async () => {
  const ddb = new InMemoryDynamoMock();
  const nowIso = "2026-12-19T12:15:00.000Z";

  // 4 stations with latest timestamps differing by 0h, -1h, -2h, -3h
  const configs = [
    { id: 301, last: "2026-12-19T12:00:00.000Z", readings: { "2026-12-19T09:00:00.000Z": 40, "2026-12-19T10:00:00.000Z": 60, "2026-12-19T12:00:00.000Z": 100 } },
    { id: 302, last: "2026-12-19T11:00:00.000Z", readings: { "2026-12-19T09:00:00.000Z": 60, "2026-12-19T10:00:00.000Z": 80 } },
    { id: 303, last: "2026-12-19T10:00:00.000Z", readings: { "2026-12-19T09:00:00.000Z": 80, "2026-12-19T10:00:00.000Z": 100 } },
    { id: 304, last: "2026-12-19T09:00:00.000Z", readings: { "2026-12-19T09:00:00.000Z": 100 } },
  ];

  for (const cfg of configs) {
    const st = openaqAdapter.normalizeLocation(
      makeMockOpenAQLocation(cfg.id, "Bengaluru", cfg.last)
    );
    st.latestPm25 = cfg.readings[cfg.last as keyof typeof cfg.readings] ?? 50;
    ddb.stations.set(
      st.id,
      stationToDynamoItem(st, nowIso) as unknown as Record<string, unknown>
    );
    for (const [obs, val] of Object.entries(cfg.readings)) {
      const rec = measurementToDynamoItem(
        {
          id: `agg-${cfg.id}-${obs}`,
          stationId: st.id,
          pollutant: "pm25",
          value: val,
          unit: "µg/m³",
          observedAt: obs,
          isMissing: false,
          isSimulated: false,
          openaqLocationId: cfg.id,
          openaqSensorId: cfg.id * 10 + 1,
        },
        nowIso
      );
      ddb.measurements.set(
        `${rec.stationPollutantKey}|${rec.observedAtSensorKey}`,
        rec as unknown as Record<string, unknown>
      );
    }
  }

  const res = await handleGetAggregateSeriesRequest(
    makeApiEvent({
      path: "/measurements/aggregate",
      queryStringParameters: {
        stationIds: "openaq-301,openaq-302,openaq-303,openaq-304",
        rangeHours: "6",
        pollutant: "pm25",
      },
    }),
    { ddb, now: () => Date.parse(nowIso) }
  );

  assert.equal(res.statusCode, 200);
  const points = JSON.parse(res.body) as Array<{
    timestamp: string;
    pm25: number | null;
    reportingStations: number;
    missingCount: number;
  }>;
  assert.equal(points.length, 6);

  const byTs = new Map(points.map((p) => [p.timestamp, p]));
  // 09:00Z has all 4 stations: (40 + 60 + 80 + 100) / 4 = 70
  assert.equal(byTs.get("2026-12-19T09:00:00.000Z")?.pm25, 70);
  assert.equal(byTs.get("2026-12-19T09:00:00.000Z")?.reportingStations, 4);
  // 10:00Z has 3 stations: (60 + 80 + 100) / 3 = 80
  assert.equal(byTs.get("2026-12-19T10:00:00.000Z")?.pm25, 80);
  assert.equal(byTs.get("2026-12-19T10:00:00.000Z")?.reportingStations, 3);
  // 11:00Z has 0 valid readings -> explicit null gap (never averages 09:00 or 10:00 values!)
  assert.equal(byTs.get("2026-12-19T11:00:00.000Z")?.pm25, null);
  assert.equal(byTs.get("2026-12-19T11:00:00.000Z")?.reportingStations, 0);
  // 12:00Z has only station 301: 100
  assert.equal(byTs.get("2026-12-19T12:00:00.000Z")?.pm25, 100);
  assert.equal(byTs.get("2026-12-19T12:00:00.000Z")?.reportingStations, 1);
  assert.equal(byTs.get("2026-12-19T12:00:00.000Z")?.missingCount, 3);
});

test("Fix 3: batchWriteIdempotent covers immediate success, retry recovery, exhausted retries, and partial batch success", async () => {
  const mkRec = (idx: number) =>
    measurementToDynamoItem(
      {
        id: `b-${idx}`,
        stationId: "openaq-2860223",
        pollutant: "pm25",
        value: 10 + idx,
        unit: "µg/m³",
        observedAt: `2026-12-19T10:0${idx}:00.000Z`,
        isMissing: false,
        isSimulated: false,
        openaqLocationId: 2860223,
        openaqSensorId: 9320367,
      },
      "2026-12-19T11:00:00.000Z"
    ) as unknown as Record<string, unknown>;

  const keyFn = (it: Record<string, unknown>) =>
    `${it.stationPollutantKey}|${it.observedAtSensorKey}`;

  // 1. Successful first attempt
  const ddbOk = new InMemoryDynamoMock();
  const r1 = await batchWriteIdempotent(
    ddbOk,
    "ClearAirMeasurements",
    [mkRec(1), mkRec(2)],
    keyFn,
    { baseDelayMs: 0 }
  );
  assert.deepEqual(r1, {
    attemptedCount: 2,
    writtenCount: 2,
    unprocessedCount: 0,
    unprocessedKeys: [],
    hadPartialFailure: false,
  });

  // 2. Successful retry after temporary UnprocessedItems
  const ddbRetry = new InMemoryDynamoMock();
  ddbRetry.simulateUnprocessedOnce = true;
  const r2 = await batchWriteIdempotent(
    ddbRetry,
    "ClearAirMeasurements",
    [mkRec(1), mkRec(2)],
    keyFn,
    { baseDelayMs: 0 }
  );
  assert.equal(r2.writtenCount, 2);
  assert.equal(r2.unprocessedCount, 0);
  assert.equal(r2.hadPartialFailure, false);

  // 3 & 4. Exhausted retries and partial batch success (1 written, 1 remains unprocessed)
  const partialUnprocessedMock: AwsClientLike = {
    async send(cmd) {
      if (cmd instanceof BatchWriteCommand) {
        const items = cmd.input.RequestItems?.ClearAirMeasurements ?? [];
        // Write only index 0 on first call, fail index 1 forever
        const failing = items.filter((entry) => {
          const item = entry.PutRequest?.Item as Record<string, unknown>;
          return item.value === 12;
        });
        return {
          UnprocessedItems:
            failing.length > 0 ? { ClearAirMeasurements: failing } : {},
        };
      }
      return {};
    },
  };

  const rPartial = await batchWriteIdempotent(
    partialUnprocessedMock,
    "ClearAirMeasurements",
    [mkRec(1), mkRec(2)],
    keyFn,
    { maxAttempts: 3, baseDelayMs: 0 }
  );
  assert.equal(rPartial.attemptedCount, 2);
  assert.equal(rPartial.writtenCount, 1);
  assert.equal(rPartial.unprocessedCount, 1);
  assert.equal(rPartial.hadPartialFailure, true);
  assert.equal(rPartial.unprocessedKeys.length, 1);

  await assert.rejects(
    () =>
      batchWriteIdempotent(
        partialUnprocessedMock,
        "ClearAirMeasurements",
        [mkRec(1), mkRec(2)],
        keyFn,
        { maxAttempts: 2, baseDelayMs: 0, throwOnUnprocessed: true }
      ),
    (err: unknown) =>
      err instanceof DynamoBatchWriteError && err.result.unprocessedCount === 1
  );
});

test("Fix 4 & Fix 5: City GSI keys default to Unknown and CORS headers validate origins explicitly", async () => {
  assert.equal(normalizeCityName(null), "Unknown");
  assert.equal(normalizeCityName(undefined), "Unknown");
  assert.equal(normalizeCityName(""), "Unknown");
  assert.equal(normalizeCityName("   "), "Unknown");
  assert.equal(normalizeCityName(" Bengaluru "), "Bengaluru");

  const blankCityStation = openaqAdapter.normalizeLocation(
    makeMockOpenAQLocation(7001, "   ", "2026-12-19T10:00:00Z")
  );
  blankCityStation.city = "   ";
  const ddbItem = stationToDynamoItem(blankCityStation, "2026-12-19T11:00:00Z");
  assert.equal(ddbItem.city, "Unknown");
  assert.equal(ddbItem.countryCode, "IN");
  assert.equal(dynamoItemToStation(ddbItem as unknown as Record<string, unknown>).city, "Unknown");

  const allowedHeaders = buildCorsHeaders("http://localhost:3000");
  assert.equal(allowedHeaders["Access-Control-Allow-Origin"], "http://localhost:3000");

  const disallowedHeaders = buildCorsHeaders("https://evil.example.com");
  assert.equal(disallowedHeaders["Access-Control-Allow-Origin"], undefined);
});
