import { parseRetryAfterSeconds } from "../../../src/lib/openaq-server";
import type { OpenAQPaginatedResponse } from "../../../src/services/openaq-client.service";

export const INGEST_MAX_CONCURRENCY = 3;
const UPSTREAM_TIMEOUT_MS = 20_000;
const MAX_INLINE_RATE_LIMIT_WAIT_SEC = 5;

export class OpenAQUpstreamError extends Error {
  readonly status: number;
  readonly retryAfterSeconds?: number;
  readonly isCooldownSkip: boolean;

  constructor(options: {
    message: string;
    status: number;
    retryAfterSeconds?: number;
    isCooldownSkip?: boolean;
  }) {
    super(options.message);
    this.name = "OpenAQUpstreamError";
    this.status = options.status;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.isCooldownSkip = options.isCooldownSkip ?? false;
  }
}

class BoundedLimiter {
  private active = 0;
  private readonly queue: Array<() => void> = [];

  constructor(private readonly maxConcurrent: number) {}

  run<T>(task: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const start = () => {
        this.active += 1;
        task().then(
          (val) => {
            this.active -= 1;
            this.drain();
            resolve(val);
          },
          (err) => {
            this.active -= 1;
            this.drain();
            reject(err);
          }
        );
      };

      if (this.active < this.maxConcurrent) {
        start();
      } else {
        this.queue.push(start);
      }
    });
  }

  private drain(): void {
    while (this.active < this.maxConcurrent && this.queue.length > 0) {
      const next = this.queue.shift();
      next?.();
    }
  }
}

export class OpenAQIngestClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly fetcher: typeof fetch;
  private readonly limiter: BoundedLimiter;
  private readonly inFlight = new Map<string, Promise<unknown>>();
  private cooldownUntilMs = 0;

  constructor(options: {
    baseUrl: string;
    apiKey: string;
    fetcher?: typeof fetch;
    maxConcurrency?: number;
  }) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.apiKey = options.apiKey;
    this.fetcher = options.fetcher ?? globalThis.fetch;
    this.limiter = new BoundedLimiter(
      options.maxConcurrency ?? INGEST_MAX_CONCURRENCY
    );
  }

  get<T>(path: string): Promise<T> {
    const normalizedPath = path.startsWith("/") ? path : `/${path}`;
    const existing = this.inFlight.get(normalizedPath) as Promise<T> | undefined;
    if (existing) {
      return existing;
    }

    const promise = this.limiter
      .run(() => this.fetchWithRateLimitHandling<T>(normalizedPath))
      .finally(() => {
        this.inFlight.delete(normalizedPath);
      });

    this.inFlight.set(normalizedPath, promise);
    return promise;
  }

  private async fetchWithRateLimitHandling<T>(
    normalizedPath: string,
    hasRetriedRateLimit = false
  ): Promise<T> {
    const nowMs = Date.now();
    if (this.cooldownUntilMs > nowMs) {
      const remainingSec = Math.ceil((this.cooldownUntilMs - nowMs) / 1000);
      if (remainingSec > MAX_INLINE_RATE_LIMIT_WAIT_SEC || hasRetriedRateLimit) {
        throw new OpenAQUpstreamError({
          message: `OpenAQ rate limit cooldown active (${remainingSec}s remaining).`,
          status: 429,
          retryAfterSeconds: remainingSec,
          isCooldownSkip: true,
        });
      }
      await new Promise((r) => setTimeout(r, remainingSec * 1000));
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);

    try {
      const response = await this.fetcher(`${this.baseUrl}${normalizedPath}`, {
        method: "GET",
        headers: {
          Accept: "application/json",
          "X-API-Key": this.apiKey,
        },
        signal: controller.signal,
      });

      if (response.status === 429) {
        const retryAfterSeconds =
          parseRetryAfterSeconds(response.headers?.get?.("retry-after") ?? null) ??
          30;
        this.cooldownUntilMs = Math.max(
          this.cooldownUntilMs,
          Date.now() + retryAfterSeconds * 1000
        );

        if (
          !hasRetriedRateLimit &&
          retryAfterSeconds <= MAX_INLINE_RATE_LIMIT_WAIT_SEC
        ) {
          await new Promise((r) => setTimeout(r, retryAfterSeconds * 1000));
          return this.fetchWithRateLimitHandling<T>(normalizedPath, true);
        }

        throw new OpenAQUpstreamError({
          message: `OpenAQ rate limit exceeded (HTTP 429). Retry after ${retryAfterSeconds}s.`,
          status: 429,
          retryAfterSeconds,
        });
      }

      if (!response.ok) {
        throw new OpenAQUpstreamError({
          message: `OpenAQ request failed with HTTP ${response.status}`,
          status: response.status,
        });
      }

      return (await response.json()) as T;
    } finally {
      clearTimeout(timer);
    }
  }
}

export type OpenAQListResponse<T> = OpenAQPaginatedResponse<T>;
