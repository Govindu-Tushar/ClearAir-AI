import { UpdateCommand } from "@aws-sdk/lib-dynamodb";
import type { ScheduledEvent } from "aws-lambda";
import {
  isMicrogramsPerCubicMeter,
  mapParameterToPollutant,
  openaqAdapter,
} from "../../../src/lib/openaq-adapter";
import {
  computeSevenDayWindow,
  fetchAllPaginatedLocations,
  type OpenAQPaginatedResponse,
} from "../../../src/services/openaq-client.service";
import type { Measurement, PollutantCode } from "../../../src/types/measurement";
import type {
  OpenAQLatestItem,
  OpenAQLocation,
  OpenAQMeasurement,
} from "../../../src/types/openaq";
import type { Station } from "../../../src/types/station";
import { getDynamoDocClient, type AwsClientLike } from "../lib/aws-clients";
import {
  batchWriteIdempotent,
  DEFAULT_COUNTRY_CODE,
  DEFAULT_TTL_DAYS,
  measurementToDynamoItem,
  normalizeCityName,
  queryAllPages,
  stationToDynamoItem,
  toObservedAtSortKey,
} from "../lib/dynamo-keys";
import {
  OpenAQIngestClient,
  OpenAQUpstreamError,
} from "../lib/openaq-fetcher";
import { getOpenAQSecret } from "../lib/secrets";

export interface IngestionExecutionSummary {
  status: "ok" | "partial_success" | "partial_rate_limited";
  ingestedAt: string;
  catalogLocationsCount: number;
  targetEnrichCount: number;
  enrichedStationsCount: number;
  stationsWritten: number;
  stationsCatalogUpdated: number;
  measurementsWritten: number;
  stationsUnprocessedCount: number;
  measurementsUnprocessedCount: number;
  rateLimited: boolean;
  retryAfterSeconds?: number;
  failedStations: Array<{ stationId: string; reason: string }>;
}

export interface IngestDependencies {
  ddb?: AwsClientLike;
  secretsClient?: AwsClientLike;
  fetcher?: typeof fetch;
  now?: () => number;
  stationsTableName?: string;
  measurementsTableName?: string;
  targetStationCount?: number;
  ttlDays?: number;
}

function isNewerOrEqualTimestamp(
  candidate?: string | null,
  existing?: string | null
): boolean {
  if (!candidate) return false;
  if (!existing) return true;
  const cMs = Date.parse(candidate);
  const eMs = Date.parse(existing);
  if (Number.isNaN(cMs)) return false;
  if (Number.isNaN(eMs)) return true;
  return cMs >= eMs;
}

function mergeLatestMeasurementsIntoStation(
  station: Station,
  latest: Measurement[]
): Station {
  if (latest.length === 0) return station;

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

function mergeWithExistingStationTelemetry(
  incoming: Station,
  existing?: Record<string, unknown>
): Station {
  if (!existing) return incoming;

  const existingPm25 =
    typeof existing.latestPm25 === "number" ? existing.latestPm25 : null;
  const existingPm10 =
    typeof existing.latestPm10 === "number" ? existing.latestPm10 : null;
  const existingPm25At =
    typeof existing.pm25ObservedAt === "string" ? existing.pm25ObservedAt : null;
  const existingPm10At =
    typeof existing.pm10ObservedAt === "string" ? existing.pm10ObservedAt : null;
  const existingLastAt =
    typeof existing.lastObservedAt === "string" ? existing.lastObservedAt : "";

  const keepExistingPm25 =
    existingPm25 !== null &&
    (incoming.latestPm25 === null ||
      !isNewerOrEqualTimestamp(incoming.pm25ObservedAt, existingPm25At));
  const keepExistingPm10 =
    existingPm10 !== null &&
    (incoming.latestPm10 === null ||
      !isNewerOrEqualTimestamp(incoming.pm10ObservedAt, existingPm10At));

  const useExistingLastAt =
    Boolean(existingLastAt) &&
    !isNewerOrEqualTimestamp(incoming.lastObservedAt, existingLastAt);

  return {
    ...incoming,
    latestPm25: keepExistingPm25 ? existingPm25 : incoming.latestPm25,
    pm25ObservedAt: keepExistingPm25 ? existingPm25At : incoming.pm25ObservedAt,
    latestPm10: keepExistingPm10 ? existingPm10 : incoming.latestPm10,
    pm10ObservedAt: keepExistingPm10 ? existingPm10At : incoming.pm10ObservedAt,
    lastObservedAt: useExistingLastAt ? existingLastAt : incoming.lastObservedAt,
  };
}

function isChannelRecentForWindow(
  observedAt: string | null | undefined,
  latestValue: number | null,
  windowStartMs: number
): boolean {
  if (observedAt === null && latestValue === null) {
    return false;
  }
  if (observedAt) {
    const ms = Date.parse(observedAt);
    if (!Number.isNaN(ms) && ms < windowStartMs) {
      return false;
    }
  }
  return true;
}

async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  let index = 0;
  const runners = Array.from(
    { length: Math.min(concurrency, items.length) },
    async () => {
      while (index < items.length) {
        const current = items[index++];
        await worker(current);
      }
    }
  );
  await Promise.all(runners);
}

/**
 * Selects up to `targetCount` recently active stations for telemetry enrichment while
 * balancing PM2.5 and PM10 coverage within the fixed request budget.
 * - Prefers recently active dual PM2.5+PM10 stations, then PM10-equipped stations,
 *   up to half of `targetCount` so PM10 coverage is not crowded out by PM2.5-only feeds.
 * - Fills the remaining slots with the freshest remaining active stations.
 * - Never exceeds `targetCount`.
 */
export function selectPriorityIngestionTargets(
  stations: Station[],
  targetCount: number
): Station[] {
  const eligible = stations
    .filter((s) => Boolean(s.lastObservedAt) && (s.sensors?.length ?? 0) > 0)
    .sort((a, b) => {
      const ta = a.lastObservedAt ? Date.parse(a.lastObservedAt) : 0;
      const tb = b.lastObservedAt ? Date.parse(b.lastObservedAt) : 0;
      if (tb !== ta) return tb - ta;
      return (b.sensors?.length ?? 0) - (a.sensors?.length ?? 0);
    });

  if (eligible.length <= targetCount) {
    return eligible;
  }

  const hasPollutantSensor = (st: Station, code: PollutantCode) =>
    Boolean(
      st.sensors?.some(
        (s) => s.mappedPollutant === code && isMicrogramsPerCubicMeter(s.unit)
      )
    );

  const dualStations = eligible.filter(
    (s) => hasPollutantSensor(s, "pm25") && hasPollutantSensor(s, "pm10")
  );
  const pm10OnlyStations = eligible.filter(
    (s) => !hasPollutantSensor(s, "pm25") && hasPollutantSensor(s, "pm10")
  );

  const pm10PriorityCap = Math.ceil(targetCount / 2);
  const selected: Station[] = [];
  const selectedIds = new Set<string>();

  for (const candidate of [...dualStations, ...pm10OnlyStations]) {
    if (selected.length >= pm10PriorityCap) break;
    if (!selectedIds.has(candidate.id)) {
      selected.push(candidate);
      selectedIds.add(candidate.id);
    }
  }

  for (const candidate of eligible) {
    if (selected.length >= targetCount) break;
    if (!selectedIds.has(candidate.id)) {
      selected.push(candidate);
      selectedIds.add(candidate.id);
    }
  }

  // Keep output ordered by recency
  selected.sort((a, b) => {
    const ta = a.lastObservedAt ? Date.parse(a.lastObservedAt) : 0;
    const tb = b.lastObservedAt ? Date.parse(b.lastObservedAt) : 0;
    if (tb !== ta) return tb - ta;
    return (b.sensors?.length ?? 0) - (a.sensors?.length ?? 0);
  });

  return selected;
}

export async function runOpenAQIngestion(
  deps: IngestDependencies = {}
): Promise<IngestionExecutionSummary> {
  const nowFn = deps.now ?? Date.now;
  const ingestedAt = new Date(nowFn()).toISOString();
  const stationsTable =
    deps.stationsTableName ||
    process.env.STATIONS_TABLE ||
    "ClearAirStations";
  const measurementsTable =
    deps.measurementsTableName ||
    process.env.MEASUREMENTS_TABLE ||
    "ClearAirMeasurements";
  const targetCount = Math.max(
    1,
    Math.min(
      deps.targetStationCount ??
        Number(process.env.INGESTION_TARGET_COUNT || 30),
      100
    )
  );
  const ttlDays = Math.max(
    7,
    deps.ttlDays ?? Number(process.env.MEASUREMENT_TTL_DAYS || DEFAULT_TTL_DAYS)
  );

  const ddb = deps.ddb ?? getDynamoDocClient();
  const secret = await getOpenAQSecret({ secretsClient: deps.secretsClient });
  const openaq = new OpenAQIngestClient({
    baseUrl: secret.baseUrl,
    apiKey: secret.apiKey,
    fetcher: deps.fetcher,
    maxConcurrency: 3,
  });

  // 1. Retrieve paginated Indian stations (iso=IN)
  const rawLocations = await fetchAllPaginatedLocations(
    (page, limit) =>
      openaq.get<OpenAQPaginatedResponse<OpenAQLocation>>(
        `/locations?iso=IN&limit=${limit}&page=${page}`
      ),
    { limit: 100, batchSize: 3 }
  );

  rawLocations.sort((a, b) => {
    const ta = a.datetimeLast?.utc ? Date.parse(a.datetimeLast.utc) : 0;
    const tb = b.datetimeLast?.utc ? Date.parse(b.datetimeLast.utc) : 0;
    if (tb !== ta) return tb - ta;
    return (b.sensors?.length ?? 0) - (a.sensors?.length ?? 0);
  });

  const normalizedStations = rawLocations.map((loc) =>
    openaqAdapter.normalizeLocation(loc)
  );
  const locationById = new Map<number, OpenAQLocation>();
  for (const loc of rawLocations) {
    locationById.set(loc.id, loc);
  }

  // 2. Select top N recently active stations, balancing PM2.5 + PM10 coverage within budget
  const activeTargets = selectPriorityIngestionTargets(
    normalizedStations,
    targetCount
  );

  const enrichedByStationId = new Map<string, Station>();
  const measurementRecords: Array<Record<string, unknown>> = [];
  const failedStations: Array<{ stationId: string; reason: string }> = [];
  let rateLimited = false;
  let rateLimitRecorded = false;
  let retryAfterSeconds: number | undefined;
  let enrichedCount = 0;

  await Promise.all(
    activeTargets.map(async (baseStation) => {
      if (rateLimited || !baseStation.openaqLocationId) return;
      const locationId = baseStation.openaqLocationId;
      const rawLoc = locationById.get(locationId);

      try {
        const latestResp = await openaq.get<
          OpenAQPaginatedResponse<OpenAQLatestItem>
        >(`/locations/${locationId}/latest`);

        const normalizedLatest = (latestResp.results ?? [])
          .map((item) =>
            rawLoc ? openaqAdapter.normalizeLatestItem(item, rawLoc) : null
          )
          .filter((m): m is Measurement => m !== null);

        const mergedStation = mergeLatestMeasurementsIntoStation(
          baseStation,
          normalizedLatest
        );
        enrichedByStationId.set(mergedStation.id, mergedStation);
        enrichedCount += 1;

        for (const meas of normalizedLatest) {
          if (meas.isUnitCompatible !== false) {
            measurementRecords.push(
              measurementToDynamoItem(meas, ingestedAt, ttlDays) as unknown as Record<
                string,
                unknown
              >
            );
          }
        }

        const { startIso, endIso } = computeSevenDayWindow(
          mergedStation.lastObservedAt,
          nowFn()
        );
        const windowStartMs = Date.parse(startIso);

        const sensors = mergedStation.sensors ?? [];
        const sensorTargets: Array<{
          pollutant: PollutantCode;
          sensorId: number;
        }> = [];

        const pm25Sensor = sensors.find(
          (s) =>
            s.mappedPollutant === "pm25" && isMicrogramsPerCubicMeter(s.unit)
        );
        if (
          pm25Sensor?.openaqSensorId &&
          isChannelRecentForWindow(
            mergedStation.pm25ObservedAt ?? pm25Sensor.lastObservedAt,
            mergedStation.latestPm25,
            windowStartMs
          )
        ) {
          sensorTargets.push({
            pollutant: "pm25",
            sensorId: pm25Sensor.openaqSensorId,
          });
        }

        const pm10Sensor = sensors.find(
          (s) =>
            s.mappedPollutant === "pm10" && isMicrogramsPerCubicMeter(s.unit)
        );
        if (
          pm10Sensor?.openaqSensorId &&
          isChannelRecentForWindow(
            mergedStation.pm10ObservedAt ?? pm10Sensor.lastObservedAt,
            mergedStation.latestPm10,
            windowStartMs
          )
        ) {
          sensorTargets.push({
            pollutant: "pm10",
            sensorId: pm10Sensor.openaqSensorId,
          });
        }

        for (const target of sensorTargets) {
          if (rateLimited) break;
          const measResp = await openaq.get<
            OpenAQPaginatedResponse<OpenAQMeasurement>
          >(
            `/sensors/${target.sensorId}/measurements?datetime_from=${encodeURIComponent(startIso)}&datetime_to=${encodeURIComponent(endIso)}&limit=168`
          );

          for (const rawMeas of measResp.results ?? []) {
            const normalizedMeas = openaqAdapter.normalizeMeasurement(rawMeas, {
              stationId: mergedStation.id,
              location: rawLoc ?? { id: locationId },
              sensorId: target.sensorId,
            });
            if (!normalizedMeas.isUnitCompatible) continue;
            const mapped = mapParameterToPollutant(
              normalizedMeas.originalParameter ??
                String(normalizedMeas.pollutant)
            );
            if (mapped === "other") continue;

            measurementRecords.push(
              measurementToDynamoItem(
                normalizedMeas,
                ingestedAt,
                ttlDays
              ) as unknown as Record<string, unknown>
            );
          }
        }
      } catch (err) {
        if (err instanceof OpenAQUpstreamError && err.status === 429) {
          rateLimited = true;
          retryAfterSeconds = err.retryAfterSeconds ?? retryAfterSeconds;
          if (!rateLimitRecorded) {
            rateLimitRecorded = true;
            failedStations.push({
              stationId: baseStation.id,
              reason: err.message,
            });
          }
          return;
        }
        failedStations.push({
          stationId: baseStation.id,
          reason:
            err instanceof Error
              ? err.message
              : "Unknown OpenAQ ingestion error",
        });
      }
    })
  );

  // 3. Query existing catalog summaries so un-enriched or failed stations
  //    never lose previously stored telemetry or latestMeasurements.
  const { items: existingSummaryItems } = await queryAllPages<
    Record<string, unknown>
  >(ddb, {
    TableName: stationsTable,
    IndexName: "CatalogPartitionIndex",
    KeyConditionExpression: "countryCode = :cc",
    ExpressionAttributeValues: { ":cc": DEFAULT_COUNTRY_CODE },
    ScanIndexForward: false,
  });

  const existingById = new Map<string, Record<string, unknown>>();
  for (const item of existingSummaryItems) {
    if (typeof item.stationId === "string" && item.stationId) {
      existingById.set(item.stationId, item);
    }
  }

  const putStationItems: Array<Record<string, unknown>> = [];
  const catalogOnlyUpdates: Station[] = [];

  for (const st of normalizedStations) {
    const existing = existingById.get(st.id);
    const enriched = enrichedByStationId.get(st.id);

    if (!existing) {
      // New station: safe to write full initial item
      const candidate = enriched ?? st;
      putStationItems.push(
        stationToDynamoItem(
          candidate,
          ingestedAt,
          DEFAULT_COUNTRY_CODE
        ) as unknown as Record<string, unknown>
      );
      continue;
    }

    if (
      enriched &&
      Array.isArray(enriched.latestMeasurements) &&
      enriched.latestMeasurements.length > 0
    ) {
      // Fresh /latest readings succeeded: merge without overwriting newer/valid channels with null
      const safelyMerged = mergeWithExistingStationTelemetry(
        enriched,
        existing
      );
      putStationItems.push(
        stationToDynamoItem(
          safelyMerged,
          ingestedAt,
          DEFAULT_COUNTRY_CODE
        ) as unknown as Record<string, unknown>
      );
    } else {
      // Station failed /latest, returned empty /latest, or is outside top 30:
      // update catalog metadata only and preserve stored telemetry & latestMeasurements.
      catalogOnlyUpdates.push(st);
    }
  }

  const stationWriteResult = await batchWriteIdempotent(
    ddb,
    stationsTable,
    putStationItems,
    (item) => String(item.stationId)
  );

  let stationsCatalogUpdated = 0;
  let catalogUpdateFailures = 0;

  await runWithConcurrency(catalogOnlyUpdates, 10, async (st) => {
    const safeCity = normalizeCityName(st.city);
    const fallbackLastObservedAtKey = toObservedAtSortKey(st.lastObservedAt);

    try {
      await ddb.send(
        new UpdateCommand({
          TableName: stationsTable,
          Key: { stationId: st.id },
          UpdateExpression:
            "SET #id = :id, #code = :code, #name = :name, #city = :city, " +
            "#region = :region, #env = :env, #coords = :coords, #unit = :unit, " +
            "#countryCode = :countryCode, #lastIngestedAt = :lastIngestedAt, " +
            "#isSimulated = :isSimulated, #telemetryNote = :telemetryNote, " +
            "#attribution = :attribution, #openaqLocationId = :openaqLocationId, " +
            "#lastObservedAt = if_not_exists(#lastObservedAt, :lastObservedAt), " +
            "#lastObservedAtKey = if_not_exists(#lastObservedAtKey, :lastObservedAtKey), " +
            "#latestPm25 = if_not_exists(#latestPm25, :latestPm25), " +
            "#latestPm10 = if_not_exists(#latestPm10, :latestPm10), " +
            "#pm25ObservedAt = if_not_exists(#pm25ObservedAt, :pm25ObservedAt), " +
            "#pm10ObservedAt = if_not_exists(#pm10ObservedAt, :pm10ObservedAt), " +
            "#sensors = if_not_exists(#sensors, :sensors)",
          ExpressionAttributeNames: {
            "#id": "id",
            "#code": "code",
            "#name": "name",
            "#city": "city",
            "#region": "region",
            "#env": "environmentType",
            "#coords": "coordinates",
            "#unit": "unit",
            "#countryCode": "countryCode",
            "#lastIngestedAt": "lastIngestedAt",
            "#isSimulated": "isSimulated",
            "#telemetryNote": "telemetryNote",
            "#attribution": "attribution",
            "#openaqLocationId": "openaqLocationId",
            "#lastObservedAt": "lastObservedAt",
            "#lastObservedAtKey": "lastObservedAtKey",
            "#latestPm25": "latestPm25",
            "#latestPm10": "latestPm10",
            "#pm25ObservedAt": "pm25ObservedAt",
            "#pm10ObservedAt": "pm10ObservedAt",
            "#sensors": "sensors",
          },
          ExpressionAttributeValues: {
            ":id": st.id,
            ":code": st.code,
            ":name": st.name,
            ":city": safeCity,
            ":region": st.region,
            ":env": st.environmentType,
            ":coords": st.coordinates,
            ":unit": st.unit,
            ":countryCode": DEFAULT_COUNTRY_CODE,
            ":lastIngestedAt": ingestedAt,
            ":isSimulated": st.isSimulated,
            ":telemetryNote": st.telemetryNote ?? null,
            ":attribution": st.attribution ?? null,
            ":openaqLocationId": st.openaqLocationId ?? null,
            ":lastObservedAt": st.lastObservedAt,
            ":lastObservedAtKey": fallbackLastObservedAtKey,
            ":latestPm25": st.latestPm25,
            ":latestPm10": st.latestPm10,
            ":pm25ObservedAt": st.pm25ObservedAt ?? null,
            ":pm10ObservedAt": st.pm10ObservedAt ?? null,
            ":sensors": st.sensors ?? [],
          },
        })
      );
      stationsCatalogUpdated += 1;
    } catch {
      catalogUpdateFailures += 1;
    }
  });

  const measurementWriteResult = await batchWriteIdempotent(
    ddb,
    measurementsTable,
    measurementRecords,
    (item) => `${item.stationPollutantKey}|${item.observedAtSensorKey}`
  );

  const stationsUnprocessedCount =
    stationWriteResult.unprocessedCount + catalogUpdateFailures;
  const measurementsUnprocessedCount = measurementWriteResult.unprocessedCount;

  const status: IngestionExecutionSummary["status"] = rateLimited
    ? "partial_rate_limited"
    : failedStations.length > 0 ||
        stationsUnprocessedCount > 0 ||
        measurementsUnprocessedCount > 0
      ? "partial_success"
      : "ok";

  return {
    status,
    ingestedAt,
    catalogLocationsCount: rawLocations.length,
    targetEnrichCount: activeTargets.length,
    enrichedStationsCount: enrichedCount,
    stationsWritten: stationWriteResult.writtenCount,
    stationsCatalogUpdated,
    measurementsWritten: measurementWriteResult.writtenCount,
    stationsUnprocessedCount,
    measurementsUnprocessedCount,
    rateLimited,
    retryAfterSeconds,
    failedStations,
  };
}

export async function handler(
  event: ScheduledEvent | Record<string, unknown>
): Promise<IngestionExecutionSummary> {
  const source =
    typeof event === "object" && event && "source" in event
      ? String((event as { source?: unknown }).source ?? "manual")
      : "manual";

  const summary = await runOpenAQIngestion();
  console.log(
    JSON.stringify({
      event: "clearair_openaq_ingestion_complete",
      triggerSource: source,
      status: summary.status,
      ingestedAt: summary.ingestedAt,
      catalogLocationsCount: summary.catalogLocationsCount,
      enrichedStationsCount: summary.enrichedStationsCount,
      stationsWritten: summary.stationsWritten,
      stationsCatalogUpdated: summary.stationsCatalogUpdated,
      measurementsWritten: summary.measurementsWritten,
      stationsUnprocessedCount: summary.stationsUnprocessedCount,
      measurementsUnprocessedCount: summary.measurementsUnprocessedCount,
      rateLimited: summary.rateLimited,
      failedStationsCount: summary.failedStations.length,
    })
  );
  return summary;
}
