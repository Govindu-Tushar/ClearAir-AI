"use client";

import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import {
  getActiveDataMode,
  sanitizeStationIdForMode,
  setActiveDataMode,
} from "@/lib/api-client";
import { DEFAULT_FRESHNESS_THRESHOLDS } from "@/lib/freshness";
import type { AIMessage } from "@/types/ai";
import type { Alert, AlertPreferences } from "@/types/alert";
import type { DataSourceMode, UserSettings } from "@/types/air-quality";
import type { FreshnessThresholds } from "@/types/measurement";

export interface ExtendedUserSettings extends UserSettings {
  freshnessThresholds: FreshnessThresholds;
}

export const MAX_STORED_ASSISTANT_MESSAGES = 50;

export const DEFAULT_SETTINGS: ExtendedUserSettings = {
  defaultCity: "All Cities",
  defaultStationId: "",
  preferredPollutants: ["pm25", "pm10"],
  timeFormat: "24h",
  theme: "deep-navy",
  showDemoWatermarks: true,
  freshnessThresholds: DEFAULT_FRESHNESS_THRESHOLDS,
  alertPreferences: {
    pm25Threshold: 35,
    pm10Threshold: 80,
    maxDelayMinutes: 240,
    inAppAlerts: true,
    delayWarningsEnabled: true,
    digestSummary: false,
  },
};

interface ClearAirState {
  dataMode: DataSourceMode;
  selectedCity: string;
  selectedStationId: string;
  sidebarCollapsed: boolean;
  mobileNavOpen: boolean;
  acknowledgedAlertIds: string[];
  assistantMessages: AIMessage[];
  settings: ExtendedUserSettings;

  setDataMode: (mode: DataSourceMode) => void;
  setSelectedCity: (city: string) => void;
  setSelectedStationId: (stationId: string) => void;
  toggleSidebar: () => void;
  setSidebarCollapsed: (collapsed: boolean) => void;
  setMobileNavOpen: (open: boolean) => void;
  acknowledgeAlert: (alertId: string) => void;
  acknowledgeAllAlerts: (alertIds: string[]) => void;
  resetAlertAcknowledgements: () => void;
  setAssistantMessages: (messages: AIMessage[]) => void;
  addAssistantMessage: (message: AIMessage) => void;
  clearAssistantHistory: (initialMessages?: AIMessage[]) => void;
  updateSettings: (partial: Partial<ExtendedUserSettings>) => void;
  updateAlertPreferences: (partial: Partial<AlertPreferences>) => void;
  resetSettings: () => void;
}

export function mergeAlertAcknowledgements(
  alerts: Alert[],
  acknowledgedIds: string[]
): Alert[] {
  const ackSet = new Set(acknowledgedIds);
  return alerts.map((alert) => ({
    ...alert,
    acknowledged: alert.acknowledged || ackSet.has(alert.id),
  }));
}

export function reconcileStoreStateForMode<
  T extends Pick<
    ClearAirState,
    | "dataMode"
    | "selectedCity"
    | "selectedStationId"
    | "assistantMessages"
    | "settings"
  >,
>(state: T, activeMode: DataSourceMode): Partial<T> | null {
  const modeChanged = state.dataMode !== activeMode;
  const sanitizedStationId = sanitizeStationIdForMode(
    state.selectedStationId,
    activeMode
  );
  const sanitizedDefaultStationId = sanitizeStationIdForMode(
    state.settings?.defaultStationId,
    activeMode
  );
  const hasMismatchedMessages = (state.assistantMessages ?? []).some(
    (m) =>
      m.role === "assistant" &&
      typeof m.isSimulated === "boolean" &&
      m.isSimulated !== (activeMode === "demo")
  );

  if (
    !modeChanged &&
    sanitizedStationId === state.selectedStationId &&
    sanitizedDefaultStationId === state.settings?.defaultStationId &&
    !hasMismatchedMessages
  ) {
    return null;
  }

  return {
    dataMode: activeMode,
    selectedStationId: sanitizedStationId,
    ...(modeChanged ? { selectedCity: "All Cities" } : {}),
    ...(modeChanged || hasMismatchedMessages
      ? { assistantMessages: [] }
      : {}),
    settings: {
      ...state.settings,
      defaultStationId: sanitizedDefaultStationId,
    },
  } as Partial<T>;
}

export const useClearAirStore = create<ClearAirState>()(
  persist(
    (set) => ({
      dataMode: getActiveDataMode(),
      selectedCity: "All Cities",
      selectedStationId: "",
      sidebarCollapsed: false,
      mobileNavOpen: false,
      acknowledgedAlertIds: [],
      assistantMessages: [],
      settings: DEFAULT_SETTINGS,

      setDataMode: (mode) => {
        setActiveDataMode(mode);
        set((state) => ({
          dataMode: mode,
          selectedCity: "All Cities",
          selectedStationId: "",
          assistantMessages: [],
          settings: {
            ...state.settings,
            defaultStationId: sanitizeStationIdForMode(
              state.settings.defaultStationId,
              mode
            ),
          },
        }));
      },

      setSelectedCity: (city) => set({ selectedCity: city }),
      setSelectedStationId: (stationId) =>
        set((state) => ({
          selectedStationId: sanitizeStationIdForMode(stationId, state.dataMode),
        })),
      toggleSidebar: () =>
        set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed })),
      setSidebarCollapsed: (collapsed) => set({ sidebarCollapsed: collapsed }),
      setMobileNavOpen: (open) => set({ mobileNavOpen: open }),

      acknowledgeAlert: (alertId) =>
        set((state) => ({
          acknowledgedAlertIds: state.acknowledgedAlertIds.includes(alertId)
            ? state.acknowledgedAlertIds
            : [...state.acknowledgedAlertIds, alertId],
        })),

      acknowledgeAllAlerts: (alertIds) =>
        set((state) => ({
          acknowledgedAlertIds: Array.from(
            new Set([...state.acknowledgedAlertIds, ...alertIds])
          ),
        })),

      resetAlertAcknowledgements: () => set({ acknowledgedAlertIds: [] }),

      setAssistantMessages: (messages) => set({ assistantMessages: messages }),

      addAssistantMessage: (message) =>
        set((state) => ({
          assistantMessages: [
            ...state.assistantMessages,
            message,
          ].slice(-MAX_STORED_ASSISTANT_MESSAGES),
        })),

      clearAssistantHistory: (initialMessages = []) =>
        set({ assistantMessages: initialMessages }),

      updateSettings: (partial) =>
        set((state) => ({
          settings: { ...state.settings, ...partial },
        })),

      updateAlertPreferences: (partial) =>
        set((state) => ({
          settings: {
            ...state.settings,
            alertPreferences: {
              ...state.settings.alertPreferences,
              ...partial,
            },
          },
        })),

      resetSettings: () =>
        set({
          settings: DEFAULT_SETTINGS,
          selectedCity: DEFAULT_SETTINGS.defaultCity,
          selectedStationId: DEFAULT_SETTINGS.defaultStationId,
        }),
    }),
    {
      name: "clearair-ai-phase1-store",
      storage: createJSONStorage(() =>
        typeof window !== "undefined"
          ? window.localStorage
          : {
              getItem: () => null,
              setItem: () => {},
              removeItem: () => {},
            }
      ),
      partialize: (state) => ({
        dataMode: state.dataMode,
        selectedCity: state.selectedCity,
        selectedStationId: state.selectedStationId,
        sidebarCollapsed: state.sidebarCollapsed,
        settings: state.settings,
      }),
      onRehydrateStorage: () => (state) => {
        if (!state) return;
        const activeMode = getActiveDataMode();
        const patch = reconcileStoreStateForMode(state, activeMode);
        if (patch) {
          useClearAirStore.setState(patch);
        }
      },
    }
  )
);
