import { NextRequest, NextResponse } from "next/server";

const DEFAULT_OPENAQ_BASE_URL = "https://api.openaq.org/v3";
const UPSTREAM_TIMEOUT_MS = 20_000;
const MAX_CACHE_ENTRIES = 500;

export const OPENAQ_SERVER_TTL_MS = {
  locations: 5 * 60 * 1000,
  latest: 2 * 60 * 1000,
  measurements: 5 * 60 * 1000,
} as const;

interface CachedUpstreamEntry {
  expiresAt: number;
  isJson: boolean;
  body: unknown;
}

interface UpstreamOutcome {
  ok: boolean;
  status: number;
  isJson: boolean;
  body: unknown;
  retryAfterHeader: string | null;
  retryAfterSeconds?: number;
  networkError?: string;
}

const serverResponseCache = new Map<string, CachedUpstreamEntry>();
const serverInFlightRequests = new Map<string, Promise<UpstreamOutcome>>();

export function clearOpenAQServerCache(): void {
  serverResponseCache.clear();
  serverInFlightRequests.clear();
}

export function resolveOpenAQCacheTtlMs(upstreamPath: string): number {
  if (/\/latest(?:\?|$)/.test(upstreamPath)) {
    return OPENAQ_SERVER_TTL_MS.latest;
  }
  if (/\/measurements(?:\?|$)/.test(upstreamPath)) {
    return OPENAQ_SERVER_TTL_MS.measurements;
  }
  return OPENAQ_SERVER_TTL_MS.locations;
}

export function parseRetryAfterSeconds(
  headerValue: string | null,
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

function pruneExpiredServerCache(nowMs: number): void {
  for (const [key, entry] of serverResponseCache.entries()) {
    if (nowMs >= entry.expiresAt) {
      serverResponseCache.delete(key);
    }
  }
  while (serverResponseCache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = serverResponseCache.keys().next().value;
    if (!oldestKey) break;
    serverResponseCache.delete(oldestKey);
  }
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

async function fetchAndCacheUpstream(
  targetUrl: string,
  normalizedPath: string,
  apiKey: string
): Promise<UpstreamOutcome> {
  const timeoutController = new AbortController();
  const timer = setTimeout(() => timeoutController.abort(), UPSTREAM_TIMEOUT_MS);

  try {
    const upstream = await fetch(targetUrl, {
      method: "GET",
      headers: {
        Accept: "application/json",
        "X-API-Key": apiKey,
      },
      signal: timeoutController.signal,
      cache: "no-store",
    });

    const contentType = upstream.headers?.get?.("content-type") ?? "";
    const isJson = contentType.includes("application/json");
    const body = isJson ? await upstream.json() : await upstream.text();
    const retryAfterHeader = upstream.headers?.get?.("retry-after") ?? null;
    const retryAfterSeconds = parseRetryAfterSeconds(retryAfterHeader);

    // Only cache strictly successful 200 responses; never cache 429, 4xx, or 5xx.
    if (upstream.ok && upstream.status === 200) {
      const nowMs = Date.now();
      const ttlMs = resolveOpenAQCacheTtlMs(normalizedPath);
      pruneExpiredServerCache(nowMs);
      serverResponseCache.set(targetUrl, {
        expiresAt: nowMs + ttlMs,
        isJson,
        body,
      });
    }

    return {
      ok: upstream.ok,
      status: upstream.status,
      isJson,
      body,
      retryAfterHeader,
      retryAfterSeconds,
    };
  } catch (err) {
    return {
      ok: false,
      status: 502,
      isJson: false,
      body: null,
      retryAfterHeader: null,
      networkError:
        err instanceof Error
          ? `Failed to reach OpenAQ API: ${err.message}`
          : "Failed to reach OpenAQ API.",
    };
  } finally {
    clearTimeout(timer);
  }
}

export function parsePositiveIntParam(
  raw: string,
  paramName: string
): { ok: true; value: number } | { ok: false; response: NextResponse } {
  if (!/^\d+$/.test(raw) || Number(raw) <= 0) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: `Invalid ${paramName}: "${raw}". Expected a positive numeric OpenAQ ID (for example, 2178).`,
        },
        { status: 400 }
      ),
    };
  }
  return { ok: true, value: Number(raw) };
}

export async function proxyOpenAQRequest<T = unknown>(
  request: NextRequest,
  upstreamPath: string,
  options?: {
    transform?: (payload: T) => unknown;
  }
): Promise<NextResponse> {
  if (request.signal?.aborted) {
    return NextResponse.json({ error: "Request aborted" }, { status: 499 });
  }

  const apiKey = process.env.OPENAQ_API_KEY?.trim();
  if (!apiKey) {
    return NextResponse.json(
      {
        error:
          "OpenAQ API key is not configured on the server. Set OPENAQ_API_KEY in .env.local.",
      },
      { status: 500 }
    );
  }

  const baseUrl = (
    process.env.OPENAQ_BASE_URL?.trim() || DEFAULT_OPENAQ_BASE_URL
  ).replace(/\/+$/, "");

  const forwardParams = new URLSearchParams(request.nextUrl.searchParams);
  forwardParams.delete("normalize");

  const queryString = forwardParams.toString();
  const normalizedPath = upstreamPath.startsWith("/")
    ? upstreamPath
    : `/${upstreamPath}`;
  const targetUrl = `${baseUrl}${normalizedPath}${queryString ? `?${queryString}` : ""}`;

  const nowMs = Date.now();
  const cached = serverResponseCache.get(targetUrl);
  if (cached && nowMs < cached.expiresAt) {
    if (options?.transform && cached.isJson) {
      return NextResponse.json(options.transform(cached.body as T), {
        status: 200,
      });
    }
    return cached.isJson
      ? NextResponse.json(cached.body, { status: 200 })
      : new NextResponse(String(cached.body ?? ""), { status: 200 });
  }
  if (cached) {
    serverResponseCache.delete(targetUrl);
  }

  let inFlight = serverInFlightRequests.get(targetUrl);
  if (!inFlight) {
    inFlight = fetchAndCacheUpstream(targetUrl, normalizedPath, apiKey).finally(
      () => {
        serverInFlightRequests.delete(targetUrl);
      }
    );
    serverInFlightRequests.set(targetUrl, inFlight);
  }

  try {
    const outcome = await awaitWithAbort(inFlight, request.signal);

    if (outcome.networkError) {
      return NextResponse.json({ error: outcome.networkError }, { status: 502 });
    }

    if (!outcome.ok) {
      const errorPayload: Record<string, unknown> = {
        error: `OpenAQ upstream request failed with HTTP ${outcome.status}`,
        status: outcome.status,
        details:
          typeof outcome.body === "string"
            ? outcome.body.slice(0, 300)
            : outcome.body,
      };
      if (outcome.retryAfterSeconds !== undefined) {
        errorPayload.retryAfterSeconds = outcome.retryAfterSeconds;
      }

      const headers: Record<string, string> = {};
      if (outcome.retryAfterHeader) {
        headers["Retry-After"] = outcome.retryAfterHeader;
      }

      return NextResponse.json(errorPayload, {
        status: outcome.status,
        headers,
      });
    }

    if (options?.transform && outcome.isJson) {
      return NextResponse.json(options.transform(outcome.body as T), {
        status: 200,
      });
    }

    return outcome.isJson
      ? NextResponse.json(outcome.body, { status: 200 })
      : new NextResponse(String(outcome.body ?? ""), { status: 200 });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      return NextResponse.json({ error: "Request aborted" }, { status: 499 });
    }

    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? `Failed to reach OpenAQ API: ${err.message}`
            : "Failed to reach OpenAQ API.",
      },
      { status: 502 }
    );
  }
}
