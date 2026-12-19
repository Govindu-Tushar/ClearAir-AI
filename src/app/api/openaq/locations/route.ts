import type { NextRequest } from "next/server";
import { openaqAdapter } from "@/lib/openaq-adapter";
import { proxyOpenAQRequest } from "@/lib/openaq-server";
import type { OpenAQLocation } from "@/types/openaq";

interface OpenAQLocationsResponse {
  meta?: Record<string, unknown>;
  results?: OpenAQLocation[];
}

export async function GET(request: NextRequest) {
  const shouldNormalize =
    request.nextUrl.searchParams.get("normalize") === "true";

  return proxyOpenAQRequest<OpenAQLocationsResponse>(request, "/locations", {
    transform: shouldNormalize
      ? (payload) => ({
          meta: payload.meta ?? {},
          stations: (payload.results ?? []).map((loc) =>
            openaqAdapter.normalizeLocation(loc)
          ),
        })
      : undefined,
  });
}
