import test from "node:test";
import assert from "node:assert/strict";
import type { APIGatewayProxyEvent } from "aws-lambda";
import { GetCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import {
  handleGetAggregateSeriesRequest,
  MAX_AGGREGATE_QUERY_RECORDS,
} from "../infrastructure/functions/handlers/get-aggregate-series";
import {
  handleGetStationHistoryRequest,
  MAX_HISTORY_QUERY_RECORDS,
} from "../infrastructure/functions/handlers/get-station-history";
import type { AwsClientLike } from "../infrastructure/functions/lib/aws-clients";
import {
  buildMeasurementPartitionKey,
  measurementToDynamoItem,
  queryAllPages,
  stationToDynamoItem,
} from "../infrastructure/functions/lib/dynamo-keys";
import { buildBoundedConversationHistory } from "../src/services/ai.service";
import type { AIMessage } from "../src/types/ai";
import type { Station } from "../src/types/station";

function makeMsg(
  id: string,
  role: "user" | "assistant",
  content: string,
  isError = false
): AIMessage {
  return {
    id,
    role,
    content,
    createdAt: "2026-12-19T12:00:00.000Z",
    isError,
  };
}

function makeEvent(options: {
  path: string;
  pathParameters?: Record<string, string> | null;
  queryStringParameters?: Record<string, string> | null;
}): APIGatewayProxyEvent {
  return {
    body: null,
    headers: { origin: "http://localhost:3000" },
    multiValueHeaders: {},
    httpMethod: "GET",
    isBase64Encoded: false,
    path: options.path,
    pathParameters: options.pathParameters ?? null,
    queryStringParameters: options.queryStringParameters ?? null,
    multiValueQueryStringParameters: null,
    stageVariables: null,
    requestContext: {
      accountId: "000000000000",
      apiId: "test-api",
      authorizer: null,
      protocol: "HTTP/1.1",
      httpMethod: "GET",
      identity: {} as APIGatewayProxyEvent["requestContext"]["identity"],
      path: options.path,
      stage: "dev",
      requestId: "req-phase65-audit",
      requestTimeEpoch: Date.now(),
      resourceId: "audit",
      resourcePath: options.path,
    },
    resource: options.path,
  };
}

test("Phase 6.5 regression: repeated legitimate questions stay in history while current duplicate is removed", () => {
  const priorHistory: AIMessage[] = [
    makeMsg("u1", "user", "What is PM2.5 in Delhi?"),
    makeMsg("a1", "assistant", "GK1 PM2.5 was 94.5 µg/m³."),
  ];

  // User legitimately repeats the exact same question after switching station/city or waiting
  const withSnapshotOnly = buildBoundedConversationHistory(
    priorHistory,
    "What is PM2.5 in Delhi?"
  );
  assert.deepEqual(withSnapshotOnly, [
    { role: "user", content: "What is PM2.5 in Delhi?" },
    { role: "assistant", content: "GK1 PM2.5 was 94.5 µg/m³." },
  ]);

  // Same behavior if UI had already appended the repeated prompt at the end
  const withAppendedDuplicate = buildBoundedConversationHistory(
    [...priorHistory, makeMsg("u2", "user", "What is PM2.5 in Delhi?")],
    "What is PM2.5 in Delhi?"
  );
  assert.deepEqual(withAppendedDuplicate, [
    { role: "user", content: "What is PM2.5 in Delhi?" },
    { role: "assistant", content: "GK1 PM2.5 was 94.5 µg/m³." },
  ]);
});

test("Phase 6.5 regression: history normalization maintains strict alternating user/assistant ordering", () => {
  const messyHistory: AIMessage[] = [
    makeMsg("a0", "assistant", "Orphan leading assistant turn"),
    makeMsg("u1", "user", "Orphan interrupted prompt"),
    makeMsg("u2", "user", "Valid question 1"),
    makeMsg("a1", "assistant", "Valid answer 1"),
    makeMsg("u-err", "user", "Errored question", true),
    makeMsg("u3", "user", "Valid question 2"),
    makeMsg("a2", "assistant", "Valid answer 2"),
  ];

  const normalized = buildBoundedConversationHistory(
    messyHistory,
    "Follow-up question"
  );
  assert.deepEqual(normalized, [
    { role: "user", content: "Valid question 1" },
    { role: "assistant", content: "Valid answer 1" },
    { role: "user", content: "Valid question 2" },
    { role: "assistant", content: "Valid answer 2" },
  ]);
});

test("Phase 6.5 regression: get-station-history enforces explicit total record limit across paginated DynamoDB pages", async () => {
  const nowIso = "2026-12-19T12:00:00.000Z";
  const station: Station = {
    id: "openaq-2860223",
    code: "DEL-GK1",
    name: "GK1 - Oberoi Terrace",
    city: "Delhi",
    region: "Delhi NCR",
    environmentType: "Urban Core",
    coordinates: { lat: 28.55, lng: 77.24 },
    latestPm25: 90,
    latestPm10: null,
    unit: "µg/m³",
    lastObservedAt: nowIso,
    pm25ObservedAt: nowIso,
    pm10ObservedAt: null,
    pm25DeltaPercent: null,
    pm10DeltaPercent: null,
    isSimulated: false,
  };

  let queryPageCount = 0;
  let passedLimit = 0;

  const mockDdb: AwsClientLike = {
    async send(cmd: unknown) {
      if (cmd instanceof GetCommand) {
        return { Item: stationToDynamoItem(station, nowIso, "IN") };
      }
      if (cmd instanceof QueryCommand) {
        queryPageCount += 1;
        passedLimit = cmd.input.Limit ?? 0;
        const pageItems = Array.from({ length: 400 }, (_, i) => {
          const ts = new Date(
            Date.parse(nowIso) - (queryPageCount * 400 + i) * 60_000
          ).toISOString();
          return measurementToDynamoItem(
            {
              id: `m-${queryPageCount}-${i}`,
              stationId: "openaq-2860223",
              pollutant: "pm25",
              value: 50,
              unit: "µg/m³",
              observedAt: ts,
              isMissing: false,
              isSimulated: false,
              openaqSensorId: 9320367,
            },
            nowIso
          );
        });
        // Always claim another page exists to ensure bounded maxItems stops pagination
        return {
          Items: pageItems,
          LastEvaluatedKey: { cursor: `page-${queryPageCount}` },
        };
      }
      throw new Error("Unexpected DynamoDB operation");
    },
  };

  const res = await handleGetStationHistoryRequest(
    makeEvent({
      path: "/stations/openaq-2860223/history",
      pathParameters: { stationId: "openaq-2860223" },
      queryStringParameters: { pollutants: "pm25", hours: "720" },
    }),
    { ddb: mockDdb, now: () => Date.parse(nowIso) }
  );

  assert.equal(res.statusCode, 200);
  assert.ok(passedLimit > 0 && passedLimit <= MAX_HISTORY_QUERY_RECORDS);
  // 400 items/page * 8 pages = 3200 >= MAX_HISTORY_QUERY_RECORDS (3000) -> must stop cleanly before 10 pages
  assert.equal(queryPageCount, 8);
});

test("Phase 6.5 regression: get-aggregate-series enforces explicit total record limit across paginated DynamoDB pages", async () => {
  const nowIso = "2026-12-19T12:00:00.000Z";
  const station: Station = {
    id: "openaq-2860223",
    code: "DEL-GK1",
    name: "GK1 - Oberoi Terrace",
    city: "Delhi",
    region: "Delhi NCR",
    environmentType: "Urban Core",
    coordinates: { lat: 28.55, lng: 77.24 },
    latestPm25: 90,
    latestPm10: null,
    unit: "µg/m³",
    lastObservedAt: nowIso,
    pm25ObservedAt: nowIso,
    pm10ObservedAt: null,
    pm25DeltaPercent: null,
    pm10DeltaPercent: null,
    isSimulated: false,
  };

  let measurementQueryCalls = 0;

  const mockDdb: AwsClientLike = {
    async send(cmd: unknown) {
      if (cmd instanceof GetCommand) {
        return { Item: stationToDynamoItem(station, nowIso, "IN") };
      }
      if (cmd instanceof QueryCommand) {
        measurementQueryCalls += 1;
        const pageItems = Array.from({ length: 500 }, (_, i) =>
          measurementToDynamoItem(
            {
              id: `agg-${measurementQueryCalls}-${i}`,
              stationId: "openaq-2860223",
              pollutant: "pm25",
              value: 60,
              unit: "µg/m³",
              observedAt: nowIso,
              isMissing: false,
              isSimulated: false,
              openaqSensorId: 9320367,
            },
            nowIso
          )
        );
        return {
          Items: pageItems,
          LastEvaluatedKey: { next: `k-${measurementQueryCalls}` },
        };
      }
      throw new Error("Unexpected command");
    },
  };

  const res = await handleGetAggregateSeriesRequest(
    makeEvent({
      path: "/measurements/aggregate",
      queryStringParameters: {
        stationIds: "openaq-2860223",
        pollutant: "pm25",
        rangeHours: "168",
      },
    }),
    { ddb: mockDdb, now: () => Date.parse(nowIso) }
  );

  assert.equal(res.statusCode, 200);
  // 168 * 8 = 1344 capped <= MAX_AGGREGATE_QUERY_RECORDS (1500), at 500 items/page -> stops after 3 pages
  assert.ok(168 * 8 <= MAX_AGGREGATE_QUERY_RECORDS);
  assert.equal(measurementQueryCalls, 3);
});

test("Phase 6.5 regression: queryAllPages slices exact maxItems across multi-page responses", async () => {
  let page = 0;
  const ddb: AwsClientLike = {
    async send() {
      page += 1;
      return {
        Items: [{ id: `a-${page}` }, { id: `b-${page}` }, { id: `c-${page}` }],
        LastEvaluatedKey: { page },
      };
    },
  };

  const res = await queryAllPages<{ id: string }>(
    ddb,
    {
      TableName: "ClearAirMeasurements",
      KeyConditionExpression: "stationPollutantKey = :pk",
      ExpressionAttributeValues: {
        ":pk": buildMeasurementPartitionKey("openaq-2860223", "pm25"),
      },
    },
    { maxItems: 5, maxPages: 10 }
  );

  assert.equal(page, 2);
  assert.equal(res.items.length, 5);
});
