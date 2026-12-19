import type { AIMessage } from "@/types/ai";

export const INITIAL_AI_MESSAGES: AIMessage[] = [
  {
    id: "msg-welcome",
    role: "assistant",
    createdAt: "2026-12-18T16:30:00+05:30",
    isSimulated: true,
    content:
      "Hello — I am **ClearAir Intelligence** (Phase 2 Demo Mode Assistant). I analyze the centralized **demo monitoring dataset** across Bengaluru, Hyderabad, Pune, and Chennai to explain particulate readings, evaluate observation freshness, and compare locations.\n\nNote: Responses in Demo Mode are generated locally through a decoupled `AIService` abstraction ready for Amazon Bedrock in a future phase.",
    sources: [
      {
        stationId: "blr-cubbon",
        stationName: "Cubbon Park Observatory",
        city: "Bengaluru",
        pollutant: "pm25",
        valueLabel: "18.4 µg/m³",
        observedAt: "2026-12-18T16:19:00+05:30",
        freshness: "fresh",
      },
      {
        stationId: "blr-peenya",
        stationName: "Peenya Industrial Belt",
        city: "Bengaluru",
        pollutant: "pm25",
        valueLabel: "58.9 µg/m³ (PM10 missing)",
        observedAt: "2026-12-18T15:42:00+05:30",
        freshness: "delayed",
      },
    ],
  },
];

export const SUGGESTED_AI_PROMPTS = [
  "Compare the pollution levels of nearby stations.",
  "Explain the latest PM2.5 reading.",
  "Which monitoring station has the freshest data?",
  "Explain the pollution trend over the last 24 hours.",
] as const;
