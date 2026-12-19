import test from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { ApiClient, ApiClientError } from "../src/lib/api-client";
import {
  clearOpenAQServerCache,
  proxyOpenAQRequest,
} from "../src/lib/openaq-server";
import { createAnalyticsService } from "../src/services/analytics.service";
import {
  HISTORY_CACHE_TTL_MS,
  MAX_OPENAQ_CONCURRENCY,
  openaqClientLayer,
} from "../src/services/openaq-client.service";
import { createMeasurementService } from "../src/services/measurement.service";
import type { OpenAQLocation } from "../src/types/openaq";

function makeJsonResponse(
  body: unknown,
  init?: { status?: number; headers?: Record<string, string> }
): Response {
  return new Response(JSON.stringify(body), {
    status: init?.status ?? 200,
    headers: {
      "content-type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
}

function makeMockLocation(
  id: number,
  options?: {
    pm25SensorId?: number;
    pm10SensorId?: number;
    pm25ObservedAt?: string | null;
    pm10ObservedAt?: string | null;
    lastObservedAt?: string;
  }
): OpenAQLocation {
  const lastObservedAt =
    options?.lastObservedAt ?? "2026-12-18T12:00:00Z";
  const pm25Obs =
    options?.pm25ObservedAt !== undefined
      ? options.pm25ObservedAt
      : lastObservedAt;
  const pm10Obs =
    options?.pm10ObservedAt !== undefined
      ? options.pm10ObservedAt
      : lastObservedAt;

  return {
    id,
    name: `Station ${id}`,
    locality: "New Delhi",
    country: { id: 9, name: "India", code: "IN" },
    provider: { id: 70, name: "CPCB" },
    coordinates: { latitude: 28.55, longitude: 77.24 },
    datetimeLast: { utc: lastObservedAt },
    sensors: [
      {
        id: options?.pm25SensorId ?? id * 10 + 1,
        name: "pm25 µg/m³",
        parameter: { id: 2, name: "pm25", units: "µg/m³" },
        latest: pm25Obs
          ? { value: 68.4, datetime: { utc: pm25Obs } }
          : undefined,
      },
      {
        id: options?.pm10SensorId ?? id * 10 + 2,
        name: "pm10 µg/m³",
        parameter: { id: 1, name: "pm10", units: "µg/m³" },
        latest: pm10Obs
          ? { value: 142.1, datetime: { utc: pm10Obs } }
          : undefined,
      },
    ],
  };
}

test("1 & 2. fetchStationById reuses latest cache and deduplicates concurrent identical requests", async () => {
  const origFetch = globalThis.fetch;
  const origDateNow = Date.now;
  openaqClientLayer.clearCache();

  const now = Date.parse("2026-12-18T12:10:00Z");
  Date.now = () => now;

  const calls: string[] = [];
  const location = makeMockLocation(2860223, {
    pm25SensorId: 9320367,
    pm10SensorId: 9320368,
  });

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    await new Promise((r) => setTimeout(r, 15));

    if (url.endsWith("/locations/2860223")) {
      return makeJsonResponse({ results: [location] });
    }
    if (url.endsWith("/locations/2860223/latest")) {
      return makeJsonResponse({
        results: [
          {
            sensorsId: 9320367,
            locationsId: 2860223,
            value: 94.5,
            datetime: { utc: "2026-12-18T12:00:00Z" },
          },
        ],
      });
    }
    throw new Error(`Unexpected URL: ${url}`);
  }) as typeof fetch;

  try {
    // Two concurrent identical fetchStationById calls -> 1 location + 1 latest request
    const [a, b] = await Promise.all([
      openaqClientLayer.fetchStationById("openaq-2860223"),
      openaqClientLayer.fetchStationById("openaq-2860223"),
    ]);
    assert.equal(a?.latestPm25, 94.5);
    assert.equal(b?.latestPm25, 94.5);
    assert.equal(calls.length, 2);

    // Repeated call within TTL -> 0 additional requests
    const c = await openaqClientLayer.fetchStationById("openaq-2860223");
    assert.equal(c?.latestPm25, 94.5);
    assert.equal(calls.length, 2);
  } finally {
    globalThis.fetch = origFetch;
    Date.now = origDateNow;
    openaqClientLayer.clearCache();
  }
});

test("3, 4 & 5. Historical sensor data is cached 5m, isolated by sensor/range, and shared across analytics views", async () => {
  const origFetch = globalThis.fetch;
  const origDateNow = Date.now;
  openaqClientLayer.clearCache();

  let now = Date.parse("2026-12-18T12:10:00Z");
  Date.now = () => now;

  let sensor1Last = "2026-12-18T12:00:00Z";
  const measurementCalls: string[] = [];

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);

    if (url.endsWith("/locations/2860223")) {
      return makeJsonResponse({
        results: [
          makeMockLocation(2860223, {
            pm25SensorId: 9320367,
            pm10SensorId: 9320368,
            pm25ObservedAt: sensor1Last,
            pm10ObservedAt: "2025-01-13T23:00:00Z", // stale beyond 7d -> skipped
            lastObservedAt: sensor1Last,
          }),
        ],
      });
    }
    if (url.endsWith("/locations/2860223/latest")) {
      return makeJsonResponse({
        results: [
          {
            sensorsId: 9320367,
            locationsId: 2860223,
            value: 94.5,
            datetime: { utc: sensor1Last },
          },
          {
            sensorsId: 9320368,
            locationsId: 2860223,
            value: 238.03,
            datetime: { utc: "2025-01-13T23:00:00Z" },
          },
        ],
      });
    }
    if (url.endsWith("/locations/9001")) {
      return makeJsonResponse({
        results: [
          makeMockLocation(9001, {
            pm25SensorId: 99001,
            pm10SensorId: 99002,
            lastObservedAt: "2026-12-18T12:00:00Z",
          }),
        ],
      });
    }
    if (url.endsWith("/locations/9001/latest")) {
      return makeJsonResponse({
        results: [
          {
            sensorsId: 99001,
            locationsId: 9001,
            value: 44.2,
            datetime: { utc: "2026-12-18T12:00:00Z" },
          },
        ],
      });
    }
    if (url.includes("/measurements")) {
      measurementCalls.push(url);
      return makeJsonResponse({
        results: [
          {
            value: 80,
            parameter: { id: 2, name: "pm25", units: "µg/m³" },
            period: {
              datetimeFrom: { utc: "2026-12-18T11:00:00Z" },
              datetimeTo: { utc: "2026-12-18T12:00:00Z" },
            },
          },
        ],
      });
    }
    throw new Error(`Unexpected URL: ${url}`);
  }) as typeof fetch;

  try {
    const analyticsSvc = createAnalyticsService("api");
    const measSvc = createMeasurementService("api");

    // 1. Initial analytics load for PM2.5 (48h): fetches only PM2.5 (skips stale PM10)
    const view48 = await analyticsSvc.getHistoricalAnalytics(
      "openaq-2860223",
      "pm25",
      "hourly_48"
    );
    assert.equal(view48.hourlyChartData.length, 48);
    assert.equal(measurementCalls.length, 1);

    // 2. Switching views (168h, daily, and PM10 which is stale) -> 0 extra measurement fetches
    const view168 = await analyticsSvc.getHistoricalAnalytics(
      "openaq-2860223",
      "pm25",
      "hourly_168"
    );
    assert.equal(view168.hourlyChartData.length, 168);
    await analyticsSvc.getHistoricalAnalytics("openaq-2860223", "pm25", "daily");
    await analyticsSvc.getHistoricalAnalytics("openaq-2860223", "pm10", "hourly_48");
    assert.equal(measurementCalls.length, 1);

    // 3. Still cached at 4m59s
    now += HISTORY_CACHE_TTL_MS - 1000;
    await measSvc.getStationHistory("openaq-2860223", { pollutants: ["pm25"] });
    assert.equal(measurementCalls.length, 1);

    // 4. Different sensor never shares cache entry
    await measSvc.getStationHistory("openaq-9001", { pollutants: ["pm25"] });
    assert.equal(measurementCalls.length, 2);

    // 5. After 5 minutes (and a different date range), refetches cleanly
    now += 2000;
    sensor1Last = "2026-12-18T12:15:00Z";
    await measSvc.getStationHistory("openaq-2860223", { pollutants: ["pm25"] });
    assert.equal(measurementCalls.length, 3);
  } finally {
    globalThis.fetch = origFetch;
    Date.now = origDateNow;
    openaqClientLayer.clearCache();
  }
});

test("6. Maximum upstream concurrency in OpenAQClientDataLayer never exceeds 3", async () => {
  const origFetch = globalThis.fetch;
  openaqClientLayer.clearCache();

  let active = 0;
  let maxActive = 0;

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise((r) => setTimeout(r, 25));
    active -= 1;

    const match = /\/locations\/(\d+)/.exec(url);
    const id = match ? Number(match[1]) : 1;
    if (url.endsWith("/latest")) {
      return makeJsonResponse({ results: [] });
    }
    return makeJsonResponse({ results: [makeMockLocation(id)] });
  }) as typeof fetch;

  try {
    await Promise.all(
      [101, 102, 103, 104, 105, 106, 107, 108].map((id) =>
        openaqClientLayer.fetchLatestForLocation(id)
      )
    );
    assert.equal(maxActive <= MAX_OPENAQ_CONCURRENCY, true);
    assert.equal(maxActive, MAX_OPENAQ_CONCURRENCY);
  } finally {
    globalThis.fetch = origFetch;
    openaqClientLayer.clearCache();
  }
});

test("7 & 8. Server proxy caches 200, never caches HTTP 429, coalesces, and forwards Retry-After", async () => {
  const origFetch = globalThis.fetch;
  const origKey = process.env.OPENAQ_API_KEY;
  process.env.OPENAQ_API_KEY = "test-openaq-secret-never-exposed";
  clearOpenAQServerCache();

  let upstreamCount = 0;
  let failWith429 = true;

  globalThis.fetch = (async () => {
    upstreamCount += 1;
    await new Promise((r) => setTimeout(r, 15));
    if (failWith429) {
      return new Response(JSON.stringify({ message: "Too Many Requests" }), {
        status: 429,
        headers: {
          "content-type": "application/json",
          "retry-after": "42",
        },
      });
    }
    return makeJsonResponse({ results: [{ value: 55 }] });
  }) as typeof fetch;

  try {
    const req1 = new NextRequest(
      "http://localhost:3000/api/openaq/locations/2860223/latest"
    );
    const res1 = await proxyOpenAQRequest(req1, "/locations/2860223/latest");
    assert.equal(res1.status, 429);
    assert.equal(res1.headers.get("retry-after"), "42");
    const errJson = (await res1.json()) as {
      retryAfterSeconds?: number;
      error?: string;
    };
    assert.equal(errJson.retryAfterSeconds, 42);
    assert.equal(JSON.stringify(errJson).includes("test-openaq-secret"), false);

    // Must NOT cache 429: subsequent request after upstream recovers hits upstream and returns 200
    failWith429 = false;
    const req2 = new NextRequest(
      "http://localhost:3000/api/openaq/locations/2860223/latest"
    );
    const req3 = new NextRequest(
      "http://localhost:3000/api/openaq/locations/2860223/latest"
    );
    // Concurrent req2 + req3 coalesce into 1 upstream call (total upstreamCount becomes 2)
    const [res2, res3] = await Promise.all([
      proxyOpenAQRequest(req2, "/locations/2860223/latest"),
      proxyOpenAQRequest(req3, "/locations/2860223/latest"),
    ]);
    assert.equal(res2.status, 200);
    assert.equal(res3.status, 200);
    assert.equal(upstreamCount, 2);

    // Subsequent request hits server cache (upstreamCount stays 2)
    const req4 = new NextRequest(
      "http://localhost:3000/api/openaq/locations/2860223/latest"
    );
    const res4 = await proxyOpenAQRequest(req4, "/locations/2860223/latest");
    assert.equal(res4.status, 200);
    assert.equal(upstreamCount, 2);
  } finally {
    globalThis.fetch = origFetch;
    if (origKey === undefined) {
      delete process.env.OPENAQ_API_KEY;
    } else {
      process.env.OPENAQ_API_KEY = origKey;
    }
    clearOpenAQServerCache();
  }
});

test("9 & 11. ApiClient honors AbortSignal cancellation, preserves other shared callers, and parses 429 retryAfterSeconds", async () => {
  const origFetch = globalThis.fetch;
  openaqClientLayer.clearCache();

  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    return await new Promise<Response>((resolve, reject) => {
      const timer = setTimeout(() => {
        resolve(
          makeJsonResponse(
            {
              error: "Rate limited",
              status: 429,
              retryAfterSeconds: 25,
            },
            { status: 429, headers: { "retry-after": "25" } }
          )
        );
      }, 40);

      init?.signal?.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          reject(new DOMException("Aborted", "AbortError"));
        },
        { once: true }
      );
    });
  }) as typeof fetch;

  try {
    const client = new ApiClient({ baseUrl: "/api/openaq", allowRelative: true });
    const controller = new AbortController();
    const pending = client.get("/locations/2860223/latest", {
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 5);

    await assert.rejects(
      () => pending,
      (err: unknown) => err instanceof DOMException && err.name === "AbortError"
    );

    // Non-aborted request receives ApiClientError with status 429 and retryAfterSeconds
    await assert.rejects(
      () => client.get("/locations/2860223/latest"),
      (err: unknown) =>
        err instanceof ApiClientError &&
        err.status === 429 &&
        err.retryAfterSeconds === 25
    );
  } finally {
    globalThis.fetch = origFetch;
  }

  // Test shared in-flight request: Caller A aborting does NOT fail Caller B
  let upstreamCount = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    upstreamCount += 1;
    await new Promise((r) => setTimeout(r, 25));
    const url = String(input);
    if (url.endsWith("/locations/777")) {
      return makeJsonResponse({ results: [makeMockLocation(777)] });
    }
    return makeJsonResponse({ results: [] });
  }) as typeof fetch;

  try {
    const abortA = new AbortController();
    const pA = openaqClientLayer.fetchStationById("openaq-777", {
      signal: abortA.signal,
    });
    const pB = openaqClientLayer.fetchStationById("openaq-777");
    abortA.abort();

    await assert.rejects(
      () => pA,
      (err: unknown) => err instanceof DOMException && err.name === "AbortError"
    );
    const stationB = await pB;
    assert.equal(stationB?.openaqLocationId, 777);
    assert.equal(upstreamCount, 2);
  } finally {
    globalThis.fetch = origFetch;
    openaqClientLayer.clearCache();
  }
});

test("12. Failed requests are cleaned up from in-flight map and can be retried later", async () => {
  const origFetch = globalThis.fetch;
  openaqClientLayer.clearCache();

  let shouldFail = true;
  let attempts = 0;

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    attempts += 1;
    await new Promise((r) => setTimeout(r, 10));
    const url = String(input);
    if (shouldFail) {
      return makeJsonResponse(
        { error: "Rate limited", status: 429, retryAfterSeconds: 10 },
        { status: 429, headers: { "retry-after": "10" } }
      );
    }
    if (url.endsWith("/locations/555")) {
      return makeJsonResponse({ results: [makeMockLocation(555)] });
    }
    return makeJsonResponse({
      results: [
        {
          sensorsId: 5551,
          locationsId: 555,
          value: 31.4,
          datetime: { utc: "2026-12-18T12:00:00Z" },
        },
      ],
    });
  }) as typeof fetch;

  try {
    // Two concurrent calls fail together cleanly
    const results = await Promise.allSettled([
      openaqClientLayer.fetchStationById("openaq-555"),
      openaqClientLayer.fetchStationById("openaq-555"),
    ]);
    assert.equal(results[0].status, "rejected");
    assert.equal(results[1].status, "rejected");
    assert.equal(attempts, 1);

    // Retry succeeds because failed in-flight entry was cleaned up
    shouldFail = false;
    const recovered = await openaqClientLayer.fetchStationById("openaq-555");
    assert.equal(recovered?.latestPm25, 31.4);
    assert.equal(attempts, 3); // location + latest
  } finally {
    globalThis.fetch = origFetch;
    openaqClientLayer.clearCache();
  }
});
