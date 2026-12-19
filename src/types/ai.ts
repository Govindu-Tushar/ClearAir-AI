import type { FreshnessLevel, PollutantCode } from "@/types/measurement";

export interface AIMessageSource {
  stationId: string;
  stationName: string;
  city: string;
  pollutant?: PollutantCode;
  value?: number | null;
  unit?: string;
  valueLabel: string;
  observedAt: string;
  freshness: FreshnessLevel;
}

export type AssistantSourceReference = AIMessageSource;

export interface AssistantHistoryTurn {
  role: "user" | "assistant";
  content: string;
}

export interface AIMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: string;
  sources?: AIMessageSource[];
  isSimulated?: boolean;
  providerLabel?: string;
  requestId?: string;
  isError?: boolean;
}

export type AssistantMessage = AIMessage;

export interface AssistantQueryContext {
  selectedCity: string;
  selectedStationId: string;
  history?: AIMessage[];
  passcode?: string;
  simulateError?: boolean;
}

export interface AssistantResponse {
  content: string;
  sources: AIMessageSource[];
  isSimulated: boolean;
  providerLabel: string;
  requestId?: string;
}
