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

const COUNTRY_OR_GENERIC_TOKENS = new Set([
  "india",
  "republic of india",
  "bharat",
  "in",
  "unknown",
  "na",
  "n/a",
  "none",
  "null",
  "all cities",
]);

const INDIAN_STATES_AND_UTS = new Set([
  "andhra pradesh",
  "arunachal pradesh",
  "assam",
  "bihar",
  "chhattisgarh",
  "goa",
  "gujarat",
  "haryana",
  "himachal pradesh",
  "jharkhand",
  "karnataka",
  "kerala",
  "madhya pradesh",
  "maharashtra",
  "manipur",
  "meghalaya",
  "mizoram",
  "nagaland",
  "odisha",
  "orissa",
  "punjab",
  "rajasthan",
  "sikkim",
  "tamil nadu",
  "telangana",
  "tripura",
  "uttar pradesh",
  "uttarakhand",
  "west bengal",
  "jammu and kashmir",
  "ladakh",
  "andaman and nicobar islands",
  "lakshadweep",
  "dadra and nagar haveli and daman and diu",
  "daman and diu",
]);

const KNOWN_INDIAN_CITIES = new Map<string, string>([
  ["new delhi", "New Delhi"],
  ["delhi", "Delhi"],
  ["mumbai", "Mumbai"],
  ["bengaluru", "Bengaluru"],
  ["bangalore", "Bengaluru"],
  ["hyderabad", "Hyderabad"],
  ["chennai", "Chennai"],
  ["kolkata", "Kolkata"],
  ["pune", "Pune"],
  ["ahmedabad", "Ahmedabad"],
  ["jaipur", "Jaipur"],
  ["lucknow", "Lucknow"],
  ["chandigarh", "Chandigarh"],
  ["patna", "Patna"],
  ["bhopal", "Bhopal"],
  ["surat", "Surat"],
  ["nagpur", "Nagpur"],
  ["kanpur", "Kanpur"],
  ["varanasi", "Varanasi"],
  ["gurugram", "Gurugram"],
  ["gurgaon", "Gurugram"],
  ["noida", "Noida"],
  ["faridabad", "Faridabad"],
  ["ghaziabad", "Ghaziabad"],
  ["thane", "Thane"],
  ["navi mumbai", "Navi Mumbai"],
  ["kochi", "Kochi"],
  ["thiruvananthapuram", "Thiruvananthapuram"],
  ["coimbatore", "Coimbatore"],
  ["visakhapatnam", "Visakhapatnam"],
  ["indore", "Indore"],
  ["bhubaneswar", "Bhubaneswar"],
  ["guwahati", "Guwahati"],
  ["srinagar", "Srinagar"],
  ["amritsar", "Amritsar"],
  ["ranchi", "Ranchi"],
  ["raipur", "Raipur"],
  ["dehradun", "Dehradun"],
  ["agra", "Agra"],
  ["mysuru", "Mysuru"],
  ["mysore", "Mysuru"],
  ["darjeeling", "Darjeeling"],
  ["puducherry", "Puducherry"],
  ["pondicherry", "Puducherry"],
]);

function cleanCityToken(raw: string): string {
  return raw
    .replace(/\s*[-–—]\s*(DPCC|CPCB|HSPCB|MPCB|KSPCB|TNPCB|WBPCB|UPPCB|TSPCB|APPCB|GPCB|RSPCB|PCB)\b.*$/i, "")
    .replace(/^[,\s.-]+|[,\s.-]+$/g, "")
    .trim();
}

/**
 * Resolves a reliable city label for an OpenAQ v3 location.
 * - Prefers reliable `locality` when not a country/placeholder.
 * - Parses comma-separated Indian station names without returning country/state tokens
 *   (e.g. "Dakua, Darjeeling, West Bengal, India" -> "Darjeeling").
 * - Recognizes standalone major Indian city names (e.g. "New Delhi", "Mumbai").
 * - Never returns country names such as "India". Falls back to "Unknown".
 */
export function resolveOpenAQCity(
  location: Pick<OpenAQLocation, "name" | "locality" | "country">
): string {
  const localityRaw =
    typeof location.locality === "string" ? cleanCityToken(location.locality) : "";
  if (localityRaw) {
    const locLower = localityRaw.toLowerCase();
    if (
      !COUNTRY_OR_GENERIC_TOKENS.has(locLower) &&
      !INDIAN_STATES_AND_UTS.has(locLower)
    ) {
      return KNOWN_INDIAN_CITIES.get(locLower) ?? localityRaw;
    }
  }

  const nameRaw = typeof location.name === "string" ? location.name.trim() : "";
  if (!nameRaw) {
    return "Unknown";
  }

  if (nameRaw.includes(",")) {
    const rawParts = nameRaw
      .split(",")
      .map((part) => cleanCityToken(part))
      .filter(Boolean);

    let removedContext = false;
    const remaining: string[] = [];

    for (const part of rawParts) {
      const lower = part.toLowerCase();
      if (
        COUNTRY_OR_GENERIC_TOKENS.has(lower) ||
        INDIAN_STATES_AND_UTS.has(lower) ||
        /^\d{5,6}$/.test(lower)
      ) {
        removedContext = true;
        continue;
      }
      remaining.push(part);
    }

    // Prefer the last matching known Indian city token if present
    for (let i = remaining.length - 1; i >= 0; i--) {
      const known = KNOWN_INDIAN_CITIES.get(remaining[i].toLowerCase());
      if (known) {
        return known;
      }
    }

    // For "<locality>, <city/district>, <state>, India", once state/country are stripped,
    // pick the last remaining segment (e.g. "Darjeeling" from "Dakua, Darjeeling, West Bengal, India").
    if (removedContext && remaining.length >= 2) {
      return remaining[remaining.length - 1];
    }

    return "Unknown";
  }

  const standaloneClean = cleanCityToken(nameRaw);
  const standaloneLower = standaloneClean.toLowerCase();
  if (COUNTRY_OR_GENERIC_TOKENS.has(standaloneLower)) {
    return "Unknown";
  }
  const knownStandalone = KNOWN_INDIAN_CITIES.get(standaloneLower);
  if (knownStandalone) {
    return knownStandalone;
  }

  return "Unknown";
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

    const cityLabel = resolveOpenAQCity(location);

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
