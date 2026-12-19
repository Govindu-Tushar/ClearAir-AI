import test from "node:test";
import assert from "node:assert/strict";
import { ApiClient, ApiClientError } from "../src/lib/api-client";
import {
  BEDROCK_ASSISTANT_TIMEOUT_MS,
  buildAssistantRequestPayload,
  buildBoundedConversationHistory,
  createAIService,
  formatAssistantRequestError,
  MAX_ASSISTANT_HISTORY_TURNS,
  normalizeAssistantResponse,
} from "../src/services/ai.service";
import {
  MAX_STORED_ASSISTANT_MESSAGES,
  useClearAirStore,
} from "../src/store/use-clearair-store";
import type { AIMessage, AssistantResponse } from "../src/types/ai";

const originalFetch = globalThis.fetch;
const originalApiUrl = process.env.NEXT_PUBLIC_CLEARAIR_API_URL;
const originalDataMode = process.env.NEXT_PUBLIC_CLEARAIR_DATA_MODE;

function restoreEnvAndFetch() {
  globalThis.fetch = originalFetch;
  if (originalApiUrl === undefined) {
    delete process.env.NEXT_PUBLIC_CLEARAIR_API_URL;
  } else {
    process.env.NEXT_PUBLIC_CLEARAIR_API_URL = originalApiUrl;
  }
  if (originalDataMode === undefined) {
    delete process.env.NEXT_PUBLIC_CLEARAIR_DATA_MODE;
  } else {
    process.env.NEXT_PUBLIC_CLEARAIR_DATA_MODE = originalDataMode;
  }
}

function makeMessage(
  id: string,
  role: "user" | "assistant",
  content: string,
  overrides: Partial<AIMessage> = {}
): AIMessage {
  return {
    id,
    role,
    content,
    createdAt: "2026-12-19T12:00:00.000Z",
    ...overrides,
  };
}

test("1 & 2 & 3 & 4 & 8. API mode calls POST {NEXT_PUBLIC_CLEARAIR_API_URL}/assistant/query with exact payload and maps verified sources", async () => {
  try {
    process.env.NEXT_PUBLIC_CLEARAIR_API_URL =
      "https://example123.execute-api.ap-south-1.amazonaws.com/dev";
    process.env.NEXT_PUBLIC_CLEARAIR_DATA_MODE = "api";

    let capturedUrl = "";
    let capturedMethod = "";
    let capturedBody: Record<string, unknown> | null = null;

    globalThis.fetch = (async (input: URL | RequestInfo, init?: RequestInit) => {
      capturedUrl = String(input);
      capturedMethod = init?.method ?? "GET";
      capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<
        string,
        unknown
      >;

      const responsePayload: AssistantResponse = {
        content: "GK1 PM2.5 is 94.5 µg/m³ (Live).",
        sources: [
          {
            stationId: "openaq-2860223",
            stationName: "GK1 - Oberoi Terrace",
            city: "Delhi",
            pollutant: "pm25",
            value: 94.5,
            unit: "µg/m³",
            valueLabel: "94.5 µg/m³",
            observedAt: "2026-12-19T11:30:00.000Z",
            freshness: "fresh",
          },
        ],
        isSimulated: false,
        providerLabel: "Amazon Bedrock · Claude Haiku 4.5 (India CRIS)",
        requestId: "req-phase64-01",
      };

      return new Response(JSON.stringify(responsePayload), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    const svc = createAIService("api");
    assert.equal(svc.isBedrockBackendActive, true);
    assert.equal(svc.isSimulated, false);

    const result = await svc.ask("Check PM2.5 at GK1", {
      selectedCity: "Delhi",
      selectedStationId: "openaq-2860223",
      history: [
        makeMessage("aws-welcome", "assistant", "Welcome greeting"),
        makeMessage("u-1", "user", "What is PM2.5?"),
        makeMessage("a-1", "assistant", "Fine particulate matter."),
      ],
    });

    assert.equal(
      capturedUrl,
      "https://example123.execute-api.ap-south-1.amazonaws.com/dev/assistant/query"
    );
    assert.equal(capturedMethod, "POST");
    assert.deepEqual(capturedBody, {
      prompt: "Check PM2.5 at GK1",
      history: [
        { role: "user", content: "What is PM2.5?" },
        { role: "assistant", content: "Fine particulate matter." },
      ],
      selectedCity: "Delhi",
      selectedStationId: "openaq-2860223",
    });

    assert.equal(result.isSimulated, false);
    assert.equal(result.requestId, "req-phase64-01");
    assert.equal(
      result.providerLabel,
      "Amazon Bedrock · Claude Haiku 4.5 (India CRIS)"
    );
    assert.equal(result.sources.length, 1);
    assert.equal(result.sources[0].stationName, "GK1 - Oberoi Terrace");
    assert.equal(result.sources[0].city, "Delhi");
    assert.equal(result.sources[0].pollutant, "pm25");
    assert.equal(result.sources[0].value, 94.5);
    assert.equal(result.sources[0].unit, "µg/m³");
    assert.equal(result.sources[0].freshness, "fresh");
  } finally {
    restoreEnvAndFetch();
  }
});

test("3 (All Cities omitted) & 5 & 6 & 7. History caps at 6 previous turns, excludes failed/empty/welcome turns, preserves order, and avoids duplicating current prompt", () => {
  const turns: AIMessage[] = [
    makeMessage("ai-welcome", "assistant", "Static welcome"),
    makeMessage("u-old", "user", "Turn 1"),
    makeMessage("a-old", "assistant", "Turn 2"),
    makeMessage("u-2", "user", "Turn 3"),
    makeMessage("a-2", "assistant", "Turn 4"),
    makeMessage("u-failed", "user", "Failed prompt", { isError: true }),
    makeMessage("a-empty", "assistant", "   "),
    makeMessage("u-3", "user", "Turn 5"),
    makeMessage("a-3", "assistant", "Turn 6"),
    makeMessage("u-4", "user", "Turn 7"),
    makeMessage("a-4", "assistant", "Turn 8"),
    makeMessage("u-current", "user", "Current follow up question"),
  ];

  const bounded = buildBoundedConversationHistory(
    turns,
    "Current follow up question"
  );
  assert.equal(bounded.length, MAX_ASSISTANT_HISTORY_TURNS);
  assert.deepEqual(
    bounded.map((t) => `${t.role}:${t.content}`),
    [
      "user:Turn 3",
      "assistant:Turn 4",
      "user:Turn 5",
      "assistant:Turn 6",
      "user:Turn 7",
      "assistant:Turn 8",
    ]
  );

  const payload = buildAssistantRequestPayload("Current follow up question", {
    selectedCity: "All Cities",
    selectedStationId: "",
    history: turns,
  });
  assert.equal("selectedCity" in payload, false);
  assert.equal("selectedStationId" in payload, false);
  assert.equal(payload.history.length, 6);
});

test("9 & 17. Demo mode remains simulated even when API URL env is set, and API fallback without URL never claims Bedrock", async () => {
  try {
    process.env.NEXT_PUBLIC_CLEARAIR_API_URL =
      "https://example123.execute-api.ap-south-1.amazonaws.com/dev";

    let fetchCount = 0;
    globalThis.fetch = (async () => {
      fetchCount += 1;
      return new Response("{}", { status: 200 });
    }) as typeof fetch;

    const demoSvc = createAIService("demo");
    assert.equal(demoSvc.isSimulated, true);
    assert.equal(demoSvc.isBedrockBackendActive, false);
    const demoInitial = await demoSvc.getInitialMessages();
    assert.equal(demoInitial.length > 0, true);
    const demoResp = await demoSvc.ask(
      "Which monitoring station has the freshest data?",
      { selectedCity: "All Cities", selectedStationId: "blr-cubbon" }
    );
    assert.equal(demoResp.isSimulated, true);
    assert.equal(fetchCount, 0);

    // Unset API URL in API mode -> preserves local OpenAQ proxy summary fallback without falsely claiming Bedrock
    delete process.env.NEXT_PUBLIC_CLEARAIR_API_URL;
    const apiFallbackSvc = createAIService("api");
    assert.equal(apiFallbackSvc.isSimulated, false);
    assert.equal(apiFallbackSvc.isBedrockBackendActive, false);
    assert.ok(!apiFallbackSvc.providerLabel.startsWith("Amazon Bedrock"));
  } finally {
    restoreEnvAndFetch();
  }
});

test("10 & 11 & 12 & 13 & 14. Error states: never falls back to mock data, handles 429, 503, 504, and network failures", async () => {
  try {
    const client = new ApiClient({
      baseUrl: "https://example123.execute-api.ap-south-1.amazonaws.com/dev",
      timeoutMs: BEDROCK_ASSISTANT_TIMEOUT_MS,
    });
    const apiSvc = createAIService("api", client);

    // HTTP 429 with Retry-After
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          error: "Bedrock throttled.",
          code: "RATE_LIMITED",
          retryAfterSeconds: 18,
        }),
        { status: 429, headers: { "Retry-After": "18" } }
      )) as typeof fetch;

    await assert.rejects(
      () =>
        apiSvc.ask("Compare stations", {
          selectedCity: "Delhi",
          selectedStationId: "",
        }),
      (err: unknown) => {
        assert.ok(err instanceof ApiClientError);
        assert.equal(err.status, 429);
        assert.equal(err.retryAfterSeconds, 18);
        const ui = formatAssistantRequestError(err);
        assert.match(ui.title, /Rate Limit/i);
        assert.match(ui.message, /18s/);
        assert.equal(ui.canRetry, true);
        return true;
      }
    );

    // HTTP 503 Telemetry Unavailable
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          error: "Telemetry temporarily unavailable.",
          code: "TELEMETRY_UNAVAILABLE",
        }),
        { status: 503 }
      )) as typeof fetch;

    await assert.rejects(
      () =>
        apiSvc.ask("Check Delhi", {
          selectedCity: "Delhi",
          selectedStationId: "",
        }),
      (err: unknown) => {
        assert.ok(err instanceof ApiClientError);
        assert.equal(err.status, 503);
        assert.equal(err.code, "TELEMETRY_UNAVAILABLE");
        const ui = formatAssistantRequestError(err);
        assert.match(ui.title, /Telemetry Unavailable/i);
        assert.match(ui.message, /No mock readings were substituted/i);
        assert.equal(ui.canRetry, true);
        return true;
      }
    );

    // HTTP 504 Bedrock Timeout
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          error: "Timed out.",
          code: "BEDROCK_TIMEOUT",
        }),
        { status: 504 }
      )) as typeof fetch;

    await assert.rejects(
      () =>
        apiSvc.ask("Explain trend", {
          selectedCity: "All Cities",
          selectedStationId: "",
        }),
      (err: unknown) => {
        assert.ok(err instanceof ApiClientError);
        assert.equal(err.status, 504);
        const ui = formatAssistantRequestError(err);
        assert.match(ui.title, /Timed Out/i);
        assert.equal(ui.canRetry, true);
        return true;
      }
    );

    // Network failure
    globalThis.fetch = (async () => {
      throw new TypeError("Failed to fetch");
    }) as typeof fetch;

    await assert.rejects(
      () =>
        apiSvc.ask("Explain PM10", {
          selectedCity: "All Cities",
          selectedStationId: "",
        }),
      (err: unknown) => {
        assert.ok(err instanceof ApiClientError);
        assert.equal(err.isNetworkError, true);
        assert.equal(err.code, "NETWORK_ERROR");
        const ui = formatAssistantRequestError(err);
        assert.match(ui.title, /Network Connection Error/i);
        assert.equal(ui.canRetry, true);
        return true;
      }
    );
  } finally {
    restoreEnvAndFetch();
  }
});

test("15. AbortSignal cancels in-flight POST /assistant/query cleanly", async () => {
  try {
    const client = new ApiClient({
      baseUrl: "https://example123.execute-api.ap-south-1.amazonaws.com/dev",
    });
    const apiSvc = createAIService("api", client);

    globalThis.fetch = ((_input: URL | RequestInfo, init?: RequestInit) => {
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => reject(new DOMException("Aborted", "AbortError")),
          { once: true }
        );
      });
    }) as typeof fetch;

    const controller = new AbortController();
    const pending = apiSvc.ask(
      "Compare Delhi and Mumbai",
      { selectedCity: "Delhi", selectedStationId: "" },
      { signal: controller.signal }
    );
    controller.abort();

    await assert.rejects(
      () => pending,
      (err: unknown) => err instanceof DOMException && err.name === "AbortError"
    );
  } finally {
    restoreEnvAndFetch();
  }
});

test("16 & 17. Mode switching clears stale conversation context, store caps unbounded growth, and response normalizer preserves unavailable values", () => {
  const store = useClearAirStore;
  store.getState().setSelectedCity("Delhi");
  store.getState().setSelectedStationId("openaq-2860223");

  for (let i = 0; i < MAX_STORED_ASSISTANT_MESSAGES + 10; i++) {
    store
      .getState()
      .addAssistantMessage(makeMessage(`msg-${i}`, "user", `Message ${i}`));
  }
  assert.equal(
    store.getState().assistantMessages.length,
    MAX_STORED_ASSISTANT_MESSAGES
  );

  // Switching mode clears stale city, station, and assistant conversation messages
  store.getState().setDataMode("api");
  assert.equal(store.getState().dataMode, "api");
  assert.equal(store.getState().selectedCity, "All Cities");
  assert.equal(store.getState().selectedStationId, "");
  assert.deepEqual(store.getState().assistantMessages, []);

  // Reset back to demo cleanly
  store.getState().setDataMode("demo");

  const normalized = normalizeAssistantResponse({
    content: "PM10 channel unavailable.",
    sources: [
      {
        stationId: "openaq-101",
        stationName: "Mandir Marg",
        city: "Delhi",
        pollutant: "pm10",
        value: null,
        unit: "µg/m³",
        valueLabel: "",
        observedAt: "Unavailable",
        freshness: "unavailable",
      },
    ],
    isSimulated: false,
    providerLabel: "Amazon Bedrock · Claude Haiku 4.5 (India CRIS)",
  });

  assert.equal(normalized.sources[0].value, null);
  assert.equal(normalized.sources[0].valueLabel, "Unavailable");
  assert.equal(normalized.sources[0].freshness, "unavailable");
});
