import { computeSeriesStats } from "../../../src/lib/air-quality";
import type {
  DailyObservation,
  HourlyObservation,
  StationHistory,
} from "../../../src/types/measurement";
import type { ClearAirMeasurementRecord } from "./dynamo-keys";

function toUtcHourKey(iso: string): string | null {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  const d = new Date(ms);
  d.setUTCMinutes(0, 0, 0);
  return d.toISOString();
}

export function formatIstHourLabel(iso: string): {
  label: string;
  hourOfDay: number;
  dateKey: string;
} {
  const date = new Date(iso);
  const hourOfDay = Number(
    date.toLocaleString("en-US", {
      hour: "2-digit",
      hour12: false,
      timeZone: "Asia/Kolkata",
    })
  );
  const dateKey = date.toLocaleDateString("en-CA", {
    timeZone: "Asia/Kolkata",
  });
  const label = date.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "Asia/Kolkata",
  });
  return { label, hourOfDay: hourOfDay === 24 ? 0 : hourOfDay, dateKey };
}

function aggregateHourlyBucket(
  records: ClearAirMeasurementRecord[]
): Map<string, number | null> {
  const buckets = new Map<string, number[]>();

  for (const rec of records) {
    if (
      rec.isMissing ||
      rec.value === null ||
      Number.isNaN(rec.value) ||
      rec.isUnitCompatible === false
    ) {
      continue;
    }
    const hourKey = toUtcHourKey(rec.observedAt);
    if (!hourKey) continue;
    const list = buckets.get(hourKey) ?? [];
    list.push(rec.value);
    buckets.set(hourKey, list);
  }

  const resolved = new Map<string, number | null>();
  for (const [hourKey, vals] of buckets.entries()) {
    const avg = vals.reduce((acc, v) => acc + v, 0) / vals.length;
    resolved.set(hourKey, Number(avg.toFixed(1)));
  }
  return resolved;
}

export function buildStationHistoryFromRecords(params: {
  stationId: string;
  pm25Records: ClearAirMeasurementRecord[];
  pm10Records: ClearAirMeasurementRecord[];
  endIso: string;
  hoursCount?: number;
}): StationHistory {
  const hoursCount = Math.max(1, Math.min(params.hoursCount ?? 168, 720));
  const parsedEndMs = Date.parse(params.endIso);
  const endHourDate = new Date(
    Number.isNaN(parsedEndMs) ? Date.now() : parsedEndMs
  );
  endHourDate.setUTCMinutes(0, 0, 0);
  const endHourMs = endHourDate.getTime();

  const pm25ByHour = aggregateHourlyBucket(params.pm25Records);
  const pm10ByHour = aggregateHourlyBucket(params.pm10Records);

  const hourly: HourlyObservation[] = [];
  for (let i = hoursCount - 1; i >= 0; i--) {
    const slotIso = new Date(endHourMs - i * 3600 * 1000).toISOString();
    const { label, hourOfDay, dateKey } = formatIstHourLabel(slotIso);
    const pm25 = pm25ByHour.has(slotIso)
      ? (pm25ByHour.get(slotIso) ?? null)
      : null;
    const pm10 = pm10ByHour.has(slotIso)
      ? (pm10ByHour.get(slotIso) ?? null)
      : null;

    hourly.push({
      timestamp: slotIso,
      label,
      hourOfDay,
      dateKey,
      pm25,
      pm10,
      isMissingPm25: pm25 === null,
      isMissingPm10: pm10 === null,
    });
  }

  const byDay = new Map<string, HourlyObservation[]>();
  for (const obs of hourly) {
    const list = byDay.get(obs.dateKey) ?? [];
    list.push(obs);
    byDay.set(obs.dateKey, list);
  }

  const daily: DailyObservation[] = [];
  for (const [dateKey, records] of byDay.entries()) {
    const pm25Stats = computeSeriesStats(records.map((r) => r.pm25));
    const pm10Stats = computeSeriesStats(records.map((r) => r.pm10));
    const anyMissing = records.filter(
      (r) => r.isMissingPm25 || r.isMissingPm10
    ).length;
    const displayDate = new Date(
      `${dateKey}T12:00:00+05:30`
    ).toLocaleDateString("en-US", { month: "short", day: "numeric" });

    daily.push({
      dateKey,
      label: displayDate,
      pm25Avg: pm25Stats.avg,
      pm25Min: pm25Stats.min,
      pm25Max: pm25Stats.max,
      pm10Avg: pm10Stats.avg,
      pm10Min: pm10Stats.min,
      pm10Max: pm10Stats.max,
      completenessPercent: Math.round(
        ((records.length - anyMissing) / records.length) * 100
      ),
      missingHoursCount: anyMissing,
    });
  }

  return {
    stationId: params.stationId,
    hourly,
    daily,
  };
}
