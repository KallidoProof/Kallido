import * as React from "react";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

type Status = "verified" | "pending" | "warning" | "failed";

// Full class names, so the stylesheet build keeps every state.
const stateClass: Record<Status, string> = {
  verified: "ledger-state-verified",
  pending: "ledger-state-pending",
  warning: "ledger-state-warning",
  failed: "ledger-state-failed",
};

interface StatusIndicatorProps extends React.HTMLAttributes<HTMLElement> {
  status: Status;
  as?: "span" | "div" | "p";
  badgeVariant?: BadgeProps["variant"];
}

export function StatusIndicator({ as: Element = "span", badgeVariant, className, status, ...props }: StatusIndicatorProps) {
  const classes = cn(stateClass[status], className);
  if (badgeVariant) {
    return <Badge variant={badgeVariant} className={classes} {...props as BadgeProps} />;
  }
  return <Element className={classes} {...props} />;
}