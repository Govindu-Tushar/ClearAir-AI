import type { APIGatewayProxyEvent, APIGatewayProxyResult } from "aws-lambda";
import { formatRelativeMinutes } from "../../../src/lib/date-utils";
import { enrichStationWithFreshness } from "../../../src/services/station.service";
import type { Alert } from "../../../src/types/alert";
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
} from "../lib/http-response";

export interface AlertsHandlerDeps {
  ddb?: AwsClientLike;
  stationsTableName?: string;
  now?: () => number;
}

const VALID_SEVERITIES = new Set(["all", "critical", "warning", "advisory"]);
const VALID_CATEGORIES = new Set(["all", "pollution_threshold", "data_delay"]);

export async function handleGetAlertsRequest(
  event: APIGatewayProxyEvent,
  deps: AlertsHandlerDeps = {}
): Promise<APIGatewayProxyResult> {
  const origin = getRequestOrigin(event);
  if (event.httpMethod === "OPTIONS") {
    return jsonResponse(204, {}, origin);
  }

  const query = event.queryStringParameters ?? {};
  const city = query.city?.trim();
  const severityFilter = (query.severity ?? "all").trim().toLowerCase();
  const categoryFilter = (query.category ?? "all").trim().toLowerCase();

  if (!VALID_SEVERITIES.has(severityFilter)) {
    return errorResponse(
      400,
      "INVALID_PARAMETER",
      `Invalid severity "${severityFilter}". Expected all, critical, warning, or advisory.`,
      origin
    );
  }
  if (!VALID_CATEGORIES.has(categoryFilter)) {
    return errorResponse(
      400,
      "INVALID_PARAMETER",
      `Invalid category "${categoryFilter}". Expected all, pollution_threshold, or data_delay.`,
      origin
    );
  }

  const ddb = deps.ddb ?? getDynamoDocClient();
  const tableName =
    deps.stationsTableName ||
    process.env.STATIONS_TABLE ||
    "ClearAirStations";
  const nowMs = (deps.now ?? Date.now)();

  try {
    const useCityIndex = Boolean(city && city !== "All Cities");
    const { items } = await queryAllPages<Record<string, unknown>>(
      ddb,
      useCityIndex
        ? {
            TableName: tableName,
            IndexName: "CityObservedIndex",
            KeyConditionExpression: "city = :city",
            ExpressionAttributeValues: { ":city": city },
            ScanIndexForward: false,
          }
        : {
            TableName: tableName,
            IndexName: "CatalogPartitionIndex",
            KeyConditionExpression: "countryCode = :cc",
            ExpressionAttributeValues: { ":cc": DEFAULT_COUNTRY_CODE },
            ScanIndexForward: false,
          },
      { maxItems: 50, maxPages: 3 }
    );

    const stations = items
      .map((item) =>
        enrichStationWithFreshness(dynamoItemToStation(item), nowMs)
      )
      .filter((s) => s.latestPm25 !== null || s.latestPm10 !== null);

    const alerts: Alert[] = [];

    for (const st of stations) {
      if (
        st.latestPm25 !== null &&
        st.latestPm25 > 35 &&
        (st.pm25Freshness.status === "fresh" ||
          st.pm25Freshness.status === "delayed")
      ) {
        alerts.push({
          id: `openaq-pm25-${st.id}`,
          stationId: st.id,
          stationName: st.name,
          city: st.city,
          category: "pollution_threshold",
          severity: st.latestPm25 > 90 ? "critical" : "warning",
          title: "Elevated PM2.5 Reading Observed",
          description: `Observed OpenAQ PM2.5 reading of ${st.latestPm25} µg/m³ exceeds the 35 µg/m³ threshold (${st.pm25Freshness.label}).`,
          pollutant: "pm25",
          measuredValue: st.latestPm25,
          thresholdValue: 35,
          triggeredAt: st.pm25ObservedAt ?? st.lastObservedAt,
          acknowledged: false,
          isSimulated: false,
        });
      }

      if (
        st.latestPm10 !== null &&
        st.latestPm10 > 80 &&
        (st.pm10Freshness.status === "fresh" ||
          st.pm10Freshness.status === "delayed")
      ) {
        alerts.push({
          id: `openaq-pm10-${st.id}`,
          stationId: st.id,
          stationName: st.name,
          city: st.city,
          category: "pollution_threshold",
          severity: st.latestPm10 > 150 ? "critical" : "warning",
          title: "Elevated PM10 Reading Observed",
          description: `Observed OpenAQ PM10 reading of ${st.latestPm10} µg/m³ exceeds the 80 µg/m³ threshold (${st.pm10Freshness.label}).`,
          pollutant: "pm10",
          measuredValue: st.latestPm10,
          thresholdValue: 80,
          triggeredAt: st.pm10ObservedAt ?? st.lastObservedAt,
          acknowledged: false,
          isSimulated: false,
        });
      }

      if (st.pm10Freshness.status === "stale" && st.latestPm10 !== null) {
        alerts.push({
          id: `openaq-stale-pm10-${st.id}`,
          stationId: st.id,
          stationName: st.name,
          city: st.city,
          category: "data_delay",
          severity: "advisory",
          title: "Stale PM10 Channel Excluded From Live Thresholds",
          description: `PM10 channel at ${st.name} was last observed ${formatRelativeMinutes(
            st.pm10Freshness.ageMinutes
          )}. Not treated as live conditions.`,
          delayMinutes: st.pm10Freshness.ageMinutes ?? undefined,
          triggeredAt: st.pm10ObservedAt ?? st.lastObservedAt,
          acknowledged: false,
          isSimulated: false,
        });
      }
    }

    const filtered = alerts.filter((a) => {
      const sevOk =
        severityFilter === "all" ? true : a.severity === severityFilter;
      const catOk =
        categoryFilter === "all" ? true : a.category === categoryFilter;
      return sevOk && catOk;
    });

    return jsonResponse(200, filtered, origin);
  } catch (err) {
    console.error("get-alerts failed:", err instanceof Error ? err.message : err);
    return errorResponse(
      500,
      "ALERTS_QUERY_FAILED",
      "Failed to evaluate environmental alerts from station data.",
      origin
    );
  }
}

export async function handler(
  event: APIGatewayProxyEvent
): Promise<APIGatewayProxyResult> {
  return handleGetAlertsRequest(event);
}
