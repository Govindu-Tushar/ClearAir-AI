import { GetCommand } from "@aws-sdk/lib-dynamodb";
import { computeSeriesStats } from "../../../src/lib/air-quality";
import { formatRelativeMinutes } from "../../../src/lib/date-utils";
import { computeSevenDayWindow } from "../../../src/services/openaq-client.service";
import { enrichStationWithFreshness } from "../../../src/services/station.service";
import type { FreshnessLevel, PollutantCode } from "../../../src/types/measurement";
import type { StationWithFreshness } from "../../../src/types/station";
import { getDynamoDocClient, type AwsClientLike } from "./aws-clients";
import {
  buildMeasurementPartitionKey,
  DEFAULT_COUNTRY_CODE,
  dynamoItemToStation,
  queryAllPages,
  type ClearAirMeasurementRecord,
} from "./dynamo-keys";
import {
  buildStationHistoryFromRecords,
  formatIstHourLabel,
} from "./history-builder";
import { normalizeStationIdParam } from "./http-response";

export const MAX_CONTEXT_STATIONS = 8;
export const MAX_HOTSPOT_STATIONS = 30;
export const MAX_COMPARISON_STATIONS = 5;
export const MAX_HISTORY_STATIONS = 3;
export const DEFAULT_HISTORY_HOURS = 24;
export const MAX_HISTORY_HOURS = 168;
export const MAX_MEASUREMENTS_PER_POLLUTANT_QUERY = 250;
export const MAX_SOURCES = 16;
export const MAX_CONTEXT_BLOCK_CHARS = 16_000;

export type AssistantIntent =
  | "station_lookup"
  | "city_summary"
  | "pollution_comparison"
  | "historical_trend"
  | "hotspot_analysis"
  | "alert_summary"
  | "general_air_quality_question";

export interface ClassifiedAssistantQuery {
  intent: AssistantIntent;
  pollutantFocus: "pm25" | "pm10" | "both";
  requestedStationIds: string[];
  requestedCity?: string;
  timeframeHours: number;
  isExcessiveTimeframeRequested: boolean;
  isAmbiguous: boolean;
}

export interface VerifiedTelemetrySource {
  stationId: string;
  stationName: string;
  city: string;
  pollutant?: PollutantCode;
  value: number | null;
  unit: string;
  valueLabel: string;
  observedAt: string;
  freshness: FreshnessLevel;
}

export interface TelemetryAlertEvidence {
  stationId: string;
  stationName: string;
  city: string;
  category: "pollution_threshold" | "data_delay";
  severity: "critical" | "warning" | "advisory";
  pollutant?: PollutantCode;
  value: number;
  unit: string;
  observedAt: string;
  freshness: FreshnessLevel;
  note: string;
}

export interface HistoricalTrendEvidence {
  stationId: string;
  stationName: string;
  city: string;
  windowStartUtc: string;
  windowEndUtc: string;
  windowStartIst: string;
  windowEndIst: string;
  hoursRequested: number;
  pm25?: {
    unit: string;
    validHoursCount: number;
    missingHoursCount: number;
    min: number | null;
    max: number | null;
    avg: number | null;
    latest: number | null;
    deltaPercent: number | null;
    recentChronologicalPoints: Array<{
      observedAtUtc: string;
      observedAtIst: string;
      value: number | null;
      isMissing: boolean;
    }>;
  };
  pm10?: {
    unit: string;
    validHoursCount: number;
    missingHoursCount: number;
    min: number | null;
    max: number | null;
    avg: number | null;
    latest: number | null;
    deltaPercent: number | null;
    recentChronologicalPoints: Array<{
      observedAtUtc: string;
      observedAtIst: string;
      value: number | null;
      isMissing: boolean;
    }>;
  };
}

export interface GroundedTelemetryResult {
  classification: ClassifiedAssistantQuery;
  sources: VerifiedTelemetrySource[];
  stations: StationWithFreshness[];
  notFoundStationIds: string[];
  alerts: TelemetryAlertEvidence[];
  histories: HistoricalTrendEvidence[];
  contextPromptBlock: string;
  hasVerifiedTelemetry: boolean;
}

export interface TelemetryContextDeps {
  ddb?: AwsClientLike;
  stationsTableName?: string;
  measurementsTableName?: string;
  now?: () => number;
}

export class TelemetryContextError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = "TelemetryContextError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

function sanitizeUntrustedText(
  value: string | null | undefined,
  maxLength = 80
): string {
  if (!value) return "Unknown";
  const cleaned = value.replace(/[\r\n\t\x00-\x1f<>]+/g, " ").trim();
  if (!cleaned) return "Unknown";
  return cleaned.length > maxLength
    ? `${cleaned.slice(0, maxLength - 3)}...`
    : cleaned;
}

function formatUtcAndIst(
  iso: string | null | undefined,
  nowMs: number
): {
  utc: string;
  ist: string;
  relativeAge: string;
} {
  if (!iso) {
    return {
      utc: "Unavailable",
      ist: "Unavailable",
      relativeAge: "Unavailable",
    };
  }
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) {
    return {
      utc: "Unavailable",
      ist: "Unavailable",
      relativeAge: "Unavailable",
    };
  }
  const canonicalUtc = new Date(ms).toISOString();
  const ist = `${formatIstHourLabel(canonicalUtc).label} IST`;
  const ageMinutes = Math.max(0, Math.round((nowMs - ms) / 60000));
  return {
    utc: canonicalUtc,
    ist,
    relativeAge: formatRelativeMinutes(ageMinutes),
  };
}

export function isCompatibleApiStationId(raw?: string | null): boolean {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  return /^(?:openaq-)?\d{1,12}$/i.test(trimmed);
}

function extractExplicitPromptStationIds(prompt: string): string[] {
  const ids: string[] = [];
  const addNormalized = (raw?: string) => {
    if (!isCompatibleApiStationId(raw)) return;
    const normalized = normalizeStationIdParam(raw);
    if (normalized && !ids.includes(normalized)) {
      ids.push(normalized);
    }
  };

  for (const match of prompt.matchAll(/\b(openaq-\d{1,12})\b/gi)) {
    addNormalized(match[1]);
  }
  for (const match of prompt.matchAll(
    /\bstation\s*(?:#|id)?\s*(\d{2,12})\b/gi
  )) {
    addNormalized(match[1]);
  }

  return ids.slice(0, MAX_COMPARISON_STATIONS);
}

function extractCityFromPrompt(
  prompt: string,
  selectedCity?: string
): string | undefined {
  const cleanSelected = selectedCity?.trim();
  const normalizedSelected =
    cleanSelected && cleanSelected.toLowerCase() !== "all cities"
      ? cleanSelected
      : undefined;

  // Check common prepositional city phrasing (e.g., "in Delhi", "for Bengaluru", "across Mumbai")
  const cityMatch = prompt.match(
    /\b(?:in|for|at|around|across|of)\s+([A-Z][a-zA-Z]+(?:\s+[A-Z][a-zA-Z]+)?)\b/
  );
  if (cityMatch && cityMatch[1]) {
    const candidate = cityMatch[1].trim();
    const stopWords = new Set([
      "India",
      "All",
      "All Cities",
      "ClearAir",
      "OpenAQ",
      "PM2",
      "PM10",
      "DynamoDB",
      "Bedrock",
      "Latest",
      "Recent",
    ]);
    if (!stopWords.has(candidate) && candidate.length >= 3) {
      return candidate;
    }
  }

  return normalizedSelected;
}

function detectPollutantFocus(prompt: string): "pm25" | "pm10" | "both" {
  const mentionsPm25 = /\bpm\s*2\.?5\b/i.test(prompt);
  const mentionsPm10 = /\bpm\s*10\b/i.test(prompt);
  if (mentionsPm25 && !mentionsPm10) return "pm25";
  if (mentionsPm10 && !mentionsPm25) return "pm10";
  return "both";
}

function detectTimeframe(prompt: string): {
  timeframeHours: number;
  isExcessiveTimeframeRequested: boolean;
} {
  if (/\b(month|months|year|years|annual|quarter)\b/i.test(prompt)) {
    return {
      timeframeHours: MAX_HISTORY_HOURS,
      isExcessiveTimeframeRequested: true,
    };
  }

  const dayMatch = prompt.match(/\b(\d{1,4})\s*(?:day|days|d)\b/i);
  if (dayMatch) {
    const hours = Number(dayMatch[1]) * 24;
    if (hours > MAX_HISTORY_HOURS) {
      return {
        timeframeHours: MAX_HISTORY_HOURS,
        isExcessiveTimeframeRequested: true,
      };
    }
    return {
      timeframeHours: Math.max(6, hours),
      isExcessiveTimeframeRequested: false,
    };
  }

  const hourMatch = prompt.match(/\b(\d{1,4})\s*(?:hour|hours|hr|hrs|h)\b/i);
  if (hourMatch) {
    const hours = Number(hourMatch[1]);
    if (hours > MAX_HISTORY_HOURS) {
      return {
        timeframeHours: MAX_HISTORY_HOURS,
        isExcessiveTimeframeRequested: true,
      };
    }
    return {
      timeframeHours: Math.max(1, hours),
      isExcessiveTimeframeRequested: false,
    };
  }

  if (/\b(week|weekly|7-day|seven days)\b/i.test(prompt)) {
    return {
      timeframeHours: MAX_HISTORY_HOURS,
      isExcessiveTimeframeRequested: false,
    };
  }

  return {
    timeframeHours: DEFAULT_HISTORY_HOURS,
    isExcessiveTimeframeRequested: false,
  };
}

export function classifyAssistantQuery(input: {
  prompt: string;
  selectedCity?: string;
  selectedStationId?: string;
}): ClassifiedAssistantQuery {
  const prompt = input.prompt.trim();
  const explicitStationIds = extractExplicitPromptStationIds(prompt);
  const implicitStationId = isCompatibleApiStationId(input.selectedStationId)
    ? normalizeStationIdParam(input.selectedStationId)
    : undefined;
  const requestedCity = extractCityFromPrompt(prompt, input.selectedCity);
  const pollutantFocus = detectPollutantFocus(prompt);
  const { timeframeHours, isExcessiveTimeframeRequested } =
    detectTimeframe(prompt);

  const hasDeicticStationRef =
    /\b(this\s+station|selected\s+station|current\s+station|that\s+station|my\s+station|here)\b/i.test(
      prompt
    );
  const hasExplicitCityInPrompt = Boolean(extractCityFromPrompt(prompt));
  const hasAlertsCue =
    /\b(alert|alerts|threshold|exceed|exceeds|exceeded|warning|warnings|critical|advisory|stale|delayed|delay|offline)\b/i.test(
      prompt
    );
  const hasTrendCue =
    /\b(trend|trends|history|historical|past\s+\d+|last\s+\d+|over\s+time|recent\s+changes?|change\s+over|yesterday|48\s*h|7\s*d|7\s*days|24\s*h|24\s*hours)\b/i.test(
      prompt
    );
  const hasHotspotCue =
    /\b(hotspot|hotspots|worst|most\s+polluted|highest\s+(?:recorded\s+)?(?:pollution|pm\s*2\.?5|pm\s*10|pm|levels?|concentrations?)|peak|spikes?|cleanest)\b/i.test(
      prompt
    );
  const hasComparisonCue =
    /\b(compare|comparison|comparing|versus|vs\.?|between\s+stations|across\s+stations|which\s+station|higher|lower|rank|ranking|freshest)\b/i.test(
      prompt
    );
  const hasConditionCue =
    /\b(current|currently|live|now|right\s+now|today|latest|reading|readings|conditions|air\s+quality|pollution|aqi|outdoor|walking|cycling|cricket|summary|summarize|overview|city)\b/i.test(
      prompt
    );
  const isConceptualDefinition =
    /^(what\s+is|what\s+are|what\s+does|explain|how\s+does|difference\s+between|why\s+is)\b/i.test(
      prompt
    ) &&
    explicitStationIds.length === 0 &&
    !hasDeicticStationRef &&
    !hasExplicitCityInPrompt &&
    !/\b(latest|current|now|today|station|stations|monitoring|city|reading|readings|highest|worst|hotspot|hotspots|alert|alerts|in\s+[A-Z]|24\s*h|48\s*h|7\s*d)\b/i.test(
      prompt
    );

  let intent: AssistantIntent = "general_air_quality_question";
  let isAmbiguous = false;

  if (isConceptualDefinition) {
    intent = "general_air_quality_question";
  } else if (hasAlertsCue) {
    intent = "alert_summary";
  } else if (hasTrendCue) {
    intent = "historical_trend";
  } else if (hasHotspotCue) {
    intent = "hotspot_analysis";
  } else if (hasComparisonCue) {
    intent = "pollution_comparison";
  } else if (explicitStationIds.length > 0) {
    intent = "station_lookup";
  } else if (hasExplicitCityInPrompt) {
    intent = "city_summary";
  } else if (implicitStationId && hasConditionCue) {
    intent = "station_lookup";
  } else if (requestedCity) {
    intent = "city_summary";
  } else if (hasConditionCue) {
    intent = "station_lookup";
    isAmbiguous = !implicitStationId;
  }

  // Explicit prompt station IDs take strict precedence and never pull in unrelated implicit context.
  // National hotspot, network-wide alerts/comparisons, explicit city queries (without "this station"),
  // and general air-quality questions also ignore unrelated implicit station selections.
  let requestedStationIds: string[] = [];
  if (explicitStationIds.length > 0) {
    requestedStationIds = explicitStationIds;
  } else if (implicitStationId) {
    const isNetworkWideHotspot =
      intent === "hotspot_analysis" && !hasDeicticStationRef;
    const isGeneralConcept =
      intent === "general_air_quality_question" && !hasDeicticStationRef;
    const isCityOnlyQuery =
      (intent === "city_summary" || hasExplicitCityInPrompt) &&
      !hasDeicticStationRef;
    const isMultiStationPrompt =
      (intent === "pollution_comparison" || intent === "alert_summary") &&
      /\b(all\s+stations|monitoring\s+stations|across\s+stations|which\s+stations|network|cities)\b/i.test(
        prompt
      ) &&
      !hasDeicticStationRef;

    if (
      !isNetworkWideHotspot &&
      !isGeneralConcept &&
      !isCityOnlyQuery &&
      !isMultiStationPrompt
    ) {
      requestedStationIds = [implicitStationId];
    }
  }

  return {
    intent,
    pollutantFocus,
    requestedStationIds,
    requestedCity,
    timeframeHours,
    isExcessiveTimeframeRequested,
    isAmbiguous,
  };
}

async function fetchStationsByIds(
  ddb: AwsClientLike,
  stationsTableName: string,
  stationIds: string[],
  nowMs: number
): Promise<{
  stations: StationWithFreshness[];
  notFoundStationIds: string[];
}> {
  const uniqueIds = Array.from(new Set(stationIds)).slice(
    0,
    MAX_COMPARISON_STATIONS
  );
  const results = await Promise.all(
    uniqueIds.map(async (stationId) => {
      const resp = (await ddb.send(
        new GetCommand({
          TableName: stationsTableName,
          Key: { stationId },
        })
      )) as { Item?: Record<string, unknown> };
      return { stationId, item: resp.Item };
    })
  );

  const stations: StationWithFreshness[] = [];
  const notFoundStationIds: string[] = [];

  for (const entry of results) {
    if (!entry.item) {
      notFoundStationIds.push(entry.stationId);
      continue;
    }
    stations.push(
      enrichStationWithFreshness(dynamoItemToStation(entry.item), nowMs)
    );
  }

  return { stations, notFoundStationIds };
}

async function fetchStationsByCityOrCatalog(
  ddb: AwsClientLike,
  stationsTableName: string,
  nowMs: number,
  options: { city?: string; maxItems?: number }
): Promise<StationWithFreshness[]> {
  const maxItems = options.maxItems ?? MAX_CONTEXT_STATIONS;

  if (options.city) {
    const cityRes = await queryAllPages<Record<string, unknown>>(
      ddb,
      {
        TableName: stationsTableName,
        IndexName: "CityObservedIndex",
        KeyConditionExpression: "city = :city",
        ExpressionAttributeValues: { ":city": options.city },
        ScanIndexForward: false,
      },
      { maxItems, maxPages: 2 }
    );

    if (cityRes.items.length > 0) {
      return cityRes.items.map((item) =>
        enrichStationWithFreshness(dynamoItemToStation(item), nowMs)
      );
    }

    // Fallback case-insensitive match within bounded India catalog (never a Scan)
    const catalogRes = await queryAllPages<Record<string, unknown>>(
      ddb,
      {
        TableName: stationsTableName,
        IndexName: "CatalogPartitionIndex",
        KeyConditionExpression: "countryCode = :cc",
        ExpressionAttributeValues: { ":cc": DEFAULT_COUNTRY_CODE },
        ScanIndexForward: false,
      },
      { maxItems: 50, maxPages: 2 }
    );

    const targetLower = options.city.toLowerCase();
    return catalogRes.items
      .map((item) => enrichStationWithFreshness(dynamoItemToStation(item), nowMs))
      .filter((st) => st.city.toLowerCase() === targetLower)
      .slice(0, maxItems);
  }

  const catalogRes = await queryAllPages<Record<string, unknown>>(
    ddb,
    {
      TableName: stationsTableName,
      IndexName: "CatalogPartitionIndex",
      KeyConditionExpression: "countryCode = :cc",
      ExpressionAttributeValues: { ":cc": DEFAULT_COUNTRY_CODE },
      ScanIndexForward: false,
    },
    { maxItems, maxPages: 2 }
  );

  return catalogRes.items.map((item) =>
    enrichStationWithFreshness(dynamoItemToStation(item), nowMs)
  );
}

function buildAlertsFromStations(
  stations: StationWithFreshness[]
): TelemetryAlertEvidence[] {
  const alerts: TelemetryAlertEvidence[] = [];

  for (const st of stations) {
    if (
      st.latestPm25 !== null &&
      st.latestPm25 > 35 &&
      (st.pm25Freshness.status === "fresh" ||
        st.pm25Freshness.status === "delayed")
    ) {
      alerts.push({
        stationId: st.id,
        stationName: sanitizeUntrustedText(st.name),
        city: sanitizeUntrustedText(st.city, 60),
        category: "pollution_threshold",
        severity: st.latestPm25 > 90 ? "critical" : "warning",
        pollutant: "pm25",
        value: st.latestPm25,
        unit: st.unit,
        observedAt: st.pm25ObservedAt ?? st.lastObservedAt,
        freshness: st.pm25Freshness.status,
        note: `PM2.5 ${st.latestPm25} ${st.unit} exceeds 35 ${st.unit} threshold (${st.pm25Freshness.label}).`,
      });
    }

    if (
      st.latestPm10 !== null &&
      st.latestPm10 > 80 &&
      (st.pm10Freshness.status === "fresh" ||
        st.pm10Freshness.status === "delayed")
    ) {
      alerts.push({
        stationId: st.id,
        stationName: sanitizeUntrustedText(st.name),
        city: sanitizeUntrustedText(st.city, 60),
        category: "pollution_threshold",
        severity: st.latestPm10 > 150 ? "critical" : "warning",
        pollutant: "pm10",
        value: st.latestPm10,
        unit: st.unit,
        observedAt: st.pm10ObservedAt ?? st.lastObservedAt,
        freshness: st.pm10Freshness.status,
        note: `PM10 ${st.latestPm10} ${st.unit} exceeds 80 ${st.unit} threshold (${st.pm10Freshness.label}).`,
      });
    }

    if (st.pm25Freshness.status === "stale" && st.latestPm25 !== null) {
      alerts.push({
        stationId: st.id,
        stationName: sanitizeUntrustedText(st.name),
        city: sanitizeUntrustedText(st.city, 60),
        category: "data_delay",
        severity: "advisory",
        pollutant: "pm25",
        value: st.latestPm25,
        unit: st.unit,
        observedAt: st.pm25ObservedAt ?? st.lastObservedAt,
        freshness: "stale",
        note: `PM2.5 channel is stale (${formatRelativeMinutes(
          st.pm25Freshness.ageMinutes
        )}) and excluded from live threshold alerts.`,
      });
    }

    if (st.pm10Freshness.status === "stale" && st.latestPm10 !== null) {
      alerts.push({
        stationId: st.id,
        stationName: sanitizeUntrustedText(st.name),
        city: sanitizeUntrustedText(st.city, 60),
        category: "data_delay",
        severity: "advisory",
        pollutant: "pm10",
        value: st.latestPm10,
        unit: st.unit,
        observedAt: st.pm10ObservedAt ?? st.lastObservedAt,
        freshness: "stale",
        note: `PM10 channel is stale (${formatRelativeMinutes(
          st.pm10Freshness.ageMinutes
        )}) and excluded from live threshold alerts.`,
      });
    }
  }

  return alerts;
}

async function fetchBoundedHistoriesForStations(
  ddb: AwsClientLike,
  measurementsTableName: string,
  stations: StationWithFreshness[],
  pollutantFocus: "pm25" | "pm10" | "both",
  hoursCount: number,
  nowMs: number
): Promise<HistoricalTrendEvidence[]> {
  const targetStations = stations.slice(0, MAX_HISTORY_STATIONS);
  const clampedHours = Math.max(1, Math.min(hoursCount, MAX_HISTORY_HOURS));

  const queryPollutant = async (
    stationId: string,
    pollutant: PollutantCode,
    startIso: string,
    endIso: string
  ): Promise<ClearAirMeasurementRecord[]> => {
    const startSk = `${startIso}#`;
    const endSk = `${endIso}#~`;
    const { items } = await queryAllPages<ClearAirMeasurementRecord>(
      ddb,
      {
        TableName: measurementsTableName,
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
        maxItems: MAX_MEASUREMENTS_PER_POLLUTANT_QUERY,
        maxPages: 3,
      }
    );
    return items;
  };

  const results = await Promise.all(
    targetStations.map(async (st) => {
      const window = computeSevenDayWindow(st.lastObservedAt, nowMs);
      const endMs = window.endMs;
      const startMs = endMs - clampedHours * 3600 * 1000;
      const startIso = new Date(startMs).toISOString();
      const endIso = new Date(endMs).toISOString();

      const includePm25 =
        pollutantFocus === "pm25" || pollutantFocus === "both";
      const includePm10 =
        pollutantFocus === "pm10" || pollutantFocus === "both";

      const [pm25Records, pm10Records] = await Promise.all([
        includePm25
          ? queryPollutant(st.id, "pm25", startIso, endIso)
          : Promise.resolve([]),
        includePm10
          ? queryPollutant(st.id, "pm10", startIso, endIso)
          : Promise.resolve([]),
      ]);

      const built = buildStationHistoryFromRecords({
        stationId: st.id,
        pm25Records,
        pm10Records,
        endIso,
        hoursCount: clampedHours,
      });

      const summarizeChannel = (pollutant: "pm25" | "pm10") => {
        const series = built.hourly.map((pt) =>
          pollutant === "pm25" ? pt.pm25 : pt.pm10
        );
        const stats = computeSeriesStats(series);
        const validValues = series.filter(
          (v): v is number => v !== null && !Number.isNaN(v)
        );
        const latest =
          validValues.length > 0 ? validValues[validValues.length - 1] : null;
        const earliest = validValues.length > 0 ? validValues[0] : null;
        const deltaPercent =
          validValues.length >= 2 &&
            earliest !== null &&
            latest !== null &&
            earliest > 0
            ? Number((((latest - earliest) / earliest) * 100).toFixed(1))
            : null;
        // Include up to the latest 24 chronological hourly points (bounded cleanly by serializeBoundedContextPayload)
        const slice = built.hourly.slice(-24);
        return {
          unit: st.unit,
          validHoursCount: stats.validCount,
          missingHoursCount: stats.missingCount,
          min: stats.min,
          max: stats.max,
          avg: stats.avg,
          latest,
          deltaPercent,
          recentChronologicalPoints: slice.map((pt) => {
            const val = pollutant === "pm25" ? pt.pm25 : pt.pm10;
            return {
              observedAtUtc: pt.timestamp,
              observedAtIst: `${pt.label} IST`,
              value: val,
              isMissing: val === null,
            };
          }),
        };
      };

      const startFmt = formatUtcAndIst(startIso, nowMs);
      const endFmt = formatUtcAndIst(endIso, nowMs);

      const entry: HistoricalTrendEvidence = {
        stationId: st.id,
        stationName: sanitizeUntrustedText(st.name),
        city: sanitizeUntrustedText(st.city, 60),
        windowStartUtc: startFmt.utc,
        windowEndUtc: endFmt.utc,
        windowStartIst: startFmt.ist,
        windowEndIst: endFmt.ist,
        hoursRequested: clampedHours,
        ...(includePm25 ? { pm25: summarizeChannel("pm25") } : {}),
        ...(includePm10 ? { pm10: summarizeChannel("pm10") } : {}),
      };
      return entry;
    })
  );

  return results;
}

function buildDeterministicSources(
  stations: StationWithFreshness[],
  histories: HistoricalTrendEvidence[],
  pollutantFocus: "pm25" | "pm10" | "both",
  nowMs: number,
  intent?: AssistantIntent
): VerifiedTelemetrySource[] {
  const deduped = new Map<string, VerifiedTelemetrySource>();
  const addSource = (src: VerifiedTelemetrySource) => {
    if (deduped.size >= MAX_SOURCES) return;
    const key = `${src.stationId}#${src.pollutant ?? "station"}#${src.observedAt}`;
    if (!deduped.has(key)) {
      deduped.set(key, src);
    }
  };

  // For hotspot/ranking prompts, prioritize stations with valid current readings in focus
  // so source citations stay anchored to the ranked subset before filling remaining slots.
  const orderedStations =
    intent === "hotspot_analysis" || intent === "pollution_comparison"
      ? [...stations].sort((a, b) => {
          const score = (st: StationWithFreshness) => {
            const pm25Ok =
              pollutantFocus !== "pm10" &&
              st.latestPm25 !== null &&
              (st.pm25Freshness.status === "fresh" ||
                st.pm25Freshness.status === "delayed")
                ? (st.latestPm25 as number)
                : -1;
            const pm10Ok =
              pollutantFocus !== "pm25" &&
              st.latestPm10 !== null &&
              (st.pm10Freshness.status === "fresh" ||
                st.pm10Freshness.status === "delayed")
                ? (st.latestPm10 as number)
                : -1;
            return Math.max(pm25Ok, pm10Ok);
          };
          return score(b) - score(a);
        })
      : stations;

  for (const st of orderedStations) {
    const stationName = sanitizeUntrustedText(st.name);
    const city = sanitizeUntrustedText(st.city, 60);
    const includePm25 =
      pollutantFocus === "pm25" || pollutantFocus === "both";
    const includePm10 =
      pollutantFocus === "pm10" || pollutantFocus === "both";

    if (includePm25) {
      const rawObservedAt =
        st.pm25ObservedAt !== undefined ? st.pm25ObservedAt : st.lastObservedAt;
      const observedAt =
        st.latestPm25 === null ? "Unavailable" : rawObservedAt || "Unavailable";
      addSource({
        stationId: st.id,
        stationName,
        city,
        pollutant: "pm25",
        value: st.latestPm25,
        unit: st.unit,
        valueLabel:
          st.latestPm25 !== null ? `${st.latestPm25} ${st.unit}` : "Unavailable",
        observedAt,
        freshness:
          st.latestPm25 === null ? "unavailable" : st.pm25Freshness.status,
      });
    }

    if (includePm10) {
      const rawObservedAt =
        st.pm10ObservedAt !== undefined ? st.pm10ObservedAt : st.lastObservedAt;
      const observedAt =
        st.latestPm10 === null ? "Unavailable" : rawObservedAt || "Unavailable";
      addSource({
        stationId: st.id,
        stationName,
        city,
        pollutant: "pm10",
        value: st.latestPm10,
        unit: st.unit,
        valueLabel:
          st.latestPm10 !== null ? `${st.latestPm10} ${st.unit}` : "Unavailable",
        observedAt,
        freshness:
          st.latestPm10 === null ? "unavailable" : st.pm10Freshness.status,
      });
    }
  }

  // Also ensure any retrieved historical endpoint measurement is clearly attributed as hourly aggregated telemetry
  for (const hist of histories) {
    for (const pollutant of ["pm25", "pm10"] as const) {
      const ch = hist[pollutant];
      if (!ch) continue;
      const lastValid = [...ch.recentChronologicalPoints]
        .reverse()
        .find((pt) => !pt.isMissing && pt.value !== null);
      if (lastValid && lastValid.value !== null) {
        const ageMinutes = Math.max(
          0,
          Math.round((nowMs - Date.parse(lastValid.observedAtUtc)) / 60000)
        );
        const freshness: FreshnessLevel =
          ageMinutes <= 60
            ? "fresh"
            : ageMinutes <= 240
              ? "delayed"
              : "stale";
        addSource({
          stationId: hist.stationId,
          stationName: hist.stationName,
          city: hist.city,
          pollutant,
          value: lastValid.value,
          unit: ch.unit,
          valueLabel: `${lastValid.value} ${ch.unit} (latest hourly avg)`,
          observedAt: lastValid.observedAtUtc,
          freshness,
        });
      }
    }
  }

  return Array.from(deduped.values());
}

function buildContextPromptBlock(params: {
  classification: ClassifiedAssistantQuery;
  stations: StationWithFreshness[];
  notFoundStationIds: string[];
  alerts: TelemetryAlertEvidence[];
  histories: HistoricalTrendEvidence[];
  nowMs: number;
}): string {
  const {
    classification,
    stations,
    notFoundStationIds,
    alerts,
    histories,
    nowMs,
  } = params;

  const currentRankablePm25 = stations
    .filter(
      (s) =>
        s.latestPm25 !== null &&
        (s.pm25Freshness.status === "fresh" ||
          s.pm25Freshness.status === "delayed")
    )
    .sort((a, b) => (b.latestPm25 ?? 0) - (a.latestPm25 ?? 0));

  const currentRankablePm10 = stations
    .filter(
      (s) =>
        s.latestPm10 !== null &&
        (s.pm10Freshness.status === "fresh" ||
          s.pm10Freshness.status === "delayed")
    )
    .sort((a, b) => (b.latestPm10 ?? 0) - (a.latestPm10 ?? 0));

  const avg = (vals: number[]) =>
    vals.length > 0
      ? Number((vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(1))
      : null;

  const structuredPayload = {
    queryClassification: {
      intent: classification.intent,
      pollutantFocus: classification.pollutantFocus,
      requestedCity: classification.requestedCity ?? null,
      requestedStationIds: classification.requestedStationIds,
      timeframeHours: classification.timeframeHours,
      timeframeBoundedNotice: classification.isExcessiveTimeframeRequested
        ? `Requested historical window exceeded the ${MAX_HISTORY_HOURS}-hour (7-day) limit and was bounded to ${MAX_HISTORY_HOURS} hours.`
        : null,
      ambiguousNotice: classification.isAmbiguous
        ? "User did not specify a station or city; only a small bounded set of recently observed stations is provided. Ask which station or city they want if more specificity is needed."
        : null,
    },
    notFoundStationIds,
    stationCountRetrieved: stations.length,
    coverageScopeNotice:
      classification.requestedCity
        ? `Bounded query inspected up to ${stations.length} matching station(s) in ${classification.requestedCity} via CityObservedIndex.`
        : classification.requestedStationIds.length > 0
          ? `Targeted lookup of ${stations.length} requested station(s).`
          : `Bounded catalog query inspected ${stations.length} recently observed stations via CatalogPartitionIndex (not an exhaustive nationwide scan).`,
    verifiedCurrentAggregates: {
      note: "Averages and rankings below include ONLY fresh or delayed valid numeric readings; stale and missing/unavailable readings are excluded.",
      currentPm25AverageUgM3: avg(
        currentRankablePm25.map((s) => s.latestPm25 as number)
      ),
      currentPm25StationsIncluded: currentRankablePm25.length,
      highestCurrentPm25Station: currentRankablePm25[0]
        ? {
          stationId: currentRankablePm25[0].id,
          stationName: sanitizeUntrustedText(currentRankablePm25[0].name),
          value: currentRankablePm25[0].latestPm25,
          unit: currentRankablePm25[0].unit,
          freshness: currentRankablePm25[0].pm25Freshness.status,
        }
        : null,
      currentPm10AverageUgM3: avg(
        currentRankablePm10.map((s) => s.latestPm10 as number)
      ),
      currentPm10StationsIncluded: currentRankablePm10.length,
      highestCurrentPm10Station: currentRankablePm10[0]
        ? {
          stationId: currentRankablePm10[0].id,
          stationName: sanitizeUntrustedText(currentRankablePm10[0].name),
          value: currentRankablePm10[0].latestPm10,
          unit: currentRankablePm10[0].unit,
          freshness: currentRankablePm10[0].pm10Freshness.status,
        }
        : null,
    },
    stations: stations.map((st) => ({
      stationId: st.id,
      stationName: sanitizeUntrustedText(st.name),
      city: sanitizeUntrustedText(st.city, 60),
      region: sanitizeUntrustedText(st.region, 60),
      isSimulated: st.isSimulated,
      lastIngestedAtUtc: st.lastIngestedAt ?? "Unavailable",
      pm25: {
        value: st.latestPm25,
        unit: st.unit,
        isMissing: st.latestPm25 === null,
        isLive: st.pm25Freshness.isCurrent,
        freshnessStatus:
          st.latestPm25 === null ? "unavailable" : st.pm25Freshness.status,
        freshnessLabel:
          st.latestPm25 === null ? "Unavailable" : st.pm25Freshness.label,
        freshnessNote: st.pm25Freshness.description,
        observedAt: formatUtcAndIst(
          st.latestPm25 === null
            ? null
            : st.pm25ObservedAt !== undefined
              ? st.pm25ObservedAt
              : st.lastObservedAt,
          nowMs
        ),
      },
      pm10: {
        value: st.latestPm10,
        unit: st.unit,
        isMissing: st.latestPm10 === null,
        isLive: st.pm10Freshness.isCurrent,
        freshnessStatus:
          st.latestPm10 === null ? "unavailable" : st.pm10Freshness.status,
        freshnessLabel:
          st.latestPm10 === null ? "Unavailable" : st.pm10Freshness.label,
        freshnessNote: st.pm10Freshness.description,
        observedAt: formatUtcAndIst(
          st.latestPm10 === null
            ? null
            : st.pm10ObservedAt !== undefined
              ? st.pm10ObservedAt
              : st.lastObservedAt,
          nowMs
        ),
      },
    })),
    alerts: alerts.slice(0, 12),
    historicalTrends: histories,
  };

  return serializeBoundedContextPayload(structuredPayload);
}

export function serializeBoundedContextPayload(
  payload: Record<string, unknown>,
  maxChars = MAX_CONTEXT_BLOCK_CHARS
): string {
  const wrap = (body: string) =>
    `<telemetry_evidence>\n${body}\n</telemetry_evidence>`;

  const pretty = wrap(JSON.stringify(payload, null, 2));
  if (pretty.length <= maxChars) {
    return pretty;
  }

  const mutable: Record<string, unknown> = {
    ...payload,
    contextTruncated: true,
  };

  // Step 1: Trim chronological hourly points per trend entry before removing stations
  if (Array.isArray(mutable.historicalTrends)) {
    mutable.historicalTrends = mutable.historicalTrends.map((trend) => {
      if (!trend || typeof trend !== "object") return trend;
      const copy = { ...(trend as Record<string, unknown>) };
      for (const chKey of ["pm25", "pm10"] as const) {
        const ch = copy[chKey];
        if (ch && typeof ch === "object") {
          const chObj = { ...(ch as Record<string, unknown>) };
          if (Array.isArray(chObj.recentChronologicalPoints)) {
            chObj.recentChronologicalPoints =
              chObj.recentChronologicalPoints.slice(-6);
          }
          copy[chKey] = chObj;
        }
      }
      return copy;
    });
  }

  let compact = wrap(JSON.stringify(mutable));
  if (compact.length <= maxChars) {
    return compact;
  }

  // Step 2: Trim alerts and extra stations iteratively until strictly bounded
  if (Array.isArray(mutable.alerts)) {
    mutable.alerts = mutable.alerts.slice(0, 6);
  }
  if (Array.isArray(mutable.historicalTrends)) {
    mutable.historicalTrends = mutable.historicalTrends.slice(0, 2);
  }
  if (Array.isArray(mutable.stations)) {
    const stationsCopy = [...mutable.stations];
    while (
      stationsCopy.length > 1 &&
      wrap(JSON.stringify({ ...mutable, stations: stationsCopy })).length >
      maxChars
    ) {
      stationsCopy.pop();
    }
    mutable.stations = stationsCopy;
  }

  compact = wrap(JSON.stringify(mutable));
  if (compact.length <= maxChars) {
    return compact;
  }

  // Step 3: Minimal guaranteed-bounded summary fallback
  const minimal = {
    queryClassification: mutable.queryClassification,
    notFoundStationIds: mutable.notFoundStationIds,
    stationCountRetrieved: mutable.stationCountRetrieved,
    verifiedCurrentAggregates: mutable.verifiedCurrentAggregates,
    contextTruncated: true,
  };
  const minimalWrapped = wrap(JSON.stringify(minimal));
  if (minimalWrapped.length <= maxChars) {
    return minimalWrapped;
  }

  const overhead = "<telemetry_evidence>\n\n</telemetry_evidence>".length;
  return wrap(JSON.stringify(minimal).slice(0, Math.max(0, maxChars - overhead)));
}

export async function retrieveGroundedTelemetryContext(
  input: {
    prompt: string;
    selectedCity?: string;
    selectedStationId?: string;
  },
  deps: TelemetryContextDeps = {}
): Promise<GroundedTelemetryResult> {
  const ddb = deps.ddb ?? getDynamoDocClient();
  const stationsTableName =
    deps.stationsTableName ||
    process.env.STATIONS_TABLE ||
    "ClearAirStations";
  const measurementsTableName =
    deps.measurementsTableName ||
    process.env.MEASUREMENTS_TABLE ||
    "ClearAirMeasurements";
  const nowMs = (deps.now ?? Date.now)();

  const classification = classifyAssistantQuery(input);

  let stations: StationWithFreshness[] = [];
  let notFoundStationIds: string[] = [];
  let alerts: TelemetryAlertEvidence[] = [];
  let histories: HistoricalTrendEvidence[] = [];

  try {
    const shouldSkipRetrieval =
      classification.intent === "general_air_quality_question" &&
      classification.requestedStationIds.length === 0 &&
      !classification.requestedCity;

    if (!shouldSkipRetrieval) {
      if (classification.requestedStationIds.length > 0) {
        const direct = await fetchStationsByIds(
          ddb,
          stationsTableName,
          classification.requestedStationIds,
          nowMs
        );
        stations = direct.stations;
        notFoundStationIds = direct.notFoundStationIds;

        // When comparing or analyzing hotspots with only 1 explicit station ID, also fetch bounded city/catalog peers
        if (
          (classification.intent === "pollution_comparison" ||
            classification.intent === "hotspot_analysis" ||
            classification.intent === "alert_summary") &&
          stations.length < 2
        ) {
          const peerCity =
            classification.requestedCity ?? stations[0]?.city ?? undefined;
          const peers = await fetchStationsByCityOrCatalog(
            ddb,
            stationsTableName,
            nowMs,
            { city: peerCity, maxItems: MAX_CONTEXT_STATIONS }
          );
          const seen = new Set(stations.map((s) => s.id));
          for (const p of peers) {
            if (!seen.has(p.id) && stations.length < MAX_CONTEXT_STATIONS) {
              stations.push(p);
              seen.add(p.id);
            }
          }
        }
      } else {
        const queryLimit = classification.isAmbiguous
          ? 5
          : classification.intent === "hotspot_analysis" &&
              !classification.requestedCity
            ? MAX_HOTSPOT_STATIONS
            : MAX_CONTEXT_STATIONS;
        stations = await fetchStationsByCityOrCatalog(
          ddb,
          stationsTableName,
          nowMs,
          {
            city: classification.requestedCity,
            maxItems: queryLimit,
          }
        );
      }

      if (classification.intent === "alert_summary" && stations.length > 0) {
        alerts = buildAlertsFromStations(stations);
      }

      if (
        classification.intent === "historical_trend" &&
        stations.length > 0
      ) {
        histories = await fetchBoundedHistoriesForStations(
          ddb,
          measurementsTableName,
          stations,
          classification.pollutantFocus,
          classification.timeframeHours,
          nowMs
        );
      }
    }
  } catch (err) {
    if (err instanceof TelemetryContextError) {
      throw err;
    }
    throw new TelemetryContextError(
      503,
      "TELEMETRY_UNAVAILABLE",
      "Environmental telemetry storage is temporarily unavailable."
    );
  }

  const sources = buildDeterministicSources(
    stations,
    histories,
    classification.pollutantFocus,
    nowMs,
    classification.intent
  );

  const contextPromptBlock = buildContextPromptBlock({
    classification,
    stations,
    notFoundStationIds,
    alerts,
    histories,
    nowMs,
  });

  return {
    classification,
    sources,
    stations,
    notFoundStationIds,
    alerts,
    histories,
    contextPromptBlock,
    hasVerifiedTelemetry:
      stations.length > 0 || alerts.length > 0 || histories.length > 0,
  };
}
