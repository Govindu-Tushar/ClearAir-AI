import {
  BedrockRuntimeClient,
  ConverseCommand,
  type ConverseCommandInput,
  type ConverseCommandOutput,
  type Message,
} from "@aws-sdk/client-bedrock-runtime";
import type { AwsClientLike } from "./aws-clients";

export const DEFAULT_BEDROCK_REGION = "ap-south-1";
export const DEFAULT_BEDROCK_MODEL_ID =
  "in.anthropic.claude-haiku-4-5-20251001-v1:0";
export const DEFAULT_BEDROCK_MAX_TOKENS = 700;
export const DEFAULT_BEDROCK_TEMPERATURE = 0.2;
export const DEFAULT_BEDROCK_TIMEOUT_MS = 22_000;

export type BedrockConversationRole = "user" | "assistant";

export interface BedrockConversationTurn {
  role: BedrockConversationRole;
  content: string;
}

export interface BedrockRuntimeConfig {
  modelId: string;
  region: string;
  maxTokens: number;
  temperature: number;
  timeoutMs: number;
}

export interface BedrockConverseRequest {
  systemPrompt: string;
  messages: BedrockConversationTurn[];
  config?: Partial<BedrockRuntimeConfig>;
}

export interface BedrockConverseResult {
  content: string;
  modelId: string;
  region: string;
  stopReason?: string;
  inputTokens?: number;
  outputTokens?: number;
  latencyMs: number;
}

export type BedrockErrorCode =
  | "RATE_LIMITED"
  | "BEDROCK_TIMEOUT"
  | "BEDROCK_ERROR";

export class BedrockServiceError extends Error {
  readonly statusCode: number;
  readonly code: BedrockErrorCode;
  readonly retryAfterSeconds?: number;

  constructor(
    statusCode: number,
    code: BedrockErrorCode,
    message: string,
    retryAfterSeconds?: number
  ) {
    super(message);
    this.name = "BedrockServiceError";
    this.statusCode = statusCode;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

let cachedBedrockClient: BedrockRuntimeClient | null = null;
let cachedBedrockRegion: string | null = null;

function clampPositiveInt(
  raw: string | number | undefined,
  fallback: number,
  maxAllowed: number
): number {
  const parsed = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }
  return Math.min(Math.floor(parsed), maxAllowed);
}

export function getBedrockConfig(
  overrides: Partial<BedrockRuntimeConfig> = {}
): BedrockRuntimeConfig {
  const region =
    overrides.region?.trim() ||
    process.env.BEDROCK_REGION?.trim() ||
    process.env.DATA_REGION?.trim() ||
    DEFAULT_BEDROCK_REGION;

  const modelId =
    overrides.modelId?.trim() ||
    process.env.BEDROCK_MODEL_ID?.trim() ||
    DEFAULT_BEDROCK_MODEL_ID;

  const maxTokens = clampPositiveInt(
    overrides.maxTokens ?? process.env.BEDROCK_MAX_TOKENS,
    DEFAULT_BEDROCK_MAX_TOKENS,
    DEFAULT_BEDROCK_MAX_TOKENS
  );

  const rawTemp =
    overrides.temperature ?? Number(process.env.BEDROCK_TEMPERATURE);
  const temperature =
    Number.isFinite(rawTemp) && rawTemp >= 0 && rawTemp <= 1
      ? rawTemp
      : DEFAULT_BEDROCK_TEMPERATURE;

  const timeoutMs = clampPositiveInt(
    overrides.timeoutMs ?? process.env.BEDROCK_TIMEOUT_MS,
    DEFAULT_BEDROCK_TIMEOUT_MS,
    28_000
  );

  return {
    modelId,
    region,
    maxTokens,
    temperature,
    timeoutMs,
  };
}

export function getBedrockRuntimeClient(
  region: string = getBedrockConfig().region
): BedrockRuntimeClient {
  if (!cachedBedrockClient || cachedBedrockRegion !== region) {
    cachedBedrockClient = new BedrockRuntimeClient({ region });
    cachedBedrockRegion = region;
  }
  return cachedBedrockClient;
}

/**
 * Normalizes validated user/assistant turns into strict alternating Bedrock
 * Converse messages starting with a "user" message.
 * History is always placed in `messages`, never inside the `system` prompt.
 */
export function toBedrockMessages(
  turns: BedrockConversationTurn[]
): Message[] {
  const normalized: BedrockConversationTurn[] = [];

  for (const turn of turns) {
    const trimmed = turn.content.trim();
    if (!trimmed) {
      continue;
    }

    if (normalized.length === 0 && turn.role !== "user") {
      // Bedrock Converse requires conversations to start with a user turn.
      continue;
    }

    const previous = normalized[normalized.length - 1];
    if (previous && previous.role === turn.role) {
      previous.content = `${previous.content}\n\n${trimmed}`;
    } else {
      normalized.push({ role: turn.role, content: trimmed });
    }
  }

  return normalized.map((turn) => ({
    role: turn.role,
    content: [{ text: turn.content }],
  }));
}

function extractRetryAfterSeconds(error: unknown): number | undefined {
  if (!error || typeof error !== "object") {
    return undefined;
  }
  const errObj = error as {
    retryAfterSeconds?: unknown;
    $metadata?: { httpHeaders?: Record<string, string | undefined> };
  };
  if (
    typeof errObj.retryAfterSeconds === "number" &&
    Number.isFinite(errObj.retryAfterSeconds) &&
    errObj.retryAfterSeconds > 0
  ) {
    return Math.ceil(errObj.retryAfterSeconds);
  }
  const headerVal =
    errObj.$metadata?.httpHeaders?.["retry-after"] ??
    errObj.$metadata?.httpHeaders?.["Retry-After"];
  if (headerVal) {
    const parsed = Number(headerVal);
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.ceil(parsed);
    }
  }
  return undefined;
}

function mapBedrockError(error: unknown, didTimeout: boolean): BedrockServiceError {
  if (error instanceof BedrockServiceError) {
    return error;
  }

  const errObj =
    error && typeof error === "object"
      ? (error as {
          name?: string;
          message?: string;
          $metadata?: { httpStatusCode?: number };
        })
      : {};

  const name = errObj.name ?? "";
  const status = errObj.$metadata?.httpStatusCode;

  if (didTimeout || name === "AbortError" || name === "TimeoutError") {
    return new BedrockServiceError(
      504,
      "BEDROCK_TIMEOUT",
      "The AI model request timed out before completing. Please try again."
    );
  }

  if (
    status === 429 ||
    name === "ThrottlingException" ||
    name === "TooManyRequestsException"
  ) {
    return new BedrockServiceError(
      429,
      "RATE_LIMITED",
      "Amazon Bedrock is temporarily rate-limiting requests. Please retry shortly.",
      extractRetryAfterSeconds(error)
    );
  }

  return new BedrockServiceError(
    502,
    "BEDROCK_ERROR",
    "The AI service could not complete this request right now."
  );
}

function extractTextFromOutput(output: ConverseCommandOutput): string {
  const blocks = output.output?.message?.content ?? [];
  const textParts = blocks
    .map((block) => (typeof block.text === "string" ? block.text : ""))
    .filter((text) => text.length > 0);
  return textParts.join("\n").trim();
}

export async function invokeBedrockConverse(
  request: BedrockConverseRequest,
  client?: AwsClientLike
): Promise<BedrockConverseResult> {
  const config = getBedrockConfig(request.config);
  const bedrockClient = client ?? getBedrockRuntimeClient(config.region);

  const messages = toBedrockMessages(request.messages);
  if (messages.length === 0) {
    throw new BedrockServiceError(
      502,
      "BEDROCK_ERROR",
      "No valid user message was constructed for model invocation."
    );
  }

  const input: ConverseCommandInput = {
    modelId: config.modelId,
    system: [{ text: request.systemPrompt }],
    messages,
    inferenceConfig: {
      maxTokens: config.maxTokens,
      temperature: config.temperature,
    },
  };

  const command = new ConverseCommand(input);
  const controller = new AbortController();
  let didTimeout = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const startedAt = Date.now();

  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      didTimeout = true;
      controller.abort();
      reject(
        new BedrockServiceError(
          504,
          "BEDROCK_TIMEOUT",
          "The AI model request timed out before completing. Please try again."
        )
      );
    }, config.timeoutMs);
  });

  try {
    const sendPromise = (
      bedrockClient as {
        send: (
          cmd: unknown,
          options?: { abortSignal?: AbortSignal }
        ) => Promise<unknown>;
      }
    ).send(command, { abortSignal: controller.signal });

    const rawResponse = (await Promise.race([
      sendPromise,
      timeoutPromise,
    ])) as ConverseCommandOutput;

    const content = extractTextFromOutput(rawResponse);
    if (!content) {
      throw new BedrockServiceError(
        502,
        "BEDROCK_ERROR",
        "The AI model returned an empty response."
      );
    }

    return {
      content,
      modelId: config.modelId,
      region: config.region,
      stopReason: rawResponse.stopReason,
      inputTokens: rawResponse.usage?.inputTokens,
      outputTokens: rawResponse.usage?.outputTokens,
      latencyMs: Date.now() - startedAt,
    };
  } catch (error) {
    throw mapBedrockError(error, didTimeout);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}
