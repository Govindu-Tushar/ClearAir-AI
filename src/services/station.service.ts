import {
  DEMO_DATA_METADATA,
  DEMO_REFERENCE_TIMESTAMP,
  MOCK_CITIES,
  MOCK_STATIONS,
} from "@/data/mock/stations";
import {
  ApiClient,
  ApiClientError,
  apiClient,
  getActiveDataMode,
  getConfiguredAwsApiClient,
} from "@/lib/api-client";
import { resolveDemoAsync } from "@/lib/async-utils";
import { evaluateFreshness } from "@/lib/freshness";
import { openaqClientLayer } from "@/services/openaq-client.service";
import type { DataSourceMode } from "@/types/air-quality";
import type { FreshnessThresholds } from "@/types/measurement";
import type {
  MeasurementWithFreshness,
  Station,
  StationWithFreshness,
} from "@/types/station";

export interface StationQueryOptions {
  city?: string;
  thresholds?: Partial<FreshnessThresholds>;
  signal?: AbortSignal;
}

export interface StationService {
  readonly mode: DataSourceMode;
  readonly isDemo: boolean;
  readonly sourceMetadata: typeof DEMO_DATA_METADATA;
  getCities(options?: { signal?: AbortSignal }): Promise<string[]>;
  getStations(options?: StationQueryOptions): Promise<StationWithFreshness[]>;
  getStationById(
    stationId: string,
    options?: {
      thresholds?: Partial<FreshnessThresholds>;
      signal?: AbortSignal;
    }
  ): Promise<StationWithFreshness | undefined>;
}

export function enrichStationWithFreshness(
  station: Station,
  referenceClock: string | number,
  thresholds?: Partial<FreshnessThresholds>
): StationWithFreshness {
  const isValidReading = (v: number | null | undefined): v is number =>
    typeof v === "number" && Number.isFinite(v);

  const hasPm25 = isValidReading(station.latestPm25);
  const hasPm10 = isValidReading(station.latestPm10);
  // Upstream catalog timestamps (lastObservedAt) do NOT prove stored pollutant telemetry.
  // Stations with neither valid PM2.5 nor PM10 (nor valid latestMeasurements) are unavailable.
  const hasAnyValid =
    hasPm25 ||
    hasPm10 ||
    Boolean(
      station.latestMeasurements?.some(
        (m) => isValidReading(m.value) && !m.isMissing
      )
    );

  // Only fall back to station.lastObservedAt when pollutant-specific timestamp is undefined
  // (Demo stations) AND that pollutant actually has a valid numeric reading (0 is valid).
  // Missing pollutant channels (value === null) must never borrow another timestamp.
  const pm25ObservedAt = !hasPm25
    ? null
    : station.pm25ObservedAt !== undefined
      ? station.pm25ObservedAt
      : station.lastObservedAt;
  const pm10ObservedAt = !hasPm10
    ? null
    : station.pm10ObservedAt !== undefined
      ? station.pm10ObservedAt
      : station.lastObservedAt;

  const pm25Freshness = evaluateFreshness({
    observedAt: pm25ObservedAt,
    referenceClock,
    hasValidMeasurement: hasPm25,
    thresholds,
    isSimulated: station.isSimulated,
  });

  const pm10Freshness = evaluateFreshness({
    observedAt: pm10ObservedAt,
    referenceClock,
    hasValidMeasurement: hasPm10,
    thresholds,
    isSimulated: station.isSimulated,
  });

  const latestMeasurementsWithFreshness:
    | MeasurementWithFreshness[]
    | undefined = station.latestMeasurements?.map((m) => ({
    ...m,
    freshness: evaluateFreshness({
      observedAt: m.observedAt,
      referenceClock,
      hasValidMeasurement: isValidReading(m.value) && !m.isMissing,
      thresholds,
      isSimulated: m.isSimulated,
    }),
  }));

  return {
    ...station,
    pm25ObservedAt,
    pm10ObservedAt,
    freshness: evaluateFreshness({
      observedAt: station.lastObservedAt,
      referenceClock,
      hasValidMeasurement: hasAnyValid,
      thresholds,
      isSimulated: station.isSimulated,
    }),
    pm25Freshness,
    pm10Freshness,
    latestMeasurementsWithFreshness,
  };
}

export class DemoStationService implements StationService {
  readonly mode = "demo" as const;
  readonly isDemo = true;
  readonly sourceMetadata = DEMO_DATA_METADATA;

  async getCities(options?: { signal?: AbortSignal }): Promise<string[]> {
    return resolveDemoAsync(() => [...MOCK_CITIES], options?.signal, 40);
  }

  async getStations(
    options?: StationQueryOptions
  ): Promise<StationWithFreshness[]> {
    return resolveDemoAsync(() => {
      const city = options?.city;
      const filtered =
        !city || city === "All Cities"
          ? MOCK_STATIONS
          : MOCK_STATIONS.filter((s) => s.city === city);

      return filtered.map((station) =>
        enrichStationWithFreshness(
          station,
          DEMO_REFERENCE_TIMESTAMP,
          options?.thresholds
        )
      );
    }, options?.signal);
  }

  async getStationById(
    stationId: string,
    options?: {
      thresholds?: Partial<FreshnessThresholds>;
      signal?: AbortSignal;
    }
  ): Promise<StationWithFreshness | undefined> {
    return resolveDemoAsync(() => {
      const found = MOCK_STATIONS.find((s) => s.id === stationId);
      if (!found) return undefined;
      return enrichStationWithFreshness(
        found,
        DEMO_REFERENCE_TIMESTAMP,
        options?.thresholds
      );
    }, options?.signal);
  }
}

/**
 * Live API implementation connected to Next.js /api/openaq proxy routes.
 * Propagates ApiClientError on failure — NEVER falls back to mock data.
 */
export class ApiStationService implements StationService {
  readonly mode = "api" as const;
  readonly isDemo = false;
  readonly sourceMetadata = DEMO_DATA_METADATA;
  private readonly customClient?: ApiClient;

  constructor(client?: ApiClient) {
    this.customClient = client;
  }

  private get backendClient(): ApiClient | undefined {
    return this.customClient ?? getConfiguredAwsApiClient();
  }

  async getCities(options?: { signal?: AbortSignal }): Promise<string[]> {
    const client = this.backendClient;
    if (client) {
      return client.get<string[]>("/cities", {
        signal: options?.signal,
      });
    }
    const stations = await openaqClientLayer.fetchIndianStations({
      signal: options?.signal,
      enrichTopCount: 0,
    });
    const unique = Array.from(
      new Set(stations.map((s) => s.city).filter(Boolean))
    ).sort();
    return ["All Cities", ...unique];
  }

  async getStations(
    options?: StationQueryOptions
  ): Promise<StationWithFreshness[]> {
    const client = this.backendClient;
    if (client) {
      const city = options?.city;
      const query =
        city && city !== "All Cities"
          ? `?city=${encodeURIComponent(city)}`
          : "";
      const stations = await client.get<Station[]>(
        `/stations${query}`,
        { signal: options?.signal }
      );
      const now = Date.now();
      return stations.map((st) =>
        enrichStationWithFreshness(st, now, options?.thresholds)
      );
    }

    const stations = await openaqClientLayer.fetchIndianStations({
      city: options?.city,
      signal: options?.signal,
      enrichTopCount: 10,
    });
    const now = Date.now();
    return stations.map((station) =>
      enrichStationWithFreshness(station, now, options?.thresholds)
    );
  }

  async getStationById(
    stationId: string,
    options?: {
      thresholds?: Partial<FreshnessThresholds>;
      signal?: AbortSignal;
    }
  ): Promise<StationWithFreshness | undefined> {
    const client = this.backendClient;
    if (client) {
      try {
        const station = await client.get<Station>(
          `/stations/${encodeURIComponent(stationId)}`,
          { signal: options?.signal }
        );
        return enrichStationWithFreshness(
          station,
          Date.now(),
          options?.thresholds
        );
      } catch (err) {
        if (err instanceof ApiClientError && err.status === 404) {
          return undefined;
        }
        throw err;
      }
    }

    const station = await openaqClientLayer.fetchStationById(stationId, {
      signal: options?.signal,
    });
    if (!station) return undefined;
    return enrichStationWithFreshness(
      station,
      Date.now(),
      options?.thresholds
    );
  }
}

export function createStationService(
  mode: DataSourceMode = getActiveDataMode(),
  client?: ApiClient
): StationService {
  return mode === "api"
    ? new ApiStationService(client)
    : new DemoStationService();
}

const demoStationService = new DemoStationService();
const apiStationService = new ApiStationService();

export const stationService: StationService = {
  get mode() {
    return getActiveDataMode();
  },
  get isDemo() {
    return getActiveDataMode() === "demo";
  },
  sourceMetadata: DEMO_DATA_METADATA,
  getCities(options) {
    return (getActiveDataMode() === "api"
      ? apiStationService
      : demoStationService
    ).getCities(options);
  },
  getStations(options) {
    return (getActiveDataMode() === "api"
      ? apiStationService
      : demoStationService
    ).getStations(options);
  },
  getStationById(stationId, options) {
    return (getActiveDataMode() === "api"
      ? apiStationService
      : demoStationService
    ).getStationById(stationId, options);
  },
};

export { apiClient };
