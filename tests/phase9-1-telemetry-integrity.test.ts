import test from "node:test";
import assert from "node:assert/strict";
import { GetCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import type { APIGatewayProxyEvent } from "aws-lambda";
import { analyzeTrendChartState } from "../src/lib/trend-chart-state";
import { buildEnvironmentalInsightsFromStations } from "../src/services/analytics.service";
import { enrichStationWithFreshness } from "../src/services/station.service";
import {
  handleGetAggregateSeriesRequest,
  MAX_AGGREGATE_STATIONS,
  selectAggregateTargetStations,
} from "../infrastructure/functions/handlers/get-aggregate-series";
import {
  measurementToDynamoItem,
  stationToDynamoItem,
} from "../infrastructure/functions/lib/dynamo-keys";
import type { AwsClientLike } from "../infrastructure/functions/lib/aws-clients";
import type { AggregateSeriesPoint, Measurement } from "../src/types/measurement";
import type { Station } from "../src/types/station";

const FIXED_NOW_MS = Date.parse("2026-12-20T08:30:00.000Z");

function makeStation(overrides: Partial<Station> = {}): Station {
  return {
    id: "openaq-1",
    code: "OAQ-1",
    name: "Test Station",
    city: "Chennai",
    region: "India",
    environmentType: "Urban Core",
    coordinates: { lat: 13.08, lng: 80.27 },
    latestPm25: null,
    latestPm10: null,
    pm25ObservedAt: null,
    pm10ObservedAt: null,
    lastObservedAt: "2026-12-19T13:30:00.000Z", // > 240m old catalog timestamp
    lastIngestedAt: "2026-12-19T16:44:07.125Z",
    unit: "µg/m³",
    pm25DeltaPercent: null,
    pm10DeltaPercent: null,
    isSimulated: false,
    openaqLocationId: 1,
    ...overrides,
  };
}

function makeAggEvent(query: Record<string, string>): APIGatewayProxyEvent {
  return {
    body: null,
    headers: { origin: "https://clearair.amplify.app" },
    multiValueHeaders: {},
    httpMethod: "GET",
    isBase64Encoded: false,
    path: "/measurements/aggregate",
    pathParameters: null,
    queryStringParameters: query,
    multiValueQueryStringParameters: null,
    stageVariables: null,
    requestContext: {} as APIGatewayProxyEvent["requestContext"],
    resource: "/measurements/aggregate",
  };
}

function makeDdb(stations: Station[], measurements: Measurement[] = []): AwsClientLike {
  const stItems = stations.map((s) =>
    stationToDynamoItem(s, "2026-12-19T16:44:07.125Z", "IN")
  );
  const measItems = measurements.map((m) =>
    measurementToDynamoItem(m, "2026-12-19T16:44:07.125Z")
  );
  return {
    async send(cmd: unknown) {
      if (cmd instanceof GetCommand) {
        const id = cmd.input.Key?.stationId as string;
        return { Item: stItems.find((s) => s.stationId === id) };
      }
      if (cmd instanceof QueryCommand) {
        if (cmd.input.IndexName === "CatalogPartitionIndex") {
          return { Items: stItems };
        }
        if (cmd.input.IndexName === "CityObservedIndex") {
          const city = cmd.input.ExpressionAttributeValues?.[":city"] as string;
          return { Items: stItems.filter((s) => s.city === city) };
        }
        const pk = cmd.input.ExpressionAttributeValues?.[":pk"] as string;
        const startSk = cmd.input.ExpressionAttributeValues?.[":startSk"] as string | undefined;
        const endSk = cmd.input.ExpressionAttributeValues?.[":endSk"] as string | undefined;
        return {
          Items: measItems.filter((m) => {
            if (m.stationPollutantKey !== pk) return false;
            if (startSk && m.observedAtSensorKey < startSk) return false;
            if (endSk && m.observedAtSensorKey > endSk) return false;
            return true;
          }),
        };
      }
      throw new Error("Unexpected DynamoDB command");
    },
  };
}

test("9.1 Fix 3: Chennai-style catalog-only stations report unavailable telemetry, never stale", () => {
  const chennaiCatalogOnly = makeStation({
    id: "openaq-12046",
    name: "Perungudi, Chennai - TNPCB",
    city: "Chennai",
    latestPm25: null,
    latestPm10: null,
    pm25ObservedAt: null,
    pm10ObservedAt: null,
    lastObservedAt: "2026-12-19T13:30:00.000Z",
    latestMeasurements: undefined,
  });

  const enriched = enrichStationWithFreshness(chennaiCatalogOnly, FIXED_NOW_MS);
  assert.equal(enriched.freshness.status, "unavailable");
  assert.equal(enriched.pm25Freshness.status, "unavailable");
  assert.equal(enriched.pm10Freshness.status, "unavailable");
  // Upstream catalog timestamp is preserved separately
  assert.equal(enriched.lastObservedAt, "2026-12-19T13:30:00.000Z");
});

test("9.1 Fix 3: Zero is preserved as a valid numerical measurement", () => {
  const zeroStation = makeStation({
    id: "openaq-zero",
    latestPm25: 0,
    latestPm10: null,
    pm25ObservedAt: "2026-12-20T08:00:00.000Z",
    pm10ObservedAt: null,
    lastObservedAt: "2026-12-20T08:00:00.000Z",
  });

  const enriched = enrichStationWithFreshness(zeroStation, FIXED_NOW_MS);
  assert.equal(enriched.freshness.status, "fresh");
  assert.equal(enriched.pm25Freshness.status, "fresh");
  assert.equal(enriched.pm10Freshness.status, "unavailable");
  assert.equal(enriched.latestPm25, 0);
});

test("9.1 Fix 1 & 5: TrendChart analyzer handles empty, all-null pollutant, zero values, and historical anchors", () => {
  // Empty series
  const empty = analyzeTrendChartState({
    series: [],
    showPm25: true,
    showPm10: true,
    referenceNowMs: FIXED_NOW_MS,
  });
  assert.equal(empty.hasAnySlots, false);
  assert.equal(empty.hasValidVisibleData, false);
  assert.equal(empty.isHistoricalAnchor, false);

  // All-null PM10 series with valid PM2.5 zero reading and stale >2h anchor
  const points: AggregateSeriesPoint[] = [
    {
      timestamp: "2026-12-19T12:00:00.000Z",
      label: "17:30",
      pm25: 0,
      pm10: null,
      reportingStations: 1,
      missingCount: 0,
    },
    {
      timestamp: "2026-12-19T14:00:00.000Z",
      label: "19:30",
      pm25: null,
      pm10: null,
      reportingStations: 0,
      missingCount: 1,
    },
  ];
  const pm10Only = analyzeTrendChartState({
    series: points,
    showPm25: false,
    showPm10: true,
    referenceNowMs: FIXED_NOW_MS,
  });
  assert.equal(pm10Only.hasAnySlots, true);
  assert.equal(pm10Only.hasPm25Data, true);
  assert.equal(pm10Only.hasPm10Data, false);
  assert.equal(pm10Only.hasValidVisibleData, false);
  assert.equal(pm10Only.isHistoricalAnchor, true);
  assert.equal(pm10Only.windowStartIso, "2026-12-19T12:00:00.000Z");
  assert.equal(pm10Only.windowEndIso, "2026-12-19T14:00:00.000Z");

  const pm25View = analyzeTrendChartState({
    series: points,
    showPm25: true,
    showPm10: false,
    referenceNowMs: FIXED_NOW_MS,
  });
  assert.equal(pm25View.hasValidVisibleData, true);
});

test("9.1 Fix 2: Environmental Insights accurately separates active, stale, and catalog-only stations", () => {
  const catalogOnly = Array.from({ length: 12 }, (_, i) =>
    enrichStationWithFreshness(
      makeStation({
        id: `openaq-cat-${i}`,
        name: `Chennai Site ${i}`,
        city: "Chennai",
        latestPm25: null,
        latestPm10: null,
      }),
      FIXED_NOW_MS
    )
  );
  const chennaiInsights = buildEnvironmentalInsightsFromStations(catalogOnly);
  assert.ok(!chennaiInsights.some((i) => i.title.includes("Active-Telemetry")));
  assert.ok(!chennaiInsights.some((i) => i.title.includes("Active-Sample")));
  assert.ok(
    chennaiInsights.some((i) =>
      i.title.includes("12 Catalog-Only Stations Without Telemetry")
    )
  );

  const mixed = [
    enrichStationWithFreshness(
      makeStation({
        id: "openaq-active",
        name: "Active PM25 Only",
        latestPm25: 42,
        latestPm10: null,
        pm25ObservedAt: "2026-12-20T08:00:00.000Z",
        lastObservedAt: "2026-12-20T08:00:00.000Z",
      }),
      FIXED_NOW_MS
    ),
    enrichStationWithFreshness(
      makeStation({
        id: "openaq-stale",
        name: "Stale Station",
        latestPm25: 88,
        latestPm10: null,
        pm25ObservedAt: "2026-12-19T14:30:00.000Z",
        lastObservedAt: "2026-12-19T14:30:00.000Z",
      }),
      FIXED_NOW_MS
    ),
    catalogOnly[0],
  ];
  const mixedInsights = buildEnvironmentalInsightsFromStations(mixed);
  assert.ok(
    mixedInsights.some((i) =>
      i.title.includes("1 Active-Telemetry Station Missing PM2.5 or PM10")
    )
  );
  assert.ok(
    mixedInsights.some((i) => i.title.includes("1 Station With Stale Telemetry"))
  );
  assert.ok(
    mixedInsights.some((i) =>
      i.title.includes("1 Catalog-Only Station Without Telemetry")
    )
  );
});

test("9.1 Fix 4: Aggregate selection balances PM2.5 + PM10 within max 4 stations, deduplicates, preserves explicit selection, and keeps stale history accessible", async () => {
  const candidates: Station[] = [
    makeStation({ id: "openaq-a", latestPm25: 120, latestPm10: null, city: "Delhi" }),
    makeStation({ id: "openaq-a", latestPm25: 120, latestPm10: null, city: "Delhi" }), // duplicate
    makeStation({ id: "openaq-b", latestPm25: 110, latestPm10: null, city: "Bhopal" }),
    makeStation({ id: "openaq-c", latestPm25: 100, latestPm10: null, city: "Nagpur" }),
    makeStation({ id: "openaq-d", latestPm25: 90, latestPm10: null, city: "Mumbai" }),
    makeStation({ id: "openaq-dual-1", latestPm25: 80, latestPm10: 150, city: "Noida" }),
    makeStation({ id: "openaq-dual-2", latestPm25: 70, latestPm10: 140, city: "Delhi" }),
    makeStation({ id: "openaq-dual-3", latestPm25: 60, latestPm10: 130, city: "Pune" }),
  ];

  const picked = selectAggregateTargetStations(candidates, MAX_AGGREGATE_STATIONS);
  assert.equal(picked.length, 4);
  assert.equal(new Set(picked.map((s) => s.id)).size, 4);
  assert.deepEqual(
    picked.map((s) => s.id).filter((id) => id.startsWith("openaq-dual")),
    ["openaq-dual-1", "openaq-dual-2"]
  );

  // Explicit station selection & stale history accessibility + actual PM10 header count
  const measurements: Measurement[] = [
    {
      id: "m1",
      stationId: "openaq-dual-1",
      pollutant: "pm25",
      value: 80,
      unit: "µg/m³",
      observedAt: "2026-12-19T13:00:00.000Z",
      isMissing: false,
      isSimulated: false,
      openaqSensorId: 101,
    },
    // Intentionally NO historical PM10 measurement even though latestPm10 is 150
  ];
  const resp = await handleGetAggregateSeriesRequest(
    makeAggEvent({ stationIds: "openaq-dual-1", rangeHours: "24" }),
    { ddb: makeDdb(candidates, measurements), now: () => FIXED_NOW_MS }
  );
  assert.equal(resp.statusCode, 200);
  assert.equal(resp.headers?.["X-Sampled-Stations"], "1");
  assert.equal(resp.headers?.["X-Pm25-Stations"], "1");
  // Must reflect ACTUAL historical PM10 availability (0), not station latestPm10 presence
  assert.equal(resp.headers?.["X-Pm10-Stations"], "0");
  const body = JSON.parse(resp.body) as AggregateSeriesPoint[];
  assert.equal(body.length, 24);
  assert.ok(body.some((p) => p.pm25 === 80));
});
