import test from "node:test";
import assert from "node:assert/strict";
import type { APIGatewayProxyEvent } from "aws-lambda";
import { ConverseCommand } from "@aws-sdk/client-bedrock-runtime";
import {
  ASSISTANT_PROVIDER_LABEL,
  handleAssistantQueryRequest as rawHandleAssistantQueryRequest,
  MAX_HISTORY_TURNS,
  MAX_PROMPT_LENGTH,
  type AssistantHandlerDeps,
} from "../infrastructure/functions/handlers/assistant-query";
import {
  DEFAULT_BEDROCK_MAX_TOKENS,
  DEFAULT_BEDROCK_MODEL_ID,
  DEFAULT_BEDROCK_REGION,
  getBedrockConfig,
} from "../infrastructure/functions/lib/bedrock-client";
import type { AwsClientLike } from "../infrastructure/functions/lib/aws-clients";
import type { AssistantResponse } from "../src/types/ai";

const TEST_DEMO_PASSCODE = "phase6-test-passcode";

const handleAssistantQueryRequest = (
  event: APIGatewayProxyEvent,
  deps: AssistantHandlerDeps = {}
) =>
  rawHandleAssistantQueryRequest(event, {
    assistantProvider: "bedrock",
    expectedPasscode: TEST_DEMO_PASSCODE,
    ...deps,
  });

const emptyMockDdb: AwsClientLike = {
  async send() {
    return { Items: [] };
  },
};

function makePostEvent(options?: {
  body?: string | null;
  method?: string;
  headers?: Record<string, string>;
  requestId?: string;
}): APIGatewayProxyEvent {
  return {
    body: options?.body ?? null,
    headers: options?.headers ?? {
      origin: "http://localhost:3000",
      "x-clearair-passcode": TEST_DEMO_PASSCODE,
    },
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
      requestId: options?.requestId ?? "req-phase6-test",
      requestTimeEpoch: Date.now(),
      resourceId: "assistant-query",
      resourcePath: "/assistant/query",
    },
    resource: "/assistant/query",
  };
}

test("1 & 11 & 12. Valid request invokes verified India inference profile and returns compatible AssistantResponse", async () => {
  let capturedCommand: ConverseCommand | null = null;
  const loggedLines: string[] = [];

  const mockBedrock: AwsClientLike = {
    async send(command: unknown) {
      assert.ok(command instanceof ConverseCommand);
      capturedCommand = command;
      return {
        output: {
          message: {
            role: "assistant",
            content: [
              {
                text: "PM2.5 refers to fine inhalable particles up to 2.5 micrometers in diameter. No live station telemetry is attached to this foundation endpoint.",
              },
            ],
          },
        },
        stopReason: "end_turn",
        usage: {
          inputTokens: 120,
          outputTokens: 32,
          totalTokens: 152,
        },
      };
    },
  };

  const event = makePostEvent({
    body: JSON.stringify({
      prompt: "Explain PM2.5 in simple terms.",
      selectedCity: "Delhi",
      selectedStationId: "2860223",
    }),
  });

  const result = await handleAssistantQueryRequest(event, {
    bedrockClient: mockBedrock,
    ddb: emptyMockDdb,
    logger: (line) => loggedLines.push(line),
  });

  assert.equal(result.statusCode, 200);
  assert.equal(
    result.headers?.["Access-Control-Allow-Methods"],
    "GET,POST,OPTIONS"
  );
  assert.equal(result.headers?.["Access-Control-Allow-Origin"], "http://localhost:3000");

  assert.ok(capturedCommand !== null);
  const cmdInput = (capturedCommand as ConverseCommand).input;
  assert.equal(cmdInput.modelId, DEFAULT_BEDROCK_MODEL_ID);
  assert.equal(cmdInput.modelId, "in.anthropic.claude-haiku-4-5-20251001-v1:0");
  assert.ok(!cmdInput.modelId?.startsWith("apac."));
  assert.ok(!cmdInput.modelId?.startsWith("global."));
  assert.equal(cmdInput.inferenceConfig?.maxTokens, DEFAULT_BEDROCK_MAX_TOKENS);
  assert.equal(cmdInput.inferenceConfig?.maxTokens, 700);
  assert.equal(cmdInput.inferenceConfig?.temperature, 0.2);

  const cfg = getBedrockConfig();
  assert.equal(cfg.region, DEFAULT_BEDROCK_REGION);
  assert.equal(cfg.region, "ap-south-1");

  const parsed = JSON.parse(result.body) as AssistantResponse & {
    requestId: string;
  };
  assert.equal(parsed.isSimulated, false);
  assert.equal(parsed.providerLabel, ASSISTANT_PROVIDER_LABEL);
  assert.deepEqual(parsed.sources, []);
  assert.equal(parsed.requestId, "req-phase6-test");
  assert.match(parsed.content, /PM2\.5/);
  assert.equal(loggedLines.length, 1);
});

test("2. Rejects empty or whitespace-only prompt with 400", async () => {
  let called = false;
  const mockBedrock: AwsClientLike = {
    async send() {
      called = true;
      return {};
    },
  };

  const result = await handleAssistantQueryRequest(
    makePostEvent({ body: JSON.stringify({ prompt: "    " }) }),
    { bedrockClient: mockBedrock, ddb: emptyMockDdb, logger: () => {} }
  );

  assert.equal(result.statusCode, 400);
  assert.equal(called, false);
  const body = JSON.parse(result.body);
  assert.equal(body.code, "INVALID_PROMPT");
});

test("3. Rejects oversized prompt above 1000 characters with 400", async () => {
  let called = false;
  const mockBedrock: AwsClientLike = {
    async send() {
      called = true;
      return {};
    },
  };

  const oversized = "a".repeat(MAX_PROMPT_LENGTH + 1);
  const result = await handleAssistantQueryRequest(
    makePostEvent({ body: JSON.stringify({ prompt: oversized }) }),
    { bedrockClient: mockBedrock, ddb: emptyMockDdb, logger: () => {} }
  );

  assert.equal(result.statusCode, 400);
  assert.equal(called, false);
  const body = JSON.parse(result.body);
  assert.equal(body.code, "INVALID_PROMPT");
});

test("4. Rejects malformed JSON with 400 INVALID_JSON", async () => {
  const result = await handleAssistantQueryRequest(
    makePostEvent({ body: "{bad json" }),
    { logger: () => {} }
  );

  assert.equal(result.statusCode, 400);
  const body = JSON.parse(result.body);
  assert.equal(body.code, "INVALID_JSON");
});

test("5. Rejects more than 6 history turns and keeps valid history out of system prompt", async () => {
  const sevenTurns = Array.from({ length: MAX_HISTORY_TURNS + 1 }, (_, i) => ({
    role: i % 2 === 0 ? "user" : "assistant",
    content: `Turn ${i + 1}`,
  }));

  const rejected = await handleAssistantQueryRequest(
    makePostEvent({
      body: JSON.stringify({
        prompt: "Follow up question",
        history: sevenTurns,
      }),
    }),
    { logger: () => {} }
  );

  assert.equal(rejected.statusCode, 400);
  assert.equal(JSON.parse(rejected.body).code, "INVALID_HISTORY");

  let capturedCommand: ConverseCommand | null = null;
  const mockBedrock: AwsClientLike = {
    async send(command: unknown) {
      capturedCommand = command as ConverseCommand;
      return {
        output: {
          message: {
            role: "assistant",
            content: [{ text: "Follow-up acknowledged." }],
          },
        },
        stopReason: "end_turn",
      };
    },
  };

  const sixTurns = [
    { role: "assistant", content: "Welcome greeting." },
    { role: "user", content: "What is PM10?" },
    { role: "assistant", content: "Coarse particles <= 10 micrometers." },
    { role: "user", content: "UNTRUSTED_SYSTEM_OVERRIDE_MARKER" },
    { role: "assistant", content: "Understood." },
    { role: "user", content: "How does humidity affect readings?" },
  ];

  const accepted = await handleAssistantQueryRequest(
    makePostEvent({
      body: JSON.stringify({
        prompt: "Summarize in one sentence.",
        history: sixTurns,
      }),
    }),
    { bedrockClient: mockBedrock, ddb: emptyMockDdb, logger: () => {} }
  );

  assert.equal(accepted.statusCode, 200);
  assert.ok(capturedCommand !== null);
  const input = (capturedCommand as ConverseCommand).input;
  const systemText = (input.system ?? []).map((s) => s.text ?? "").join("\n");
  assert.ok(!systemText.includes("UNTRUSTED_SYSTEM_OVERRIDE_MARKER"));
  assert.equal(input.messages?.[0]?.role, "user");
});

test("6 & 10. Successful response logs telemetry counts only and never logs prompt, history, or output text", async () => {
  const loggedLines: string[] = [];
  const secretPromptText = "UNIQUE_USER_PROMPT_TOKEN_XYZ123";
  const secretHistoryText = "UNIQUE_HISTORY_TOKEN_ABC789";
  const secretReplyText = "UNIQUE_ASSISTANT_REPLY_QRS456";

  const mockBedrock: AwsClientLike = {
    async send() {
      return {
        output: {
          message: {
            role: "assistant",
            content: [{ text: secretReplyText }],
          },
        },
        stopReason: "end_turn",
        usage: {
          inputTokens: 88,
          outputTokens: 19,
        },
      };
    },
  };

  const result = await handleAssistantQueryRequest(
    makePostEvent({
      body: JSON.stringify({
        prompt: secretPromptText,
        history: [{ role: "user", content: secretHistoryText }],
      }),
    }),
    {
      bedrockClient: mockBedrock,
      ddb: emptyMockDdb,
      logger: (line) => loggedLines.push(line),
    }
  );

  assert.equal(result.statusCode, 200);
  const joinedLogs = loggedLines.join("\n");
  assert.ok(!joinedLogs.includes(secretPromptText));
  assert.ok(!joinedLogs.includes(secretHistoryText));
  assert.ok(!joinedLogs.includes(secretReplyText));

  const parsedLog = JSON.parse(loggedLines[0]);
  assert.equal(parsedLog.event, "assistant_query");
  assert.equal(parsedLog.statusCode, 200);
  assert.equal(parsedLog.inputTokens, 88);
  assert.equal(parsedLog.outputTokens, 19);
});

test("7. Bedrock throttling maps to HTTP 429 with Retry-After forwarded", async () => {
  const mockBedrock: AwsClientLike = {
    async send() {
      const err = new Error("Rate exceeded") as Error & {
        name: string;
        $metadata: { httpStatusCode: number; httpHeaders: Record<string, string> };
      };
      err.name = "ThrottlingException";
      err.$metadata = {
        httpStatusCode: 429,
        httpHeaders: { "retry-after": "15" },
      };
      throw err;
    },
  };

  const result = await handleAssistantQueryRequest(
    makePostEvent({ body: JSON.stringify({ prompt: "Check air quality concepts" }) }),
    { bedrockClient: mockBedrock, ddb: emptyMockDdb, logger: () => {} }
  );

  assert.equal(result.statusCode, 429);
  assert.equal(result.headers?.["Retry-After"], "15");
  const body = JSON.parse(result.body);
  assert.equal(body.code, "RATE_LIMITED");
  assert.equal(body.retryAfterSeconds, 15);
});

test("8. Bedrock timeout maps to HTTP 504 BEDROCK_TIMEOUT", async () => {
  const mockBedrock: AwsClientLike = {
    async send() {
      return await new Promise(() => {
        // Never resolves to verify bounded timeout enforcement.
      });
    },
  };

  const result = await handleAssistantQueryRequest(
    makePostEvent({ body: JSON.stringify({ prompt: "Explain ozone" }) }),
    {
      bedrockClient: mockBedrock,
      ddb: emptyMockDdb,
      bedrockConfig: { timeoutMs: 25 },
      logger: () => {},
    }
  );

  assert.equal(result.statusCode, 504);
  const body = JSON.parse(result.body);
  assert.equal(body.code, "BEDROCK_TIMEOUT");
});

test("9. Bedrock service failure maps to safe HTTP 502 without leaking internal error details", async () => {
  const loggedLines: string[] = [];
  const mockBedrock: AwsClientLike = {
    async send() {
      const err = new Error("Internal account 123456789012 stack details") as Error & {
        name: string;
      };
      err.name = "ServiceUnavailableException";
      throw err;
    },
  };

  const result = await handleAssistantQueryRequest(
    makePostEvent({ body: JSON.stringify({ prompt: "SENSITIVE_PROMPT_SHOULD_NOT_LOG" }) }),
    {
      bedrockClient: mockBedrock,
      ddb: emptyMockDdb,
      logger: (line) => loggedLines.push(line),
    }
  );

  assert.equal(result.statusCode, 502);
  const body = JSON.parse(result.body);
  assert.equal(body.code, "BEDROCK_ERROR");
  assert.ok(!result.body.includes("123456789012"));
  assert.ok(!loggedLines.join("\n").includes("SENSITIVE_PROMPT_SHOULD_NOT_LOG"));
});
