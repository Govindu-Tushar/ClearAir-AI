import test from "node:test";
import assert from "node:assert/strict";
import {
  ApiClient,
  ApiClientError,
  getConfiguredAwsApiClient,
} from "../src/lib/api-client";
import { createAlertService } from "../src/services/alert.service";
import { createAnalyticsService } from "../src/services/analytics.service";
import {
  aggregateStationHistoriesByTimestamp,
  createMeasurementService,
} from "../src/services/measurement.service";
import { openaqClientLayer } from "../src/services/openaq-client.service";
import { createStationService } from "../src/services/station.service";
import type { HourlyObservation, StationHistory } from "../src/types/measurement";
import type { Station } from "../src/types/station";

function jsonRes(
  body: unknown,
  init?: { status?: number; statusText?: string; headers?: Record<string, string> }
): Response {
  return new Response(JSON.stringify(body), {
    status: init?.status ?? 200,
    statusText: init?.statusText ?? "",
    headers: {
      "content-type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
}

function makeSampleStation(id = "openaq-2860223"): Station {
  return {
    id,
    code: "OAQ-2860223",
    name: "GK1 (Oberoi Terrace)",
    city: "New Delhi",
    region: "India",
    environmentType: "Urban Core",
    coordinates: { lat: 28.55, lng: 77.24 },
    latestPm25: 94.5,
    latestPm10: null,
    unit: "µg/m³",
    lastObservedAt: "2026-12-19T11:00:00.000Z",
    pm25ObservedAt: "2026-12-19T11:00:00.000Z",
    pm10ObservedAt: null,
    pm25DeltaPercent: null,
    pm10DeltaPercent: null,
    isSimulated: false,
    openaqLocationId: 2860223,
  };
}

test("1 & 2. Services select AWS API Gateway client when configured and fall back to Next.js /api/openaq routes when unset", async () => {
  const origFetch = globalThis.fetch;
  const origApiUrl = process.env.NEXT_PUBLIC_CLEARAIR_API_URL;
  openaqClientLayer.clearCache();

  try {
    // 1. Configured AWS URL -> uses shared AWS client across station/measurement/alert services
    process.env.NEXT_PUBLIC_CLEARAIR_API_URL =
      "https://api-id.execute-api.ap-south-1.amazonaws.com/dev/";
    const clientA = getConfiguredAwsApiClient();
    const clientB = getConfiguredAwsApiClient();
    assert.ok(clientA);
    assert.equal(clientA, clientB);

    const requestedUrls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.endsWith("/cities")) {
        return jsonRes(["All Cities", "New Delhi"]);
      }
      if (url.endsWith("/stations")) {
        return jsonRes([makeSampleStation()]);
      }
      if (url.endsWith("/alerts")) {
        return jsonRes([]);
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch;

    const stSvc = createStationService("api");
    const alertSvc = createAlertService("api");
    const cities = await stSvc.getCities();
    const stations = await stSvc.getStations();
    const alerts = await alertSvc.getAlerts();

    assert.deepEqual(cities, ["All Cities", "New Delhi"]);
    assert.equal(stations.length, 1);
    assert.deepEqual(alerts, []);
    assert.equal(
      requestedUrls.every((u) =>
        u.startsWith("https://api-id.execute-api.ap-south-1.amazonaws.com/dev/")
      ),
      true
    );

    // 2. Missing AWS URL -> falls back to Next.js /api/openaq/* proxy routes
    delete process.env.NEXT_PUBLIC_CLEARAIR_API_URL;
    assert.equal(getConfiguredAwsApiClient(), undefined);

    const fallbackUrls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      fallbackUrls.push(url);
      if (url.includes("/api/openaq/locations?")) {
        return jsonRes({
          results: [
            {
              id: 2860223,
              name: "GK1",
              locality: "New Delhi",
              coordinates: { latitude: 28.55, longitude: 77.24 },
              datetimeLast: { utc: "2026-12-19T11:00:00Z" },
              sensors: [],
            },
          ],
        });
      }
      return jsonRes({ results: [] });
    }) as typeof fetch;

    const fallbackStations = await createStationService("api").getStations();
    assert.equal(fallbackStations.length, 1);
    assert.equal(
      fallbackUrls.some((u) => u.startsWith("/api/openaq/locations")),
      true
    );
  } finally {
    globalThis.fetch = origFetch;
    if (origApiUrl === undefined) {
      delete process.env.NEXT_PUBLIC_CLEARAIR_API_URL;
    } else {
      process.env.NEXT_PUBLIC_CLEARAIR_API_URL = origApiUrl;
    }
    openaqClientLayer.clearCache();
  }
});

test("3. Demo mode stays isolated from AWS API URL and performs zero network calls", async () => {
  const origFetch = globalThis.fetch;
  const origApiUrl = process.env.NEXT_PUBLIC_CLEARAIR_API_URL;
  process.env.NEXT_PUBLIC_CLEARAIR_API_URL =
    "https://api-id.execute-api.ap-south-1.amazonaws.com/dev";

  let networkCalled = false;
  globalThis.fetch = (async () => {
    networkCalled = true;
    throw new Error("Demo mode must not invoke fetch");
  }) as typeof fetch;

  try {
    const stations = await createStationService("demo").getStations();
    const history = await createMeasurementService("demo").getStationHistory(
      "blr-cubbon"
    );
    const alerts = await createAlertService("demo").getAlerts();

    assert.equal(stations.every((s) => s.isSimulated), true);
    assert.equal(history.stationId, "blr-cubbon");
    assert.equal(alerts.every((a) => a.isSimulated), true);
    assert.equal(networkCalled, false);
  } finally {
    globalThis.fetch = origFetch;
    if (origApiUrl === undefined) {
      delete process.env.NEXT_PUBLIC_CLEARAIR_API_URL;
    } else {
      process.env.NEXT_PUBLIC_CLEARAIR_API_URL = origApiUrl;
    }
  }
});

test("4. Station history forwards pollutants, from, to, and hours query parameters only when provided", async () => {
  const origFetch = globalThis.fetch;
  const requestedUrls: string[] = [];

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    requestedUrls.push(String(input));
    return jsonRes({
      stationId: "openaq-2860223",
      hourly: [],
      daily: [],
    });
  }) as typeof fetch;

  try {
    const awsClient = new ApiClient({
      baseUrl: "https://example.execute-api.ap-south-1.amazonaws.com/dev",
    });
    const measSvc = createMeasurementService("api", awsClient);

    await measSvc.getStationHistory("openaq-2860223", {
      pollutants: ["pm25"],
      from: "2026-12-12T00:00:00.000Z",
      to: "2026-12-19T00:00:00.000Z",
      hours: 168,
    });
    assert.equal(
      requestedUrls[0],
      "https://example.execute-api.ap-south-1.amazonaws.com/dev/stations/openaq-2860223/history?pollutants=pm25&from=2026-12-12T00%3A00%3A00.000Z&to=2026-12-19T00%3A00%3A00.000Z&hours=168"
    );

    await measSvc.getStationHistory("openaq-2860223");
    assert.equal(
      requestedUrls[1],
      "https://example.execute-api.ap-south-1.amazonaws.com/dev/stations/openaq-2860223/history"
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("5. Station 404 returns undefined while non-404 errors propagate; ActivityRecommendation falls back cleanly", async () => {
  const origFetch = globalThis.fetch;
  const origApiUrl = process.env.NEXT_PUBLIC_CLEARAIR_API_URL;
  process.env.NEXT_PUBLIC_CLEARAIR_API_URL =
    "https://example.execute-api.ap-south-1.amazonaws.com/dev";

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/stations/missing-station")) {
      return jsonRes(
        {
          error: 'Monitoring station "missing-station" was not found.',
          status: 404,
          code: "STATION_NOT_FOUND",
        },
        { status: 404 }
      );
    }
    if (url.endsWith("/stations/error-station")) {
      return jsonRes(
        {
          error: "Internal DynamoDB read failure.",
          status: 500,
          code: "STATION_DETAIL_FAILED",
        },
        { status: 500 }
      );
    }
    if (url.endsWith("/stations")) {
      return jsonRes([makeSampleStation("openaq-2860223")]);
    }
    if (url.includes("/stations/openaq-2860223/history")) {
      return jsonRes({
        stationId: "openaq-2860223",
        hourly: [],
        daily: [],
      });
    }
    throw new Error(`Unexpected URL: ${url}`);
  }) as typeof fetch;

  try {
    const stationSvc = createStationService("api");
    const missing = await stationSvc.getStationById("missing-station");
    assert.equal(missing, undefined);

    await assert.rejects(
      () => stationSvc.getStationById("error-station"),
      (err: unknown) =>
        err instanceof ApiClientError &&
        err.status === 500 &&
        err.message === "Internal DynamoDB read failure."
    );

    const rec = await createAnalyticsService("api").getActivityRecommendation({
      activity: "walking",
      stationId: "missing-station",
      pollutant: "pm25",
      dateKey: "2026-12-19",
    });
    assert.equal(rec?.station.id, "openaq-2860223");
  } finally {
    globalThis.fetch = origFetch;
    if (origApiUrl === undefined) {
      delete process.env.NEXT_PUBLIC_CLEARAIR_API_URL;
    } else {
      process.env.NEXT_PUBLIC_CLEARAIR_API_URL = origApiUrl;
    }
  }
});

test("6 & 7. ApiClient extracts structured backend errors safely, falls back cleanly, and preserves 429 Retry-After", async () => {
  const origFetch = globalThis.fetch;
  const client = new ApiClient({
    baseUrl: "https://example.execute-api.ap-south-1.amazonaws.com/dev",
  });

  try {
    // 6a. Structured Lambda error without leaking stack
    globalThis.fetch = (async () =>
      jsonRes(
        {
          error: "Unsupported pollutant \"co2\". Expected pm25 or pm10.",
          status: 400,
          code: "INVALID_PARAMETER",
          stack: "Error: secret-stack-trace",
        },
        { status: 400 }
      )) as typeof fetch;

    await assert.rejects(
      () => client.get("/stations/openaq-2860223/history?pollutants=co2"),
      (err: unknown) =>
        err instanceof ApiClientError &&
        err.status === 400 &&
        err.code === "INVALID_PARAMETER" &&
        err.message === 'Unsupported pollutant "co2". Expected pm25 or pm10.' &&
        !JSON.stringify(err.details).includes("secret-stack-trace")
    );

    // 6b. Non-JSON fallback error (with empty statusText like HTTP/2 API Gateway)
    globalThis.fetch = (async () =>
      new Response("Bad Gateway", { status: 502 })) as typeof fetch;

    await assert.rejects(
      () => client.get("/stations"),
      (err: unknown) =>
        err instanceof ApiClientError &&
        err.status === 502 &&
        err.message === "API request failed with HTTP 502"
    );

    // 7. HTTP 429 Retry-After behavior remains intact
    globalThis.fetch = (async () =>
      jsonRes(
        { error: "Too many requests", status: 429 },
        { status: 429, headers: { "retry-after": "19" } }
      )) as typeof fetch;

    await assert.rejects(
      () => client.get("/stations"),
      (err: unknown) =>
        err instanceof ApiClientError &&
        err.status === 429 &&
        err.retryAfterSeconds === 19 &&
        err.message.includes("19s")
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("8 & 9. Frontend aggregate calculation aligns 0h, 1h, 2h, and 3h lagged stations by UTC timestamp and preserves null gaps", () => {
  const buildHistory = (
    stationId: string,
    endHourIso: string,
    valuesByHour: Record<string, number | null>
  ): StationHistory => {
    const endMs = Date.parse(endHourIso);
    const hourly: HourlyObservation[] = [];
    for (let i = 5; i >= 0; i--) {
      const ts = new Date(endMs - i * 3600 * 1000).toISOString();
      const val = Object.prototype.hasOwnProperty.call(valuesByHour, ts)
        ? valuesByHour[ts]
        : null;
      hourly.push({
        timestamp: ts,
        label: ts.slice(11, 16),
        hourOfDay: new Date(ts).getUTCHours(),
        dateKey: ts.slice(0, 10),
        pm25: val,
        pm10: null,
        isMissingPm25: val === null,
        isMissingPm10: true,
      });
    }
    return { stationId, hourly, daily: [] };
  };

  // Put the 3h-lagged station FIRST to ensure we still anchor to the freshest 12:00Z station
  const histories: StationHistory[] = [
    buildHistory("st-3h-lag", "2026-12-19T09:00:00.000Z", {
      "2026-12-19T09:00:00.000Z": 100,
    }),
    buildHistory("st-0h-lag", "2026-12-19T12:00:00.000Z", {
      "2026-12-19T09:00:00.000Z": 40,
      "2026-12-19T10:00:00.000Z": 60,
      "2026-12-19T11:00:00.000Z": null,
      "2026-12-19T12:00:00.000Z": 120,
    }),
    buildHistory("st-1h-lag", "2026-12-19T11:00:00.000Z", {
      "2026-12-19T09:00:00.000Z": 60,
      "2026-12-19T10:00:00.000Z": 80,
      "2026-12-19T11:00:00.000Z": null,
    }),
    buildHistory("st-2h-lag", "2026-12-19T10:00:00.000Z", {
      "2026-12-19T09:00:00.000Z": 80,
      "2026-12-19T10:00:00.000Z": 100,
    }),
  ];

  const points = aggregateStationHistoriesByTimestamp(histories, 6);
  assert.equal(points.length, 6);
  assert.equal(points[points.length - 1].timestamp, "2026-12-19T12:00:00.000Z");

  const byTs = new Map(points.map((p) => [p.timestamp, p]));
  assert.equal(byTs.get("2026-12-19T09:00:00.000Z")?.pm25, 70);
  assert.equal(byTs.get("2026-12-19T09:00:00.000Z")?.reportingStations, 4);
  assert.equal(byTs.get("2026-12-19T10:00:00.000Z")?.pm25, 80);
  assert.equal(byTs.get("2026-12-19T10:00:00.000Z")?.reportingStations, 3);
  // Missing readings at 11:00Z must stay null (never 0)
  assert.equal(byTs.get("2026-12-19T11:00:00.000Z")?.pm25, null);
  assert.equal(byTs.get("2026-12-19T11:00:00.000Z")?.reportingStations, 0);
  assert.equal(byTs.get("2026-12-19T11:00:00.000Z")?.missingCount, 4);
  // 12:00Z averages only station st-0h-lag (missing lagged stations not treated as 0)
  assert.equal(byTs.get("2026-12-19T12:00:00.000Z")?.pm25, 120);
  assert.equal(byTs.get("2026-12-19T12:00:00.000Z")?.reportingStations, 1);
  assert.equal(byTs.get("2026-12-19T12:00:00.000Z")?.missingCount, 3);
});

test("Sparse reference station histories still produce continuous UTC grid without omitting 10:00", () => {
  const mkSlot = (iso: string, val: number): HourlyObservation => ({
    timestamp: iso,
    label: iso.slice(11, 16),
    hourOfDay: new Date(iso).getUTCHours(),
    dateKey: iso.slice(0, 10),
    pm25: val,
    pm10: null,
    isMissingPm25: false,
    isMissingPm10: true,
  });

  // Station A (first in array!) omits 10:00; Station B has 09..12; Station C omits 09:00
  const stationA: StationHistory = {
    stationId: "station-a",
    hourly: [
      mkSlot("2026-12-19T09:00:00.000Z", 40),
      mkSlot("2026-12-19T11:00:00.000Z", 60),
      mkSlot("2026-12-19T12:00:00.000Z", 90),
    ],
    daily: [],
  };
  const stationB: StationHistory = {
    stationId: "station-b",
    hourly: [
      mkSlot("2026-12-19T09:00:00.000Z", 60),
      mkSlot("2026-12-19T10:00:00.000Z", 50),
      mkSlot("2026-12-19T11:00:00.000Z", 90),
      mkSlot("2026-12-19T12:00:00.000Z", 120),
    ],
    daily: [],
  };
  const stationC: StationHistory = {
    stationId: "station-c",
    hourly: [
      mkSlot("2026-12-19T10:00:00.000Z", 70),
      mkSlot("2026-12-19T11:00:00.000Z", 120),
      mkSlot("2026-12-19T12:00:00.000Z", 150),
    ],
    daily: [],
  };

  const points = aggregateStationHistoriesByTimestamp(
    [stationA, stationB, stationC],
    6
  );

  // Continuous 6-hour grid from 07:00Z to 12:00Z in chronological order
  assert.deepEqual(
    points.map((p) => p.timestamp),
    [
      "2026-12-19T07:00:00.000Z",
      "2026-12-19T08:00:00.000Z",
      "2026-12-19T09:00:00.000Z",
      "2026-12-19T10:00:00.000Z",
      "2026-12-19T11:00:00.000Z",
      "2026-12-19T12:00:00.000Z",
    ]
  );

  const byTs = new Map(points.map((p) => [p.timestamp, p]));
  assert.equal(byTs.get("2026-12-19T07:00:00.000Z")?.pm25, null);
  assert.equal(byTs.get("2026-12-19T08:00:00.000Z")?.pm25, null);
  // 09:00 -> avg(A=40, B=60) = 50
  assert.equal(byTs.get("2026-12-19T09:00:00.000Z")?.pm25, 50);
  assert.equal(byTs.get("2026-12-19T09:00:00.000Z")?.reportingStations, 2);
  // 10:00 -> avg(B=50, C=70) = 60 (NOT omitted despite Station A lacking 10:00)
  assert.equal(byTs.get("2026-12-19T10:00:00.000Z")?.pm25, 60);
  assert.equal(byTs.get("2026-12-19T10:00:00.000Z")?.reportingStations, 2);
  // 11:00 -> avg(A=60, B=90, C=120) = 90
  assert.equal(byTs.get("2026-12-19T11:00:00.000Z")?.pm25, 90);
  assert.equal(byTs.get("2026-12-19T11:00:00.000Z")?.reportingStations, 3);
  // 12:00 -> avg(A=90, B=120, C=150) = 120
  assert.equal(byTs.get("2026-12-19T12:00:00.000Z")?.pm25, 120);
  assert.equal(byTs.get("2026-12-19T12:00:00.000Z")?.reportingStations, 3);
});
