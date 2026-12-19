import test from "node:test";
import assert from "node:assert/strict";
import { ApiClient, ApiClientError } from "../src/lib/api-client";
import { evaluateFreshness } from "../src/lib/freshness";
import { evaluatePollutantSeverity } from "../src/lib/air-quality";
import { hasValidCoordinates, openaqAdapter } from "../src/lib/openaq-adapter";
import { createAIService } from "../src/services/ai.service";
import { createAlertService } from "../src/services/alert.service";
import { createAnalyticsService } from "../src/services/analytics.service";
import { createMeasurementService } from "../src/services/measurement.service";
import {
  computeSevenDayWindow,
  fetchAllPaginatedLocations,
} from "../src/services/openaq-client.service";
import {
  createStationService,
  enrichStationWithFreshness,
} from "../src/services/station.service";
import type {
  OpenAQLatestItem,
  OpenAQLocation,
  OpenAQMeasurement,
} from "../src/types/openaq";

test("Demo mode services resolve stations, measurements, analytics, alerts, and AI asynchronously", async () => {
  const stationsSvc = createStationService("demo");
  const measurementsSvc = createMeasurementService("demo");
  const analyticsSvc = createAnalyticsService("demo");
  const alertsSvc = createAlertService("demo");
  const aiSvc = createAIService("demo");

  const stations = await stationsSvc.getStations();
  assert.equal(stations.length, 8);
  assert.equal(stations.every((s) => s.isSimulated), true);

  const statuses = new Set(stations.map((s) => s.freshness.status));
  assert.equal(statuses.has("fresh"), true);
  assert.equal(statuses.has("delayed"), true);
  assert.equal(statuses.has("stale"), true);
  assert.equal(statuses.has("unavailable"), true);

  const peenyaHistory = await measurementsSvc.getStationHistory("blr-peenya");
  assert.equal(peenyaHistory.hourly.some((h) => h.isMissingPm10 && h.pm10 === null), true);

  const comparison = await analyticsSvc.compareStations(
    ["blr-cubbon", "blr-peenya"],
    "pm10"
  );
  assert.equal(comparison.parityVerified, true);
  assert.equal(comparison.missingCount, 1);

  const planner = await analyticsSvc.getActivityRecommendation({
    activity: "cricket_practice",
    stationId: "blr-cubbon",
    pollutant: "pm25",
    dateKey: "2026-12-18",
  });
  if (!planner) {
    assert.fail("Expected activity recommendation");
  }
  assert.equal(planner.isForecast, false);

  const alerts = await alertsSvc.getAlerts();
  assert.equal(alerts.length >= 5, true);

  const aiResp = await aiSvc.ask("Which monitoring station has the freshest data?", {
    selectedCity: "All Cities",
    selectedStationId: "blr-cubbon",
  });
  assert.equal(aiResp.isSimulated, true);
  assert.equal(aiResp.sources.length > 0, true);
});

test("Async demo services honor AbortSignal cancellation", async () => {
  const stationsSvc = createStationService("demo");
  const controller = new AbortController();
  controller.abort();

  await assert.rejects(
    () => stationsSvc.getStations({ signal: controller.signal }),
    (err: unknown) => err instanceof DOMException && err.name === "AbortError"
  );
});

test("API mode fails loudly with ApiClientError and never falls back to mock data", async () => {
  const unconfiguredClient = new ApiClient({ baseUrl: "" });
  const apiStations = createStationService("api", unconfiguredClient);
  const apiMeasurements = createMeasurementService("api", unconfiguredClient);
  const apiAlerts = createAlertService("api", unconfiguredClient);
  const apiAI = createAIService("api", unconfiguredClient);

  await assert.rejects(
    () => apiStations.getStations(),
    (err: unknown) =>
      err instanceof ApiClientError && err.code === "API_NOT_CONFIGURED"
  );

  await assert.rejects(
    () => apiMeasurements.getStationHistory("blr-cubbon"),
    (err: unknown) =>
      err instanceof ApiClientError && err.code === "API_NOT_CONFIGURED"
  );

  await assert.rejects(
    () => apiAlerts.getAlerts(),
    (err: unknown) =>
      err instanceof ApiClientError && err.code === "API_NOT_CONFIGURED"
  );

  await assert.rejects(
    () =>
      apiAI.ask("Explain PM2.5", {
        selectedCity: "All Cities",
        selectedStationId: "blr-cubbon",
      }),
    (err: unknown) =>
      err instanceof ApiClientError && err.code === "API_NOT_CONFIGURED"
  );
});

test("Freshness engine uses observation timestamp and configurable thresholds", () => {
  const ref = "2026-12-18T12:00:00Z";

  assert.equal(
    evaluateFreshness({
      observedAt: "2026-12-18T11:45:00Z",
      referenceClock: ref,
    }).status,
    "fresh"
  );

  assert.equal(
    evaluateFreshness({
      observedAt: "2026-12-18T10:30:00Z",
      referenceClock: ref,
    }).status,
    "delayed"
  );

  assert.equal(
    evaluateFreshness({
      observedAt: "2026-12-18T07:00:00Z",
      referenceClock: ref,
    }).status,
    "stale"
  );

  // Configurable threshold override: 10m max for fresh -> 15m becomes delayed
  assert.equal(
    evaluateFreshness({
      observedAt: "2026-12-18T11:45:00Z",
      referenceClock: ref,
      thresholds: { freshMaxMinutes: 10 },
    }).status,
    "delayed"
  );

  assert.equal(
    evaluateFreshness({
      observedAt: "2026-12-18T03:00:00Z",
      referenceClock: ref,
      hasValidMeasurement: false,
    }).status,
    "unavailable"
  );
});

test("OpenAQ v3 adapter normalizes locations, sensors, and measurements preserving attribution and units", () => {
  const sampleLocation: OpenAQLocation = {
    id: 2178,
    name: "BTM Layout Monitor",
    locality: "Bengaluru",
    country: { id: 9, name: "India", code: "IN" },
    provider: { id: 101, name: "CPCB" },
    owner: { id: 202, name: "Karnataka SPCB" },
    isMonitor: true,
    coordinates: { latitude: 12.9166, longitude: 77.6101 },
    datetimeLast: { utc: "2026-12-18T11:10:00Z" },
    licenses: [
      {
        id: 1,
        name: "CC BY 4.0",
        attribution: { name: "CPCB India", url: "https://cpcb.nic.in" },
      },
    ],
    sensors: [
      {
        id: 9001,
        name: "pm25 µg/m³",
        parameter: { id: 2, name: "pm25", units: "µg/m³" },
        latest: {
          value: 27.5,
          datetime: { utc: "2026-12-18T11:10:00Z" },
        },
      },
      {
        id: 9002,
        name: "pm10 µg/m³",
        parameter: { id: 1, name: "pm10", units: "µg/m³" },
        latest: {
          value: null,
          datetime: { utc: "2026-12-18T10:00:00Z" },
        },
      },
    ],
  };

  const station = openaqAdapter.normalizeLocation(sampleLocation);
  assert.equal(station.openaqLocationId, 2178);
  assert.equal(station.coordinates.lat, 12.9166);
  assert.equal(station.coordinates.lng, 77.6101);
  assert.equal(station.latestPm25, 27.5);
  assert.equal(station.latestPm10, null);
  assert.equal(station.lastObservedAt, "2026-12-18T11:10:00Z");
  assert.equal(station.isSimulated, false);
  assert.equal(station.sensors?.length, 2);
  assert.equal(station.sensors?.[0].openaqSensorId, 9001);
  assert.equal(station.attribution?.providerName, "CPCB");
  assert.equal(station.attribution?.license, "CC BY 4.0");

  const incompatibleMeas: OpenAQMeasurement = {
    value: 0.04,
    parameter: { id: 7, name: "o3", units: "ppm" },
    period: {
      datetimeFrom: { utc: "2026-12-18T10:00:00Z" },
      datetimeTo: { utc: "2026-12-18T11:00:00Z" },
    },
    sensorId: 9003,
    locationId: 2178,
  };

  const normalizedMeas = openaqAdapter.normalizeMeasurement(incompatibleMeas, {
    stationId: station.id,
    location: sampleLocation,
  });
  if (!normalizedMeas) {
    assert.fail("Expected normalized measurement");
  }
  assert.equal(normalizedMeas.value, 0.04);
  assert.equal(normalizedMeas.originalUnit, "ppm");
  assert.equal(normalizedMeas.originalParameter, "o3");
  assert.equal(normalizedMeas.isUnitCompatible, false);
  assert.equal(normalizedMeas.observedAt, "2026-12-18T11:00:00Z");
  assert.equal(normalizedMeas.openaqLocationId, 2178);
  assert.equal(normalizedMeas.openaqSensorId, 9003);
  assert.equal(normalizedMeas.isSimulated, false);
});

test("OpenAQ latest item normalization resolves sensorId metadata and calculates per-measurement freshness", () => {
  const location: OpenAQLocation = {
    id: 2860223,
    name: "GK1 (Oberoi Terrace)",
    locality: "New Delhi",
    country: { id: 9, name: "India", code: "IN" },
    provider: { id: 70, name: "AirGradient" },
    coordinates: { latitude: 28.5500047, longitude: 77.2431058 },
    datetimeLast: { utc: "2026-12-18T12:00:00Z" },
    sensors: [
      {
        id: 9320367,
        name: "pm25 µg/m³",
        parameter: { id: 2, name: "pm25", units: "µg/m³" },
      },
      {
        id: 9320368,
        name: "pm10 µg/m³",
        parameter: { id: 1, name: "pm10", units: "µg/m³" },
      },
      {
        id: 9320350,
        name: "relativehumidity %",
        parameter: { id: 98, name: "relativehumidity", units: "%" },
      },
    ],
  };

  const pm25Latest: OpenAQLatestItem = {
    sensorsId: 9320367,
    locationsId: 2860223,
    value: 94.5,
    datetime: { utc: "2026-12-18T12:00:00Z" },
  };
  const pm10StaleLatest: OpenAQLatestItem = {
    sensorsId: 9320368,
    locationsId: 2860223,
    value: 238.03,
    datetime: { utc: "2025-01-13T23:00:00Z" },
  };

  const normPm25 = openaqAdapter.normalizeLatestItem(pm25Latest, location);
  const normPm10 = openaqAdapter.normalizeLatestItem(
    pm10StaleLatest,
    location
  );
  assert.ok(normPm25);
  assert.ok(normPm10);
  assert.equal(normPm25.pollutant, "pm25");
  assert.equal(normPm25.value, 94.5);
  assert.equal(normPm10.pollutant, "pm10");
  assert.equal(normPm10.observedAt, "2025-01-13T23:00:00Z");

  const station = openaqAdapter.normalizeLocation(location);
  station.latestPm25 = normPm25.value;
  station.pm25ObservedAt = normPm25.observedAt;
  station.latestPm10 = normPm10.value;
  station.pm10ObservedAt = normPm10.observedAt;

  const enriched = enrichStationWithFreshness(
    station,
    "2026-12-18T12:20:00Z"
  );
  assert.equal(enriched.pm25Freshness.status, "fresh");
  assert.equal(enriched.pm25Freshness.label, "Live");
  assert.equal(enriched.pm10Freshness.status, "stale");
  assert.equal(enriched.pm10Freshness.label, "Stale");

  assert.equal(hasValidCoordinates({ lat: 28.55, lng: 77.24 }), true);
  assert.equal(hasValidCoordinates({ lat: 0, lng: 0 }), false);
  assert.equal(hasValidCoordinates({ lat: Number.NaN, lng: 77.24 }), false);

  // Pollutant severity stays independent of freshness and never classifies stale readings as current
  const livePm25Severity = evaluatePollutantSeverity({
    parameter: "pm25",
    value: enriched.latestPm25,
    unit: "µg/m³",
    freshness: enriched.pm25Freshness,
  });
  assert.equal(livePm25Severity.status, "unhealthy");
  assert.equal(livePm25Severity.label, "High Particulate");

  const stalePm10Severity = evaluatePollutantSeverity({
    parameter: "pm10",
    value: enriched.latestPm10,
    unit: "µg/m³",
    freshness: enriched.pm10Freshness,
  });
  assert.equal(stalePm10Severity.status, "historical_only");
  assert.equal(stalePm10Severity.label, "Not Current (Stale)");
  assert.notEqual(stalePm10Severity.markerHex, "#fb7185");
  assert.notEqual(stalePm10Severity.dotColor, "bg-rose-400");

  const missingSeverity = evaluatePollutantSeverity({
    parameter: "pm25",
    value: null,
    unit: "µg/m³",
    freshness: enriched.pm25Freshness,
  });
  assert.equal(missingSeverity.status, "unavailable");
  assert.equal(missingSeverity.label, "Unavailable");

  const auxSeverity = evaluatePollutantSeverity({
    parameter: "relativehumidity",
    value: 37,
    unit: "%",
    freshness: enriched.pm25Freshness,
  });
  assert.equal(auxSeverity.status, "not_applicable");
  assert.equal(auxSeverity.label, "Telemetry Only");
});

test("Fix 3: Station without pollutant timestamps preserves null instead of borrowing another channel's timestamp", () => {
  const station = openaqAdapter.normalizeLocation({
    id: 5000,
    name: "Single Channel Station",
    locality: "Delhi",
    country: { id: 9, name: "India", code: "IN" },
    coordinates: { latitude: 28.6, longitude: 77.2 },
    datetimeLast: { utc: "2026-12-18T12:00:00Z" },
    sensors: [
      {
        id: 7001,
        name: "pm25 µg/m³",
        parameter: { id: 2, name: "pm25", units: "µg/m³" },
      },
    ],
  });
  station.latestPm25 = 42;
  station.pm25ObservedAt = "2026-12-18T12:00:00Z";
  station.latestPm10 = null;
  station.pm10ObservedAt = null;

  const enriched = enrichStationWithFreshness(station, "2026-12-18T12:15:00Z");
  assert.equal(enriched.pm25Freshness.status, "fresh");
  assert.equal(enriched.pm25Freshness.ageMinutes, 15);
  assert.equal(enriched.pm10Freshness.status, "unavailable");
  assert.equal(enriched.pm10Freshness.observedAt, null);
  assert.equal(enriched.pm10Freshness.ageMinutes, null);
});

test("Fix 2: Merging updated station detail outside top 10 preserves immutability and syncs list entry", () => {
  const baseList = [
    enrichStationWithFreshness(
      openaqAdapter.normalizeLocation({
        id: 101,
        name: "Top Station",
        coordinates: { latitude: 28.5, longitude: 77.2 },
        datetimeLast: { utc: "2026-12-18T12:00:00Z" },
        sensors: [],
      }),
      "2026-12-18T12:10:00Z"
    ),
    enrichStationWithFreshness(
      openaqAdapter.normalizeLocation({
        id: 999,
        name: "Station Beyond Top 10",
        coordinates: { latitude: 19.0, longitude: 72.8 },
        datetimeLast: { utc: "2026-12-18T11:50:00Z" },
        sensors: [],
      }),
      "2026-12-18T12:10:00Z"
    ),
  ];

  const updated999 = enrichStationWithFreshness(
    {
      ...baseList[1],
      latestPm25: 63.2,
      pm25ObservedAt: "2026-12-18T12:05:00Z",
      lastObservedAt: "2026-12-18T12:05:00Z",
      latestMeasurements: [],
    },
    "2026-12-18T12:10:00Z"
  );

  const synced = baseList.map((st) =>
    st.id === updated999.id ? updated999 : st
  );
  // Original cached array was not mutated
  assert.equal(baseList[1].latestPm25, null);
  // Synced list matches detail panel
  assert.equal(synced[1].latestPm25, 63.2);
  assert.equal(synced[1].freshness.status, updated999.freshness.status);
  assert.equal(
    synced[1].pm25Freshness.status,
    updated999.pm25Freshness.status
  );
});

test("Fix 4: fetchAllPaginatedLocations paginates beyond 10 pages, deduplicates, and guards loops", async () => {
  const makeLoc = (id: number): OpenAQLocation => ({
    id,
    name: `Station ${id}`,
    coordinates: { latitude: 20, longitude: 78 },
    sensors: [],
  });

  // 12 pages: pages 1..11 return 10 items (limit=10), page 12 returns 4 items (total 114)
  const fetchedPages: number[] = [];
  const results = await fetchAllPaginatedLocations(
    async (page, limit) => {
      fetchedPages.push(page);
      const count = page < 12 ? limit : page === 12 ? 4 : 0;
      const startId = (page - 1) * limit + 1;
      return {
        results: Array.from({ length: count }, (_, idx) =>
          makeLoc(startId + idx)
        ),
      };
    },
    { limit: 10, batchSize: 3 }
  );

  assert.equal(results.length, 114);
  assert.equal(fetchedPages.includes(12), true);

  // Deduplication & loop guard when API keeps returning identical IDs
  const loopGuarded = await fetchAllPaginatedLocations(
    async () => ({
      results: [makeLoc(1), makeLoc(2)],
    }),
    { limit: 2, batchSize: 2, maxPages: 10 }
  );
  assert.equal(loopGuarded.length, 2);
});

test("Fix 5: computeSevenDayWindow uses current clock for old/missing timestamps and preserves recent timestamps", () => {
  const nowMs = Date.parse("2026-12-18T12:00:00Z");
  const sevenDaysMs = 7 * 24 * 3600 * 1000;

  // Old timestamp (703 days ago) falls back to nowMs
  const oldWindow = computeSevenDayWindow("2025-01-13T23:00:00Z", nowMs);
  assert.equal(oldWindow.endIso, "2026-12-18T12:00:00.000Z");
  assert.equal(
    oldWindow.startIso,
    new Date(nowMs - sevenDaysMs).toISOString()
  );

  // Missing timestamp falls back to nowMs
  const missingWindow = computeSevenDayWindow(null, nowMs);
  assert.equal(missingWindow.endIso, "2026-12-18T12:00:00.000Z");

  // Recent timestamp (within 7 days) is preserved
  const recentWindow = computeSevenDayWindow("2026-12-17T06:00:00Z", nowMs);
  assert.equal(recentWindow.endIso, "2026-12-17T06:00:00.000Z");
  assert.equal(recentWindow.startIso, "2026-12-10T06:00:00.000Z");
});
