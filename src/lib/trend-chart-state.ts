import type { AggregateSeriesPoint } from "@/types/measurement";

export interface TrendChartAnalysis {
  hasAnySlots: boolean;
  hasPm25Data: boolean;
  hasPm10Data: boolean;
  hasValidVisibleData: boolean;
  windowStartIso: string | null;
  windowEndIso: string | null;
  isHistoricalAnchor: boolean;
}

export function analyzeTrendChartState(params: {
  series: AggregateSeriesPoint[];
  showPm25: boolean;
  showPm10: boolean;
  referenceNowMs: number;
}): TrendChartAnalysis {
  const { series, showPm25, showPm10, referenceNowMs } = params;
  const hasAnySlots = series.length > 0;
  const hasPm25Data = series.some(
    (p) => typeof p.pm25 === "number" && Number.isFinite(p.pm25)
  );
  const hasPm10Data = series.some(
    (p) => typeof p.pm10 === "number" && Number.isFinite(p.pm10)
  );
  const hasValidVisibleData =
    (showPm25 && hasPm25Data) || (showPm10 && hasPm10Data);

  const windowStartIso = series[0]?.timestamp ?? null;
  const windowEndIso = series[series.length - 1]?.timestamp ?? null;
  const endMs = windowEndIso ? Date.parse(windowEndIso) : Number.NaN;
  const isHistoricalAnchor =
    Number.isFinite(endMs) && referenceNowMs - endMs > 2 * 3600_000;

  return {
    hasAnySlots,
    hasPm25Data,
    hasPm10Data,
    hasValidVisibleData,
    windowStartIso,
    windowEndIso,
    isHistoricalAnchor,
  };
}
