import { MOCK_ALERTS } from "@/data/mock/alerts";
import {
  ApiClient,
  getActiveDataMode,
  getConfiguredAwsApiClient,
} from "@/lib/api-client";
import { resolveDemoAsync } from "@/lib/async-utils";
import { formatRelativeMinutes } from "@/lib/date-utils";
import { stationService } from "@/services/station.service";
import type { Alert, AlertCategory, AlertSeverity } from "@/types/alert";
import type { DataSourceMode } from "@/types/air-quality";

export interface AlertService {
  readonly mode: DataSourceMode;
  getAlerts(options?: { signal?: AbortSignal }): Promise<Alert[]>;
  acknowledgeAlert(
    alertId: string,
    options?: { signal?: AbortSignal }
  ): Promise<{ id: string; acknowledged: boolean }>;
  filterAlerts(
    alerts: Alert[],
    category: "all" | AlertCategory,
    severity: "all" | AlertSeverity
  ): Alert[];
}

export class DemoAlertService implements AlertService {
  readonly mode = "demo" as const;

  async getAlerts(options?: { signal?: AbortSignal }): Promise<Alert[]> {
    return resolveDemoAsync(
      () => MOCK_ALERTS.map((alert) => ({ ...alert })),
      options?.signal,
      80
    );
  }

  async acknowledgeAlert(
    alertId: string,
    options?: { signal?: AbortSignal }
  ): Promise<{ id: string; acknowledged: boolean }> {
    return resolveDemoAsync(
      () => ({ id: alertId, acknowledged: true }),
      options?.signal,
      40
    );
  }

  filterAlerts(
    alerts: Alert[],
    category: "all" | AlertCategory,
    severity: "all" | AlertSeverity
  ): Alert[] {
    return alerts.filter((a) => {
      const catOk = category === "all" ? true : a.category === category;
      const sevOk = severity === "all" ? true : a.severity === severity;
      return catOk && sevOk;
    });
  }
}

/**
 * Generates alerts strictly from retrieved OpenAQ measurements against
 * explicit thresholds — never inventing pollution events.
 */
export class ApiAlertService implements AlertService {
  readonly mode = "api" as const;
  private readonly customClient?: ApiClient;

  constructor(client?: ApiClient) {
    this.customClient = client;
  }

  private get backendClient(): ApiClient | undefined {
    return this.customClient ?? getConfiguredAwsApiClient();
  }

  async getAlerts(options?: { signal?: AbortSignal }): Promise<Alert[]> {
    const client = this.backendClient;
    if (client) {
      return client.get<Alert[]>("/alerts", {
        signal: options?.signal,
      });
    }

    const stations = await stationService.getStations({
      signal: options?.signal,
    });

    const alerts: Alert[] = [];
    const sampledWithReadings = stations.filter(
      (s) =>
        s.latestPm25 !== null ||
        s.latestPm10 !== null ||
        (s.latestMeasurements && s.latestMeasurements.length > 0)
    );

    for (const st of sampledWithReadings) {
      if (
        st.latestPm25 !== null &&
        st.latestPm25 > 35 &&
        (st.pm25Freshness.status === "fresh" ||
          st.pm25Freshness.status === "delayed")
      ) {
        alerts.push({
          id: `openaq-pm25-${st.id}`,
          stationId: st.id,
          stationName: st.name,
          city: st.city,
          category: "pollution_threshold",
          severity: st.latestPm25 > 90 ? "critical" : "warning",
          title: "Elevated PM2.5 Reading Observed",
          description: `Observed OpenAQ PM2.5 reading of ${st.latestPm25} µg/m³ exceeds the 35 µg/m³ threshold (${st.pm25Freshness.label}).`,
          pollutant: "pm25",
          measuredValue: st.latestPm25,
          thresholdValue: 35,
          triggeredAt: st.pm25ObservedAt ?? st.lastObservedAt,
          acknowledged: false,
          isSimulated: false,
        });
      }

      if (
        st.latestPm10 !== null &&
        st.latestPm10 > 80 &&
        (st.pm10Freshness.status === "fresh" ||
          st.pm10Freshness.status === "delayed")
      ) {
        alerts.push({
          id: `openaq-pm10-${st.id}`,
          stationId: st.id,
          stationName: st.name,
          city: st.city,
          category: "pollution_threshold",
          severity: st.latestPm10 > 150 ? "critical" : "warning",
          title: "Elevated PM10 Reading Observed",
          description: `Observed OpenAQ PM10 reading of ${st.latestPm10} µg/m³ exceeds the 80 µg/m³ threshold (${st.pm10Freshness.label}).`,
          pollutant: "pm10",
          measuredValue: st.latestPm10,
          thresholdValue: 80,
          triggeredAt: st.pm10ObservedAt ?? st.lastObservedAt,
          acknowledged: false,
          isSimulated: false,
        });
      }

      if (st.pm10Freshness.status === "stale" && st.latestPm10 !== null) {
        alerts.push({
          id: `openaq-stale-pm10-${st.id}`,
          stationId: st.id,
          stationName: st.name,
          city: st.city,
          category: "data_delay",
          severity: "advisory",
          title: "Stale PM10 Channel Excluded From Live Thresholds",
          description: `PM10 channel at ${st.name} was last observed ${formatRelativeMinutes(
            st.pm10Freshness.ageMinutes
          )}. Not treated as live conditions.`,
          delayMinutes: st.pm10Freshness.ageMinutes ?? undefined,
          triggeredAt: st.pm10ObservedAt ?? st.lastObservedAt,
          acknowledged: false,
          isSimulated: false,
        });
      }
    }

    return alerts;
  }

  async acknowledgeAlert(
    alertId: string,
    options?: { signal?: AbortSignal }
  ): Promise<{ id: string; acknowledged: boolean }> {
    return resolveDemoAsync(
      () => ({ id: alertId, acknowledged: true }),
      options?.signal,
      10
    );
  }

  filterAlerts(
    alerts: Alert[],
    category: "all" | AlertCategory,
    severity: "all" | AlertSeverity
  ): Alert[] {
    return alerts.filter((a) => {
      const catOk = category === "all" ? true : a.category === category;
      const sevOk = severity === "all" ? true : a.severity === severity;
      return catOk && sevOk;
    });
  }
}

export function createAlertService(
  mode: DataSourceMode = getActiveDataMode(),
  client?: ApiClient
): AlertService {
  return mode === "api"
    ? new ApiAlertService(client)
    : new DemoAlertService();
}

const demoAlertService = new DemoAlertService();
const apiAlertService = new ApiAlertService();

export const alertService: AlertService = {
  get mode() {
    return getActiveDataMode();
  },
  getAlerts(options) {
    return (getActiveDataMode() === "api"
      ? apiAlertService
      : demoAlertService
    ).getAlerts(options);
  },
  acknowledgeAlert(alertId, options) {
    return (getActiveDataMode() === "api"
      ? apiAlertService
      : demoAlertService
    ).acknowledgeAlert(alertId, options);
  },
  filterAlerts(alerts, category, severity) {
    return (getActiveDataMode() === "api"
      ? apiAlertService
      : demoAlertService
    ).filterAlerts(alerts, category, severity);
  },
};
