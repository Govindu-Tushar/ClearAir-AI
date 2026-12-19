import { useId } from "react";
import { cn } from "@/lib/utils";

interface ClearAirLogoProps {
  /** Icon width/height in pixels (default 36). */
  size?: number;
  /** Render the CLEARAIR AI wordmark beside the emblem. */
  showWordmark?: boolean;
  /** Optional subtitle displayed beneath the wordmark. */
  subtitle?: string;
  className?: string;
}

/**
 * Custom ClearAir AI brand mark: atmospheric airflow streamlines encircling
 * a clarity orb and intelligence spark on a deep-navy gradient badge.
 */
export function ClearAirLogo({
  size = 36,
  showWordmark = false,
  subtitle,
  className,
}: ClearAirLogoProps) {
  const uid = useId().replace(/:/g, "");
  const bgId = `ca-bg-${uid}`;
  const borderId = `ca-border-${uid}`;
  const flowId = `ca-flow-${uid}`;
  const glowId = `ca-glow-${uid}`;

  return (
    <div className={cn("inline-flex items-center gap-3", className)}>
      <svg
        width={size}
        height={size}
        viewBox="0 0 64 64"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        role="img"
        aria-label="ClearAir AI logo"
        className="shrink-0 drop-shadow-[0_2px_10px_rgba(34,211,238,0.22)]"
      >
        <defs>
          <linearGradient id={bgId} x1="6" y1="4" x2="58" y2="60" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#0b223d" />
            <stop offset="55%" stopColor="#07172b" />
            <stop offset="100%" stopColor="#051120" />
          </linearGradient>
          <linearGradient id={borderId} x1="0" y1="0" x2="64" y2="64" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#67e8f9" stopOpacity="0.85" />
            <stop offset="50%" stopColor="#22d3ee" stopOpacity="0.45" />
            <stop offset="100%" stopColor="#14b8a6" stopOpacity="0.8" />
          </linearGradient>
          <linearGradient id={flowId} x1="12" y1="48" x2="52" y2="14" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#14b8a6" />
            <stop offset="50%" stopColor="#22d3ee" />
            <stop offset="100%" stopColor="#a5f3fc" />
          </linearGradient>
          <radialGradient id={glowId} cx="50%" cy="46%" r="44%">
            <stop offset="0%" stopColor="#22d3ee" stopOpacity="0.32" />
            <stop offset="100%" stopColor="#22d3ee" stopOpacity="0" />
          </radialGradient>
        </defs>

        {/* Rounded navy badge */}
        <rect
          x="1.5"
          y="1.5"
          width="61"
          height="61"
          rx="16"
          fill={`url(#${bgId})`}
          stroke={`url(#${borderId})`}
          strokeWidth="2"
        />

        {/* Soft atmospheric glow */}
        <circle cx="32" cy="30" r="22" fill={`url(#${glowId})`} />

        {/* Outer clarity ring (open arc for airflow motion) */}
        <path
          d="M47.8 23.2A18 18 0 1 0 49.6 36"
          stroke={`url(#${flowId})`}
          strokeWidth="2.8"
          strokeLinecap="round"
        />

        {/* Primary airflow ribbon */}
        <path
          d="M17.5 34.5C22.5 29.8 28.4 29.2 35.8 29.2C41.2 29.2 44.5 26.8 44.5 23.2C44.5 20.1 41.8 18 38.6 18C36 18 34.2 19.3 33.4 21.1"
          stroke={`url(#${flowId})`}
          strokeWidth="3.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {/* Secondary breeze streamline */}
        <path
          d="M21 41.2C26.2 37.8 32.2 37.2 39.2 37.2C42.5 37.2 44.8 39 44.8 41.6C44.8 43.9 42.9 45.6 40.5 45.6"
          stroke="#5eead4"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeOpacity="0.92"
        />

        {/* Upper subtle AI spark (4-point star) */}
        <path
          d="M47.5 11.5L48.7 15.1L52.3 16.3L48.7 17.5L47.5 21.1L46.3 17.5L42.7 16.3L46.3 15.1L47.5 11.5Z"
          fill="#a5f3fc"
        />
      </svg>

      {showWordmark && (
        <div className="min-w-0 leading-tight">
          <div className="flex items-center gap-1">
            <span className="truncate text-sm font-bold tracking-wider text-[var(--ca-text)]">
              CLEARAIR
            </span>
            <span className="bg-gradient-to-r from-cyan-300 to-teal-300 bg-clip-text text-sm font-extrabold tracking-wider text-transparent">
              AI
            </span>
          </div>
          {subtitle && (
            <p className="truncate text-[10px] text-[var(--ca-text-muted)]">
              {subtitle}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
