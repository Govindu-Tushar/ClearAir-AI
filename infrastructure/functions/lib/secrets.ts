import { GetSecretValueCommand } from "@aws-sdk/client-secrets-manager";
import { getSecretsClient, type AwsClientLike } from "./aws-clients";

export interface OpenAQSecretConfig {
  apiKey: string;
  baseUrl: string;
}

const DEFAULT_OPENAQ_BASE_URL = "https://api.openaq.org/v3";
const SECRET_CACHE_TTL_MS = 15 * 60 * 1000;

let cachedSecret: { value: OpenAQSecretConfig; fetchedAt: number } | null =
  null;
let cachedAssistantPasscode: { value: string; fetchedAt: number } | null = null;

export class PasscodeConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PasscodeConfigError";
  }
}

export function clearSecretCache(): void {
  cachedSecret = null;
}

export function clearAssistantPasscodeCache(): void {
  cachedAssistantPasscode = null;
}

export async function getAssistantPasscode(options?: {
  secretId?: string;
  secretsClient?: AwsClientLike;
  forceRefresh?: boolean;
  nowMs?: number;
}): Promise<string> {
  const nowMs = options?.nowMs ?? Date.now();
  if (
    !options?.forceRefresh &&
    cachedAssistantPasscode &&
    nowMs - cachedAssistantPasscode.fetchedAt < SECRET_CACHE_TTL_MS
  ) {
    return cachedAssistantPasscode.value;
  }

  const secretId =
    options?.secretId?.trim() ||
    process.env.ASSISTANT_PASSCODE_SECRET_ARN?.trim() ||
    process.env.ASSISTANT_PASSCODE_SECRET_NAME?.trim() ||
    "clearair/assistant-passcode";

  const client = options?.secretsClient ?? getSecretsClient();
  const response = (await client.send(
    new GetSecretValueCommand({ SecretId: secretId })
  )) as { SecretString?: string };

  const raw = response?.SecretString?.trim() ?? "";
  if (!raw) {
    throw new PasscodeConfigError(
      "Assistant demo passcode secret is empty in Secrets Manager."
    );
  }

  let passcode = raw;
  if (raw.startsWith("{")) {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      throw new PasscodeConfigError(
        "Assistant demo passcode secret is not valid JSON."
      );
    }
    const candidate =
      typeof parsed.ASSISTANT_DEMO_PASSCODE === "string"
        ? parsed.ASSISTANT_DEMO_PASSCODE
        : typeof parsed.passcode === "string"
          ? parsed.passcode
          : "";
    passcode = candidate.trim();
  }

  if (!passcode || passcode === "PLACEHOLDER_ONLY") {
    throw new PasscodeConfigError(
      "Assistant demo passcode is not configured (still set to PLACEHOLDER_ONLY)."
    );
  }

  cachedAssistantPasscode = { value: passcode, fetchedAt: nowMs };
  return passcode;
}

export async function getOpenAQSecret(options?: {
  secretId?: string;
  secretsClient?: AwsClientLike;
  forceRefresh?: boolean;
  nowMs?: number;
}): Promise<OpenAQSecretConfig> {
  const nowMs = options?.nowMs ?? Date.now();
  if (
    !options?.forceRefresh &&
    cachedSecret &&
    nowMs - cachedSecret.fetchedAt < SECRET_CACHE_TTL_MS
  ) {
    return cachedSecret.value;
  }

  const secretId =
    options?.secretId?.trim() ||
    process.env.OPENAQ_SECRET_ARN?.trim() ||
    process.env.OPENAQ_SECRET_NAME?.trim() ||
    "clearair/openaq-api-key";

  const client = options?.secretsClient ?? getSecretsClient();
  const response = (await client.send(
    new GetSecretValueCommand({ SecretId: secretId })
  )) as { SecretString?: string };

  if (!response?.SecretString) {
    throw new Error("OpenAQ secret payload is empty in Secrets Manager.");
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(response.SecretString) as Record<string, unknown>;
  } catch {
    throw new Error("OpenAQ secret payload is not valid JSON.");
  }

  const apiKey =
    typeof parsed.OPENAQ_API_KEY === "string"
      ? parsed.OPENAQ_API_KEY.trim()
      : "";
  if (!apiKey || apiKey === "PLACEHOLDER_ONLY") {
    throw new Error(
      "OpenAQ API key is missing or still set to PLACEHOLDER_ONLY in Secrets Manager."
    );
  }

  const baseUrlRaw =
    typeof parsed.OPENAQ_BASE_URL === "string" &&
    parsed.OPENAQ_BASE_URL.trim().length > 0
      ? parsed.OPENAQ_BASE_URL.trim()
      : DEFAULT_OPENAQ_BASE_URL;

  const config: OpenAQSecretConfig = {
    apiKey,
    baseUrl: baseUrlRaw.replace(/\/+$/, ""),
  };

  cachedSecret = { value: config, fetchedAt: nowMs };
  return config;
}
