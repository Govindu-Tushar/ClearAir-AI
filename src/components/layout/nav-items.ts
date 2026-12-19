import type { LucideIcon } from "lucide-react";
import {
  LayoutDashboard,
  Map,
  GitCompareArrows,
  BarChart3,
  Bot,
  CalendarClock,
  BellRing,
  Settings,
} from "lucide-react";

export interface NavItem {
  href: string;
  label: string;
  shortLabel: string;
  icon: LucideIcon;
}

export const NAV_ITEMS: NavItem[] = [
  {
    href: "/",
    label: "Overview",
    shortLabel: "Overview",
    icon: LayoutDashboard,
  },
  {
    href: "/map",
    label: "Live Air Map",
    shortLabel: "Air Map",
    icon: Map,
  },
  {
    href: "/compare",
    label: "Station Comparison",
    shortLabel: "Compare",
    icon: GitCompareArrows,
  },
  {
    href: "/analytics",
    label: "Analytics",
    shortLabel: "Analytics",
    icon: BarChart3,
  },
  {
    href: "/assistant",
    label: "AI Assistant",
    shortLabel: "AI Chat",
    icon: Bot,
  },
  {
    href: "/planner",
    label: "Activity Planner",
    shortLabel: "Planner",
    icon: CalendarClock,
  },
  {
    href: "/alerts",
    label: "Alerts",
    shortLabel: "Alerts",
    icon: BellRing,
  },
  {
    href: "/settings",
    label: "Settings",
    shortLabel: "Settings",
    icon: Settings,
  },
];
