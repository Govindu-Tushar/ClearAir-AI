"use client";

import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Bot,
  KeyRound,
  Lock,
  MessageSquarePlus,
  Send,
  Sparkles,
  Trash2,
} from "lucide-react";
import { MessageBubble } from "@/components/assistant/MessageBubble";
import { ErrorState } from "@/components/shared/ErrorState";
import { LoadingSkeleton } from "@/components/shared/LoadingSkeleton";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useInitialAIMessagesQuery } from "@/hooks/use-clearair-queries";
import { sanitizeStationIdForMode } from "@/lib/api-client";
import {
  aiService,
  formatAssistantRequestError,
  type AssistantUiError,
} from "@/services/ai.service";
import { useClearAirStore } from "@/store/use-clearair-store";
import type { AIMessage } from "@/types/ai";

function createMessageId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

export function ChatWindow() {
  const dataMode = useClearAirStore((s) => s.dataMode);
  const selectedCity = useClearAirStore((s) => s.selectedCity);
  const selectedStationId = useClearAirStore((s) => s.selectedStationId);
  const timeFormat = useClearAirStore((s) => s.settings.timeFormat);
  const messages = useClearAirStore((s) => s.assistantMessages);
  const setAssistantMessages = useClearAirStore((s) => s.setAssistantMessages);
  const addAssistantMessage = useClearAirStore((s) => s.addAssistantMessage);
  const clearAssistantHistory = useClearAirStore(
    (s) => s.clearAssistantHistory
  );

  const initialMessagesQuery = useInitialAIMessagesQuery();

  const [inputValue, setInputValue] = useState("");
  const [loadingMode, setLoadingMode] = useState<"demo" | "api" | null>(null);
  const [errorState, setErrorState] = useState<{
    mode: "demo" | "api";
    error: AssistantUiError;
  } | null>(null);
  const [lastAttempt, setLastAttempt] = useState<{
    mode: "demo" | "api";
    prompt: string;
    history: AIMessage[];
  } | null>(null);
  const [simulateErrorMode, setSimulateErrorMode] = useState(false);
  // Ephemeral in-memory passcode state (never stored in Zustand or localStorage)
  const [passcodeState, setPasscodeState] = useState<{
    mode: "demo" | "api";
    value: string;
  }>({ mode: "api", value: "" });

  const isLoading = loadingMode === dataMode;
  const activeError = errorState?.mode === dataMode ? errorState.error : null;
  const activeLastAttempt =
    lastAttempt?.mode === dataMode ? lastAttempt : null;
  const activePasscode =
    dataMode === "api" && passcodeState.mode === "api"
      ? passcodeState.value
      : "";

  const scrollEndRef = useRef<HTMLDivElement>(null);
  const activeAbortRef = useRef<AbortController | null>(null);
  const conversationEpochRef = useRef(0);
  const suggestedPrompts = aiService.getSuggestedPrompts();

  const isSimulatedMode = dataMode === "demo";
  const isBedrockConnected =
    !isSimulatedMode && aiService.isBedrockBackendActive;

  useEffect(() => {
    if (
      messages.length === 0 &&
      initialMessagesQuery.data &&
      initialMessagesQuery.data.length > 0
    ) {
      setAssistantMessages(initialMessagesQuery.data);
    }
  }, [messages.length, initialMessagesQuery.data, setAssistantMessages]);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, isLoading]);

  // Cancel in-flight requests and advance epoch when switching modes or unmounting
  useEffect(() => {
    return () => {
      conversationEpochRef.current += 1;
      activeAbortRef.current?.abort();
    };
  }, [dataMode]);

  async function runAssistantQuery(
    promptText: string,
    historySnapshot: AIMessage[],
    userMessageId: string,
    forceNoError = false
  ) {
    activeAbortRef.current?.abort();
    const controller = new AbortController();
    activeAbortRef.current = controller;
    const requestMode = dataMode;
    const requestEpoch = conversationEpochRef.current;

    setLoadingMode(requestMode);
    try {
      const compatibleStationId = sanitizeStationIdForMode(
        selectedStationId,
        requestMode
      );
      const response = await aiService.ask(
        promptText,
        {
          selectedCity,
          selectedStationId: compatibleStationId,
          history: historySnapshot,
          passcode: activePasscode,
          simulateError: forceNoError ? false : simulateErrorMode,
        },
        { signal: controller.signal }
      );

      // Guard against stale async resolution after Reset or mode switch
      if (
        controller.signal.aborted ||
        requestEpoch !== conversationEpochRef.current
      ) {
        return;
      }

      // Clear any previous error marker if a retry succeeded
      const currentMessages = useClearAirStore.getState().assistantMessages;
      const cleanedMessages = currentMessages.map((msg) =>
        msg.id === userMessageId && msg.isError
          ? { ...msg, isError: false }
          : msg
      );
      setAssistantMessages([
        ...cleanedMessages,
        {
          id: createMessageId("assistant"),
          role: "assistant",
          content: response.content,
          createdAt: new Date().toISOString(),
          sources: response.sources,
          isSimulated: response.isSimulated,
          providerLabel: response.providerLabel,
          requestId: response.requestId,
        },
      ]);
      setLastAttempt(null);
    } catch (err) {
      if (
        controller.signal.aborted ||
        requestEpoch !== conversationEpochRef.current ||
        (err instanceof DOMException && err.name === "AbortError")
      ) {
        return;
      }
      // Mark the unanswered prompt turn as failed so it is excluded from future Bedrock history
      const currentMessages = useClearAirStore.getState().assistantMessages;
      setAssistantMessages(
        currentMessages.map((msg) =>
          msg.id === userMessageId ? { ...msg, isError: true } : msg
        )
      );
      setErrorState({
        mode: requestMode,
        error: formatAssistantRequestError(err),
      });
    } finally {
      if (requestEpoch === conversationEpochRef.current) {
        setLoadingMode((prev) => (prev === requestMode ? null : prev));
      }
    }
  }

  async function submitPrompt(promptText: string) {
    const trimmed = promptText.trim();
    if (!trimmed || isLoading) return;

    if (isBedrockConnected && !activePasscode.trim()) {
      setErrorState({
        mode: dataMode,
        error: {
          title: "Demo Passcode Required",
          message:
            "Enter your authorized demo passcode below before querying the live AWS assistant.",
          canRetry: false,
        },
      });
      return;
    }

    const historySnapshot = messages;
    const userMessageId = createMessageId("user");

    setErrorState(null);
    setLastAttempt({ mode: dataMode, prompt: trimmed, history: historySnapshot });
    setInputValue("");

    addAssistantMessage({
      id: userMessageId,
      role: "user",
      content: trimmed,
      createdAt: new Date().toISOString(),
    });

    await runAssistantQuery(trimmed, historySnapshot, userMessageId);
  }

  function handleRetry() {
    if (!activeLastAttempt || isLoading) return;
    setSimulateErrorMode(false);
    setErrorState(null);

    const lastMatchingUser = [...messages]
      .reverse()
      .find(
        (m) =>
          m.role === "user" && m.content.trim() === activeLastAttempt.prompt
      );

    if (lastMatchingUser) {
      void runAssistantQuery(
        activeLastAttempt.prompt,
        activeLastAttempt.history,
        lastMatchingUser.id,
        true
      );
    } else {
      void submitPrompt(activeLastAttempt.prompt);
    }
  }

  function handleResetConversation() {
    conversationEpochRef.current += 1;
    activeAbortRef.current?.abort();
    clearAssistantHistory(initialMessagesQuery.data ?? []);
    setErrorState(null);
    setLastAttempt(null);
    setLoadingMode(null);
  }

  const modeBadgeLabel = isSimulatedMode
    ? "Simulated · Demo Mode"
    : isBedrockConnected
      ? "AWS · Grounded API"
      : "Live OpenAQ · Local";

  const subtitleLabel = isSimulatedMode
    ? "Simulated demo responses · Switch to API mode for AWS telemetry analysis"
    : isBedrockConnected
      ? "AWS API Gateway assistant grounded in DynamoDB telemetry (AWS Analytics Engine default)"
      : "Local OpenAQ telemetry summary · Configure NEXT_PUBLIC_CLEARAIR_API_URL for AWS backend";

  const loadingLabel = isSimulatedMode
    ? "Analyzing demonstration station telemetry..."
    : isBedrockConnected
      ? "Running AWS Analytics Engine telemetry analysis..."
      : "Analyzing live OpenAQ telemetry...";

  return (
    <Card className="flex h-[680px] flex-col">
      <CardHeader className="flex flex-col gap-3 border-b border-[var(--ca-border)] sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-cyan-400/30 bg-gradient-to-br from-cyan-400/25 to-teal-500/25 text-cyan-300">
            <Bot className="h-5 w-5" />
          </div>
          <div>
            <CardTitle className="flex items-center gap-2">
              <span>ClearAir Intelligence</span>
              <span className="rounded-full border border-cyan-400/30 bg-cyan-500/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-cyan-200">
                {modeBadgeLabel}
              </span>
            </CardTitle>
            <p className="text-xs text-[var(--ca-text-muted)]">
              {subtitleLabel}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3">
          {isSimulatedMode && (
            <label className="flex cursor-pointer items-center gap-2 text-[11px] text-[var(--ca-text-muted)]">
              <Switch
                checked={simulateErrorMode}
                onCheckedChange={setSimulateErrorMode}
                aria-label="Simulate assistant error state"
              />
              <span>Test error state</span>
            </label>
          )}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={handleResetConversation}
          >
            <Trash2 className="h-3.5 w-3.5" />
            Reset
          </Button>
        </div>
      </CardHeader>

      <CardContent className="flex-1 space-y-4 overflow-y-auto p-5">
        {initialMessagesQuery.isLoading && messages.length === 0 ? (
          <LoadingSkeleton rows={3} />
        ) : initialMessagesQuery.isError && messages.length === 0 ? (
          <ErrorState
            title="Unable to initialize ClearAir Intelligence"
            message={
              initialMessagesQuery.error instanceof Error
                ? initialMessagesQuery.error.message
                : "Failed to load assistant history."
            }
            onRetry={() => void initialMessagesQuery.refetch()}
          />
        ) : messages.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-center text-xs text-[var(--ca-text-muted)]">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-cyan-400/30 bg-cyan-500/10 text-cyan-300">
              <MessageSquarePlus className="h-5 w-5" />
            </div>
            <div className="space-y-1">
              <p className="text-sm font-medium text-[var(--ca-text)]">
                Start a ClearAir Intelligence conversation
              </p>
              <p className="max-w-md">
                Ask about PM2.5 or PM10 readings, station comparisons, historical
                trends, freshness status, or environmental alerts.
              </p>
            </div>
          </div>
        ) : (
          messages.map((msg) => (
            <MessageBubble key={msg.id} message={msg} timeFormat={timeFormat} />
          ))
        )}

        {isLoading && (
          <div className="flex items-start gap-3">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl border border-cyan-400/30 bg-cyan-500/15 text-cyan-300">
              <Bot className="h-4 w-4" />
            </div>
            <div className="rounded-2xl border border-[var(--ca-border)] bg-[var(--ca-bg-elevated)] px-4 py-3 text-xs text-[var(--ca-text-muted)]">
              <div className="flex items-center gap-2">
                <span className="flex gap-1">
                  <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-cyan-400 [animation-delay:-0.2s]" />
                  <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-cyan-400 [animation-delay:-0.1s]" />
                  <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-cyan-400" />
                </span>
                <span>{loadingLabel}</span>
              </div>
            </div>
          </div>
        )}

        {activeError && (
          <ErrorState
            title={activeError.title}
            message={activeError.message}
            onRetry={
              activeError.canRetry && activeLastAttempt
                ? handleRetry
                : undefined
            }
          />
        )}

        <div ref={scrollEndRef} />
      </CardContent>

      <div className="space-y-3 border-t border-[var(--ca-border)] bg-[var(--ca-bg-elevated)]/80 p-4">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-1 inline-flex items-center gap-1 text-[11px] font-medium text-[var(--ca-text-muted)]">
            <Sparkles className="h-3 w-3 text-cyan-400" />
            Suggested:
          </span>
          {suggestedPrompts.map((prompt) => (
            <button
              key={prompt}
              type="button"
              disabled={isLoading}
              onClick={() => void submitPrompt(prompt)}
              className="cursor-pointer rounded-full border border-[var(--ca-border)] bg-[var(--ca-surface)] px-3 py-1 text-[11px] text-[var(--ca-text)] transition-colors hover:border-cyan-400/50 hover:text-cyan-200 disabled:opacity-50"
            >
              {prompt}
            </button>
          ))}
        </div>

        {isSimulatedMode && simulateErrorMode && (
          <div className="flex items-center gap-1.5 text-[11px] text-amber-300">
            <AlertTriangle className="h-3.5 w-3.5" />
            <span>
              Error simulation toggle is enabled; sending a prompt will trigger
              the recoverable error state.
            </span>
          </div>
        )}

        {isBedrockConnected && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--ca-border)] bg-[var(--ca-surface)]/80 px-3 py-2 text-xs">
            <KeyRound className="h-3.5 w-3.5 shrink-0 text-cyan-400" />
            <Input
              type="password"
              value={activePasscode}
              onChange={(e) =>
                setPasscodeState({ mode: dataMode, value: e.target.value })
              }
              autoComplete="off"
              placeholder="Enter demo passcode to authorize AWS assistant queries..."
              aria-label="Live AWS assistant demo passcode"
              className="h-7 min-w-[200px] flex-1 border-0 bg-transparent px-1 text-xs focus-visible:ring-0"
              disabled={isLoading}
            />
            <span
              className={
                activePasscode.trim()
                  ? "inline-flex items-center gap-1 rounded-full border border-teal-400/30 bg-teal-500/15 px-2 py-0.5 text-[10px] font-medium text-teal-200"
                  : "inline-flex items-center gap-1 rounded-full border border-amber-400/30 bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-200"
              }
            >
              <Lock className="h-2.5 w-2.5" />
              {activePasscode.trim() ? "Passcode Ready" : "Passcode Required"}
            </span>
          </div>
        )}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submitPrompt(inputValue);
          }}
          className="flex items-center gap-2"
        >
          <Input
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            maxLength={1000}
            placeholder="Ask about station comparisons, PM2.5 readings, freshness, or 24h trends..."
            aria-label="Ask ClearAir Intelligence"
            disabled={isLoading}
          />
          <Button type="submit" disabled={isLoading || !inputValue.trim()}>
            <Send className="h-4 w-4" />
            <span className="hidden sm:inline">Send</span>
          </Button>
        </form>
      </div>
    </Card>
  );
}
