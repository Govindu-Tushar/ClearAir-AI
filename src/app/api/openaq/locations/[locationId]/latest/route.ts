import type { NextRequest } from "next/server";
import {
  parsePositiveIntParam,
  proxyOpenAQRequest,
} from "@/lib/openaq-server";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ locationId: string }> }
) {
  const { locationId } = await params;
  const parsed = parsePositiveIntParam(locationId, "locationId");
  if (!parsed.ok) {
    return parsed.response;
  }

  return proxyOpenAQRequest(request, `/locations/${parsed.value}/latest`);
}
