import test from "node:test";
import assert from "node:assert/strict";
import type { APIGatewayProxyEvent } from "aws-lambda";
import { GetSecretValueCommand } from "@aws-sdk/client-secrets-manager";
import {
  ASSISTANT_PROVIDER_LABEL,
  handleAssistantQueryRequest,
  type AssistantFoundationResponse,
} from "../infrastructure/functions/handlers/assistant-query";
import {
  MAX_CONTEXT_BLOCK_CHARS,
  serializeBoundedContextPayload,
} from "../infrastructure/functions/lib/assistant-context";
import type { AwsClientLike } from "../infrastructure/functions/lib/aws-clients";
import {
  clearAssistantPasscodeCache,
  getAssistantPasscode,
} from "../infrastructure/functions/lib/secrets";
import {
  ASSISTANT_PASSCODE_HEADER,
  createAIService,
  formatAssistantRequestError,
} from "../src/services/ai.service";
import type { AssistantResponse } from "../src/types/ai";

const originalFetch = globalThis.fetch;
const originalApiUrl = process.env.NEXT_PUBLIC_CLEARAIR_API_URL;

function restoreGlobals() {
  globalThis.fetch = originalFetch;
  if (originalApiUrl === undefined) {
    delete process.env.NEXT_PUBLIC_CLEARAIR_API_URL;
  } else {
    process.env.NEXT_PUBLIC_CLEARAIR_API_URL = originalApiUrl;
  }
  clearAssistantPasscodeCache();
}

function makeAssistantEvent(options?: {
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
}): APIGatewayProxyEvent {
  return {
    body:
      options?.body !== undefined
        ? JSON.stringify(options.body)
        : JSON.stringify({ prompt: "What is PM2.5?" }),
    headers: options?.headers ?? { origin: "http://localhost:3000" },
    multiValueHeaders: {},
    httpMethod: options?.method ?? "POST",
    isBase64Encoded: false,
    path: "/assistant/query",
    pathParameters: null,
    queryStringParameters: null,
    multiValueQueryStringParameters: null,
    stageVariables: null,
    requestContext: {
      accountId: "000000000000",
      apiId: "test-api",
      authorizer: null,
      protocol: "HTTP/1.1",
      httpMethod: options?.method ?? "POST",
      identity: {} as APIGatewayProxyEvent["requestContext"]["identity"],
      path: "/assistant/query",
      stage: "dev",
      requestId: "req-phase66-test",
      requestTimeEpoch: Date.now(),
      resourceId: "assistant-query",
      resourcePath: "/assistant/query",
    },
    resource: "/assistant/query",
  };
}

test("Phase 6.6: Missing passcode rejects with 401 before DynamoDB or Bedrock invocation", async () => {
  let ddbCalled = false;
  let bedrockCalled = false;
  const logs: string[] = [];

  const res = await handleAssistantQueryRequest(
    makeAssistantEvent({ headers: { origin: "http://localhost:3000" } }),
    {
      expectedPasscode: "valid-secret-code-123",
      ddb: {
        async send() {
          ddbCalled = true;
          return {};
        },
      },
      bedrockClient: {
        async send() {
          bedrockCalled = true;
          return {};
        },
      },
      logger: (line) => logs.push(line),
    }
  );

  assert.equal(res.statusCode, 401);
  assert.equal(ddbCalled, false);
  assert.equal(bedrockCalled, false);
  const body = JSON.parse(res.body);
  assert.equal(body.code, "ASSISTANT_AUTH_REQUIRED");
  assert.ok(!res.body.includes("valid-secret-code-123"));
  assert.ok(!logs.join("\n").includes("valid-secret-code-123"));
});

test("Phase 6.6: Invalid passcode is rejected with 401 without calling DynamoDB/Bedrock or logging passcode", async () => {
  let ddbCalled = false;
  let bedrockCalled = false;
  const logs: string[] = [];
  const wrongInput = "WRONG_PASSCODE_VALUE_999";
  const realSecret = "REAL_PASSCODE_SECRET_777";

  const res = await handleAssistantQueryRequest(
    makeAssistantEvent({
      headers: {
        origin: "http://localhost:3000",
        "X-ClearAir-Passcode": wrongInput,
      },
    }),
    {
      expectedPasscode: realSecret,
      ddb: {
        async send() {
          ddbCalled = true;
          return {};
        },
      },
      bedrockClient: {
        async send() {
          bedrockCalled = true;
          return {};
        },
      },
      logger: (line) => logs.push(line),
    }
  );

  assert.equal(res.statusCode, 401);
  assert.equal(ddbCalled, false);
  assert.equal(bedrockCalled, false);
  const body = JSON.parse(res.body);
  assert.equal(body.code, "INVALID_PASSCODE");
  assert.ok(!res.body.includes(wrongInput));
  assert.ok(!res.body.includes(realSecret));
  assert.ok(!logs.join("\n").includes(wrongInput));
  assert.ok(!logs.join("\n").includes(realSecret));
});

test("Phase 6.6: Unconfigured or PLACEHOLDER_ONLY passcode fails closed with 503", async () => {
  clearAssistantPasscodeCache();
  let bedrockCalled = false;

  const placeholderSecretsClient: AwsClientLike = {
    async send(cmd: unknown) {
      assert.ok(cmd instanceof GetSecretValueCommand);
      return {
        SecretString: JSON.stringify({
          ASSISTANT_DEMO_PASSCODE: "PLACEHOLDER_ONLY",
        }),
      };
    },
  };

  const res = await handleAssistantQueryRequest(
    makeAssistantEvent({
      headers: {
        origin: "http://localhost:3000",
        "x-clearair-passcode": "anything",
      },
    }),
    {
      secretsClient: placeholderSecretsClient,
      bedrockClient: {
        async send() {
          bedrockCalled = true;
          return {};
        },
      },
      logger: () => {},
    }
  );

  assert.equal(res.statusCode, 503);
  assert.equal(bedrockCalled, false);
  assert.equal(JSON.parse(res.body).code, "ASSISTANT_AUTH_NOT_CONFIGURED");
});

test("Phase 6.6: Authorized request retrieves secret from Secrets Manager, passes CORS header, and never logs passcode", async () => {
  clearAssistantPasscodeCache();
  const logs: string[] = [];
  const demoPasscode = "winter-hacks-passcode-2026";
  let secretFetchCount = 0;

  const secretsClient: AwsClientLike = {
    async send(cmd: unknown) {
      assert.ok(cmd instanceof GetSecretValueCommand);
      secretFetchCount += 1;
      return {
        SecretString: JSON.stringify({
          ASSISTANT_DEMO_PASSCODE: demoPasscode,
        }),
      };
    },
  };

  const mockBedrock: AwsClientLike = {
    async send() {
      return {
        output: {
          message: {
            role: "assistant",
            content: [{ text: "PM2.5 refers to fine particulate matter." }],
          },
        },
        usage: { inputTokens: 90, outputTokens: 15 },
      };
    },
  };

  const res = await handleAssistantQueryRequest(
    makeAssistantEvent({
      headers: {
        origin: "http://localhost:3000",
        "X-ClearAir-Passcode": demoPasscode,
      },
    }),
    {
      assistantProvider: "bedrock",
      secretsClient,
      ddb: {
        async send() {
          return { Items: [] };
        },
      },
      bedrockClient: mockBedrock,
      logger: (line) => logs.push(line),
    }
  );

  assert.equal(res.statusCode, 200);
  assert.ok(
    String(res.headers?.["Access-Control-Allow-Headers"] ?? "").includes(
      "X-ClearAir-Passcode"
    )
  );
  const parsed = JSON.parse(res.body) as AssistantFoundationResponse;
  assert.equal(parsed.isSimulated, false);
  assert.equal(parsed.providerLabel, ASSISTANT_PROVIDER_LABEL);
  assert.ok(!logs.join("\n").includes(demoPasscode));

  // Verify Secrets Manager cache reuses in-memory passcode within 15m TTL
  const cached = await getAssistantPasscode({ secretsClient });
  assert.equal(cached, demoPasscode);
  assert.equal(secretFetchCount, 1);
  clearAssistantPasscodeCache();
});

test("Phase 6.6: Frontend sends X-ClearAir-Passcode in API mode, handles 401 errors, and keeps Demo mode free of passcodes", async () => {
  try {
    process.env.NEXT_PUBLIC_CLEARAIR_API_URL =
      "https://api.example.com/dev";

    let capturedHeader: string | null = null;
    globalThis.fetch = (async (_input: URL | RequestInfo, init?: RequestInit) => {
      const hdrs = new Headers(init?.headers);
      capturedHeader = hdrs.get(ASSISTANT_PASSCODE_HEADER);
      const body: AssistantResponse = {
        content: "Grounded answer.",
        sources: [],
        isSimulated: false,
        providerLabel: ASSISTANT_PROVIDER_LABEL,
        requestId: "req-66",
      };
      return new Response(JSON.stringify(body), { status: 200 });
    }) as typeof fetch;

    const apiSvc = createAIService("api");
    const okRes = await apiSvc.ask("What is PM10?", {
      selectedCity: "All Cities",
      selectedStationId: "",
      passcode: "authorized-pass-123",
    });
    assert.equal(capturedHeader, "authorized-pass-123");
    assert.equal(okRes.isSimulated, false);

    // Demo mode remains unaffected without a passcode and issues zero network calls
    let demoFetchCount = 0;
    globalThis.fetch = (async () => {
      demoFetchCount += 1;
      return new Response("{}", { status: 200 });
    }) as typeof fetch;

    const demoSvc = createAIService("demo");
    const demoRes = await demoSvc.ask(
      "Which monitoring station has the freshest data?",
      { selectedCity: "All Cities", selectedStationId: "blr-cubbon" }
    );
    assert.equal(demoRes.isSimulated, true);
    assert.equal(demoFetchCount, 0);

    // Structured 401 error formatting preserves contract and non-retryable auth hint
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          error: "Invalid demo access passcode.",
          code: "INVALID_PASSCODE",
        }),
        { status: 401 }
      )) as typeof fetch;

    await assert.rejects(
      () =>
        apiSvc.ask("Check stations", {
          selectedCity: "All Cities",
          selectedStationId: "",
          passcode: "bad",
        }),
      (err: unknown) => {
        const ui = formatAssistantRequestError(err);
        assert.match(ui.title, /Passcode Required/i);
        assert.equal(ui.canRetry, false);
        return true;
      }
    );
  } finally {
    restoreGlobals();
  }
});

test("Phase 6.6: serializeBoundedContextPayload enforces strict total context char cap", () => {
  const hugeStations = Array.from({ length: 12 }, (_, idx) => ({
    stationId: `openaq-${idx}`,
    stationName: `Station ${idx} ` + "X".repeat(120),
    city: "Delhi",
    notes: "Y".repeat(600),
  }));
  const hugeTrends = Array.from({ length: 4 }, (_, idx) => ({
    stationId: `openaq-${idx}`,
    pm25: {
      recentChronologicalPoints: Array.from({ length: 24 }, (__, p) => ({
        observedAtUtc: `2026-12-19T${String(p).padStart(2, "0")}:00:00.000Z`,
        value: 50 + p,
        isMissing: false,
      })),
    },
  }));

  const serialized = serializeBoundedContextPayload({
    queryClassification: { intent: "historical_trend" },
    notFoundStationIds: [],
    stationCountRetrieved: 12,
    verifiedCurrentAggregates: {},
    stations: hugeStations,
    alerts: Array.from({ length: 12 }, (_, i) => ({ id: i, note: "Z".repeat(200) })),
    historicalTrends: hugeTrends,
  });

  assert.ok(serialized.length <= MAX_CONTEXT_BLOCK_CHARS);
  assert.ok(serialized.startsWith("<telemetry_evidence>"));
  assert.ok(serialized.endsWith("</telemetry_evidence>"));
  assert.ok(serialized.includes('"contextTruncated":true'));
});
