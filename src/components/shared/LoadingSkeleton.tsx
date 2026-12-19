import { cn } from "@/lib/utils";

interface LoadingSkeletonProps {
  className?: string;
  rows?: number;
}

export function LoadingSkeleton({ className, rows = 3 }: LoadingSkeletonProps) {
  return (
    <div className={cn("space-y-3", className)} aria-busy="true" aria-label="Loading content">
      <div className="h-5 w-1/3 animate-pulse rounded-md bg-slate-700/40" />
      {Array.from({ length: rows }).map((_, i) => (
        <div
          key={i}
          className="h-12 w-full animate-pulse rounded-xl bg-slate-800/50 border border-[var(--ca-border)]"
        />
      ))}
    </div>
  );
}
