"use client";

import { Fragment } from "react";
import { Bot, Cloud, Database, FlaskConical, User } from "lucide-react";
import { FreshnessBadge } from "@/components/shared/FreshnessBadge";
import { formatTimestamp } from "@/lib/air-quality";
import { parseSafeMarkdown, type InlineToken } from "@/lib/markdown";
import { cn } from "@/lib/utils";
import type { AssistantMessage } from "@/types/air-quality";

function renderInlineTokens(tokens: InlineToken[], keyPrefix: string) {
  return tokens.map((token, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (token.type) {
      case "code":
        return (
          <code
            key={key}
            className="rounded border border-[var(--ca-border)] bg-[var(--ca-surface)] px-1.5 py-0.5 font-mono text-[12px] text-cyan-200"
          >
            {token.text}
          </code>
        );
      case "bold":
        return (
          <strong key={key} className="font-semibold text-[var(--ca-text)]">
            {renderInlineTokens(token.children, key)}
          </strong>
        );
      case "italic":
        return (
          <em key={key} className="italic text-[var(--ca-text-muted)]">
            {renderInlineTokens(token.children, key)}
          </em>
        );
      case "link":
        return (
          <a
            key={key}
            href={token.href}
            target="_blank"
            rel="noopener noreferrer"
            className="underline decoration-cyan-400/50 underline-offset-2 hover:text-cyan-200"
          >
            {token.label}
          </a>
        );
      case "text":
      default:
        return <Fragment key={key}>{token.text}</Fragment>;
    }
  });
}

function FormattedContent({ text }: { text: string }) {
  const blocks = parseSafeMarkdown(text);
  return (
    <div className="space-y-2 text-sm leading-relaxed">
      {blocks.map((block, bIdx) => {
        if (block.type === "heading") {
          const headingClass =
            block.level <= 2
              ? "pt-1 text-base font-semibold tracking-tight text-cyan-200"
              : "pt-1 text-sm font-semibold tracking-tight text-[var(--ca-text)]";
          return (
            <h3 key={`h-${bIdx}`} className={headingClass}>
              {renderInlineTokens(block.tokens, `h-${bIdx}`)}
            </h3>
          );
        }

        if (block.type === "list") {
          const ListTag = block.ordered ? "ol" : "ul";
          return (
            <ListTag
              key={`l-${bIdx}`}
              className={cn(
                "space-y-1 pl-5",
                block.ordered ? "list-decimal" : "list-disc"
              )}
            >
              {block.items.map((item, iIdx) => (
                <li
                  key={`li-${bIdx}-${iIdx}`}
                  className={cn(
                    "marker:text-cyan-400",
                    item.indent > 0 && "ml-4 list-[circle]"
                  )}
                >
                  {renderInlineTokens(item.tokens, `li-${bIdx}-${iIdx}`)}
                </li>
              ))}
            </ListTag>
          );
        }

        return (
          <p key={`p-${bIdx}`}>
            {renderInlineTokens(block.tokens, `p-${bIdx}`)}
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
                  src.value === null ||
                  !src.observedAt ||
                  src.observedAt === "Unavailable"
                    ? "Unavailable"
                    : formatTimestamp(src.observedAt, timeFormat);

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
