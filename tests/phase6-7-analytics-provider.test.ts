import test from "node:test";
import assert from "node:assert/strict";
import type { APIGatewayProxyEvent } from "aws-lambda";
import { GetCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import {
  DEFAULT_ASSISTANT_PROVIDER,
  handleAssistantQueryRequest,
  resolveAssistantProvider,
  type AssistantFoundationResponse,
} from "../infrastructure/functions/handlers/assistant-query";
import {
  AWS_ANALYTICS_PROVIDER_LABEL,
  computeMovingAveragesSummary,
  computeSafePercentageChange,
  computeShortTermEstimate,
  computeTrendDirection,
  detectStatisticalAnomalies,
} from "../infrastructure/functions/lib/analytics-assistant";
import type { AwsClientLike } from "../infrastructure/functions/lib/aws-clients";
import {
  measurementToDynamoItem,
  stationToDynamoItem,
} from "../infrastructure/functions/lib/dynamo-keys";
import { createAnalyticsService } from "../src/services/analytics.service";
import { normalizeAssistantResponse } from "../src/services/ai.service";
import type { Measurement } from "../src/types/measurement";
import type { Station } from "../src/types/station";

const FIXED_NOW_MS = Date.parse("2026-12-19T12:00:00.000Z");
const TEST_PASSCODE = "phase67-analytics-passcode";

function makePostEvent(
  body: unknown,
  headers: Record<string, string> = {
    origin: "http://localhost:3000",
    "x-clearair-passcode": TEST_PASSCODE,
  }
): APIGatewayProxyEvent {
  return {
    body: JSON.stringify(body),
    headers,
    multiValueHeaders: {},
    httpMethod: "POST",
    isBase64Encoded: false,
    path: "/assistant/query",
    pathParameters: null,
    queryStringParameters: null,
    multiValueQueryStringParameters: null,
    stageVariables: null,
    requestContext: {
      accountId: "000000000000",
      apiId: "test-api",
      authorizer: null,
      protocol: "HTTP/1.1",
      httpMethod: "POST",
      identity: {} as APIGatewayProxyEvent["requestContext"]["identity"],
      path: "/assistant/query",
      stage: "dev",
      requestId: "req-phase67",
      requestTimeEpoch: FIXED_NOW_MS,
      resourceId: "assistant-query",
      resourcePath: "/assistant/query",
    },
    resource: "/assistant/query",
  };
}

function makeStation(overrides: Partial<Station> = {}): Station {
  return {
    id: "openaq-2860223",
    code: "DEL-GK1",
    name: "GK1 - Oberoi Terrace",
    city: "Delhi",
    region: "Delhi NCR",
    environmentType: "Urban Core",
    coordinates: { lat: 28.55, lng: 77.24 },
    latestPm25: 94.5,
    latestPm10: 238.03,
    unit: "µg/m³",
    lastObservedAt: "2026-12-19T11:30:00.000Z", // fresh (30m)
    pm25ObservedAt: "2026-12-19T11:30:00.000Z", // fresh
    pm10ObservedAt: "2025-01-15T12:00:00.000Z", // stale (>700d)
    lastIngestedAt: "2026-12-19T11:35:00.000Z",
    pm25DeltaPercent: null,
    pm10DeltaPercent: null,
    isSimulated: false,
    openaqLocationId: 2860223,
    ...overrides,
  };
}

function createMockDdb(
  stations: Station[],
  measurements: Measurement[] = []
): AwsClientLike {
  const stationItems = stations.map((s) =>
    stationToDynamoItem(s, "2026-12-19T11:40:00.000Z", "IN")
  );
  const measurementItems = measurements.map((m) =>
    measurementToDynamoItem(m, "2026-12-19T11:40:00.000Z")
  );

  return {
    async send(cmd: unknown) {
      if (cmd instanceof GetCommand) {
        const id = cmd.input.Key?.stationId as string;
        return { Item: stationItems.find((s) => s.stationId === id) };
      }
      if (cmd instanceof QueryCommand) {
        const indexName = cmd.input.IndexName;
        const vals = cmd.input.ExpressionAttributeValues ?? {};
        if (indexName === "CityObservedIndex") {
          return { Items: stationItems.filter((s) => s.city === vals[":city"]) };
        }
        if (indexName === "CatalogPartitionIndex") {
          return {
            Items: stationItems.filter((s) => s.countryCode === vals[":cc"]),
          };
        }
        const pk = vals[":pk"] as string;
        const startSk = vals[":startSk"] as string | undefined;
        const endSk = vals[":endSk"] as string | undefined;
        return {
          Items: measurementItems
            .filter((m) => {
              if (m.stationPollutantKey !== pk) return false;
              if (startSk && m.observedAtSensorKey < startSk) return false;
              if (endSk && m.observedAtSensorKey > endSk) return false;
              return true;
            })
            .sort((a, b) =>
              a.observedAtSensorKey.localeCompare(b.observedAtSensorKey)
            ),
        };
      }
      throw new Error("Unexpected DynamoDB operation");
    },
  };
}

test("Phase 6.7: Default ASSISTANT_PROVIDER is analytics and performs zero Bedrock calls", async () => {
  const orig = process.env.ASSISTANT_PROVIDER;
  delete process.env.ASSISTANT_PROVIDER;
  try {
    assert.equal(DEFAULT_ASSISTANT_PROVIDER, "analytics");
    assert.equal(resolveAssistantProvider(), "analytics");
  } finally {
    if (orig !== undefined) process.env.ASSISTANT_PROVIDER = orig;
  }

  let bedrockCallCount = 0;
  const neverCalledBedrock: AwsClientLike = {
    async send() {
      bedrockCallCount += 1;
      throw new Error("Bedrock must NEVER be called in analytics mode!");
    },
  };

  const ddb = createMockDdb([makeStation()]);
  const logs: string[] = [];

  const res = await handleAssistantQueryRequest(
    makePostEvent({
      prompt: "What is the current status at station 2860223?",
      selectedStationId: "openaq-2860223",
    }),
    {
      ddb,
      bedrockClient: neverCalledBedrock,
      expectedPasscode: TEST_PASSCODE,
      now: () => FIXED_NOW_MS,
      logger: (line) => logs.push(line),
    }
  );

  assert.equal(res.statusCode, 200);
  assert.equal(bedrockCallCount, 0);

  const body = JSON.parse(res.body) as AssistantFoundationResponse;
  assert.equal(body.providerLabel, AWS_ANALYTICS_PROVIDER_LABEL);
  assert.equal(body.providerLabel, "AWS Analytics Engine");
  assert.equal(body.isSimulated, false);
  assert.match(body.content, /AWS Analytics Engine/);
  assert.match(body.content, /no generative AI model invoked/i);
  assert.match(body.content, /94\.5 µg\/m³/);
  assert.match(body.content, /Stale/i);
  assert.ok(body.sources.some((s) => s.stationId === "openaq-2860223" && s.pollutant === "pm25"));
  assert.ok(!logs.join("\n").includes(TEST_PASSCODE));
  assert.equal(JSON.parse(logs[0]).provider, "analytics");
});

test("Phase 6.7: Analytics mode still enforces passcode auth before DynamoDB or engine execution", async () => {
  let ddbCalled = false;
  const res = await handleAssistantQueryRequest(
    makePostEvent({ prompt: "Check Delhi" }, { origin: "http://localhost:3000" }),
    {
      expectedPasscode: TEST_PASSCODE,
      ddb: {
        async send() {
          ddbCalled = true;
          return {};
        },
      },
      logger: () => {},
    }
  );
  assert.equal(res.statusCode, 401);
  assert.equal(ddbCalled, false);
  assert.equal(JSON.parse(res.body).code, "ASSISTANT_AUTH_REQUIRED");
});

test("Phase 6.7: Analytics mode handles all 7 intents, excludes stale data from rankings, and preserves null/Unavailable", async () => {
  const gk1 = makeStation(); // Delhi: PM2.5 94.5 fresh, PM10 238.03 stale
  const mandir = makeStation({
    id: "openaq-101",
    name: "Mandir Marg",
    city: "Delhi",
    latestPm25: 62.0,
    latestPm10: null,
    lastObservedAt: "2026-12-19T11:45:00.000Z",
    pm25ObservedAt: "2026-12-19T11:45:00.000Z",
    pm10ObservedAt: null,
  });

  // 8 hourly PM2.5 points with rising trend + clear outlier spike at hour 7
  const hourlyVals = [40, 44, 47, 50, 52, 55, 195, 62];
  const measurements: Measurement[] = hourlyVals.map((val, idx) => ({
    id: `m-${idx}`,
    stationId: "openaq-2860223",
    pollutant: "pm25",
    value: val,
    unit: "µg/m³",
    observedAt: new Date(
      FIXED_NOW_MS - (hourlyVals.length - idx) * 3600_000
    ).toISOString(),
    isMissing: false,
    isSimulated: false,
    openaqSensorId: 9320367,
  }));

  const ddb = createMockDdb([gk1, mandir], measurements);
  const neverBedrock: AwsClientLike = {
    async send() {
      throw new Error("Should not call Bedrock");
    },
  };

  const ask = (prompt: string, selectedCity?: string, selectedStationId?: string) =>
    handleAssistantQueryRequest(
      makePostEvent({ prompt, selectedCity, selectedStationId }),
      {
        ddb,
        bedrockClient: neverBedrock,
        expectedPasscode: TEST_PASSCODE,
        now: () => FIXED_NOW_MS,
        logger: () => {},
      }
    );

  // 1. City summary
  const cityRes = JSON.parse((await ask("Summarize Delhi air quality", "Delhi")).body);
  assert.equal(cityRes.providerLabel, "AWS Analytics Engine");
  assert.match(cityRes.content, /78\.3 µg\/m³/); // (94.5 + 62) / 2
  assert.match(cityRes.content, /Unavailable/);

  // 2. Hotspot analysis — stale PM10 (238.03) must NOT be ranked as current hotspot
  const hotspotRes = JSON.parse((await ask("Which station has the highest pollution?", "Delhi")).body);
  assert.match(hotspotRes.content, /GK1 - Oberoi Terrace/);
  assert.doesNotMatch(hotspotRes.content, /PM10 Ranking.*238\.03/);

  // 3. Pollution comparison
  const cmpRes = JSON.parse((await ask("Compare PM2.5 between openaq-2860223 and openaq-101")).body);
  assert.match(cmpRes.content, /94\.5 µg\/m³/);
  assert.match(cmpRes.content, /62 µg\/m³/);

  // 4. Historical trend + statistical forecast + anomaly detection
  const trendRes = JSON.parse(
    (
      await ask(
        "Show PM2.5 trend, moving average, anomaly detection and short-term forecast for openaq-2860223",
        "Delhi",
        "openaq-2860223"
      )
    ).body
  );
  assert.match(trendRes.content, /Trend Direction/);
  assert.match(trendRes.content, /Moving Averages/);
  assert.match(trendRes.content, /Anomalies/);
  assert.match(trendRes.content, /195 µg\/m³/);
  assert.match(trendRes.content, /Short-Term Statistical Estimate/);
  assert.match(trendRes.content, /Estimate Limitations/);

  // 5. Alert summary
  const alertRes = JSON.parse((await ask("Show current alerts and stale channels", "Delhi")).body);
  assert.match(alertRes.content, /CRITICAL|WARNING|ADVISORY/);

  // 6. General conceptual question (zero Bedrock calls)
  const genRes = JSON.parse((await ask("What is PM2.5 and PM10?")).body);
  assert.match(genRes.content, /PM2\.5/);
  assert.match(genRes.content, /AWS Analytics Engine/);
});

test("Phase 6.7: Statistical helpers guard invalid denominators, small samples, and stale forecasts", () => {
  // Moving averages
  const ma = computeMovingAveragesSummary([10, 20, 30, 40, 50, 60]);
  assert.equal(ma.ma3, 50);
  assert.equal(ma.ma6, 35);
  assert.equal(ma.ma24, null);

  // Percentage change refuses 0 or near-zero baseline
  assert.equal(computeSafePercentageChange(0, 45).percent, null);
  assert.equal(computeSafePercentageChange(0.4, 20).percent, null);
  assert.equal(computeSafePercentageChange(null, 20).percent, null);
  assert.equal(computeSafePercentageChange(50, 75).percent, 50);

  // Trend direction requires >= 3 points
  assert.equal(
    computeTrendDirection([
      { offsetHour: 0, value: 30 },
      { offsetHour: 1, value: 50 },
    ]).direction,
    "insufficient_data"
  );
  assert.equal(
    computeTrendDirection([
      { offsetHour: 0, value: 30 },
      { offsetHour: 1, value: 40 },
      { offsetHour: 2, value: 50 },
    ]).direction,
    "rising"
  );

  // Anomaly detection refuses n < 6 and flags outlier when n >= 6
  const smallAnom = detectStatisticalAnomalies([
    { observedAtUtc: "2026-12-19T01:00:00.000Z", observedAtIst: "06:30 IST", value: 20 },
    { observedAtUtc: "2026-12-19T02:00:00.000Z", observedAtIst: "07:30 IST", value: 200 },
  ]);
  assert.equal(smallAnom.anomalies.length, 0);
  assert.match(smallAnom.note ?? "", /Insufficient/);

  const realAnom = detectStatisticalAnomalies([
    { observedAtUtc: "2026-12-19T01:00:00.000Z", observedAtIst: "06:30 IST", value: 42 },
    { observedAtUtc: "2026-12-19T02:00:00.000Z", observedAtIst: "07:30 IST", value: 44 },
    { observedAtUtc: "2026-12-19T03:00:00.000Z", observedAtIst: "08:30 IST", value: 41 },
    { observedAtUtc: "2026-12-19T04:00:00.000Z", observedAtIst: "09:30 IST", value: 43 },
    { observedAtUtc: "2026-12-19T05:00:00.000Z", observedAtIst: "10:30 IST", value: 45 },
    { observedAtUtc: "2026-12-19T06:00:00.000Z", observedAtIst: "11:30 IST", value: 185 },
  ]);
  assert.equal(realAnom.anomalies.length, 1);
  assert.equal(realAnom.anomalies[0].value, 185);

  // Forecast rejects stale channel and small sample, succeeds with limitations on fresh >= 6 points
  const samplePts = [40, 42, 44, 46, 48, 50].map((v, i) => ({
    offsetHour: i,
    observedAtUtc: `2026-12-19T0${i + 1}:00:00.000Z`,
    observedAtIst: `0${i + 6}:30 IST`,
    value: v,
  }));
  assert.equal(computeShortTermEstimate(samplePts, "stale").available, false);
  assert.equal(
    computeShortTermEstimate(samplePts.slice(0, 4), "fresh").available,
    false
  );
  const validEst = computeShortTermEstimate(samplePts, "fresh");
  assert.equal(validEst.available, true);
  assert.equal(validEst.horizonEstimates.length, 3);
  assert.match(validEst.limitations, /Never a predictive atmospheric dispersion model/i);
});

test("Phase 6.7: Activity Planner compares stations, excludes stale channels, and never guarantees safety", async () => {
  const analyticsSvc = createAnalyticsService("demo");
  // blr-peenya has stale PM10 / missing in demo dataset -> test PM10 on blr-peenya
  const staleRec = await analyticsSvc.getActivityRecommendation({
    activity: "cricket_practice",
    stationId: "blr-peenya",
    pollutant: "pm10",
    dateKey: "2026-12-18",
  });
  assert.ok(staleRec !== null);
  assert.equal(staleRec.cleanestHours.length, 0);
  assert.ok((staleRec.excludedStaleStationsCount ?? 0) >= 1);
  assert.ok(
    staleRec.stationAlternatives?.some(
      (a) => a.stationId === "blr-peenya" && a.excludedFromRecommendation
    )
  );
  assert.match(staleRec.uncertaintyNotice ?? "", /never guarantee/i);

  const freshRec = await analyticsSvc.getActivityRecommendation({
    activity: "walking",
    stationId: "blr-cubbon",
    pollutant: "pm25",
    dateKey: "2026-12-18",
  });
  assert.ok(freshRec !== null);
  assert.ok(freshRec.cleanestHours.length > 0);
  assert.ok(freshRec.comparisonReasoning);
  assert.match(freshRec.uncertaintyNotice ?? "", /never guarantee/i);
});

test("Phase 6.7: Frontend response normalizer defaults providerLabel to AWS Analytics Engine", () => {
  const normalized = normalizeAssistantResponse({
    content: "Deterministic result.",
    sources: [],
    isSimulated: false,
    providerLabel: "",
  });
  assert.equal(normalized.providerLabel, "AWS Analytics Engine");
});

test("Phase 7.1 regression: anomaly detection applies threshold to absolute modified Z-score across missing hourly gaps", () => {
  // Series with MAD > 0 (MAD = 2): 100 has modified Z-score = 0.6745 * |100 - 42| / 2 = 19.56 (>= 3.0)
  // while 45 has modified Z-score = 0.6745 * |45 - 42| / 2 = 1.01 (< 3.0)
  const pts = [
    { observedAtUtc: "2026-12-19T01:00:00.000Z", observedAtIst: "06:30 IST", value: 38 },
    { observedAtUtc: "2026-12-19T02:00:00.000Z", observedAtIst: "07:30 IST", value: 40 },
    { observedAtUtc: "2026-12-19T04:00:00.000Z", observedAtIst: "09:30 IST", value: 42 }, // 03:00 missing
    { observedAtUtc: "2026-12-19T05:00:00.000Z", observedAtIst: "10:30 IST", value: 44 },
    { observedAtUtc: "2026-12-19T06:00:00.000Z", observedAtIst: "11:30 IST", value: 45 },
    { observedAtUtc: "2026-12-19T08:00:00.000Z", observedAtIst: "13:30 IST", value: 100 }, // 07:00 missing
  ];

  const anom = detectStatisticalAnomalies(pts);
  assert.match(anom.method, /Modified Z-Score/);
  assert.equal(anom.anomalies.length, 1);
  assert.equal(anom.anomalies[0].value, 100);
  assert.ok(anom.anomalies[0].score >= 3.0);

  // Verify trend/forecast honor actual observation timestamps even with missing gaps
  const indexed = [
    { offsetHour: 0, observedAtUtc: "2026-12-19T01:00:00.000Z", observedAtIst: "06:30 IST", value: 40 },
    { offsetHour: 1, observedAtUtc: "2026-12-19T02:00:00.000Z", observedAtIst: "07:30 IST", value: 42 },
    { offsetHour: 3, observedAtUtc: "2026-12-19T04:00:00.000Z", observedAtIst: "09:30 IST", value: 46 },
    { offsetHour: 4, observedAtUtc: "2026-12-19T05:00:00.000Z", observedAtIst: "10:30 IST", value: 48 },
    { offsetHour: 5, observedAtUtc: "2026-12-19T06:00:00.000Z", observedAtIst: "11:30 IST", value: 50 },
    { offsetHour: 7, observedAtUtc: "2026-12-19T08:00:00.000Z", observedAtIst: "13:30 IST", value: 54 },
  ];
  const trend = computeTrendDirection(indexed);
  assert.equal(trend.direction, "rising");
  assert.equal(trend.slopePerHour, 2);

  const est = computeShortTermEstimate(indexed, "fresh");
  assert.equal(est.available, true);
  assert.equal(est.horizonEstimates[0].targetUtc, "2026-12-19T09:00:00.000Z");
});
