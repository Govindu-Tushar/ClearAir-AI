import type { APIGatewayProxyEvent, APIGatewayProxyResult } from "aws-lambda";
import type { PollutantCode } from "../../../src/types/measurement";

export function getAllowedOrigins(): string[] {
  const raw = process.env.ALLOWED_ORIGINS?.trim() || "http://localhost:3000";
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function buildCorsHeaders(
  requestOrigin?: string
): Record<string, string> {
  const allowed = getAllowedOrigins();
  const baseHeaders: Record<string, string> = {
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type,Authorization,X-ClearAir-Passcode",
    "Access-Control-Expose-Headers": "X-Next-Cursor,X-Total-Returned,X-Sampled-Stations,X-Pm25-Stations,X-Pm10-Stations,Retry-After",
    "Content-Type": "application/json",
    Vary: "Origin",
  };

  if (allowed.includes("*")) {
    return {
      ...baseHeaders,
      "Access-Control-Allow-Origin": "*",
    };
  }

  if (requestOrigin) {
    if (allowed.includes(requestOrigin)) {
      return {
        ...baseHeaders,
        "Access-Control-Allow-Origin": requestOrigin,
      };
    }
    return baseHeaders;
  }

  if (allowed[0]) {
    return {
      ...baseHeaders,
      "Access-Control-Allow-Origin": allowed[0],
    };
  }

  return baseHeaders;
}

export function getRequestOrigin(
  event: Pick<APIGatewayProxyEvent, "headers">
): string | undefined {
  if (!event.headers) return undefined;
  return event.headers.origin ?? event.headers.Origin;
}

export function jsonResponse(
  statusCode: number,
  body: unknown,
  requestOrigin?: string,
  extraHeaders?: Record<string, string>
): APIGatewayProxyResult {
  return {
    statusCode,
    headers: {
      ...buildCorsHeaders(requestOrigin),
      ...(extraHeaders ?? {}),
    },
    body: JSON.stringify(body),
  };
}

export function errorResponse(
  statusCode: number,
  code: string,
  message: string,
  requestOrigin?: string,
  extra?: { retryAfterSeconds?: number }
): APIGatewayProxyResult {
  const payload: Record<string, unknown> = {
    error: message,
    status: statusCode,
    code,
  };
  const extraHeaders: Record<string, string> = {};
  if (extra?.retryAfterSeconds !== undefined) {
    payload.retryAfterSeconds = extra.retryAfterSeconds;
    extraHeaders["Retry-After"] = String(extra.retryAfterSeconds);
  }
  return jsonResponse(statusCode, payload, requestOrigin, extraHeaders);
}

export function normalizeStationIdParam(raw?: string): string | null {
  if (!raw) return null;
  const trimmed = decodeURIComponent(raw).trim();
  if (!trimmed || trimmed.length > 64) return null;
  if (/^\d+$/.test(trimmed)) {
    return Number(trimmed) > 0 ? `openaq-${Number(trimmed)}` : null;
  }
  if (/^[a-zA-Z0-9_-]+$/.test(trimmed)) {
    return trimmed;
  }
  return null;
}

export function parsePollutantsParam(
  raw?: string
): { ok: true; pollutants: PollutantCode[] } | { ok: false; error: string } {
  if (!raw || !raw.trim()) {
    return { ok: true, pollutants: ["pm25", "pm10"] };
  }
  const parts = raw
    .split(",")
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);

  const unique = new Set<PollutantCode>();
  for (const part of parts) {
    if (part === "pm25" || part === "pm10") {
      unique.add(part);
    } else {
      return {
        ok: false,
        error: `Unsupported pollutant "${part}". Expected pm25 or pm10.`,
      };
    }
  }
  return {
    ok: true,
    pollutants: unique.size > 0 ? Array.from(unique) : ["pm25", "pm10"],
  };
}

export function parsePositiveIntQuery(
  raw: string | undefined,
  paramName: string,
  bounds: { min: number; max: number }
): { ok: true; value?: number } | { ok: false; error: string } {
  if (raw === undefined || raw.trim() === "") {
    return { ok: true, value: undefined };
  }
  if (!/^\d+$/.test(raw.trim())) {
    return {
      ok: false,
      error: `Invalid ${paramName}: "${raw}". Expected an integer between ${bounds.min} and ${bounds.max}.`,
    };
  }
  const parsed = Number(raw.trim());
  if (parsed < bounds.min || parsed > bounds.max) {
    return {
      ok: false,
      error: `Invalid ${paramName}: ${parsed}. Must be between ${bounds.min} and ${bounds.max}.`,
    };
  }
  return { ok: true, value: parsed };
}

export function parseIsoDateQuery(
  raw: string | undefined,
  paramName: string
): { ok: true; iso?: string } | { ok: false; error: string } {
  if (!raw || raw.trim() === "") {
    return { ok: true, iso: undefined };
  }
  const parsedMs = Date.parse(raw.trim());
  if (Number.isNaN(parsedMs)) {
    return {
      ok: false,
      error: `Invalid ${paramName}: "${raw}". Expected an ISO-8601 date/time string.`,
    };
  }
  return { ok: true, iso: new Date(parsedMs).toISOString() };
}

export function encodeCursor(
  lastEvaluatedKey?: Record<string, unknown>
): string | null {
  if (!lastEvaluatedKey) return null;
  return Buffer.from(JSON.stringify(lastEvaluatedKey), "utf8").toString(
    "base64url"
  );
}

export function decodeCursor(
  raw?: string
):
  | { ok: true; key?: Record<string, unknown> }
  | { ok: false; error: string } {
  if (!raw || !raw.trim()) return { ok: true, key: undefined };
  try {
    const json = Buffer.from(raw.trim(), "base64url").toString("utf8");
    const parsed = JSON.parse(json) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, error: "Malformed pagination cursor." };
    }
    return { ok: true, key: parsed as Record<string, unknown> };
  } catch {
    return { ok: false, error: "Invalid pagination cursor." };
  }
}
