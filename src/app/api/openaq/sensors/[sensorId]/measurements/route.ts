import type { NextRequest } from "next/server";
import {
  parsePositiveIntParam,
  proxyOpenAQRequest,
} from "@/lib/openaq-server";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ sensorId: string }> }
) {
  const { sensorId } = await params;
  const parsed = parsePositiveIntParam(sensorId, "sensorId");
  if (!parsed.ok) {
    return parsed.response;
  }

  return proxyOpenAQRequest(request, `/sensors/${parsed.value}/measurements`);
}
