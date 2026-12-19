import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors",
  {
    variants: {
      variant: {
        default: "border-cyan-400/30 bg-cyan-500/15 text-cyan-300",
        teal: "border-teal-400/30 bg-teal-500/15 text-teal-300",
        amber: "border-amber-400/35 bg-amber-500/15 text-amber-300",
        rose: "border-rose-400/35 bg-rose-500/15 text-rose-300",
        slate: "border-slate-500/30 bg-slate-500/15 text-slate-300",
        demo: "border-cyan-400/30 bg-cyan-950/60 text-cyan-200 uppercase tracking-wider text-[10px]",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return (
    <span className={cn(badgeVariants({ variant }), className)} {...props} />
  );
}
