import test from "node:test";
import assert from "node:assert/strict";
import { QueryCommand, GetCommand } from "@aws-sdk/lib-dynamodb";
import type { APIGatewayProxyEvent } from "aws-lambda";
import {
  isStationIdCompatibleWithMode,
  sanitizeStationIdForMode,
} from "../src/lib/api-client";
import { parseSafeMarkdown } from "../src/lib/markdown";
import { openaqAdapter, resolveOpenAQCity } from "../src/lib/openaq-adapter";
import { DEFAULT_FRESHNESS_THRESHOLDS } from "../src/lib/freshness";
import { POLLUTANTS } from "../src/lib/air-quality";
import { buildAssistantRequestPayload } from "../src/services/ai.service";
import { enrichStationWithFreshness } from "../src/services/station.service";
import { reconcileStoreStateForMode } from "../src/store/use-clearair-store";
import {
  classifyAssistantQuery,
  isCompatibleApiStationId,
  MAX_HOTSPOT_STATIONS,
  retrieveGroundedTelemetryContext,
} from "../infrastructure/functions/lib/assistant-context";
import {
  detectStatisticalAnomalies,
  generateAnalyticsAssistantResponse,
} from "../infrastructure/functions/lib/analytics-assistant";
import { handleAssistantQueryRequest } from "../infrastructure/functions/handlers/assistant-query";
import { selectPriorityIngestionTargets } from "../infrastructure/functions/handlers/ingest-openaq";
import {
  buildMeasurementPartitionKey,
  measurementToDynamoItem,
  stationToDynamoItem,
} from "../infrastructure/functions/lib/dynamo-keys";
import type { AwsClientLike } from "../infrastructure/functions/lib/aws-clients";
import type { Measurement } from "../src/types/measurement";
import type { Station } from "../src/types/station";

const FIXED_NOW_MS = Date.parse("2026-12-19T12:00:00.000Z");
const TEST_PASSCODE = "phase741-test-passcode";

function makeStation(overrides: Partial<Station> = {}): Station {
  return {
    id: "openaq-2860223",
    code: "OAQ-2860223",
    name: "GK1 - Oberoi Terrace",
    city: "New Delhi",
    region: "India",
    environmentType: "Urban Core",
    coordinates: { lat: 28.55, lng: 77.24 },
    latestPm25: 94.5,
    latestPm10: null,
    pm25ObservedAt: "2026-12-19T11:30:00.000Z",
    pm10ObservedAt: null,
    lastObservedAt: "2026-12-19T11:30:00.000Z",
    lastIngestedAt: "2026-12-19T11:35:00.000Z",
    unit: "µg/m³",
    pm25DeltaPercent: null,
    pm10DeltaPercent: null,
    isSimulated: false,
    openaqLocationId: 2860223,
    ...overrides,
  };
}

function makeDdb(
  stations: Station[],
  measurements: Measurement[] = [],
  onCommand?: (cmd: unknown) => void
): AwsClientLike {
  const stationItems = stations.map((s) =>
    stationToDynamoItem(s, "2026-12-19T11:40:00.000Z", "IN")
  );
  const measItems = measurements.map((m) =>
    measurementToDynamoItem(m, "2026-12-19T11:40:00.000Z")
  );

  return {
    async send(cmd: unknown) {
      onCommand?.(cmd);
      if (cmd instanceof GetCommand) {
        const id = cmd.input.Key?.stationId as string;
        return { Item: stationItems.find((s) => s.stationId === id) };
      }
      if (cmd instanceof QueryCommand) {
        const idx = cmd.input.IndexName;
        const vals = cmd.input.ExpressionAttributeValues ?? {};
        if (idx === "CatalogPartitionIndex") {
          const limit = cmd.input.Limit ?? stationItems.length;
          return { Items: stationItems.slice(0, limit) };
        }
        if (idx === "CityObservedIndex") {
          return { Items: stationItems.filter((s) => s.city === vals[":city"]) };
        }
        const pk = vals[":pk"] as string;
        const startSk = vals[":startSk"] as string | undefined;
        const endSk = vals[":endSk"] as string | undefined;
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

function makePostEvent(body: unknown): APIGatewayProxyEvent {
  return {
    body: JSON.stringify(body),
    headers: {
      origin: "http://localhost:3000",
      "x-clearair-passcode": TEST_PASSCODE,
    },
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
      requestId: "req-phase741",
      requestTimeEpoch: FIXED_NOW_MS,
      resourceId: "assistant-query",
      resourcePath: "/assistant/query",
    },
    resource: "/assistant/query",
  };
}

test("7.4.1 A1: Demo station IDs are isolated from API mode across helpers, store reconciliation, and payloads", () => {
  assert.equal(isStationIdCompatibleWithMode("hyd-jubilee", "api"), false);
  assert.equal(isStationIdCompatibleWithMode("hyd-jubilee", "demo"), true);
  assert.equal(isStationIdCompatibleWithMode("openaq-2860223", "api"), true);
  assert.equal(isStationIdCompatibleWithMode("openaq-2860223", "demo"), false);
  assert.equal(sanitizeStationIdForMode("hyd-jubilee", "api"), "");
  assert.equal(isCompatibleApiStationId("hyd-jubilee"), false);
  assert.equal(isCompatibleApiStationId("openaq-2860223"), true);

  // Store rehydration strips persisted demo station IDs & mismatched messages when active mode is api
  const patch = reconcileStoreStateForMode(
    {
      dataMode: "demo",
      selectedCity: "Hyderabad",
      selectedStationId: "hyd-jubilee",
      assistantMessages: [
        {
          id: "a1",
          role: "assistant",
          content: "Simulated",
          createdAt: "2026-12-19T10:00:00.000Z",
          isSimulated: true,
        },
      ],
      settings: {
        defaultCity: "Hyderabad",
        defaultStationId: "hyd-jubilee",
        preferredPollutants: ["pm25", "pm10"],
        timeFormat: "24h",
        theme: "deep-navy",
        showDemoWatermarks: true,
        freshnessThresholds: DEFAULT_FRESHNESS_THRESHOLDS,
        alertPreferences: {
          pm25Threshold: 35,
          pm10Threshold: 80,
          maxDelayMinutes: 240,
          inAppAlerts: true,
          delayWarningsEnabled: true,
          digestSummary: false,
        },
      },
    },
    "api"
  );
  assert.ok(patch);
  assert.equal(patch.dataMode, "api");
  assert.equal(patch.selectedCity, "All Cities");
  assert.equal(patch.selectedStationId, "");
  assert.equal(patch.settings?.defaultStationId, "");
  assert.deepEqual(patch.assistantMessages, []);

  // Payload builder strips demo IDs in api mode
  const payload = buildAssistantRequestPayload(
    "What is the latest PM2.5?",
    { selectedCity: "All Cities", selectedStationId: "hyd-jubilee" },
    "api"
  );
  assert.equal("selectedStationId" in payload, false);
});

test("7.4.1 A2: Explicit prompt station IDs take precedence and national hotspots/general questions ignore unrelated selectedStationId", async () => {
  // Explicit comparison must NOT append unrelated selectedStationId
  const cmp = classifyAssistantQuery({
    prompt: "Compare PM2.5 between openaq-2860223 and openaq-8118",
    selectedStationId: "openaq-9999",
  });
  assert.equal(cmp.intent, "pollution_comparison");
  assert.deepEqual(cmp.requestedStationIds, ["openaq-2860223", "openaq-8118"]);

  // National hotspot prompt must classify as hotspot_analysis, ignore selectedStationId, and focus on pm25
  const hotspot = classifyAssistantQuery({
    prompt:
      "Which monitoring stations currently have the highest recorded PM2.5 concentrations?",
    selectedStationId: "hyd-jubilee",
  });
  assert.equal(hotspot.intent, "hotspot_analysis");
  assert.equal(hotspot.pollutantFocus, "pm25");
  assert.deepEqual(hotspot.requestedStationIds, []);

  // Contextual follow-up preserves valid selectedStationId
  const contextual = classifyAssistantQuery({
    prompt: "What are the latest readings at this station?",
    selectedStationId: "openaq-2860223",
  });
  assert.equal(contextual.intent, "station_lookup");
  assert.deepEqual(contextual.requestedStationIds, ["openaq-2860223"]);

  // General air-quality question skips station lookup completely
  let ddbCalls = 0;
  const generalDdb = makeDdb([makeStation()], [], () => {
    ddbCalls += 1;
  });
  const general = await retrieveGroundedTelemetryContext(
    {
      prompt: "Explain PM2.5 vs PM10 health effects",
      selectedStationId: "openaq-2860223",
    },
    { ddb: generalDdb, now: () => FIXED_NOW_MS }
  );
  assert.equal(general.classification.intent, "general_air_quality_question");
  assert.equal(ddbCalls, 0);

  // Hotspot execution discloses bounded scope and omits unrelated PM10 sources
  const stHigh = makeStation({ id: "openaq-1", name: "High PM25", latestPm25: 120, latestPm10: null });
  const stLow = makeStation({ id: "openaq-2", name: "Low PM25", latestPm25: 25, latestPm10: 250, pm10ObservedAt: "2025-01-01T00:00:00.000Z" });
  const hotspotRes = await handleAssistantQueryRequest(
    makePostEvent({
      prompt:
        "Which monitoring stations currently have the highest recorded PM2.5 concentrations?",
      selectedStationId: "hyd-jubilee",
    }),
    {
      assistantProvider: "analytics",
      expectedPasscode: TEST_PASSCODE,
      ddb: makeDdb([stHigh, stLow]),
      now: () => FIXED_NOW_MS,
      logger: () => {},
    }
  );
  assert.equal(hotspotRes.statusCode, 200);
  const body = JSON.parse(hotspotRes.body) as {
    content: string;
    sources: Array<{ pollutant?: string; stationId: string }>;
  };
  assert.match(body.content, /Coverage Scope/i);
  assert.match(body.content, /not an exhaustive nationwide/i);
  assert.ok(body.sources.every((s) => s.pollutant === "pm25"));
  assert.ok(MAX_HOTSPOT_STATIONS >= 30);
});

test("7.4.1 B: Safe Markdown parser handles headings, lists, escaped bullets, bold, italic, code, and rejects unsafe links", () => {
  const sample = [
    "### Station Summary",
    "",
    "Reading is **94.5 µg/m³** (*Live*) at `2026-12-19T11:30:00Z`.",
    "",
    "- Primary bullet",
    "  - Nested bullet",
    "\\- Escaped bullet marker",
    "Visit [Unsafe](javascript:alert(1)) and [Safe](https://openaq.org).",
    "<script>alert(1)</script>",
  ].join("\n");

  const blocks = parseSafeMarkdown(sample);
  assert.equal(blocks[0].type, "heading");
  assert.equal(blocks[1].type, "paragraph");
  assert.equal(blocks[2].type, "list");
  if (blocks[2].type === "list") {
    assert.equal(blocks[2].items.length, 3);
    assert.equal(blocks[2].items[1].indent, 1);
  }
  const lastPara = blocks[3];
  assert.equal(lastPara.type, "paragraph");
  if (lastPara.type === "paragraph") {
    const links = lastPara.tokens.filter((t) => t.type === "link");
    assert.equal(links.length, 1);
    assert.equal(links[0].type === "link" && links[0].href, "https://openaq.org");
    // Raw HTML stays as plain text token, never interpreted
    assert.ok(
      lastPara.tokens.some(
        (t) => t.type === "text" && t.text.includes("<script>alert(1)</script>")
      )
    );
  }
});

test("7.4.1 C & I: Missing PM10 channels never borrow PM2.5/station timestamps and historical sources are labeled", async () => {
  const baseStation = makeStation({
    latestPm25: 94.5,
    latestPm10: null,
    pm25ObservedAt: "2026-12-19T11:30:00.000Z",
    pm10ObservedAt: undefined,
    lastObservedAt: "2026-12-19T11:30:00.000Z",
  });

  const enriched = enrichStationWithFreshness(baseStation, FIXED_NOW_MS);
  assert.equal(enriched.pm10ObservedAt, null);
  assert.equal(enriched.pm10Freshness.status, "unavailable");

  const grounding = await retrieveGroundedTelemetryContext(
    { prompt: "What are the latest readings at openaq-2860223?" },
    { ddb: makeDdb([baseStation]), now: () => FIXED_NOW_MS }
  );
  const pm10Src = grounding.sources.find((s) => s.pollutant === "pm10");
  assert.ok(pm10Src);
  assert.equal(pm10Src.value, null);
  assert.equal(pm10Src.observedAt, "Unavailable");
  assert.equal(pm10Src.freshness, "unavailable");

  const reply = generateAnalyticsAssistantResponse({
    prompt: "What are the latest readings at openaq-2860223?",
    grounding,
  });
  assert.match(reply.content, /\*\*PM10\*\*:\s*\*\*Unavailable\*\*.*Observed:\s*`Unavailable`/);

  // Historical sources clearly tag hourly average
  const meas: Measurement = {
    id: "m1",
    stationId: "openaq-2860223",
    pollutant: "pm25",
    value: 80,
    unit: "µg/m³",
    observedAt: "2026-12-19T11:00:00.000Z",
    isMissing: false,
    isSimulated: false,
    openaqSensorId: 9320367,
  };
  const trendGrounding = await retrieveGroundedTelemetryContext(
    { prompt: "Show 24h PM2.5 trend for openaq-2860223" },
    { ddb: makeDdb([baseStation], [meas]), now: () => FIXED_NOW_MS }
  );
  assert.ok(
    trendGrounding.sources.some((s) =>
      s.valueLabel.includes("(latest hourly avg)")
    )
  );
  assert.equal(
    buildMeasurementPartitionKey("openaq-2860223", "pm25"),
    "openaq-2860223#pm25"
  );
});

test("7.4.1 D: City normalization fixes India fallbacks and resolves reliable Indian cities", () => {
  assert.equal(
    resolveOpenAQCity({
      name: "New Delhi",
      locality: null,
      country: { id: 9, name: "India", code: "IN" },
    }),
    "New Delhi"
  );
  assert.equal(
    resolveOpenAQCity({
      name: "Mumbai",
      locality: null,
      country: { id: 9, name: "India", code: "IN" },
    }),
    "Mumbai"
  );
  assert.equal(
    resolveOpenAQCity({
      name: "Dakua, Darjeeling, West Bengal, India",
      locality: null,
      country: { id: 9, name: "India", code: "IN" },
    }),
    "Darjeeling"
  );
  assert.equal(
    resolveOpenAQCity({
      name: "Station Alpha",
      locality: "India",
      country: { id: 9, name: "India", code: "IN" },
    }),
    "Unknown"
  );
  assert.equal(
    openaqAdapter.normalizeLocation({
      id: 99,
      name: "Station Alpha",
      locality: null,
      isMobile: false,
      isMonitor: true,
      country: { id: 9, name: "India", code: "IN" },
      coordinates: { latitude: 28.6, longitude: 77.2 },
      sensors: [],
    }).city,
    "Unknown"
  );
});

test("7.4.1 F: Ingestion target selector balances PM10 coverage within exact 30-station budget", () => {
  const stations: Station[] = [];
  for (let i = 0; i < 35; i++) {
    stations.push(
      makeStation({
        id: `openaq-${100 + i}`,
        lastObservedAt: new Date(FIXED_NOW_MS - i * 60_000).toISOString(),
        sensors: [
          {
            id: `s-pm25-${i}`,
            openaqSensorId: 1000 + i,
            openaqLocationId: 100 + i,
            parameterName: "pm25",
            mappedPollutant: "pm25",
            unit: "µg/m³",
            lastObservedAt: new Date(FIXED_NOW_MS - i * 60_000).toISOString(),
          },
        ],
      })
    );
  }
  for (let i = 0; i < 10; i++) {
    const idx = 35 + i;
    stations.push(
      makeStation({
        id: `openaq-${100 + idx}`,
        lastObservedAt: new Date(FIXED_NOW_MS - idx * 60_000).toISOString(),
        sensors: [
          {
            id: `s-pm25-${idx}`,
            openaqSensorId: 1000 + idx,
            openaqLocationId: 100 + idx,
            parameterName: "pm25",
            mappedPollutant: "pm25",
            unit: "µg/m³",
            lastObservedAt: new Date(FIXED_NOW_MS - idx * 60_000).toISOString(),
          },
          {
            id: `s-pm10-${idx}`,
            openaqSensorId: 2000 + idx,
            openaqLocationId: 100 + idx,
            parameterName: "pm10",
            mappedPollutant: "pm10",
            unit: "µg/m³",
            lastObservedAt: new Date(FIXED_NOW_MS - idx * 60_000).toISOString(),
          },
        ],
      })
    );
  }

  const targets = selectPriorityIngestionTargets(stations, 30);
  assert.equal(targets.length, 30);
  const dualSelected = targets.filter((t) =>
    t.sensors?.some((s) => s.mappedPollutant === "pm10")
  );
  assert.equal(dualSelected.length, 10);
});

test("7.4.1 G & H: Anomaly label precision, slope/window disagreement explanation, and PM10/WHO terminology", () => {
  const anomalyRes = detectStatisticalAnomalies([
    { observedAtUtc: "2026-12-19T06:00:00Z", observedAtIst: "11:30 IST", value: 40 },
    { observedAtUtc: "2026-12-19T07:00:00Z", observedAtIst: "12:30 IST", value: 41 },
    { observedAtUtc: "2026-12-19T08:00:00Z", observedAtIst: "13:30 IST", value: 39 },
    { observedAtUtc: "2026-12-19T09:00:00Z", observedAtIst: "14:30 IST", value: 42 },
    { observedAtUtc: "2026-12-19T10:00:00Z", observedAtIst: "15:30 IST", value: 40 },
    { observedAtUtc: "2026-12-19T11:00:00Z", observedAtIst: "16:30 IST", value: 180 },
  ]);
  assert.equal(anomalyRes.method, "Absolute Modified Z-Score >= 3.0");
  assert.equal(anomalyRes.anomalies.length, 1);

  assert.match(POLLUTANTS.pm10.description, /encompasses PM2\.5/i);

  // First value 100, last value 92 (window -8%), but middle hours rise up to 130 so OLS slope is positive
  const hourly = [100, 90, 95, 110, 125, 130, 120, 92];
  const st = makeStation({
    id: "openaq-555",
    latestPm25: 92,
    latestPm10: null,
  });
  const reply = generateAnalyticsAssistantResponse({
    prompt: "Show 24h PM2.5 trend for openaq-555",
    grounding: {
      classification: classifyAssistantQuery({
        prompt: "Show 24h PM2.5 trend for openaq-555",
      }),
      sources: [],
      stations: [enrichStationWithFreshness(st, FIXED_NOW_MS)],
      notFoundStationIds: [],
      alerts: [],
      histories: [
        {
          stationId: "openaq-555",
          stationName: st.name,
          city: st.city,
          windowStartUtc: "2026-12-19T04:00:00.000Z",
          windowEndUtc: "2026-12-19T11:00:00.000Z",
          windowStartIst: "09:30 IST",
          windowEndIst: "16:30 IST",
          hoursRequested: 24,
          pm25: {
            unit: "µg/m³",
            validHoursCount: hourly.length,
            missingHoursCount: 0,
            min: 90,
            max: 130,
            avg: 107.8,
            latest: 92,
            deltaPercent: -8,
            recentChronologicalPoints: hourly.map((value, idx) => ({
              observedAtUtc: new Date(
                FIXED_NOW_MS - (hourly.length - 1 - idx) * 3600_000
              ).toISOString(),
              observedAtIst: `${idx}:30 IST`,
              value,
              isMissing: false,
            })),
          },
        },
      ],
      contextPromptBlock: "",
      hasVerifiedTelemetry: true,
    },
  });
  assert.match(reply.content, /Why Trend & Window Change Differ/i);
  assert.match(reply.content, /OLS linear slope/i);
  assert.match(reply.content, /first valid hour to the latest observation/i);

  const generalReply = generateAnalyticsAssistantResponse({
    prompt: "Explain PM2.5 vs PM10",
    grounding: {
      classification: {
        intent: "general_air_quality_question",
        pollutantFocus: "both",
        requestedStationIds: [],
        timeframeHours: 24,
        isExcessiveTimeframeRequested: false,
        isAmbiguous: false,
      },
      sources: [],
      stations: [],
      notFoundStationIds: [],
      alerts: [],
      histories: [],
      contextPromptBlock: "",
      hasVerifiedTelemetry: false,
    },
  });
  assert.match(generalReply.content, /encompasses PM2\.5 as a subset/i);
  assert.match(generalReply.content, /single hourly reading does not prove/i);
  assert.match(generalReply.content, /not medical safety guarantees/i);
});
