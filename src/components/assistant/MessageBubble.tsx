"use client";

import { Bot, Cloud, Database, FlaskConical, User } from "lucide-react";
import { FreshnessBadge } from "@/components/shared/FreshnessBadge";
import { formatTimestamp } from "@/lib/air-quality";
import { cn } from "@/lib/utils";
import type { AssistantMessage } from "@/types/air-quality";

function FormattedContent({ text }: { text: string }) {
  const lines = text.split("\n");
  return (
    <div className="space-y-1.5 text-sm leading-relaxed">
      {lines.map((line, i) => {
        if (!line.trim()) return <div key={i} className="h-1" />;
        const parts = line.split(/(\*\*[^*]+\*\*)/g);
        return (
          <p key={i}>
            {parts.map((part, idx) => {
              if (part.startsWith("**") && part.endsWith("**")) {
                return (
                  <strong
                    key={idx}
                    className="font-semibold text-[var(--ca-text)]"
                  >
                    {part.slice(2, -2)}
                  </strong>
                );
              }
              return <span key={idx}>{part}</span>;
            })}
          </p>
        );
      })}
    </div>
  );
}

interface MessageBubbleProps {
  message: AssistantMessage;
  timeFormat: "12h" | "24h";
}

function formatPollutantTag(pollutant?: "pm25" | "pm10"): string | null {
  if (pollutant === "pm25") return "PM2.5";
  if (pollutant === "pm10") return "PM10";
  return null;
}

export function MessageBubble({ message, timeFormat }: MessageBubbleProps) {
  const isUser = message.role === "user";
  const isSimulated = Boolean(message.isSimulated);

  return (
    <div
      className={cn(
        "flex items-start gap-3",
        isUser ? "flex-row-reverse" : "flex-row"
      )}
    >
      <div
        className={cn(
          "flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border",
          isUser
            ? "border-teal-400/30 bg-teal-500/15 text-teal-300"
            : "border-cyan-400/30 bg-cyan-500/15 text-cyan-300"
        )}
      >
        {isUser ? <User className="h-4 w-4" /> : <Bot className="h-4 w-4" />}
      </div>

      <div
        className={cn(
          "max-w-[85%] space-y-2 rounded-2xl border px-4 py-3",
          isUser
            ? "border-teal-400/30 bg-teal-500/12 text-[var(--ca-text)]"
            : "border-[var(--ca-border)] bg-[var(--ca-bg-elevated)] text-[var(--ca-text)]"
        )}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 text-[10px]">
          <span className="font-semibold uppercase tracking-wider text-cyan-300">
            {isUser ? "You" : "ClearAir Intelligence"}
          </span>
          {!isUser && isSimulated && (
            <span className="inline-flex items-center gap-1 rounded-full border border-cyan-400/25 bg-cyan-500/10 px-2 py-0.5 text-cyan-200">
              <FlaskConical className="h-2.5 w-2.5" />
              Simulated Response
            </span>
          )}
          {!isUser && !isSimulated && (
            <span className="inline-flex items-center gap-1 rounded-full border border-teal-400/25 bg-teal-500/10 px-2 py-0.5 text-teal-200">
              <Cloud className="h-2.5 w-2.5" />
              {message.providerLabel || "Grounded Telemetry"}
            </span>
          )}
        </div>

        <FormattedContent text={message.content} />

        {message.sources && message.sources.length > 0 && (
          <div className="mt-3 border-t border-[var(--ca-border)] pt-2.5">
            <div className="mb-1.5 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--ca-text-muted)]">
              <Database className="h-3 w-3 text-cyan-400" />
              <span>
                {isSimulated
                  ? "Demo Source References"
                  : "Verified Telemetry Sources"}
              </span>
            </div>
            <div className="grid gap-1.5 sm:grid-cols-2">
              {message.sources.map((src, idx) => {
                const pollutantTag = formatPollutantTag(src.pollutant);
                const readingText =
                  src.value !== undefined && src.value !== null
                    ? `${pollutantTag ? `${pollutantTag}: ` : ""}${src.value} ${src.unit ?? "µg/m³"}`
                    : `${pollutantTag ? `${pollutantTag}: ` : ""}${src.valueLabel}`;
                const observedLabel =
                  src.observedAt && src.observedAt !== "Unavailable"
                    ? formatTimestamp(src.observedAt, timeFormat)
                    : "Unavailable";

                return (
                  <div
                    key={`${src.stationId}-${src.pollutant ?? "all"}-${idx}`}
                    className="flex items-center justify-between gap-2 rounded-lg border border-[var(--ca-border)] bg-[var(--ca-surface)] px-2.5 py-1.5 text-[11px]"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-medium text-[var(--ca-text)]">
                        {src.stationName}
                        {src.city ? (
                          <span className="font-normal text-[var(--ca-text-muted)]">
                            {" "}
                            · {src.city}
                          </span>
                        ) : null}
                      </div>
                      <div className="truncate font-mono text-[10px] text-[var(--ca-text-muted)]">
                        {readingText} · {observedLabel}
                      </div>
                    </div>
                    <FreshnessBadge freshness={src.freshness} compact />
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
