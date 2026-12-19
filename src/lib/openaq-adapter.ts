import type {
  Measurement,
  PollutantCode,
  SensorMetadata,
  SourceAttribution,
} from "@/types/measurement";
import type {
  OpenAQAdapter,
  OpenAQLatestItem,
  OpenAQLocation,
  OpenAQMeasurement,
  OpenAQSensor,
} from "@/types/openaq";
import type { Station } from "@/types/station";

export function mapParameterToPollutant(name: string): PollutantCode | "other" {
  const normalized = name.trim().toLowerCase();
  if (normalized === "pm25" || normalized === "pm2.5") return "pm25";
  if (normalized === "pm10") return "pm10";
  return "other";
}

export function isMicrogramsPerCubicMeter(unit: string): boolean {
  const normalized = unit.trim().toLowerCase();
  return (
    normalized === "µg/m³" ||
    normalized === "μg/m³" ||
    normalized === "ug/m3" ||
    normalized === "µg/m3"
  );
}

export function hasValidCoordinates(
  coords: { lat: number; lng: number } | null | undefined
): boolean {
  if (!coords) return false;
  const { lat, lng } = coords;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return false;
  if (lat === 0 && lng === 0) return false;
  return true;
}

function extractAttribution(
  location: Pick<OpenAQLocation, "provider" | "owner" | "licenses">
): SourceAttribution {
  const firstLicense = location.licenses?.[0];
  return {
    providerName: location.provider?.name ?? "OpenAQ",
    ownerName: location.owner?.name,
    license: firstLicense?.name,
    attributionUrl: firstLicense?.attribution?.url,
  };
}

function findLatestSensorReading(
  sensors: OpenAQSensor[],
  target: PollutantCode
): { value: number | null; observedAt: string | null } {
  const matching = sensors.find(
    (sensor) =>
      mapParameterToPollutant(sensor.parameter.name) === target &&
      isMicrogramsPerCubicMeter(sensor.parameter.units)
  );
  if (!matching || !matching.latest) {
    return { value: null, observedAt: null };
  }
  const val = matching.latest.value;
  return {
    value: typeof val === "number" && !Number.isNaN(val) ? val : null,
    observedAt: matching.latest.datetime?.utc ?? null,
  };
}

function resolveLocationLastObservedAt(location: OpenAQLocation): string {
  if (location.datetimeLast?.utc) {
    return location.datetimeLast.utc;
  }
  const sensorTimes = location.sensors
    .map((s) => s.latest?.datetime?.utc ?? s.datetimeLast?.utc ?? null)
    .filter((ts): ts is string => Boolean(ts))
    .sort((a, b) => Date.parse(b) - Date.parse(a));

  return sensorTimes[0] ?? "";
}

export class OpenAQv3Adapter implements OpenAQAdapter {
  normalizeSensor(
    sensor: OpenAQSensor,
    location: Pick<OpenAQLocation, "id" | "provider" | "owner" | "licenses">
  ): SensorMetadata {
    return {
      id: `openaq-sensor-${sensor.id}`,
      openaqSensorId: sensor.id,
      openaqLocationId: location.id,
      parameterName: sensor.parameter.name,
      mappedPollutant: mapParameterToPollutant(sensor.parameter.name),
      unit: sensor.parameter.units,
      lastObservedAt:
        sensor.latest?.datetime?.utc ?? sensor.datetimeLast?.utc ?? null,
      attribution: extractAttribution(location),
    };
  }

  normalizeLocation(location: OpenAQLocation): Station {
    const attribution = extractAttribution(location);
    const sensors = (location.sensors ?? []).map((sensor) =>
      this.normalizeSensor(sensor, location)
    );
    const pm25Reading = findLatestSensorReading(location.sensors ?? [], "pm25");
    const pm10Reading = findLatestSensorReading(location.sensors ?? [], "pm10");

    const cityLabel =
      location.locality?.trim() ||
      (location.name.includes(",")
        ? location.name.split(",").slice(-1)[0]?.trim()
        : undefined) ||
      location.country?.name ||
      "India";

    return {
      id: `openaq-${location.id}`,
      code: `OAQ-${location.id}`,
      name: location.name,
      city: cityLabel,
      region: location.country?.name ?? "OpenAQ Network",
      environmentType: location.isMonitor ? "Urban Core" : "Campus",
      coordinates: {
        lat: location.coordinates?.latitude ?? Number.NaN,
        lng: location.coordinates?.longitude ?? Number.NaN,
      },
      latestPm25: pm25Reading.value,
      latestPm10: pm10Reading.value,
      pm25ObservedAt: pm25Reading.observedAt,
      pm10ObservedAt: pm10Reading.observedAt,
      unit: "µg/m³",
      lastObservedAt: resolveLocationLastObservedAt(location),
      pm25DeltaPercent: null,
      pm10DeltaPercent: null,
      telemetryNote: `Source: ${attribution.providerName}${
        attribution.ownerName ? ` · Owner: ${attribution.ownerName}` : ""
      }`,
      isSimulated: false,
      openaqLocationId: location.id,
      sensors,
      attribution,
    };
  }

  normalizeLatestItem(
    item: OpenAQLatestItem,
    location: Pick<
      OpenAQLocation,
      "id" | "provider" | "owner" | "licenses" | "sensors"
    >
  ): Measurement | null {
    const sensorMeta = location.sensors.find((s) => s.id === item.sensorsId);
    if (!sensorMeta) return null;

    const mapped = mapParameterToPollutant(sensorMeta.parameter.name);
    const numericVal =
      typeof item.value === "number" && !Number.isNaN(item.value)
        ? item.value
        : null;
    const isUnitCompatible = isMicrogramsPerCubicMeter(
      sensorMeta.parameter.units
    );
    const observedAt = item.datetime?.utc ?? "";

    return {
      id: `openaq-latest-${location.id}-${item.sensorsId}-${observedAt}`,
      stationId: `openaq-${location.id}`,
      pollutant: mapped === "other" ? sensorMeta.parameter.name : mapped,
      originalParameter: sensorMeta.parameter.name,
      value: numericVal,
      unit: isUnitCompatible ? "µg/m³" : sensorMeta.parameter.units,
      originalUnit: sensorMeta.parameter.units,
      isUnitCompatible,
      observedAt,
      isMissing: numericVal === null,
      isSimulated: false,
      openaqLocationId: item.locationsId ?? location.id,
      openaqSensorId: item.sensorsId,
      attribution: extractAttribution(location),
    };
  }

  normalizeMeasurement(
    measurement: OpenAQMeasurement,
    context: {
      stationId: string;
      location: Pick<OpenAQLocation, "id" | "provider" | "owner" | "licenses">;
      sensorId?: number;
    }
  ): Measurement {
    const mapped = mapParameterToPollutant(measurement.parameter.name);
    const numericVal =
      typeof measurement.value === "number" && !Number.isNaN(measurement.value)
        ? measurement.value
        : null;
    const isUnitCompatible = isMicrogramsPerCubicMeter(
      measurement.parameter.units
    );
    const observedAt = measurement.period.datetimeTo.utc;
    const sensorId = measurement.sensorId ?? context.sensorId;
    const locationId = measurement.locationId ?? context.location.id;

    return {
      id: `openaq-meas-${locationId}-${sensorId ?? "unknown"}-${observedAt}`,
      stationId: context.stationId,
      pollutant: mapped === "other" ? measurement.parameter.name : mapped,
      originalParameter: measurement.parameter.name,
      value: numericVal,
      unit: isUnitCompatible ? "µg/m³" : measurement.parameter.units,
      originalUnit: measurement.parameter.units,
      isUnitCompatible,
      observedAt,
      isMissing: numericVal === null,
      isSimulated: false,
      openaqLocationId: locationId,
      openaqSensorId: sensorId,
      attribution: extractAttribution(context.location),
    };
  }
}

export const openaqAdapter: OpenAQAdapter = new OpenAQv3Adapter();
