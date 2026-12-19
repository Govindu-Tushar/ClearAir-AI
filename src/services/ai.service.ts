import { INITIAL_AI_MESSAGES, SUGGESTED_AI_PROMPTS } from "@/data/mock/ai";
import { DEMO_DATA_METADATA } from "@/data/mock/stations";
import {
  computeSeriesStats,
  getAirQualityBand,
  getBandMeta,
} from "@/lib/air-quality";
import {
  ApiClient,
  ApiClientError,
  getActiveDataMode,
  getConfiguredAwsApiClient,
  sanitizeStationIdForMode,
} from "@/lib/api-client";
import { resolveDemoAsync } from "@/lib/async-utils";
import { formatRelativeMinutes, formatTimestamp } from "@/lib/date-utils";
import {
  createMeasurementService,
  measurementService,
  type MeasurementService,
} from "@/services/measurement.service";
import {
  createStationService,
  stationService,
  type StationService,
} from "@/services/station.service";
import type {
  AIMessage,
  AIMessageSource,
  AssistantHistoryTurn,
  AssistantQueryContext,
  AssistantResponse,
} from "@/types/ai";
import type { DataSourceMode } from "@/types/air-quality";
import type { FreshnessLevel } from "@/types/measurement";
import type { StationWithFreshness } from "@/types/station";

export const MAX_ASSISTANT_HISTORY_TURNS = 6;
export const BEDROCK_ASSISTANT_TIMEOUT_MS = 32_000;
export const ASSISTANT_PASSCODE_HEADER = "X-ClearAir-Passcode";

const WELCOME_MESSAGE_IDS = new Set([
  "ai-welcome",
  "aws-welcome",
  "openaq-welcome",
]);

export interface AssistantRequestPayload {
  prompt: string;
  history: AssistantHistoryTurn[];
  selectedCity?: string;
  selectedStationId?: string;
}

export interface AIService {
  readonly mode: DataSourceMode;
  readonly providerLabel: string;
  readonly isSimulated: boolean;
  readonly isBedrockBackendActive: boolean;
  getInitialMessages(options?: { signal?: AbortSignal }): Promise<AIMessage[]>;
  getSuggestedPrompts(): readonly string[];
  ask(
    prompt: string,
    context: AssistantQueryContext,
    options?: { signal?: AbortSignal }
  ): Promise<AssistantResponse>;
}

/**
 * Builds at most 6 chronological previous turns for POST /assistant/query,
 * excluding synthetic welcome banners, failed messages, empty messages, and
 * any trailing copy of the current prompt.
 */
export function buildBoundedConversationHistory(
  messages: AIMessage[] | undefined,
  currentPrompt?: string
): AssistantHistoryTurn[] {
  if (!Array.isArray(messages) || messages.length === 0) {
    return [];
  }

  const trimmedCurrent = currentPrompt?.trim();
  const validTurns: AssistantHistoryTurn[] = [];

  for (const msg of messages) {
    if (!msg || msg.isError) continue;
    if (WELCOME_MESSAGE_IDS.has(msg.id)) continue;
    if (msg.role !== "user" && msg.role !== "assistant") continue;
    const text = typeof msg.content === "string" ? msg.content.trim() : "";
    if (!text) continue;
    validTurns.push({
      role: msg.role,
      content: text,
    });
  }

  // Prevent sending the current prompt inside history if UI appended it prior to calling ask()
  if (trimmedCurrent && validTurns.length > 0) {
    const last = validTurns[validTurns.length - 1];
    if (last.role === "user" && last.content === trimmedCurrent) {
      validTurns.pop();
    }
  }

  // Enforce strict alternating user/assistant ordering without dropping repeated Q->A->Q pairs
  const alternating: AssistantHistoryTurn[] = [];
  for (const turn of validTurns) {
    if (alternating.length === 0 && turn.role !== "user") {
      continue;
    }
    const prev = alternating[alternating.length - 1];
    if (prev && prev.role === turn.role) {
      // Replace an orphaned consecutive user/assistant turn with the newer turn of the same role
      alternating[alternating.length - 1] = turn;
    } else {
      alternating.push(turn);
    }
  }

  const sliced = alternating.slice(-MAX_ASSISTANT_HISTORY_TURNS);
  while (sliced.length > 0 && sliced[0].role !== "user") {
    sliced.shift();
  }
  return sliced;
}

export function buildAssistantRequestPayload(
  prompt: string,
  context: AssistantQueryContext,
  mode: DataSourceMode = "api"
): AssistantRequestPayload {
  const trimmedPrompt = prompt.trim();
  const history = buildBoundedConversationHistory(
    context.history,
    trimmedPrompt
  );
  const selectedCity = context.selectedCity?.trim();
  const selectedStationId = sanitizeStationIdForMode(
    context.selectedStationId,
    mode
  );

  return {
    prompt: trimmedPrompt,
    history,
    ...(selectedCity && selectedCity !== "All Cities"
      ? { selectedCity }
      : {}),
    ...(selectedStationId ? { selectedStationId } : {}),
  };
}

function normalizeFreshnessStatus(raw: unknown): FreshnessLevel {
  if (
    raw === "fresh" ||
    raw === "delayed" ||
    raw === "stale" ||
    raw === "unavailable"
  ) {
    return raw;
  }
  return "unavailable";
}

export function normalizeAssistantResponse(
  raw: AssistantResponse
): AssistantResponse {
  const sources: AIMessageSource[] = Array.isArray(raw.sources)
    ? raw.sources.map((src) => {
        const pollutant =
          src.pollutant === "pm25" || src.pollutant === "pm10"
            ? src.pollutant
            : undefined;
        const unit = typeof src.unit === "string" ? src.unit : "µg/m³";
        const value =
          typeof src.value === "number" && Number.isFinite(src.value)
            ? src.value
            : null;
        const valueLabel =
          typeof src.valueLabel === "string" && src.valueLabel.trim().length > 0
            ? src.valueLabel
            : value !== null
              ? `${value} ${unit}`
              : "Unavailable";

        return {
          stationId: String(src.stationId ?? "unknown"),
          stationName: String(src.stationName ?? "Unknown Station"),
          city: String(src.city ?? "Unknown"),
          ...(pollutant ? { pollutant } : {}),
          ...(src.value !== undefined ? { value } : {}),
          ...(src.unit !== undefined ? { unit } : {}),
          valueLabel,
          observedAt: String(src.observedAt ?? "Unavailable"),
          freshness: normalizeFreshnessStatus(src.freshness),
        };
      })
    : [];

  return {
    content: typeof raw.content === "string" ? raw.content : "",
    sources,
    isSimulated: Boolean(raw.isSimulated),
    providerLabel:
      typeof raw.providerLabel === "string" && raw.providerLabel.trim()
        ? raw.providerLabel
        : "AWS Analytics Engine",
    ...(typeof raw.requestId === "string" && raw.requestId
      ? { requestId: raw.requestId }
      : {}),
  };
}

function toSourceRef(
  station: StationWithFreshness,
  pollutant: "pm25" | "pm10" = "pm25"
): AIMessageSource {
  const val = pollutant === "pm25" ? station.latestPm25 : station.latestPm10;
  const fresh =
    pollutant === "pm25" ? station.pm25Freshness : station.pm10Freshness;
  const label =
    val !== null
      ? `${val} µg/m³ ${pollutant === "pm25" ? "PM2.5" : "PM10"}`
      : `Unavailable`;
  const rawObservedAt =
    pollutant === "pm25" ? station.pm25ObservedAt : station.pm10ObservedAt;
  const observedAt =
    val === null
      ? "Unavailable"
      : (rawObservedAt !== undefined ? rawObservedAt : station.lastObservedAt) ||
        "Unavailable";

  return {
    stationId: station.id,
    stationName: station.name,
    city: station.city,
    pollutant,
    value: val,
    unit: station.unit,
    valueLabel: label,
    observedAt,
    freshness: val === null ? "unavailable" : fresh.status,
  };
}

class GroundedTelemetryAIService implements AIService {
  private readonly stationSvc: StationService;
  private readonly measurementSvc: MeasurementService;
  private readonly customClient?: ApiClient;

  constructor(
    stationSvc: StationService,
    measurementSvc: MeasurementService,
    customClient?: ApiClient
  ) {
    this.stationSvc = stationSvc;
    this.measurementSvc = measurementSvc;
    this.customClient = customClient;
  }

  get mode(): DataSourceMode {
    return this.stationSvc.mode;
  }

  get isSimulated(): boolean {
    return this.stationSvc.mode === "demo";
  }

  private resolveApiBackendClient(): ApiClient | undefined {
    if (this.mode !== "api") {
      return undefined;
    }
    return this.customClient ?? getConfiguredAwsApiClient();
  }

  get isBedrockBackendActive(): boolean {
    return Boolean(this.resolveApiBackendClient());
  }

  get providerLabel(): string {
    if (this.isSimulated) {
      return "Simulated Assistant (Demo Mode)";
    }
    if (this.isBedrockBackendActive) {
      return "AWS Analytics Engine";
    }
    return "OpenAQ Telemetry Summary (Rule-based — AWS API URL not configured)";
  }

  async getInitialMessages(options?: {
    signal?: AbortSignal;
  }): Promise<AIMessage[]> {
    if (this.isSimulated) {
      return resolveDemoAsync(() => INITIAL_AI_MESSAGES, options?.signal, 40);
    }

    if (this.isBedrockBackendActive) {
      return [
        {
          id: "aws-welcome",
          role: "assistant",
          createdAt: new Date().toISOString(),
          isSimulated: false,
          providerLabel: this.providerLabel,
          content:
            "Hello — I am **ClearAir Intelligence** connected to the **ClearAir AWS Assistant API** (grounded in DynamoDB telemetry via **AWS Analytics Engine** by default).\n\nAsk about monitoring stations, PM2.5 or PM10 comparisons, historical trends, statistical anomalies, short-term estimates, or alerts.",
          sources: [],
        },
      ];
    }

    const stations = await this.stationSvc.getStations({
      signal: options?.signal,
    });
    const activePm25 = stations.filter((s) => s.latestPm25 !== null).slice(0, 2);

    return [
      {
        id: "openaq-welcome",
        role: "assistant",
        createdAt: new Date().toISOString(),
        isSimulated: false,
        providerLabel: this.providerLabel,
        content: `Hello — I am **ClearAir Intelligence** running against **Live OpenAQ v3 Telemetry** (${stations.length} Indian stations retrieved). Responses use local rule-based OpenAQ summarization because \`NEXT_PUBLIC_CLEARAIR_API_URL\` is not configured (Amazon Bedrock is not connected).`,
        sources: activePm25.map((s) => toSourceRef(s, "pm25")),
      },
    ];
  }

  getSuggestedPrompts(): readonly string[] {
    return SUGGESTED_AI_PROMPTS;
  }

  async ask(
    prompt: string,
    context: AssistantQueryContext,
    options?: { signal?: AbortSignal }
  ): Promise<AssistantResponse> {
    const awsBackendClient = this.resolveApiBackendClient();
    if (awsBackendClient) {
      const payload = buildAssistantRequestPayload(prompt, context, this.mode);
      const trimmedPasscode = context.passcode?.trim();
      const rawResponse = await awsBackendClient.post<
        AssistantResponse,
        AssistantRequestPayload
      >("/assistant/query", payload, {
        signal: options?.signal,
        timeoutMs: BEDROCK_ASSISTANT_TIMEOUT_MS,
        ...(trimmedPasscode
          ? {
              headers: {
                [ASSISTANT_PASSCODE_HEADER]: trimmedPasscode,
              },
            }
          : {}),
      });
      return normalizeAssistantResponse(rawResponse);
    }

    if (this.isSimulated) {
      await resolveDemoAsync(() => undefined, options?.signal, 450);
    }

    if (context.simulateError) {
      throw new Error(
        "Simulated assistant connection check failed. Retry or verify your prompt."
      );
    }

    const q = prompt.toLowerCase();
    const allStations = await this.stationSvc.getStations({
      signal: options?.signal,
    });
    const scopedStations =
      context.selectedCity && context.selectedCity !== "All Cities"
        ? allStations.filter((s) => s.city === context.selectedCity)
        : allStations;

    const activeSample = allStations
      .filter((s) => s.latestPm25 !== null || s.latestPm10 !== null)
      .slice(0, 10);

    const compatibleStationId = sanitizeStationIdForMode(
      context.selectedStationId,
      this.mode
    );
    const focusStation =
      (compatibleStationId
        ? allStations.find((s) => s.id === compatibleStationId)
        : undefined) ??
      activeSample[0] ??
      scopedStations[0] ??
      allStations[0];

    const headerTag = this.isSimulated
      ? `Simulated Response (${DEMO_DATA_METADATA.label})`
      : "Live OpenAQ Telemetry Summary (Rule-based — No Bedrock LLM)";

    if (
      q.includes("freshest") ||
      q.includes("fresh") ||
      q.includes("latest update") ||
      q.includes("delay") ||
      q.includes("stale")
    ) {
      const sorted = [...(activeSample.length > 0 ? activeSample : allStations)]
        .filter((s) => s.freshness.ageMinutes !== null)
        .sort(
          (a, b) =>
            (a.freshness.ageMinutes ?? Number.MAX_SAFE_INTEGER) -
            (b.freshness.ageMinutes ?? Number.MAX_SAFE_INTEGER)
        );
      const freshest = sorted[0];

      const topThree = sorted
        .slice(0, 3)
        .map(
          (s) =>
            `- **${s.name}** (${s.city}): ${formatRelativeMinutes(
              s.freshness.ageMinutes
            )} — *${s.freshness.label}*`
        )
        .join("\n");

      return {
        isSimulated: this.isSimulated,
        providerLabel: this.providerLabel,
        content: `**${headerTag}:**\n\n**${
          freshest.name
        }** (${freshest.city}) currently has the freshest telemetry, observed **${formatRelativeMinutes(
          freshest.freshness.ageMinutes
        )}** (${formatTimestamp(freshest.lastObservedAt)}).\n\nTop 3 freshest stations:\n${topThree}`,
        sources: sorted.slice(0, 3).map((s) => toSourceRef(s, "pm25")),
      };
    }

    if (
      q.includes("compare") ||
      q.includes("nearby") ||
      q.includes("difference") ||
      q.includes("highest") ||
      q.includes("lowest")
    ) {
      const pool =
        scopedStations.filter((s) => s.latestPm25 !== null).length >= 2
          ? scopedStations
          : activeSample;
      const available = pool.filter((s) => s.latestPm25 !== null).slice(0, 6);
      const ranked = [...available].sort(
        (a, b) => (b.latestPm25 ?? 0) - (a.latestPm25 ?? 0)
      );

      const lines = ranked
        .map(
          (s) =>
            `- **${s.name}** (${s.city}): **${s.latestPm25} µg/m³** PM2.5 — *${s.pm25Freshness.label}* (${formatRelativeMinutes(
              s.pm25Freshness.ageMinutes
            )})`
        )
        .join("\n");

      return {
        isSimulated: this.isSimulated,
        providerLabel: this.providerLabel,
        content: `**${headerTag}:**\n\nComparing **PM2.5 (µg/m³)** across stations with valid readings (same pollutant and unit only):\n${lines}`,
        sources: ranked.slice(0, 4).map((s) => toSourceRef(s, "pm25")),
      };
    }

    if (
      q.includes("trend") ||
      q.includes("24 hour") ||
      q.includes("24h") ||
      q.includes("history")
    ) {
      const history = await this.measurementSvc.getStationHistory(
        focusStation.id,
        { signal: options?.signal }
      );
      const last24 = history.hourly.slice(-24);
      const pm25Stats = computeSeriesStats(last24.map((h) => h.pm25));
      const pm10Stats = computeSeriesStats(last24.map((h) => h.pm10));

      return {
        isSimulated: this.isSimulated,
        providerLabel: this.providerLabel,
        content: `**${headerTag} — ${focusStation.name} (${focusStation.city}):**\n\nOver the last 24 hours:\n- **PM2.5**: Avg **${
          pm25Stats.avg ?? "N/A"
        } µg/m³**, Min **${pm25Stats.min ?? "N/A"} µg/m³**, Max **${
          pm25Stats.max ?? "N/A"
        } µg/m³** (${pm25Stats.completenessPercent}% completeness, ${
          pm25Stats.missingCount
        } missing slot${pm25Stats.missingCount === 1 ? "" : "s"}).\n- **PM10**: Avg **${
          pm10Stats.avg ?? "N/A"
        } µg/m³**, Min **${pm10Stats.min ?? "N/A"} µg/m³**, Max **${
          pm10Stats.max ?? "N/A"
        } µg/m³**.`,
        sources: [
          toSourceRef(focusStation, "pm25"),
          toSourceRef(focusStation, "pm10"),
        ],
      };
    }

    const target =
      focusStation.latestPm25 !== null
        ? focusStation
        : activeSample.find((s) => s.latestPm25 !== null) ?? focusStation;
    const bandMeta = getBandMeta(
      getAirQualityBand("pm25", target.latestPm25)
    );

    return {
      isSimulated: this.isSimulated,
      providerLabel: this.providerLabel,
      content: `**${headerTag} — ${target.name} (${target.city}):**\n\n- **Latest PM2.5**: **${
        target.latestPm25 !== null
          ? `${target.latestPm25} µg/m³`
          : "Unavailable (missing reading)"
      }** (*${bandMeta.label}* · ${target.pm25Freshness.label})\n- **Latest PM10**: **${
        target.latestPm10 !== null
          ? `${target.latestPm10} µg/m³`
          : "Unavailable (missing reading)"
      }** (*${target.pm10Freshness.label}*)\n- **PM2.5 Observation Age**: ${formatRelativeMinutes(
        target.pm25Freshness.ageMinutes
      )}\n\nPM2.5 refers to fine inhalable particles ≤ 2.5 µm (WHO 24-hour reference guideline: **15 µg/m³**).`,
      sources: [toSourceRef(target, "pm25"), toSourceRef(target, "pm10")],
    };
  }
}

export function createAIService(
  mode: DataSourceMode = getActiveDataMode(),
  client?: ApiClient
): AIService {
  return new GroundedTelemetryAIService(
    createStationService(mode, client),
    createMeasurementService(mode, client),
    client
  );
}

export interface AssistantUiError {
  title: string;
  message: string;
  canRetry: boolean;
}

export function formatAssistantRequestError(error: unknown): AssistantUiError {
  if (error instanceof ApiClientError) {
    if (error.status === 429 || error.code === "RATE_LIMITED") {
      const waitHint =
        error.retryAfterSeconds !== undefined
          ? ` Please wait ${error.retryAfterSeconds}s before retrying.`
          : " Please wait a moment before retrying.";
      return {
        title: "Rate Limit Reached (HTTP 429)",
        message: `${error.message.includes("wait") ? error.message : `${error.message}${waitHint}`}`,
        canRetry: true,
      };
    }

    if (
      error.status === 401 ||
      error.code === "ASSISTANT_AUTH_REQUIRED" ||
      error.code === "INVALID_PASSCODE"
    ) {
      return {
        title: "Demo Passcode Required",
        message: error.message,
        canRetry: false,
      };
    }

    if (error.code === "ASSISTANT_AUTH_NOT_CONFIGURED") {
      return {
        title: "Assistant Authorization Not Configured",
        message: error.message,
        canRetry: true,
      };
    }

    if (error.status === 503 || error.code === "TELEMETRY_UNAVAILABLE") {
      return {
        title: "Environmental Telemetry Unavailable",
        message:
          "ClearAir could not retrieve grounded station telemetry from DynamoDB right now. No mock readings were substituted.",
        canRetry: true,
      };
    }

    if (
      error.status === 504 ||
      error.code === "BEDROCK_TIMEOUT" ||
      error.code === "TIMEOUT_ERROR"
    ) {
      return {
        title: "AI Request Timed Out",
        message:
          "The AWS assistant took too long to respond and timed out safely. You can retry your question.",
        canRetry: true,
      };
    }

    if (error.isNetworkError || error.code === "NETWORK_ERROR") {
      return {
        title: "Network Connection Error",
        message:
          "Unable to reach the ClearAir AI backend endpoint. Check your connection and try again.",
        canRetry: true,
      };
    }

    return {
      title: "Assistant Request Failed",
      message: error.message,
      canRetry: error.status >= 500 || error.status === 0,
    };
  }

  return {
    title: "Assistant Request Failed",
    message:
      error instanceof Error
        ? error.message
        : "Unable to generate an assistant response right now.",
    canRetry: true,
  };
}

export const aiService: AIService = new GroundedTelemetryAIService(
  stationService,
  measurementService
);
