import { GetCommand } from "@aws-sdk/lib-dynamodb";
import type { APIGatewayProxyEvent, APIGatewayProxyResult } from "aws-lambda";
import { computeSevenDayWindow } from "../../../src/services/openaq-client.service";
import { getDynamoDocClient, type AwsClientLike } from "../lib/aws-clients";
import {
  buildMeasurementPartitionKey,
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
  parseIsoDateQuery,
  parsePollutantsParam,
  parsePositiveIntQuery,
} from "../lib/http-response";

export interface StationHistoryHandlerDeps {
  ddb?: AwsClientLike;
  stationsTableName?: string;
  measurementsTableName?: string;
  now?: () => number;
}

export const MAX_HISTORY_QUERY_RECORDS = 3000;
export const MAX_HISTORY_QUERY_PAGES = 10;

export async function handleGetStationHistoryRequest(
  event: APIGatewayProxyEvent,
  deps: StationHistoryHandlerDeps = {}
): Promise<APIGatewayProxyResult> {
  const origin = getRequestOrigin(event);
  if (event.httpMethod === "OPTIONS") {
    return jsonResponse(204, {}, origin);
  }

  const stationId = normalizeStationIdParam(event.pathParameters?.stationId);
  if (!stationId) {
    return errorResponse(
      400,
      "INVALID_STATION_ID",
      "Missing or invalid stationId path parameter.",
      origin
    );
  }

  const query = event.queryStringParameters ?? {};
  const pollutantCheck = parsePollutantsParam(query.pollutants);
  if (!pollutantCheck.ok) {
    return errorResponse(400, "INVALID_PARAMETER", pollutantCheck.error, origin);
  }

  const fromCheck = parseIsoDateQuery(query.from, "from");
  if (!fromCheck.ok) {
    return errorResponse(400, "INVALID_PARAMETER", fromCheck.error, origin);
  }

  const toCheck = parseIsoDateQuery(query.to, "to");
  if (!toCheck.ok) {
    return errorResponse(400, "INVALID_PARAMETER", toCheck.error, origin);
  }

  const hoursCheck = parsePositiveIntQuery(query.hours, "hours", {
    min: 1,
    max: 720,
  });
  if (!hoursCheck.ok) {
    return errorResponse(400, "INVALID_PARAMETER", hoursCheck.error, origin);
  }

  if (
    fromCheck.iso &&
    toCheck.iso &&
    Date.parse(fromCheck.iso) > Date.parse(toCheck.iso)
  ) {
    return errorResponse(
      400,
      "INVALID_DATE_RANGE",
      "`from` timestamp must be earlier than or equal to `to` timestamp.",
      origin
    );
  }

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
    const stationResp = (await ddb.send(
      new GetCommand({
        TableName: stationsTable,
        Key: { stationId },
      })
    )) as { Item?: Record<string, unknown> };

    if (!stationResp.Item) {
      return errorResponse(
        404,
        "STATION_NOT_FOUND",
        `Monitoring station "${stationId}" was not found.`,
        origin
      );
    }

    const station = dynamoItemToStation(stationResp.Item);
    const defaultWindow = computeSevenDayWindow(station.lastObservedAt, nowMs);
    const hours = hoursCheck.value ?? 168;

    const endIso = toCheck.iso ?? defaultWindow.endIso;
    const endMs = Date.parse(endIso);
    const startIso =
      fromCheck.iso ?? new Date(endMs - hours * 3600 * 1000).toISOString();

    const startSk = `${startIso}#`;
    const endSk = `${endIso}#~`;

    const maxRecordsPerPollutant = Math.min(
      MAX_HISTORY_QUERY_RECORDS,
      Math.max(500, hours * 6)
    );

    const fetchPollutantRecords = async (
      pollutant: "pm25" | "pm10"
    ): Promise<ClearAirMeasurementRecord[]> => {
      if (!pollutantCheck.pollutants.includes(pollutant)) {
        return [];
      }
      const { items } = await queryAllPages<ClearAirMeasurementRecord>(
        ddb,
        {
          TableName: measurementsTable,
          KeyConditionExpression:
            "stationPollutantKey = :pk AND observedAtSensorKey BETWEEN :startSk AND :endSk",
          ExpressionAttributeValues: {
            ":pk": buildMeasurementPartitionKey(stationId, pollutant),
            ":startSk": startSk,
            ":endSk": endSk,
          },
          ScanIndexForward: true,
        },
        {
          maxItems: maxRecordsPerPollutant,
          maxPages: MAX_HISTORY_QUERY_PAGES,
        }
      );
      return items;
    };

    const [pm25Records, pm10Records] = await Promise.all([
      fetchPollutantRecords("pm25"),
      fetchPollutantRecords("pm10"),
    ]);

    const history = buildStationHistoryFromRecords({
      stationId,
      pm25Records,
      pm10Records,
      endIso,
      hoursCount: hours,
    });

    return jsonResponse(200, history, origin);
  } catch (err) {
    console.error(
      "get-station-history failed:",
      err instanceof Error ? err.message : err
    );
    return errorResponse(
      500,
      "HISTORY_QUERY_FAILED",
      "Failed to retrieve historical measurements for station.",
      origin
    );
  }
}

export async function handler(
  event: APIGatewayProxyEvent
): Promise<APIGatewayProxyResult> {
  return handleGetStationHistoryRequest(event);
}
