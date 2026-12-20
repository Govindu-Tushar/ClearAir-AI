import { GetCommand } from "@aws-sdk/lib-dynamodb";
import type { APIGatewayProxyEvent, APIGatewayProxyResult } from "aws-lambda";
import { computeSevenDayWindow } from "../../../src/services/openaq-client.service";
import type {
  AggregateSeriesPoint,
  HourlyObservation,
} from "../../../src/types/measurement";
import type { Station } from "../../../src/types/station";
import { getDynamoDocClient, type AwsClientLike } from "../lib/aws-clients";
import {
  buildMeasurementPartitionKey,
  DEFAULT_COUNTRY_CODE,
  dynamoItemToStation,
  queryAllPages,
  type ClearAirMeasurementRecord,
} from "../lib/dynamo-keys";
import { buildStationHistoryFromRecords } from "../lib/history-builder";
import {
  errorResponse,
  getRequestOrigin,
  jsonResponse,
  normalizeStationIdParam,
  parsePollutantsParam,
} from "../lib/http-response";

export interface AggregateHandlerDeps {
  ddb?: AwsClientLike;
  stationsTableName?: string;
  measurementsTableName?: string;
  now?: () => number;
}

const ALLOWED_RANGES = new Set([6, 24, 168]);
export const MAX_AGGREGATE_QUERY_RECORDS = 1500;
export const MAX_AGGREGATE_QUERY_PAGES = 5;

export const MAX_AGGREGATE_STATIONS = 4;

/**
 * Selects up to `maxStations` (default 4) unique stations with stored telemetry
 * from a bounded candidate slice, preferring stations with PM10 readings alongside
 * PM2.5 readings so both channels are represented when available.
 */
export function selectAggregateTargetStations(
  candidates: Station[],
  maxStations = MAX_AGGREGATE_STATIONS
): Station[] {
  const isValidReading = (v: number | null | undefined): v is number =>
    typeof v === "number" && Number.isFinite(v);

  const uniqueWithTelemetry: Station[] = [];
  const seen = new Set<string>();
  for (const st of candidates) {
    if (!st.id || seen.has(st.id)) continue;
    if (!isValidReading(st.latestPm25) && !isValidReading(st.latestPm10)) {
      continue;
    }
    seen.add(st.id);
    uniqueWithTelemetry.push(st);
  }

  if (uniqueWithTelemetry.length <= maxStations) {
    return uniqueWithTelemetry;
  }

  const pm10Cap = Math.ceil(maxStations / 2);
  const selected: Station[] = [];
  const pickedIds = new Set<string>();

  // Prefer dual PM2.5+PM10 stations first, then PM10-only stations
  const pm10Candidates = [
    ...uniqueWithTelemetry.filter(
      (s) => isValidReading(s.latestPm25) && isValidReading(s.latestPm10)
    ),
    ...uniqueWithTelemetry.filter(
      (s) => !isValidReading(s.latestPm25) && isValidReading(s.latestPm10)
    ),
  ];

  for (const st of pm10Candidates) {
    if (selected.length >= pm10Cap) break;
    if (!pickedIds.has(st.id)) {
      selected.push(st);
      pickedIds.add(st.id);
    }
  }

  // Fill remaining slots with freshest PM2.5 / remaining stations
  for (const st of uniqueWithTelemetry) {
    if (selected.length >= maxStations) break;
    if (!pickedIds.has(st.id)) {
      selected.push(st);
      pickedIds.add(st.id);
    }
  }

  return selected;
}

export async function handleGetAggregateSeriesRequest(
  event: APIGatewayProxyEvent,
  deps: AggregateHandlerDeps = {}
): Promise<APIGatewayProxyResult> {
  const origin = getRequestOrigin(event);
  if (event.httpMethod === "OPTIONS") {
    return jsonResponse(204, {}, origin);
  }

  const query = event.queryStringParameters ?? {};
  const rawRange = query.rangeHours ?? "24";
  if (!/^\d+$/.test(rawRange) || !ALLOWED_RANGES.has(Number(rawRange))) {
    return errorResponse(
      400,
      "INVALID_RANGE_HOURS",
      `Invalid rangeHours "${rawRange}". Expected 6, 24, or 168.`,
      origin
    );
  }
  const rangeHours = Number(rawRange) as 6 | 24 | 168;

  const pollutantCheck = parsePollutantsParam(query.pollutants ?? query.pollutant);
  if (!pollutantCheck.ok) {
    return errorResponse(400, "INVALID_PARAMETER", pollutantCheck.error, origin);
  }

  const city = query.city?.trim() || "All Cities";
  const ddb = deps.ddb ?? getDynamoDocClient();
  const stationsTable =
    deps.stationsTableName ||
    process.env.STATIONS_TABLE ||
    "ClearAirStations";
  const measurementsTable =
    deps.measurementsTableName ||
    process.env.MEASUREMENTS_TABLE ||
    "ClearAirMeasurements";
  const nowMs = (deps.now ?? Date.now)();

  try {
    let targetStations: Station[] = [];

    if (query.stationIds && query.stationIds.trim()) {
      const requestedIds = query.stationIds
        .split(",")
        .map((id) => normalizeStationIdParam(id))
        .filter((id): id is string => Boolean(id))
        .slice(0, 6);

      if (requestedIds.length === 0) {
        return errorResponse(
          400,
          "INVALID_STATION_ID",
          "No valid stationIds provided.",
          origin
        );
      }

      const loaded = await Promise.all(
        requestedIds.map(async (stationId) => {
          const res = (await ddb.send(
            new GetCommand({
              TableName: stationsTable,
              Key: { stationId },
            })
          )) as { Item?: Record<string, unknown> };
          return res.Item ? dynamoItemToStation(res.Item) : null;
        })
      );
      targetStations = loaded.filter((s): s is Station => Boolean(s));
    } else {
      const useCityIndex = city !== "All Cities";
      const { items } = await queryAllPages<Record<string, unknown>>(
        ddb,
        useCityIndex
          ? {
              TableName: stationsTable,
              IndexName: "CityObservedIndex",
              KeyConditionExpression: "city = :city",
              ExpressionAttributeValues: { ":city": city },
              ScanIndexForward: false,
            }
          : {
              TableName: stationsTable,
              IndexName: "CatalogPartitionIndex",
              KeyConditionExpression: "countryCode = :cc",
              ExpressionAttributeValues: { ":cc": DEFAULT_COUNTRY_CODE },
              ScanIndexForward: false,
            },
        { maxItems: 25, maxPages: 2 }
      );

      targetStations = selectAggregateTargetStations(
        items.map((it) => dynamoItemToStation(it)),
        MAX_AGGREGATE_STATIONS
      );
    }

    if (targetStations.length === 0) {
      return jsonResponse(200, [] as AggregateSeriesPoint[], origin);
    }

    // Align all stations on one canonical UTC hour window anchored to the freshest valid observation
    const latestValidEndMs = targetStations
      .map((st) => computeSevenDayWindow(st.lastObservedAt, nowMs).endMs)
      .reduce((max, ms) => Math.max(max, ms), 0);

    const endHourDate = new Date(
      latestValidEndMs > 0 ? latestValidEndMs : nowMs
    );
    endHourDate.setUTCMinutes(0, 0, 0);
    const endHourMs = endHourDate.getTime();
    const aggregateEndIso = new Date(endHourMs).toISOString();
    const queryStartIso = new Date(
      endHourMs - (rangeHours - 1) * 3600 * 1000
    ).toISOString();
    const queryEndIso = new Date(endHourMs + 3599_999).toISOString();
    const startSk = `${queryStartIso}#`;
    const endSk = `${queryEndIso}#~`;

    const maxRecordsPerChannel = Math.min(
      MAX_AGGREGATE_QUERY_RECORDS,
      Math.max(300, rangeHours * 8)
    );

    const histories = await Promise.all(
      targetStations.map(async (st) => {
        const queryPollutant = async (
          pollutant: "pm25" | "pm10"
        ): Promise<ClearAirMeasurementRecord[]> => {
          if (!pollutantCheck.pollutants.includes(pollutant)) return [];
          const { items } = await queryAllPages<ClearAirMeasurementRecord>(
            ddb,
            {
              TableName: measurementsTable,
              KeyConditionExpression:
                "stationPollutantKey = :pk AND observedAtSensorKey BETWEEN :startSk AND :endSk",
              ExpressionAttributeValues: {
                ":pk": buildMeasurementPartitionKey(st.id, pollutant),
                ":startSk": startSk,
                ":endSk": endSk,
              },
              ScanIndexForward: true,
            },
            {
              maxItems: maxRecordsPerChannel,
              maxPages: MAX_AGGREGATE_QUERY_PAGES,
            }
          );
          return items;
        };

        const [pm25Records, pm10Records] = await Promise.all([
          queryPollutant("pm25"),
          queryPollutant("pm10"),
        ]);

        return buildStationHistoryFromRecords({
          stationId: st.id,
          pm25Records,
          pm10Records,
          endIso: aggregateEndIso,
          hoursCount: rangeHours,
        });
      })
    );

    const refHistory = histories[0];
    if (!refHistory) {
      return jsonResponse(200, [] as AggregateSeriesPoint[], origin);
    }

    // Index each station's hourly slots strictly by canonical UTC timestamp
    const stationSlotMaps = histories.map((h) => {
      const map = new Map<string, HourlyObservation>();
      for (const obs of h.hourly) {
        map.set(obs.timestamp, obs);
      }
      return map;
    });

    const points: AggregateSeriesPoint[] = [];
    for (const refSlot of refHistory.hourly) {
      const pm25Values: number[] = [];
      const pm10Values: number[] = [];
      let missingCount = 0;

      for (const slotMap of stationSlotMaps) {
        const slot = slotMap.get(refSlot.timestamp);
        if (!slot || (slot.pm25 === null && slot.pm10 === null)) {
          missingCount += 1;
          continue;
        }
        if (slot.pm25 !== null) pm25Values.push(slot.pm25);
        if (slot.pm10 !== null) pm10Values.push(slot.pm10);
      }

      const avg = (arr: number[]) =>
        arr.length > 0
          ? Number((arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(1))
          : null;

      points.push({
        timestamp: refSlot.timestamp,
        label: refSlot.label,
        pm25: avg(pm25Values),
        pm10: avg(pm10Values),
        reportingStations: histories.length - missingCount,
        missingCount,
      });
    }

    // Report actual historical pollutant availability across sampled stations (never assume sensor implies data)
    const pm25StationsWithHistory = histories.filter((h) =>
      h.hourly.some((s) => typeof s.pm25 === "number" && Number.isFinite(s.pm25))
    ).length;
    const pm10StationsWithHistory = histories.filter((h) =>
      h.hourly.some((s) => typeof s.pm10 === "number" && Number.isFinite(s.pm10))
    ).length;

    return jsonResponse(200, points, origin, {
      "X-Total-Returned": String(points.length),
      "X-Sampled-Stations": String(histories.length),
      "X-Pm25-Stations": String(pm25StationsWithHistory),
      "X-Pm10-Stations": String(pm10StationsWithHistory),
    });
  } catch (err) {
    console.error(
      "get-aggregate-series failed:",
      err instanceof Error ? err.message : err
    );
    return errorResponse(
      500,
      "AGGREGATE_QUERY_FAILED",
      "Failed to compute aggregated environmental measurements.",
      origin
    );
  }
}

export async function handler(
  event: APIGatewayProxyEvent
): Promise<APIGatewayProxyResult> {
  return handleGetAggregateSeriesRequest(event);
}
