import {
  BatchWriteCommand,
  QueryCommand,
  type QueryCommandInput,
} from "@aws-sdk/lib-dynamodb";
import type { Measurement, PollutantCode } from "../../../src/types/measurement";
import type { Station } from "../../../src/types/station";
import type { AwsClientLike } from "./aws-clients";

export const MISSING_OBSERVED_AT_KEY = "0000-UNAVAILABLE";
export const DEFAULT_COUNTRY_CODE = "IN";
export const DEFAULT_TTL_DAYS = 90;
export const MAX_QUERY_PAGES = 50;

export interface ClearAirStationRecord extends Station {
  stationId: string;
  countryCode: string;
  lastObservedAtKey: string;
  lastIngestedAt: string;
}

export interface ClearAirMeasurementRecord {
  stationPollutantKey: string;
  observedAtSensorKey: string;
  stationId: string;
  pollutant: PollutantCode | string;
  value: number | null;
  unit: string;
  originalUnit: string;
  originalParameter?: string;
  isUnitCompatible: boolean;
  observedAt: string;
  ingestedAt: string;
  sensorId: string;
  measurementId: string;
  openaqLocationId?: number;
  openaqSensorId?: number;
  isMissing: boolean;
  isSimulated: boolean;
  attribution?: Measurement["attribution"];
  expiresAtEpoch: number;
}

export interface BatchWriteResult {
  attemptedCount: number;
  writtenCount: number;
  unprocessedCount: number;
  unprocessedKeys: string[];
  hadPartialFailure: boolean;
}

export class DynamoBatchWriteError extends Error {
  readonly tableName: string;
  readonly result: BatchWriteResult;

  constructor(tableName: string, result: BatchWriteResult) {
    super(
      `DynamoDB batchWrite to ${tableName} left ${result.unprocessedCount} of ${result.attemptedCount} items unprocessed after retries.`
    );
    this.name = "DynamoBatchWriteError";
    this.tableName = tableName;
    this.result = result;
  }
}

export function normalizeCityName(city?: string | null): string {
  const trimmed = typeof city === "string" ? city.trim() : "";
  return trimmed.length > 0 ? trimmed : "Unknown";
}

export function toObservedAtSortKey(observedAt?: string | null): string {
  if (!observedAt) return MISSING_OBSERVED_AT_KEY;
  const parsed = Date.parse(observedAt);
  if (Number.isNaN(parsed)) return MISSING_OBSERVED_AT_KEY;
  return new Date(parsed).toISOString();
}

export function buildMeasurementPartitionKey(
  stationId: string,
  pollutant: PollutantCode | string
): string {
  return `${stationId}#${pollutant}`;
}

export function buildMeasurementId(
  sensorId: number | string,
  observedAtIso: string,
  disambiguator?: string
): string {
  const epochMs = Date.parse(observedAtIso);
  const timePart = Number.isNaN(epochMs) ? observedAtIso : String(epochMs);
  return disambiguator
    ? `${sensorId}-${timePart}-${disambiguator}`
    : `${sensorId}-${timePart}`;
}

export function buildMeasurementSortKey(
  observedAtIso: string,
  sensorId: number | string,
  measurementId: string
): string {
  return `${observedAtIso}#${sensorId}#${measurementId}`;
}

export function computeExpiresAtEpoch(
  observedAtIso: string,
  ttlDays = DEFAULT_TTL_DAYS,
  fallbackNowMs = Date.now()
): number {
  const parsedMs = Date.parse(observedAtIso);
  const baseMs = Number.isNaN(parsedMs) ? fallbackNowMs : parsedMs;
  return Math.floor(baseMs / 1000) + ttlDays * 86400;
}

export function stationToDynamoItem(
  station: Station,
  ingestedAtIso: string,
  countryCode = DEFAULT_COUNTRY_CODE
): ClearAirStationRecord {
  const observedAtKey = toObservedAtSortKey(station.lastObservedAt);
  const safeCountry =
    typeof countryCode === "string" && countryCode.trim().length > 0
      ? countryCode.trim().toUpperCase()
      : DEFAULT_COUNTRY_CODE;
  const safeCity = normalizeCityName(station.city);

  return {
    ...station,
    city: safeCity,
    stationId: station.id,
    countryCode: safeCountry,
    lastObservedAtKey: observedAtKey,
    lastIngestedAt: ingestedAtIso,
  };
}

export function dynamoItemToStation(item: Record<string, unknown>): Station {
  const record = { ...item };
  const stationId =
    (typeof record.id === "string" && record.id) ||
    (typeof record.stationId === "string" && record.stationId) ||
    "";

  delete record.stationId;
  delete record.countryCode;
  delete record.lastObservedAtKey;

  return {
    ...(record as unknown as Station),
    id: stationId,
    city: normalizeCityName(
      typeof record.city === "string" ? record.city : undefined
    ),
    isSimulated: Boolean(record.isSimulated),
  };
}

export function measurementToDynamoItem(
  measurement: Measurement,
  ingestedAtIso: string,
  ttlDays = DEFAULT_TTL_DAYS
): ClearAirMeasurementRecord {
  const observedAtIso = toObservedAtSortKey(measurement.observedAt);
  const canonicalObservedAt =
    observedAtIso === MISSING_OBSERVED_AT_KEY
      ? ingestedAtIso
      : observedAtIso;

  const sensorNumericOrStr =
    measurement.openaqSensorId !== undefined
      ? String(measurement.openaqSensorId)
      : "unknown";
  const measurementId = buildMeasurementId(
    sensorNumericOrStr,
    canonicalObservedAt
  );

  // Never convert missing measurements into zero
  const preservedValue =
    measurement.isMissing ||
    measurement.value === null ||
    Number.isNaN(measurement.value)
      ? null
      : measurement.value;

  return {
    stationPollutantKey: buildMeasurementPartitionKey(
      measurement.stationId,
      measurement.pollutant
    ),
    observedAtSensorKey: buildMeasurementSortKey(
      canonicalObservedAt,
      sensorNumericOrStr,
      measurementId
    ),
    stationId: measurement.stationId,
    pollutant: measurement.pollutant,
    value: preservedValue,
    unit: measurement.unit,
    originalUnit: measurement.originalUnit ?? measurement.unit,
    originalParameter: measurement.originalParameter,
    isUnitCompatible: measurement.isUnitCompatible ?? true,
    observedAt: canonicalObservedAt,
    ingestedAt: ingestedAtIso,
    sensorId: `openaq-sensor-${sensorNumericOrStr}`,
    measurementId,
    openaqLocationId: measurement.openaqLocationId,
    openaqSensorId: measurement.openaqSensorId,
    isMissing: preservedValue === null,
    isSimulated: Boolean(measurement.isSimulated),
    attribution: measurement.attribution,
    expiresAtEpoch: computeExpiresAtEpoch(canonicalObservedAt, ttlDays),
  };
}

export async function queryAllPages<T = Record<string, unknown>>(
  ddb: AwsClientLike,
  input: QueryCommandInput,
  options?: { maxPages?: number; maxItems?: number }
): Promise<{ items: T[]; lastEvaluatedKey?: Record<string, unknown> }> {
  const maxPages = options?.maxPages ?? MAX_QUERY_PAGES;
  const maxItems = options?.maxItems;
  const items: T[] = [];
  let exclusiveStartKey = input.ExclusiveStartKey as
    | Record<string, unknown>
    | undefined;
  let pages = 0;

  do {
    const remaining =
      maxItems !== undefined ? Math.max(1, maxItems - items.length) : undefined;
    const effectiveLimit =
      remaining !== undefined && input.Limit !== undefined
        ? Math.min(input.Limit, remaining)
        : (remaining ?? input.Limit);

    const response = (await ddb.send(
      new QueryCommand({
        ...input,
        ...(effectiveLimit !== undefined ? { Limit: effectiveLimit } : {}),
        ...(exclusiveStartKey ? { ExclusiveStartKey: exclusiveStartKey } : {}),
      })
    )) as {
      Items?: T[];
      LastEvaluatedKey?: Record<string, unknown>;
    };

    if (response.Items && response.Items.length > 0) {
      items.push(...response.Items);
    }

    exclusiveStartKey = response.LastEvaluatedKey;
    pages += 1;

    if (maxItems !== undefined && items.length >= maxItems) {
      break;
    }
  } while (exclusiveStartKey && pages < maxPages);

  return {
    items: maxItems !== undefined ? items.slice(0, maxItems) : items,
    lastEvaluatedKey: exclusiveStartKey,
  };
}

export async function batchWriteIdempotent(
  ddb: AwsClientLike,
  tableName: string,
  items: Record<string, unknown>[],
  keyExtractor: (item: Record<string, unknown>) => string,
  options?: {
    maxAttempts?: number;
    baseDelayMs?: number;
    throwOnUnprocessed?: boolean;
  }
): Promise<BatchWriteResult> {
  if (items.length === 0) {
    return {
      attemptedCount: 0,
      writtenCount: 0,
      unprocessedCount: 0,
      unprocessedKeys: [],
      hadPartialFailure: false,
    };
  }

  const maxAttempts = Math.max(1, options?.maxAttempts ?? 4);
  const baseDelayMs = Math.max(0, options?.baseDelayMs ?? 40);

  // Deduplicate within batch by composite primary key so DynamoDB rejects zero duplicates
  const deduped = new Map<string, Record<string, unknown>>();
  for (const item of items) {
    deduped.set(keyExtractor(item), item);
  }

  const uniqueItems = Array.from(deduped.values());
  let writtenCount = 0;
  const unprocessedKeys: string[] = [];

  for (let i = 0; i < uniqueItems.length; i += 25) {
    const chunk = uniqueItems.slice(i, i + 25);
    let pendingRequests: Array<{ PutRequest: { Item: Record<string, unknown> } }> =
      chunk.map((item) => ({ PutRequest: { Item: item } }));

    let attempt = 0;
    while (pendingRequests.length > 0 && attempt < maxAttempts) {
      const response = (await ddb.send(
        new BatchWriteCommand({
          RequestItems: {
            [tableName]: pendingRequests,
          },
        })
      )) as {
        UnprocessedItems?: Record<
          string,
          Array<{ PutRequest?: { Item: Record<string, unknown> } }>
        >;
      };

      const unprocessed = response.UnprocessedItems?.[tableName] ?? [];
      writtenCount += pendingRequests.length - unprocessed.length;

      if (unprocessed.length === 0) {
        pendingRequests = [];
      } else {
        pendingRequests = unprocessed.filter(
          (r): r is { PutRequest: { Item: Record<string, unknown> } } =>
            Boolean(r.PutRequest?.Item)
        );
        attempt += 1;
        if (attempt < maxAttempts && baseDelayMs > 0) {
          await new Promise((r) => setTimeout(r, baseDelayMs * 2 ** attempt));
        }
      }
    }

    if (pendingRequests.length > 0) {
      for (const req of pendingRequests) {
        unprocessedKeys.push(keyExtractor(req.PutRequest.Item));
      }
    }
  }

  const result: BatchWriteResult = {
    attemptedCount: uniqueItems.length,
    writtenCount,
    unprocessedCount: unprocessedKeys.length,
    unprocessedKeys,
    hadPartialFailure: unprocessedKeys.length > 0,
  };

  if (result.hadPartialFailure) {
    console.warn(
      JSON.stringify({
        event: "clearair_dynamodb_batch_partial_write",
        tableName,
        attemptedCount: result.attemptedCount,
        writtenCount: result.writtenCount,
        unprocessedCount: result.unprocessedCount,
      })
    );
    if (options?.throwOnUnprocessed) {
      throw new DynamoBatchWriteError(tableName, result);
    }
  }

  return result;
}
