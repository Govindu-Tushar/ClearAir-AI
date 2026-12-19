import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/70 disabled:pointer-events-none disabled:opacity-50 cursor-pointer",
  {
    variants: {
      variant: {
        default:
          "bg-gradient-to-r from-cyan-500 to-teal-500 text-slate-950 font-semibold hover:from-cyan-400 hover:to-teal-400 shadow-sm",
        secondary:
          "bg-[var(--ca-surface-muted)] text-[var(--ca-text)] border border-[var(--ca-border)] hover:border-cyan-400/40",
        outline:
          "border border-[var(--ca-border-strong)] bg-transparent text-[var(--ca-text)] hover:bg-cyan-500/10",
        ghost:
          "text-[var(--ca-text-muted)] hover:bg-cyan-500/10 hover:text-[var(--ca-text)]",
        destructive:
          "bg-rose-500/20 text-rose-200 border border-rose-500/40 hover:bg-rose-500/30",
      },
      size: {
        default: "h-9 px-4 py-2",
        sm: "h-8 rounded-md px-3 text-xs",
        lg: "h-10 rounded-lg px-5 text-sm",
        icon: "h-9 w-9",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : "button";
    return (
      <Comp
        className={cn(buttonVariants({ variant, size, className }))}
        ref={ref}
        {...props}
      />
    );
  }
);
Button.displayName = "Button";
