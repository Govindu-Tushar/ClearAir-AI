import {
  MOCK_LATEST_MEASUREMENTS,
  MOCK_STATION_HISTORIES,
} from "@/data/mock/measurements";
import { POLLUTANTS } from "@/lib/air-quality";
import {
  ApiClient,
  getActiveDataMode,
  getConfiguredAwsApiClient,
} from "@/lib/api-client";
import { resolveDemoAsync } from "@/lib/async-utils";
import { openaqClientLayer } from "@/services/openaq-client.service";
import { stationService } from "@/services/station.service";
import type { DataSourceMode } from "@/types/air-quality";
import type {
  AggregateSeriesPoint,
  HourlyObservation,
  Measurement,
  Pollutant,
  PollutantCode,
  StationHistory,
} from "@/types/measurement";

export interface StationHistoryQueryOptions {
  signal?: AbortSignal;
  pollutants?: PollutantCode[];
  from?: string;
  to?: string;
  hours?: number;
}

function toCanonicalUtcHourKey(iso: string): string | null {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  const d = new Date(ms);
  d.setUTCMinutes(0, 0, 0);
  return d.toISOString();
}

function formatIstAggregateLabel(iso: string, rangeHours: 6 | 24 | 168): string {
  const date = new Date(iso);
  const full = date.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "Asia/Kolkata",
  });
  return rangeHours === 168
    ? full
    : full.split(", ").slice(-1)[0] ?? full;
}

/**
 * Aligns multiple station histories onto a continuous canonical UTC hourly grid
 * anchored to the latest observed UTC hour across all stations.
 */
export function aggregateStationHistoriesByTimestamp(
  histories: StationHistory[],
  rangeHours: 6 | 24 | 168
): AggregateSeriesPoint[] {
  if (histories.length === 0) return [];

  let maxHourMs = -1;
  const labelByHourKey = new Map<string, string>();

  const stationSlotMaps = histories.map((h) => {
    const map = new Map<string, HourlyObservation>();
    for (const obs of h.hourly) {
      const key = toCanonicalUtcHourKey(obs.timestamp);
      if (!key) continue;
      map.set(key, obs);
      if (obs.label && !labelByHourKey.has(key)) {
        labelByHourKey.set(key, obs.label);
      }
      const ms = Date.parse(key);
      if (!Number.isNaN(ms) && ms > maxHourMs) {
        maxHourMs = ms;
      }
    }
    return map;
  });

  if (maxHourMs < 0) return [];

  const startHourMs = maxHourMs - (rangeHours - 1) * 3600 * 1000;
  const points: AggregateSeriesPoint[] = [];

  for (let i = 0; i < rangeHours; i++) {
    const slotKey = new Date(startHourMs + i * 3600 * 1000).toISOString();

    const pm25Values: number[] = [];
    const pm10Values: number[] = [];
    let missingCount = 0;

    for (const slotMap of stationSlotMaps) {
      const slot = slotMap.get(slotKey);
      if (!slot || (slot.pm25 === null && slot.pm10 === null)) {
        missingCount += 1;
        continue;
      }
      if (slot.pm25 !== null && !Number.isNaN(slot.pm25)) {
        pm25Values.push(slot.pm25);
      }
      if (slot.pm10 !== null && !Number.isNaN(slot.pm10)) {
        pm10Values.push(slot.pm10);
      }
    }

    const pm25Avg =
      pm25Values.length > 0
        ? Number(
            (
              pm25Values.reduce((a, b) => a + b, 0) / pm25Values.length
            ).toFixed(1)
          )
        : null;
    const pm10Avg =
      pm10Values.length > 0
        ? Number(
            (
              pm10Values.reduce((a, b) => a + b, 0) / pm10Values.length
            ).toFixed(1)
          )
        : null;

    const existingLabel = labelByHourKey.get(slotKey);
    const label = existingLabel
      ? rangeHours === 168
        ? existingLabel
        : existingLabel.split(", ").slice(-1)[0] ?? existingLabel
      : formatIstAggregateLabel(slotKey, rangeHours);

    points.push({
      timestamp: slotKey,
      label,
      pm25: pm25Avg,
      pm10: pm10Avg,
      reportingStations: histories.length - missingCount,
      missingCount,
    });
  }

  return points;
}

export interface MeasurementService {
  readonly mode: DataSourceMode;
  getPollutants(options?: { signal?: AbortSignal }): Promise<Pollutant[]>;
  getPollutant(code: PollutantCode): Pollutant;
  getLatestMeasurements(options?: {
    stationId?: string;
    signal?: AbortSignal;
  }): Promise<Measurement[]>;
  getStationHistory(
    stationId: string,
    options?: StationHistoryQueryOptions
  ): Promise<StationHistory>;
  getAggregateTimeSeries(
    city: string,
    rangeHours: 6 | 24 | 168,
    options?: { signal?: AbortSignal }
  ): Promise<AggregateSeriesPoint[]>;
}

export class DemoMeasurementService implements MeasurementService {
  readonly mode = "demo" as const;

  async getPollutants(options?: {
    signal?: AbortSignal;
  }): Promise<Pollutant[]> {
    return resolveDemoAsync(
      () => Object.values(POLLUTANTS),
      options?.signal,
      20
    );
  }

  getPollutant(code: PollutantCode): Pollutant {
    return POLLUTANTS[code];
  }

  async getLatestMeasurements(options?: {
    stationId?: string;
    signal?: AbortSignal;
  }): Promise<Measurement[]> {
    return resolveDemoAsync(() => {
      if (!options?.stationId) return MOCK_LATEST_MEASUREMENTS;
      return MOCK_LATEST_MEASUREMENTS.filter(
        (m) => m.stationId === options.stationId
      );
    }, options?.signal);
  }

  async getStationHistory(
    stationId: string,
    options?: StationHistoryQueryOptions
  ): Promise<StationHistory> {
    return resolveDemoAsync(() => {
      const history = MOCK_STATION_HISTORIES[stationId];
      if (!history) {
        throw new Error(`Demo history not found for station: ${stationId}`);
      }
      return history;
    }, options?.signal);
  }

  async getAggregateTimeSeries(
    city: string,
    rangeHours: 6 | 24 | 168,
    options?: { signal?: AbortSignal }
  ): Promise<AggregateSeriesPoint[]> {
    const stations = await stationService.getStations({
      city,
      signal: options?.signal,
    });
    if (stations.length === 0) return [];

    const firstHistory = MOCK_STATION_HISTORIES[stations[0].id];
    if (!firstHistory) return [];

    const totalLen = firstHistory.hourly.length;
    const startIdx = Math.max(0, totalLen - rangeHours);
    const points: AggregateSeriesPoint[] = [];

    for (let idx = startIdx; idx < totalLen; idx++) {
      const refSlot = firstHistory.hourly[idx];
      const pm25Values: number[] = [];
      const pm10Values: number[] = [];
      let missingCount = 0;

      for (const station of stations) {
        const slot = MOCK_STATION_HISTORIES[station.id]?.hourly[idx];
        if (!slot) continue;
        if (slot.pm25 !== null) {
          pm25Values.push(slot.pm25);
        } else {
          missingCount += 1;
        }
        if (slot.pm10 !== null) {
          pm10Values.push(slot.pm10);
        }
      }

      const pm25Avg =
        pm25Values.length > 0
          ? Number(
              (
                pm25Values.reduce((a, b) => a + b, 0) / pm25Values.length
              ).toFixed(1)
            )
          : null;
      const pm10Avg =
        pm10Values.length > 0
          ? Number(
              (
                pm10Values.reduce((a, b) => a + b, 0) / pm10Values.length
              ).toFixed(1)
            )
          : null;

      points.push({
        timestamp: refSlot.timestamp,
        label:
          rangeHours === 168
            ? refSlot.label
            : refSlot.label.split(", ").slice(-1)[0] ?? refSlot.label,
        pm25: pm25Avg,
        pm10: pm10Avg,
        reportingStations: pm25Values.length,
        missingCount,
      });
    }

    return points;
  }
}

export class ApiMeasurementService implements MeasurementService {
  readonly mode = "api" as const;
  private readonly customClient?: ApiClient;

  constructor(client?: ApiClient) {
    this.customClient = client;
  }

  private get backendClient(): ApiClient | undefined {
    return this.customClient ?? getConfiguredAwsApiClient();
  }

  async getPollutants(options?: {
    signal?: AbortSignal;
  }): Promise<Pollutant[]> {
    if (this.customClient) {
      return this.customClient.get<Pollutant[]>("/pollutants", {
        signal: options?.signal,
      });
    }
    return Object.values(POLLUTANTS);
  }

  getPollutant(code: PollutantCode): Pollutant {
    return POLLUTANTS[code];
  }

  async getLatestMeasurements(options?: {
    stationId?: string;
    signal?: AbortSignal;
  }): Promise<Measurement[]> {
    const client = this.backendClient;
    if (client) {
      const query = options?.stationId
        ? `?stationId=${encodeURIComponent(options.stationId)}`
        : "";
      return client.get<Measurement[]>(
        `/measurements/latest${query}`,
        { signal: options?.signal }
      );
    }

    if (options?.stationId) {
      const st = await openaqClientLayer.fetchStationById(options.stationId, {
        signal: options?.signal,
      });
      return st?.latestMeasurements ?? [];
    }

    const stations = await openaqClientLayer.fetchIndianStations({
      signal: options?.signal,
      enrichTopCount: 8,
    });
    return stations.flatMap((s) => s.latestMeasurements ?? []);
  }

  async getStationHistory(
    stationId: string,
    options?: StationHistoryQueryOptions
  ): Promise<StationHistory> {
    const client = this.backendClient;
    if (client) {
      const params = new URLSearchParams();
      if (options?.pollutants && options.pollutants.length > 0) {
        params.set("pollutants", options.pollutants.join(","));
      }
      if (options?.from) {
        params.set("from", options.from);
      }
      if (options?.to) {
        params.set("to", options.to);
      }
      if (options?.hours !== undefined) {
        params.set("hours", String(options.hours));
      }
      const queryString = params.toString();
      return client.get<StationHistory>(
        `/stations/${encodeURIComponent(stationId)}/history${queryString ? `?${queryString}` : ""}`,
        { signal: options?.signal }
      );
    }
    return openaqClientLayer.fetchStationHistory(stationId, {
      signal: options?.signal,
      pollutants: options?.pollutants,
    });
  }

  async getAggregateTimeSeries(
    city: string,
    rangeHours: 6 | 24 | 168,
    options?: { signal?: AbortSignal }
  ): Promise<AggregateSeriesPoint[]> {
    const client = this.backendClient;
    if (client) {
      return client.get<AggregateSeriesPoint[]>(
        `/measurements/aggregate?city=${encodeURIComponent(city)}&rangeHours=${rangeHours}`,
        { signal: options?.signal }
      );
    }

    const stations = await openaqClientLayer.fetchIndianStations({
      city,
      signal: options?.signal,
      enrichTopCount: 5,
    });

    const active = stations
      .filter((s) => s.latestPm25 !== null || s.latestPm10 !== null)
      .slice(0, 4);

    if (active.length === 0) return [];

    const histories = await Promise.all(
      active.map((st) =>
        openaqClientLayer.fetchStationHistory(st.id, {
          signal: options?.signal,
        })
      )
    );

    return aggregateStationHistoriesByTimestamp(histories, rangeHours);
  }
}

export function createMeasurementService(
  mode: DataSourceMode = getActiveDataMode(),
  client?: ApiClient
): MeasurementService {
  return mode === "api"
    ? new ApiMeasurementService(client)
    : new DemoMeasurementService();
}

const demoMeasurementService = new DemoMeasurementService();
const apiMeasurementService = new ApiMeasurementService();

export const measurementService: MeasurementService = {
  get mode() {
    return getActiveDataMode();
  },
  getPollutants(options) {
    return (getActiveDataMode() === "api"
      ? apiMeasurementService
      : demoMeasurementService
    ).getPollutants(options);
  },
  getPollutant(code) {
    return (getActiveDataMode() === "api"
      ? apiMeasurementService
      : demoMeasurementService
    ).getPollutant(code);
  },
  getLatestMeasurements(options) {
    return (getActiveDataMode() === "api"
      ? apiMeasurementService
      : demoMeasurementService
    ).getLatestMeasurements(options);
  },
  getStationHistory(stationId, options) {
    return (getActiveDataMode() === "api"
      ? apiMeasurementService
      : demoMeasurementService
    ).getStationHistory(stationId, options);
  },
  getAggregateTimeSeries(city, rangeHours, options) {
    return (getActiveDataMode() === "api"
      ? apiMeasurementService
      : demoMeasurementService
    ).getAggregateTimeSeries(city, rangeHours, options);
  },
};
