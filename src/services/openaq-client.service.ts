import { computeSeriesStats } from "@/lib/air-quality";
import { ApiClient } from "@/lib/api-client";
import {
  isMicrogramsPerCubicMeter,
  mapParameterToPollutant,
  openaqAdapter,
} from "@/lib/openaq-adapter";
import type {
  DailyObservation,
  HourlyObservation,
  Measurement,
  PollutantCode,
  StationHistory,
} from "@/types/measurement";
import type {
  OpenAQLatestItem,
  OpenAQLocation,
  OpenAQMeasurement,
} from "@/types/openaq";
import type { Station } from "@/types/station";

export interface OpenAQPaginatedResponse<T> {
  meta?: {
    name?: string;
    page?: number;
    limit?: number;
    found?: number | string;
  };
  results?: T[];
}

export const DEFAULT_MAX_PAGINATION_PAGES = 100;

/**
 * Safely paginates OpenAQ location pages until a page returns fewer than `limit` items,
 * while deduplicating by location ID and guarding against infinite loops / rate limits.
 */
export async function fetchAllPaginatedLocations(
  fetchPage: (
    page: number,
    limit: number,
    signal?: AbortSignal
  ) => Promise<OpenAQPaginatedResponse<OpenAQLocation>>,
  options?: {
    limit?: number;
    batchSize?: number;
    maxPages?: number;
    signal?: AbortSignal;
  }
): Promise<OpenAQLocation[]> {
  const limit = options?.limit ?? 100;
  const batchSize = options?.batchSize ?? 3;
  const maxPages = options?.maxPages ?? DEFAULT_MAX_PAGINATION_PAGES;
  const deduped = new Map<number, OpenAQLocation>();

  const throwIfAborted = () => {
    if (options?.signal?.aborted) {
      throw new DOMException("The operation was aborted.", "AbortError");
    }
  };

  throwIfAborted();
  const firstPage = await fetchPage(1, limit, options?.signal);
  const firstResults = firstPage.results ?? [];
  for (const loc of firstResults) {
    deduped.set(loc.id, loc);
  }

  if (firstResults.length < limit) {
    return Array.from(deduped.values());
  }

  let nextPage = 2;
  while (nextPage <= maxPages) {
    throwIfAborted();
    const batchPages: number[] = [];
    for (let i = 0; i < batchSize && nextPage <= maxPages; i++) {
      batchPages.push(nextPage++);
    }

    const responses = await Promise.all(
      batchPages.map((p) => fetchPage(p, limit, options?.signal))
    );

    let reachedEnd = false;
    let addedInBatch = 0;
    for (const resp of responses) {
      const pageResults = resp.results ?? [];
      for (const loc of pageResults) {
        if (!deduped.has(loc.id)) {
          addedInBatch += 1;
        }
        deduped.set(loc.id, loc);
      }
      if (pageResults.length < limit) {
        reachedEnd = true;
      }
    }

    if (reachedEnd || addedInBatch === 0) {
      break;
    }
  }

  return Array.from(deduped.values());
}

/**
 * Computes a 7-day historical window anchored to `lastObservedAt` when it is
 * valid and within the last 7 days, or anchored to `nowMs` when missing/older.
 */
export function computeSevenDayWindow(
  lastObservedAt?: string | null,
  nowMs = Date.now()
): { endMs: number; startIso: string; endIso: string } {
  const sevenDaysMs = 7 * 24 * 3600 * 1000;
  const parsed = lastObservedAt ? Date.parse(lastObservedAt) : Number.NaN;
  const isRecentValid =
    !Number.isNaN(parsed) &&
    parsed <= nowMs &&
    nowMs - parsed <= sevenDaysMs;
  const endMs = isRecentValid ? parsed : nowMs;
  return {
    endMs,
    startIso: new Date(endMs - sevenDaysMs).toISOString(),
    endIso: new Date(endMs).toISOString(),
  };
}

export const openaqHttpClient = new ApiClient({
  baseUrl: "/api/openaq",
  allowRelative: true,
  timeoutMs: 20000,
});

function parseLocationId(stationId: string): number | null {
  if (/^\d+$/.test(stationId)) return Number(stationId);
  const match = /^openaq-(\d+)$/.exec(stationId);
  return match ? Number(match[1]) : null;
}

function toUtcHourKey(iso: string): string | null {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  const d = new Date(ms);
  d.setUTCMinutes(0, 0, 0);
  return d.toISOString();
}

function formatHourLabel(iso: string): {
  label: string;
  hourOfDay: number;
  dateKey: string;
} {
  const date = new Date(iso);
  const hourOfDay = Number(
    date.toLocaleString("en-US", {
      hour: "2-digit",
      hour12: false,
      timeZone: "Asia/Kolkata",
    })
  );
  const dateKey = date.toLocaleDateString("en-CA", {
    timeZone: "Asia/Kolkata",
  });
  const label = date.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "Asia/Kolkata",
  });
  return { label, hourOfDay: hourOfDay === 24 ? 0 : hourOfDay, dateKey };
}

export const LOCATIONS_CACHE_TTL_MS = 5 * 60 * 1000;
export const LATEST_CACHE_TTL_MS = 2 * 60 * 1000;
export const HISTORY_CACHE_TTL_MS = 5 * 60 * 1000;
export const MAX_OPENAQ_CONCURRENCY = 3;

interface CachedLatestEntry {
  fetchedAt: number;
  measurements: Measurement[];
}

interface CachedSensorSeriesEntry {
  fetchedAt: number;
  data: Map<string, number | null>;
}

async function awaitWithAbort<T>(
  promise: Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    throw new DOMException("The operation was aborted.", "AbortError");
  }

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(new DOMException("The operation was aborted.", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });

    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      }
    );
  });
}

class ConcurrencyLimiter {
  private activeCount = 0;
  private readonly queue: Array<{
    run: () => void;
    cancel: () => void;
  }> = [];

  constructor(private readonly maxConcurrent: number) {}

  run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) {
      return Promise.reject(
        new DOMException("The operation was aborted.", "AbortError")
      );
    }

    return new Promise<T>((resolve, reject) => {
      let started = false;
      let settled = false;

      const finish = (cb: () => void) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener("abort", onAbort);
        cb();
      };

      const execute = () => {
        if (signal?.aborted) {
          finish(() =>
            reject(new DOMException("The operation was aborted.", "AbortError"))
          );
          this.drain();
          return;
        }
        started = true;
        this.activeCount += 1;

        task().then(
          (val) => {
            this.activeCount -= 1;
            this.drain();
            finish(() => resolve(val));
          },
          (err) => {
            this.activeCount -= 1;
            this.drain();
            finish(() => reject(err));
          }
        );
      };

      const item = {
        run: execute,
        cancel: () => {
          finish(() =>
            reject(new DOMException("The operation was aborted.", "AbortError"))
          );
        },
      };

      const onAbort = () => {
        if (started) return;
        const idx = this.queue.indexOf(item);
        if (idx >= 0) {
          this.queue.splice(idx, 1);
        }
        item.cancel();
      };

      signal?.addEventListener("abort", onAbort, { once: true });

      if (this.activeCount < this.maxConcurrent) {
        execute();
      } else {
        this.queue.push(item);
      }
    });
  }

  private drain() {
    while (this.activeCount < this.maxConcurrent && this.queue.length > 0) {
      const next = this.queue.shift();
      next?.run();
    }
  }
}

export class OpenAQClientDataLayer {
  private locationCache: Map<number, OpenAQLocation> = new Map();
  private latestCache: Map<number, CachedLatestEntry> = new Map();
  private sensorSeriesCache: Map<string, CachedSensorSeriesEntry> = new Map();
  private inFlightRequests: Map<string, Promise<unknown>> = new Map();
  private readonly limiter = new ConcurrencyLimiter(MAX_OPENAQ_CONCURRENCY);
  private allLocationsFetchedAt = 0;
  private allStationsSnapshot: Station[] = [];

  clearCache() {
    this.locationCache.clear();
    this.latestCache.clear();
    this.sensorSeriesCache.clear();
    this.inFlightRequests.clear();
    this.allLocationsFetchedAt = 0;
    this.allStationsSnapshot = [];
  }

  private getValidLatest(
    locationId: number,
    nowMs = Date.now()
  ): Measurement[] | null {
    const entry = this.latestCache.get(locationId);
    if (!entry) return null;
    if (nowMs - entry.fetchedAt >= LATEST_CACHE_TTL_MS) {
      this.latestCache.delete(locationId);
      return null;
    }
    return entry.measurements;
  }

  private getValidSensorSeries(
    cacheKey: string,
    nowMs = Date.now()
  ): Map<string, number | null> | null {
    const entry = this.sensorSeriesCache.get(cacheKey);
    if (!entry) return null;
    if (nowMs - entry.fetchedAt >= HISTORY_CACHE_TTL_MS) {
      this.sensorSeriesCache.delete(cacheKey);
      return null;
    }
    return entry.data;
  }

  private dedupeInFlight<T>(
    key: string,
    task: () => Promise<T>,
    signal?: AbortSignal
  ): Promise<T> {
    if (signal?.aborted) {
      return Promise.reject(
        new DOMException("The operation was aborted.", "AbortError")
      );
    }

    let shared = this.inFlightRequests.get(key) as Promise<T> | undefined;
    if (!shared) {
      // Do not tie the shared upstream operation to a single caller's AbortSignal,
      // so one caller cancelling does not break other callers awaiting the same key.
      shared = task().finally(() => {
        this.inFlightRequests.delete(key);
      });
      this.inFlightRequests.set(key, shared);
    }

    return awaitWithAbort(shared, signal);
  }

  private getFromOpenAQ<T>(path: string, signal?: AbortSignal): Promise<T> {
    return this.dedupeInFlight<T>(
      `http:${path}`,
      () => this.limiter.run(() => openaqHttpClient.get<T>(path)),
      signal
    );
  }

  async fetchIndianStations(options?: {
    city?: string;
    signal?: AbortSignal;
    enrichTopCount?: number;
  }): Promise<Station[]> {
    const now = Date.now();
    const cacheValid =
      this.allStationsSnapshot.length > 0 &&
      now - this.allLocationsFetchedAt < LOCATIONS_CACHE_TTL_MS;

    if (!cacheValid) {
      await this.dedupeInFlight(
        "stations:indian-snapshot",
        async () => {
          const innerNow = Date.now();
          if (
            this.allStationsSnapshot.length > 0 &&
            innerNow - this.allLocationsFetchedAt < LOCATIONS_CACHE_TTL_MS
          ) {
            return;
          }

          const rawLocations = await fetchAllPaginatedLocations(
            (page, limit, innerSignal) =>
              this.getFromOpenAQ<OpenAQPaginatedResponse<OpenAQLocation>>(
                `/locations?iso=IN&limit=${limit}&page=${page}`,
                innerSignal
              ),
            { limit: 100, batchSize: MAX_OPENAQ_CONCURRENCY }
          );

          this.locationCache.clear();
          for (const loc of rawLocations) {
            this.locationCache.set(loc.id, loc);
          }

          // Sort most recently active stations first, prioritizing PM2.5/PM10 monitors
          rawLocations.sort((a, b) => {
            const ta = a.datetimeLast?.utc ? Date.parse(a.datetimeLast.utc) : 0;
            const tb = b.datetimeLast?.utc ? Date.parse(b.datetimeLast.utc) : 0;
            if (tb !== ta) return tb - ta;
            return (b.sensors?.length ?? 0) - (a.sensors?.length ?? 0);
          });

          this.allStationsSnapshot = rawLocations.map((loc) =>
            openaqAdapter.normalizeLocation(loc)
          );
          this.allLocationsFetchedAt = Date.now();
        },
        options?.signal
      );
    }

    // Enrich top active stations (with PM2.5 or PM10 sensors) using /locations/{id}/latest
    const enrichCount = options?.enrichTopCount ?? 8;
    const candidateStations = this.allStationsSnapshot
      .filter((s) => s.lastObservedAt && (s.sensors?.length ?? 0) > 0)
      .slice(0, enrichCount);

    await Promise.all(
      candidateStations.map(async (st) => {
        if (!st.openaqLocationId) return;
        if (this.getValidLatest(st.openaqLocationId)) return;
        try {
          await this.fetchLatestForLocation(st.openaqLocationId, {
            signal: options?.signal,
          });
        } catch (err) {
          if (err instanceof DOMException && err.name === "AbortError") {
            throw err;
          }
          // Preserve partial station availability if a single station's /latest fails
        }
      })
    );

    const enriched = this.allStationsSnapshot.map((st) =>
      this.mergeLatestIntoStation(st)
    );

    if (!options?.city || options.city === "All Cities") {
      return enriched;
    }
    return enriched.filter((s) => s.city === options.city);
  }

  async fetchStationById(
    stationId: string,
    options?: { signal?: AbortSignal }
  ): Promise<Station | undefined> {
    const locationId = parseLocationId(stationId);
    if (!locationId) return undefined;

    return this.dedupeInFlight(
      `station-detail:${locationId}`,
      async () => {
        let location = this.locationCache.get(locationId);
        if (!location) {
          const resp = await this.getFromOpenAQ<
            OpenAQPaginatedResponse<OpenAQLocation>
          >(`/locations/${locationId}`);
          location = resp.results?.[0];
          if (!location) return undefined;
          this.locationCache.set(locationId, location);
        }

        if (!this.getValidLatest(locationId)) {
          await this.fetchLatestForLocation(locationId);
        }

        const baseStation = openaqAdapter.normalizeLocation(location);
        return this.mergeLatestIntoStation(baseStation);
      },
      options?.signal
    );
  }

  async fetchLatestForLocation(
    locationId: number,
    options?: { signal?: AbortSignal; forceRefresh?: boolean }
  ): Promise<Measurement[]> {
    if (!options?.forceRefresh) {
      const cached = this.getValidLatest(locationId);
      if (cached) return cached;
    }

    return this.dedupeInFlight(
      `latest:${locationId}`,
      async () => {
        let location = this.locationCache.get(locationId);
        if (!location) {
          const locResp = await this.getFromOpenAQ<
            OpenAQPaginatedResponse<OpenAQLocation>
          >(`/locations/${locationId}`);
          location = locResp.results?.[0];
          if (location) {
            this.locationCache.set(locationId, location);
          }
        }

        const latestResp = await this.getFromOpenAQ<
          OpenAQPaginatedResponse<OpenAQLatestItem>
        >(`/locations/${locationId}/latest`);

        if (!location) return [];

        const normalized = (latestResp.results ?? [])
          .map((item) => openaqAdapter.normalizeLatestItem(item, location!))
          .filter((m): m is Measurement => m !== null);

        this.latestCache.set(locationId, {
          fetchedAt: Date.now(),
          measurements: normalized,
        });
        return normalized;
      },
      options?.signal
    );
  }

  private mergeLatestIntoStation(station: Station): Station {
    if (!station.openaqLocationId) return station;
    const latest = this.getValidLatest(station.openaqLocationId);
    if (!latest || latest.length === 0) return station;

    const pm25 = latest.find(
      (m) => m.pollutant === "pm25" && m.isUnitCompatible !== false
    );
    const pm10 = latest.find(
      (m) => m.pollutant === "pm10" && m.isUnitCompatible !== false
    );

    const latestTimes = latest
      .map((m) => m.observedAt)
      .filter(Boolean)
      .sort((a, b) => Date.parse(b) - Date.parse(a));

    return {
      ...station,
      latestPm25: pm25 ? pm25.value : station.latestPm25,
      latestPm10: pm10 ? pm10.value : station.latestPm10,
      pm25ObservedAt: pm25?.observedAt ?? station.pm25ObservedAt ?? null,
      pm10ObservedAt: pm10?.observedAt ?? station.pm10ObservedAt ?? null,
      lastObservedAt: latestTimes[0] ?? station.lastObservedAt,
      latestMeasurements: latest,
    };
  }

  async fetchStationHistory(
    stationId: string,
    options?: {
      signal?: AbortSignal;
      pollutants?: PollutantCode[];
      nowMs?: number;
    }
  ): Promise<StationHistory> {
    const station = await this.fetchStationById(stationId, {
      signal: options?.signal,
    });
    if (!station || !station.openaqLocationId) {
      throw new Error(`OpenAQ location not found for station: ${stationId}`);
    }

    const location = this.locationCache.get(station.openaqLocationId);
    const sensors = station.sensors ?? [];

    const pm25Sensor = sensors.find(
      (s) =>
        s.mappedPollutant === "pm25" && isMicrogramsPerCubicMeter(s.unit)
    );
    const pm10Sensor = sensors.find(
      (s) =>
        s.mappedPollutant === "pm10" && isMicrogramsPerCubicMeter(s.unit)
    );

    // Quantize fallback clock to 5-minute buckets so repeated history queries
    // share stable startIso/endIso cache keys when lastObservedAt is missing/stale.
    const rawNow = options?.nowMs ?? Date.now();
    const bucketedNow =
      Math.ceil(rawNow / HISTORY_CACHE_TTL_MS) * HISTORY_CACHE_TTL_MS;
    const {
      endMs: validAnchorMs,
      startIso,
      endIso,
    } = computeSevenDayWindow(station.lastObservedAt, bucketedNow);
    const windowStartMs = Date.parse(startIso);

    const requestedPollutants = options?.pollutants;

    const isSensorAvailableForWindow = (
      sensor: typeof pm25Sensor,
      latestVal: number | null,
      observedAt: string | null | undefined
    ): boolean => {
      if (!sensor?.openaqSensorId) return false;
      const effectiveObservedAt = observedAt ?? sensor.lastObservedAt ?? null;
      if (effectiveObservedAt === null && latestVal === null) {
        return false;
      }
      if (effectiveObservedAt) {
        const obsMs = Date.parse(effectiveObservedAt);
        if (!Number.isNaN(obsMs) && obsMs < windowStartMs) {
          return false;
        }
      }
      return true;
    };

    const fetchSensorSeries = async (
      pollutantCode: PollutantCode,
      sensor: typeof pm25Sensor,
      latestVal: number | null,
      observedAt: string | null | undefined
    ): Promise<Map<string, number | null>> => {
      if (!sensor?.openaqSensorId) {
        return new Map<string, number | null>();
      }

      const sensorId = sensor.openaqSensorId;
      const cacheKey = `${sensorId}:${startIso}:${endIso}`;
      const cached = this.getValidSensorSeries(cacheKey);
      if (cached) {
        return cached;
      }

      const isExplicitlyRequested =
        !requestedPollutants || requestedPollutants.includes(pollutantCode);
      if (!isExplicitlyRequested) {
        return new Map<string, number | null>();
      }

      if (!isSensorAvailableForWindow(sensor, latestVal, observedAt)) {
        return new Map<string, number | null>();
      }

      const resp = await this.getFromOpenAQ<
        OpenAQPaginatedResponse<OpenAQMeasurement>
      >(
        `/sensors/${sensorId}/measurements?datetime_from=${encodeURIComponent(startIso)}&datetime_to=${encodeURIComponent(endIso)}&limit=168`,
        options?.signal
      );

      const map = new Map<string, number | null>();
      for (const raw of resp.results ?? []) {
        const normalized = openaqAdapter.normalizeMeasurement(raw, {
          stationId: station.id,
          location: location ?? { id: station.openaqLocationId! },
          sensorId,
        });
        if (!normalized.isUnitCompatible) continue;
        const mapped = mapParameterToPollutant(
          normalized.originalParameter ?? String(normalized.pollutant)
        );
        if (mapped === "other") continue;

        const key = toUtcHourKey(normalized.observedAt);
        if (!key) continue;
        map.set(key, normalized.value);
      }

      this.sensorSeriesCache.set(cacheKey, {
        fetchedAt: Date.now(),
        data: map,
      });

      return map;
    };

    const [pm25Map, pm10Map] = await Promise.all([
      fetchSensorSeries(
        "pm25",
        pm25Sensor,
        station.latestPm25,
        station.pm25ObservedAt
      ),
      fetchSensorSeries(
        "pm10",
        pm10Sensor,
        station.latestPm10,
        station.pm10ObservedAt
      ),
    ]);

    // Build contiguous 168-hour UTC grid so missing hours remain explicit null gaps
    const endHourDate = new Date(validAnchorMs);
    endHourDate.setUTCMinutes(0, 0, 0);
    const endHourMs = endHourDate.getTime();
    const hourly: HourlyObservation[] = [];

    for (let i = 167; i >= 0; i--) {
      const slotMs = endHourMs - i * 3600 * 1000;
      const slotIso = new Date(slotMs).toISOString();
      const { label, hourOfDay, dateKey } = formatHourLabel(slotIso);
      const pm25Val = pm25Map.has(slotIso) ? (pm25Map.get(slotIso) ?? null) : null;
      const pm10Val = pm10Map.has(slotIso) ? (pm10Map.get(slotIso) ?? null) : null;

      hourly.push({
        timestamp: slotIso,
        label,
        hourOfDay,
        dateKey,
        pm25: pm25Val,
        pm10: pm10Val,
        isMissingPm25: pm25Val === null,
        isMissingPm10: pm10Val === null,
      });
    }

    const byDay = new Map<string, HourlyObservation[]>();
    for (const obs of hourly) {
      const list = byDay.get(obs.dateKey) ?? [];
      list.push(obs);
      byDay.set(obs.dateKey, list);
    }

    const daily: DailyObservation[] = [];
    for (const [dateKey, records] of byDay.entries()) {
      const pm25Stats = computeSeriesStats(records.map((r) => r.pm25));
      const pm10Stats = computeSeriesStats(records.map((r) => r.pm10));
      const anyMissing = records.filter(
        (r) => r.isMissingPm25 || r.isMissingPm10
      ).length;
      const displayDate = new Date(
        `${dateKey}T12:00:00+05:30`
      ).toLocaleDateString("en-US", { month: "short", day: "numeric" });

      daily.push({
        dateKey,
        label: displayDate,
        pm25Avg: pm25Stats.avg,
        pm25Min: pm25Stats.min,
        pm25Max: pm25Stats.max,
        pm10Avg: pm10Stats.avg,
        pm10Min: pm10Stats.min,
        pm10Max: pm10Stats.max,
        completenessPercent: Math.round(
          ((records.length - anyMissing) / records.length) * 100
        ),
        missingHoursCount: anyMissing,
      });
    }

    return {
      stationId: station.id,
      hourly,
      daily,
    };
  }
}

export const openaqClientLayer = new OpenAQClientDataLayer();
