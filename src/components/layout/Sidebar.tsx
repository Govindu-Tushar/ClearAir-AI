"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  ChevronLeft,
  ChevronRight,
  Wind,
  X,
  FlaskConical,
  Globe2,
} from "lucide-react";
import { NAV_ITEMS } from "@/components/layout/nav-items";
import { useAlertsQuery } from "@/hooks/use-clearair-queries";
import {
  mergeAlertAcknowledgements,
  useClearAirStore,
} from "@/store/use-clearair-store";
import { cn } from "@/lib/utils";

function SidebarContent({
  collapsed,
  onNavigate,
}: {
  collapsed: boolean;
  onNavigate?: () => void;
}) {
  const pathname = usePathname();
  const dataMode = useClearAirStore((s) => s.dataMode);
  const acknowledgedAlertIds = useClearAirStore((s) => s.acknowledgedAlertIds);
  const alertsQuery = useAlertsQuery();
  const unreadAlerts = mergeAlertAcknowledgements(
    alertsQuery.data ?? [],
    acknowledgedAlertIds
  ).filter((a) => !a.acknowledged).length;

  return (
    <div className="flex h-full flex-col">
      {/* Brand header */}
      <div className="flex h-16 items-center gap-3 border-b border-[var(--ca-border)] px-4">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-cyan-400 to-teal-500 text-slate-950 shadow-sm">
          <Wind className="h-5 w-5" />
        </div>
        {!collapsed && (
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-sm font-bold tracking-wider text-[var(--ca-text)]">
                CLEARAIR AI
              </span>
            </div>
            <p className="truncate text-[10px] text-[var(--ca-text-muted)]">
              Environmental Intelligence
            </p>
          </div>
        )}
      </div>

      {/* Navigation links */}
      <nav className="flex-1 space-y-1 overflow-y-auto px-2.5 py-4" aria-label="Primary navigation">
        {NAV_ITEMS.map((item) => {
          const isActive =
            item.href === "/"
              ? pathname === "/"
              : pathname.startsWith(item.href);
          const Icon = item.icon;
          const isAlerts = item.href === "/alerts";

          return (
            <Link
              key={item.href}
              href={item.href}
              onClick={onNavigate}
              title={collapsed ? item.label : undefined}
              className={cn(
                "group relative flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition-all",
                isActive
                  ? "bg-gradient-to-r from-cyan-500/20 to-teal-500/10 text-cyan-200 border border-cyan-400/30"
                  : "text-[var(--ca-text-muted)] hover:bg-cyan-500/8 hover:text-[var(--ca-text)] border border-transparent",
                collapsed && "justify-center px-2"
              )}
            >
              <Icon
                className={cn(
                  "h-4 w-4 shrink-0 transition-colors",
                  isActive
                    ? "text-cyan-300"
                    : "text-[var(--ca-text-muted)] group-hover:text-cyan-300"
                )}
              />
              {!collapsed && (
                <span className="flex-1 truncate">{item.label}</span>
              )}
              {isAlerts && unreadAlerts > 0 && (
                <span
                  className={cn(
                    "inline-flex items-center justify-center rounded-full bg-amber-500/20 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-300 border border-amber-400/35",
                    collapsed && "absolute -right-0.5 -top-0.5 px-1 text-[9px]"
                  )}
                >
                  {unreadAlerts}
                </span>
              )}
            </Link>
          );
        })}
      </nav>

      {/* Data mode disclosure footer */}
      <div className="border-t border-[var(--ca-border)] p-3">
        {collapsed ? (
          <div
            title={
              dataMode === "api"
                ? "Live OpenAQ v3 Mode"
                : "Demo Mode · Simulated Data"
            }
            className="mx-auto flex h-8 w-8 items-center justify-center rounded-lg bg-cyan-500/10 text-cyan-300"
          >
            {dataMode === "api" ? (
              <Globe2 className="h-4 w-4 text-teal-300" />
            ) : (
              <FlaskConical className="h-4 w-4" />
            )}
          </div>
        ) : (
          <div className="rounded-xl border border-[var(--ca-border)] bg-[var(--ca-bg-elevated)] p-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-cyan-300">
              {dataMode === "api" ? (
                <>
                  <Globe2 className="h-3.5 w-3.5 text-teal-300" />
                  <span className="text-teal-300">Live OpenAQ v3</span>
                </>
              ) : (
                <>
                  <FlaskConical className="h-3.5 w-3.5" />
                  <span>Demo Mode</span>
                </>
              )}
            </div>
            <p className="mt-1 text-[11px] leading-relaxed text-[var(--ca-text-muted)]">
              {dataMode === "api"
                ? "Reading real Indian monitoring stations via /api/openaq."
                : "Simulated telemetry & assistant. Switch to Live OpenAQ in Settings."}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

export function Sidebar() {
  const sidebarCollapsed = useClearAirStore((s) => s.sidebarCollapsed);
  const toggleSidebar = useClearAirStore((s) => s.toggleSidebar);
  const mobileNavOpen = useClearAirStore((s) => s.mobileNavOpen);
  const setMobileNavOpen = useClearAirStore((s) => s.setMobileNavOpen);

  return (
    <>
      {/* Desktop collapsible sidebar */}
      <aside
        className={cn(
          "relative hidden shrink-0 border-r border-[var(--ca-border)] bg-[var(--ca-bg-elevated)]/90 transition-all duration-200 lg:flex lg:flex-col",
          sidebarCollapsed ? "w-[72px]" : "w-64"
        )}
      >
        <SidebarContent collapsed={sidebarCollapsed} />

        <button
          type="button"
          onClick={toggleSidebar}
          aria-label={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
          className="absolute -right-3 top-20 z-20 flex h-6 w-6 items-center justify-center rounded-full border border-[var(--ca-border-strong)] bg-[var(--ca-surface)] text-[var(--ca-text-muted)] shadow-md hover:text-cyan-300 cursor-pointer"
        >
          {sidebarCollapsed ? (
            <ChevronRight className="h-3.5 w-3.5" />
          ) : (
            <ChevronLeft className="h-3.5 w-3.5" />
          )}
        </button>
      </aside>

      {/* Mobile slide-over drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div
            className="fixed inset-0 bg-slate-950/75 backdrop-blur-xs"
            onClick={() => setMobileNavOpen(false)}
          />
          <aside className="fixed inset-y-0 left-0 z-50 w-72 border-r border-[var(--ca-border-strong)] bg-[var(--ca-bg-elevated)] shadow-2xl">
            <button
              type="button"
              onClick={() => setMobileNavOpen(false)}
              aria-label="Close navigation menu"
              className="absolute right-3 top-4 rounded-lg p-1.5 text-[var(--ca-text-muted)] hover:bg-cyan-500/10 hover:text-[var(--ca-text)] cursor-pointer"
            >
              <X className="h-5 w-5" />
            </button>
            <SidebarContent
              collapsed={false}
              onNavigate={() => setMobileNavOpen(false)}
            />
          </aside>
        </div>
      )}
    </>
  );
}
