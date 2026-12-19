import type { APIGatewayProxyEvent, APIGatewayProxyResult } from "aws-lambda";
import { getDynamoDocClient, type AwsClientLike } from "../lib/aws-clients";
import {
  DEFAULT_COUNTRY_CODE,
  dynamoItemToStation,
  queryAllPages,
} from "../lib/dynamo-keys";
import {
  decodeCursor,
  encodeCursor,
  errorResponse,
  getRequestOrigin,
  jsonResponse,
  parsePositiveIntQuery,
} from "../lib/http-response";

export interface StationsHandlerDeps {
  ddb?: AwsClientLike;
  stationsTableName?: string;
}

export async function handleGetStationsRequest(
  event: APIGatewayProxyEvent,
  deps: StationsHandlerDeps = {}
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

  try {
    const query = event.queryStringParameters ?? {};
    const rawCountry = (query.country ?? DEFAULT_COUNTRY_CODE).trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(rawCountry)) {
      return errorResponse(
        400,
        "INVALID_PARAMETER",
        `Invalid country code "${rawCountry}". Expected a 2-letter ISO code (e.g. IN).`,
        origin
      );
    }

    // Route: GET /cities
    if (path.endsWith("/cities")) {
      const { items } = await queryAllPages<Record<string, unknown>>(ddb, {
        TableName: tableName,
        IndexName: "CatalogPartitionIndex",
        KeyConditionExpression: "countryCode = :cc",
        ExpressionAttributeValues: { ":cc": rawCountry },
        ScanIndexForward: false,
      });

      const uniqueCities = Array.from(
        new Set(
          items
            .map((it) => (typeof it.city === "string" ? it.city.trim() : ""))
            .filter(Boolean)
        )
      ).sort();

      return jsonResponse(200, ["All Cities", ...uniqueCities], origin);
    }

    // Route: GET /stations
    const limitCheck = parsePositiveIntQuery(query.limit, "limit", {
      min: 1,
      max: 1000,
    });
    if (!limitCheck.ok) {
      return errorResponse(400, "INVALID_PARAMETER", limitCheck.error, origin);
    }

    const cursorCheck = decodeCursor(query.cursor);
    if (!cursorCheck.ok) {
      return errorResponse(400, "INVALID_CURSOR", cursorCheck.error, origin);
    }

    const city = query.city?.trim();
    const useCityIndex = Boolean(city && city !== "All Cities");

    const { items, lastEvaluatedKey } = await queryAllPages<
      Record<string, unknown>
    >(
      ddb,
      useCityIndex
        ? {
            TableName: tableName,
            IndexName: "CityObservedIndex",
            KeyConditionExpression: "city = :city",
            ExpressionAttributeValues: { ":city": city },
            ScanIndexForward: false,
            ExclusiveStartKey: cursorCheck.key,
          }
        : {
            TableName: tableName,
            IndexName: "CatalogPartitionIndex",
            KeyConditionExpression: "countryCode = :cc",
            ExpressionAttributeValues: { ":cc": rawCountry },
            ScanIndexForward: false,
            ExclusiveStartKey: cursorCheck.key,
          },
      {
        maxItems: limitCheck.value,
      }
    );

    const stations = items.map((item) => dynamoItemToStation(item));
    const nextCursor = encodeCursor(lastEvaluatedKey);
    const extraHeaders: Record<string, string> = {
      "X-Total-Returned": String(stations.length),
    };
    if (nextCursor) {
      extraHeaders["X-Next-Cursor"] = nextCursor;
    }

    if (query.paginated === "true") {
      return jsonResponse(
        200,
        {
          items: stations,
          nextCursor,
          count: stations.length,
        },
        origin,
        extraHeaders
      );
    }

    return jsonResponse(200, stations, origin, extraHeaders);
  } catch (err) {
    console.error("get-stations failed:", err instanceof Error ? err.message : err);
    return errorResponse(
      500,
      "STATIONS_QUERY_FAILED",
      "Failed to retrieve monitoring stations from data store.",
      origin
    );
  }
}

export async function handler(
  event: APIGatewayProxyEvent
): Promise<APIGatewayProxyResult> {
  return handleGetStationsRequest(event);
}
