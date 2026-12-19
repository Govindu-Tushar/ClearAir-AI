import type { DataSourceMode } from "@/types/air-quality";

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly endpoint: string;
  readonly isNetworkError: boolean;
  readonly retryAfterSeconds?: number;
  readonly details?: unknown;

  constructor(options: {
    message: string;
    status?: number;
    code?: string;
    endpoint: string;
    isNetworkError?: boolean;
    retryAfterSeconds?: number;
    details?: unknown;
  }) {
    super(options.message);
    this.name = "ApiClientError";
    this.status = options.status ?? 0;
    this.code = options.code ?? "API_ERROR";
    this.endpoint = options.endpoint;
    this.isNetworkError = options.isNetworkError ?? false;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.details = options.details;
  }
}

function parseRetryAfterHeader(
  headerValue: string | null | undefined,
  nowMs = Date.now()
): number | undefined {
  if (!headerValue) return undefined;
  const trimmed = headerValue.trim();
  if (!trimmed) return undefined;

  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const parsed = Math.ceil(Number(trimmed));
    return parsed > 0 ? parsed : undefined;
  }

  const targetMs = Date.parse(trimmed);
  if (!Number.isNaN(targetMs)) {
    const diffSec = Math.ceil((targetMs - nowMs) / 1000);
    return diffSec > 0 ? diffSec : 1;
  }

  return undefined;
}

async function awaitWithAbort<T>(
  promise: Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    throw new DOMException("The operation was aborted.", "AbortError");
  }

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(new DOMException("The operation was aborted.", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });

    promise.then(
      (val) => {
        signal.removeEventListener("abort", onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      }
    );
  });
}

export interface ApiClientConfig {
  baseUrl: string;
  timeoutMs?: number;
  defaultHeaders?: Record<string, string>;
  allowRelative?: boolean;
}

/**
 * Runtime data source configuration.
 * Defaults to "demo" until NEXT_PUBLIC_CLEARAIR_API_URL is configured.
 * When mode === "api", failures throw ApiClientError and NEVER fall back to mock data.
 */
export function getDataSourceConfig(): {
  mode: DataSourceMode;
  apiBaseUrl: string;
} {
  const apiBaseUrl = process.env.NEXT_PUBLIC_CLEARAIR_API_URL?.trim() ?? "";
  const explicitMode = process.env.NEXT_PUBLIC_CLEARAIR_DATA_MODE?.trim();

  if (
    explicitMode === "api" ||
    (apiBaseUrl.length > 0 && explicitMode !== "demo")
  ) {
    return {
      mode: "api",
      apiBaseUrl,
    };
  }

  return {
    mode: "demo",
    apiBaseUrl,
  };
}

const DATA_MODE_STORAGE_KEY = "clearair-runtime-data-mode";

export function getActiveDataMode(): DataSourceMode {
  if (typeof window !== "undefined") {
    try {
      const stored = window.localStorage.getItem(DATA_MODE_STORAGE_KEY);
      if (stored === "api" || stored === "demo") {
        return stored;
      }
    } catch {
      // Ignore storage read errors
    }
  }
  return getDataSourceConfig().mode;
}

export function setActiveDataMode(mode: DataSourceMode): void {
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(DATA_MODE_STORAGE_KEY, mode);
    } catch {
      // Ignore storage write errors
    }
  }
}

export class ApiClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly defaultHeaders: Record<string, string>;
  private readonly allowRelative: boolean;
  private readonly inFlightGets = new Map<string, Promise<unknown>>();

  constructor(config: ApiClientConfig) {
    this.baseUrl = config.baseUrl.replace(/\/+$/, "");
    this.timeoutMs = config.timeoutMs ?? 15000;
    this.allowRelative = config.allowRelative ?? false;
    this.defaultHeaders = {
      Accept: "application/json",
      ...config.defaultHeaders,
    };
  }

  async get<T>(path: string, init?: RequestInit): Promise<T> {
    if (init?.signal?.aborted) {
      throw new DOMException("The operation was aborted.", "AbortError");
    }

    const requestKey = `${this.baseUrl}|${path}`;
    let shared = this.inFlightGets.get(requestKey) as Promise<T> | undefined;
    if (!shared) {
      const { signal: _callerSignal, ...forwardInit } = init ?? {};
      void _callerSignal;
      shared = this.request<T>(path, { ...forwardInit, method: "GET" }).finally(
        () => {
          this.inFlightGets.delete(requestKey);
        }
      );
      this.inFlightGets.set(requestKey, shared);
    }

    return awaitWithAbort(shared, init?.signal ?? undefined);
  }

  async post<T, B = unknown>(
    path: string,
    body: B,
    init?: RequestInit & { timeoutMs?: number }
  ): Promise<T> {
    const { timeoutMs, ...requestInit } = init ?? {};
    return this.request<T>(
      path,
      {
        ...requestInit,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(requestInit.headers as Record<string, string> | undefined),
        },
        body: JSON.stringify(body),
      },
      timeoutMs
    );
  }

  private async request<T>(
    path: string,
    init: RequestInit,
    timeoutOverrideMs?: number
  ): Promise<T> {
    if (!this.baseUrl && !this.allowRelative) {
      throw new ApiClientError({
        message:
          "API base URL is not configured (NEXT_PUBLIC_CLEARAIR_API_URL). Refusing silent mock fallback.",
        code: "API_NOT_CONFIGURED",
        endpoint: path,
      });
    }

    const externalSignal = init.signal ?? undefined;
    if (externalSignal?.aborted) {
      throw new DOMException("The operation was aborted.", "AbortError");
    }

    const effectiveTimeoutMs =
      timeoutOverrideMs && timeoutOverrideMs > 0
        ? timeoutOverrideMs
        : this.timeoutMs;
    const url = `${this.baseUrl}${path.startsWith("/") ? path : `/${path}`}`;
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, effectiveTimeoutMs);

    const onExternalAbort = () => {
      controller.abort();
    };
    externalSignal?.addEventListener("abort", onExternalAbort, { once: true });

    try {
      const response = await fetch(url, {
        ...init,
        headers: {
          ...this.defaultHeaders,
          ...(init.headers as Record<string, string> | undefined),
        },
        signal: controller.signal,
      });

      if (!response.ok) {
        let parsedBody: unknown;
        try {
          if (typeof response.text === "function") {
            const rawText = await response.text();
            if (rawText) {
              try {
                parsedBody = JSON.parse(rawText);
              } catch {
                parsedBody = rawText;
              }
            }
          } else if (typeof response.json === "function") {
            parsedBody = await response.json();
          }
        } catch {
          // Ignore error body read failures
        }

        const bodyObj =
          parsedBody && typeof parsedBody === "object"
            ? (parsedBody as Record<string, unknown>)
            : null;
        const bodyRetryAfter =
          typeof bodyObj?.retryAfterSeconds === "number" &&
          Number.isFinite(bodyObj.retryAfterSeconds)
            ? bodyObj.retryAfterSeconds
            : undefined;
        const headerRetryAfter = parseRetryAfterHeader(
          response.headers?.get?.("retry-after")
        );
        const retryAfterSeconds = bodyRetryAfter ?? headerRetryAfter;

        const bodyError =
          typeof bodyObj?.error === "string" && bodyObj.error.trim().length > 0
            ? bodyObj.error.trim().slice(0, 300)
            : undefined;
        const bodyCode =
          typeof bodyObj?.code === "string" && bodyObj.code.trim().length > 0
            ? bodyObj.code.trim()
            : undefined;

        const statusFallback = response.statusText
          ? `API request failed with HTTP ${response.status} (${response.statusText})`
          : `API request failed with HTTP ${response.status}`;

        const message =
          response.status === 429
            ? retryAfterSeconds !== undefined
              ? `API request failed with HTTP 429 (Too Many Requests). Please wait ${retryAfterSeconds}s before retrying.`
              : `API request failed with HTTP 429 (Too Many Requests).`
            : bodyError ?? statusFallback;

        const sanitizedDetails =
          bodyObj?.details !== undefined
            ? bodyObj.details
            : bodyObj
              ? Object.fromEntries(
                  Object.entries(bodyObj).filter(
                    ([k]) => k !== "stack" && k !== "trace"
                  )
                )
              : parsedBody;

        throw new ApiClientError({
          message,
          status: response.status,
          code:
            response.status === 429
              ? "RATE_LIMITED"
              : (bodyCode ?? "HTTP_ERROR"),
          endpoint: url,
          retryAfterSeconds,
          details: sanitizedDetails,
        });
      }

      return (await response.json()) as T;
    } catch (err) {
      if (externalSignal?.aborted) {
        throw new DOMException("The operation was aborted.", "AbortError");
      }
      if (err instanceof ApiClientError) {
        throw err;
      }
      if (timedOut) {
        throw new ApiClientError({
          message: `Request timed out after ${effectiveTimeoutMs}ms contacting ${url}`,
          code: "TIMEOUT_ERROR",
          endpoint: url,
          isNetworkError: true,
        });
      }
      throw new ApiClientError({
        message:
          err instanceof Error
            ? `Network error contacting ${url}: ${err.message}`
            : `Unknown network error contacting ${url}`,
        code: "NETWORK_ERROR",
        endpoint: url,
        isNetworkError: true,
      });
    } finally {
      clearTimeout(timer);
      externalSignal?.removeEventListener("abort", onExternalAbort);
    }
  }
}

export function isStationIdCompatibleWithMode(
  stationId: string | null | undefined,
  mode: DataSourceMode
): boolean {
  const trimmed = typeof stationId === "string" ? stationId.trim() : "";
  if (!trimmed) return false;
  const isOpenAqId = /^(?:openaq-)?\d+$/i.test(trimmed);
  return mode === "api" ? isOpenAqId : !isOpenAqId;
}

export function sanitizeStationIdForMode(
  stationId: string | null | undefined,
  mode: DataSourceMode
): string {
  const trimmed = typeof stationId === "string" ? stationId.trim() : "";
  return isStationIdCompatibleWithMode(trimmed, mode) ? trimmed : "";
}

const INITIAL_API_BASE_URL = getDataSourceConfig().apiBaseUrl.replace(
  /\/+$/,
  ""
);

export const apiClient = new ApiClient({
  baseUrl: INITIAL_API_BASE_URL,
});

let cachedAwsClient: { baseUrl: string; client: ApiClient } | null = null;

/**
 * Returns the shared AWS API Gateway ApiClient when NEXT_PUBLIC_CLEARAIR_API_URL
 * is configured, or undefined so callers fall back to Next.js /api/openaq/* routes.
 */
export function getConfiguredAwsApiClient(): ApiClient | undefined {
  const normalized = getDataSourceConfig().apiBaseUrl.replace(/\/+$/, "");
  if (!normalized) {
    return undefined;
  }
  if (INITIAL_API_BASE_URL && normalized === INITIAL_API_BASE_URL) {
    return apiClient;
  }
  if (cachedAwsClient && cachedAwsClient.baseUrl === normalized) {
    return cachedAwsClient.client;
  }
  const client = new ApiClient({ baseUrl: normalized });
  cachedAwsClient = { baseUrl: normalized, client };
  return client;
}
