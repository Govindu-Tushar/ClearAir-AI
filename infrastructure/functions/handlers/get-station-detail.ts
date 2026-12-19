import { GetCommand } from "@aws-sdk/lib-dynamodb";
import type { APIGatewayProxyEvent, APIGatewayProxyResult } from "aws-lambda";
import type { Measurement } from "../../../src/types/measurement";
import { getDynamoDocClient, type AwsClientLike } from "../lib/aws-clients";
import {
  DEFAULT_COUNTRY_CODE,
  dynamoItemToStation,
  queryAllPages,
} from "../lib/dynamo-keys";
import {
  errorResponse,
  getRequestOrigin,
  jsonResponse,
  normalizeStationIdParam,
  parsePositiveIntQuery,
} from "../lib/http-response";

export interface StationDetailHandlerDeps {
  ddb?: AwsClientLike;
  stationsTableName?: string;
}

export async function handleGetStationDetailRequest(
  event: APIGatewayProxyEvent,
  deps: StationDetailHandlerDeps = {}
): Promise<APIGatewayProxyResult> {
  const origin = getRequestOrigin(event);
  if (event.httpMethod === "OPTIONS") {
    return jsonResponse(204, {}, origin);
  }

  const ddb = deps.ddb ?? getDynamoDocClient();
  const tableName =
    deps.stationsTableName ||
    process.env.STATIONS_TABLE ||
    "ClearAirStations";
  const path = (event.path || event.resource || "").toLowerCase();
  const query = event.queryStringParameters ?? {};

  try {
    // Route: GET /measurements/latest
    if (path.endsWith("/measurements/latest")) {
      const requestedId = query.stationId;
      if (requestedId) {
        const stationId = normalizeStationIdParam(requestedId);
        if (!stationId) {
          return errorResponse(
            400,
            "INVALID_STATION_ID",
            `Invalid stationId "${requestedId}".`,
            origin
          );
        }

        const resp = (await ddb.send(
          new GetCommand({
            TableName: tableName,
            Key: { stationId },
          })
        )) as { Item?: Record<string, unknown> };

        if (!resp.Item) {
          return errorResponse(
            404,
            "STATION_NOT_FOUND",
            `Monitoring station "${stationId}" was not found.`,
            origin
          );
        }

        const station = dynamoItemToStation(resp.Item);
        return jsonResponse(200, station.latestMeasurements ?? [], origin);
      }

      const limitCheck = parsePositiveIntQuery(query.limit, "limit", {
        min: 1,
        max: 100,
      });
      if (!limitCheck.ok) {
        return errorResponse(400, "INVALID_PARAMETER", limitCheck.error, origin);
      }

      const { items } = await queryAllPages<Record<string, unknown>>(
        ddb,
        {
          TableName: tableName,
          IndexName: "CatalogPartitionIndex",
          KeyConditionExpression: "countryCode = :cc",
          ExpressionAttributeValues: { ":cc": DEFAULT_COUNTRY_CODE },
          ScanIndexForward: false,
        },
        { maxItems: limitCheck.value ?? 25, maxPages: 2 }
      );

      const latest = items.flatMap((it): Measurement[] => {
        const st = dynamoItemToStation(it);
        if (st.latestMeasurements && st.latestMeasurements.length > 0) {
          return st.latestMeasurements;
        }
        const synthetic: Measurement[] = [];
        if (st.latestPm25 !== null && st.pm25ObservedAt) {
          synthetic.push({
            id: `station-${st.id}-pm25`,
            stationId: st.id,
            pollutant: "pm25",
            value: st.latestPm25,
            unit: st.unit,
            observedAt: st.pm25ObservedAt,
            isMissing: false,
            isSimulated: st.isSimulated,
            openaqLocationId: st.openaqLocationId,
            attribution: st.attribution,
          });
        }
        if (st.latestPm10 !== null && st.pm10ObservedAt) {
          synthetic.push({
            id: `station-${st.id}-pm10`,
            stationId: st.id,
            pollutant: "pm10",
            value: st.latestPm10,
            unit: st.unit,
            observedAt: st.pm10ObservedAt,
            isMissing: false,
            isSimulated: st.isSimulated,
            openaqLocationId: st.openaqLocationId,
            attribution: st.attribution,
          });
        }
        return synthetic;
      });

      return jsonResponse(200, latest, origin);
    }

    // Route: GET /stations/{stationId}
    const stationId = normalizeStationIdParam(event.pathParameters?.stationId);
    if (!stationId) {
      return errorResponse(
        400,
        "INVALID_STATION_ID",
        "Missing or invalid stationId path parameter.",
        origin
      );
    }

    const resp = (await ddb.send(
      new GetCommand({
        TableName: tableName,
        Key: { stationId },
      })
    )) as { Item?: Record<string, unknown> };

    if (!resp.Item) {
      return errorResponse(
        404,
        "STATION_NOT_FOUND",
        `Monitoring station "${stationId}" was not found.`,
        origin
      );
    }

    return jsonResponse(200, dynamoItemToStation(resp.Item), origin);
  } catch (err) {
    console.error(
      "get-station-detail failed:",
      err instanceof Error ? err.message : err
    );
    return errorResponse(
      500,
      "STATION_DETAIL_FAILED",
      "Failed to retrieve monitoring station details.",
      origin
    );
  }
}

export async function handler(
  event: APIGatewayProxyEvent
): Promise<APIGatewayProxyResult> {
  return handleGetStationDetailRequest(event);
}
