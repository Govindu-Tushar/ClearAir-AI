import type { NextRequest } from "next/server";
import { openaqAdapter } from "@/lib/openaq-adapter";
import {
  parsePositiveIntParam,
  proxyOpenAQRequest,
} from "@/lib/openaq-server";
import type { OpenAQLocation } from "@/types/openaq";

interface OpenAQLocationDetailResponse {
  meta?: Record<string, unknown>;
  results?: OpenAQLocation[];
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ locationId: string }> }
) {
  const { locationId } = await params;
  const parsed = parsePositiveIntParam(locationId, "locationId");
  if (!parsed.ok) {
    return parsed.response;
  }

  const shouldNormalize =
    request.nextUrl.searchParams.get("normalize") === "true";

  return proxyOpenAQRequest<OpenAQLocationDetailResponse>(
    request,
    `/locations/${parsed.value}`,
    {
      transform: shouldNormalize
        ? (payload) => ({
            meta: payload.meta ?? {},
            station: payload.results?.[0]
              ? openaqAdapter.normalizeLocation(payload.results[0])
              : null,
          })
        : undefined,
    }
  );
}
