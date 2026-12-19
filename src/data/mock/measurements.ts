import { computeSeriesStats } from "@/lib/air-quality";
import { MOCK_STATIONS } from "@/data/mock/stations";
import type {
  DailyObservation,
  HourlyObservation,
  Measurement,
  StationHistory,
} from "@/types/measurement";
import type { Station } from "@/types/station";

interface StationProfile {
  basePm25: number;
  basePm10: number;
  amplitude: number;
  phaseShift: number;
  missingSlots: Set<number>;
  missingChannel: "none" | "pm10_recent" | "pm25_recent" | "all_recent";
}

const STATION_PROFILES: Record<string, StationProfile> = {
  "blr-cubbon": {
    basePm25: 19,
    basePm10: 40,
    amplitude: 6,
    phaseShift: 0.3,
    missingSlots: new Set([42, 43]),
    missingChannel: "none",
  },
  "blr-whitefield": {
    basePm25: 31,
    basePm10: 66,
    amplitude: 11,
    phaseShift: 0.8,
    missingSlots: new Set([77, 78, 121]),
    missingChannel: "none",
  },
  "blr-peenya": {
    basePm25: 51,
    basePm10: 96,
    amplitude: 14,
    phaseShift: 1.2,
    missingSlots: new Set([18, 19, 95, 165, 166, 167]),
    missingChannel: "pm10_recent",
  },
  "hyd-gachibowli": {
    basePm25: 23,
    basePm10: 48,
    amplitude: 7,
    phaseShift: 0.5,
    missingSlots: new Set([55]),
    missingChannel: "none",
  },
  "hyd-jubilee": {
    basePm25: 28,
    basePm10: 59,
    amplitude: 8,
    phaseShift: 1.0,
    missingSlots: new Set([33, 34, 164, 165, 166, 167]),
    missingChannel: "none",
  },
  "pun-shivajinagar": {
    basePm25: 38,
    basePm10: 81,
    amplitude: 12,
    phaseShift: 1.5,
    missingSlots: new Set([88, 89]),
    missingChannel: "none",
  },
  "pun-hinjewadi": {
    basePm25: 27,
    basePm10: 56,
    amplitude: 9,
    phaseShift: 0.7,
    missingSlots: new Set([61, 62, 63, 163, 164, 165, 166, 167]),
    missingChannel: "pm25_recent",
  },
  "chn-adyar": {
    basePm25: 16,
    basePm10: 36,
    amplitude: 5,
    phaseShift: 0.2,
    missingSlots: new Set([159, 160, 161, 162, 163, 164, 165, 166, 167]),
    missingChannel: "all_recent",
  },
};

function buildStationHistory(station: Station): StationHistory {
  const profile = STATION_PROFILES[station.id];
  const endRef = new Date("2026-12-18T16:00:00+05:30").getTime();
  const totalHours = 7 * 24;
  const hourly: HourlyObservation[] = [];

  for (let i = 0; i < totalHours; i++) {
    const offsetHours = totalHours - 1 - i;
    const slotDate = new Date(endRef - offsetHours * 3600 * 1000);
    const iso = slotDate.toISOString();
    const hourOfDay = Number(
      slotDate.toLocaleString("en-US", {
        hour: "2-digit",
        hour12: false,
        timeZone: "Asia/Kolkata",
      })
    );
    const dateKey = slotDate.toLocaleDateString("en-CA", {
      timeZone: "Asia/Kolkata",
    });
    const label = slotDate.toLocaleString("en-US", {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      timeZone: "Asia/Kolkata",
    });

    const morningPeak = Math.exp(-Math.pow((hourOfDay - 9) / 2.6, 2));
    const eveningPeak = Math.exp(-Math.pow((hourOfDay - 20) / 3.0, 2));
    const multiDayWave = Math.sin((i / 24) * 1.1 + profile.phaseShift) * 0.25;
    const microRipple = Math.cos(i * 0.65 + profile.phaseShift) * 1.6;
    const factor = 0.78 + morningPeak * 0.35 + eveningPeak * 0.42 + multiDayWave;

    let pm25: number | null = Number(
      Math.max(6, profile.basePm25 * factor + microRipple).toFixed(1)
    );
    let pm10: number | null = Number(
      Math.max(14, profile.basePm10 * factor + microRipple * 2.1).toFixed(1)
    );

    if (profile.missingSlots.has(i)) {
      if (profile.missingChannel === "pm10_recent" && i >= 164) {
        pm10 = null;
      } else if (profile.missingChannel === "pm25_recent" && i >= 162) {
        pm25 = null;
      } else {
        pm25 = null;
        pm10 = null;
      }
    }

    if (i === totalHours - 1) {
      if (station.latestPm25 !== null && station.id !== "hyd-jubilee" && station.id !== "pun-hinjewadi" && station.id !== "chn-adyar") {
        pm25 = station.latestPm25;
      }
      if (station.latestPm10 !== null && station.id !== "hyd-jubilee" && station.id !== "pun-hinjewadi" && station.id !== "chn-adyar") {
        pm10 = station.latestPm10;
      }
    }

    hourly.push({
      timestamp: iso,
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
    const bucket = byDay.get(obs.dateKey) ?? [];
    bucket.push(obs);
    byDay.set(obs.dateKey, bucket);
  }

  const daily: DailyObservation[] = [];
  for (const [dateKey, records] of byDay.entries()) {
    const pm25Stats = computeSeriesStats(records.map((r) => r.pm25));
    const pm10Stats = computeSeriesStats(records.map((r) => r.pm10));
    const anyMissing = records.filter(
      (r) => r.isMissingPm25 || r.isMissingPm10
    ).length;
    const displayDate = new Date(`${dateKey}T12:00:00+05:30`).toLocaleDateString(
      "en-US",
      { month: "short", day: "numeric" }
    );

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
    stationId: station.id,
    hourly,
    daily,
  };
}

export const MOCK_STATION_HISTORIES: Record<string, StationHistory> =
  Object.fromEntries(
    MOCK_STATIONS.map((station) => [station.id, buildStationHistory(station)])
  );

export const MOCK_LATEST_MEASUREMENTS: Measurement[] = MOCK_STATIONS.flatMap(
  (station) => [
    {
      id: `${station.id}-pm25-latest`,
      stationId: station.id,
      pollutant: "pm25",
      value: station.latestPm25,
      unit: station.unit,
      observedAt: station.lastObservedAt,
      ingestedAt: station.lastIngestedAt,
      isMissing: station.latestPm25 === null,
      isSimulated: true,
    },
    {
      id: `${station.id}-pm10-latest`,
      stationId: station.id,
      pollutant: "pm10",
      value: station.latestPm10,
      unit: station.unit,
      observedAt: station.lastObservedAt,
      ingestedAt: station.lastIngestedAt,
      isMissing: station.latestPm10 === null,
      isSimulated: true,
    },
  ]
);
