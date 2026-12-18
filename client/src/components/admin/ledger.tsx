import {
  Children,
  forwardRef,
  isValidElement,
  type ButtonHTMLAttributes,
  type HTMLAttributes,
  type ReactNode,
} from "react";
import { cn } from "@/lib/utils";
import "@/styles/admin.css";


export function trimText(children: ReactNode): ReactNode[] {
  const out: ReactNode[] = [];
  let run: ReactNode[] = [];
  const flush = () => {
    if (!run.length) return;
    const text = run.join("");
    if (text.trim()) out.push(<span key={`t${out.length}`} className="zo-t">{text}</span>);
    run = [];
  };
  Children.toArray(children).forEach((child) => {
    if (typeof child === "string" || typeof child === "number") run.push(String(child));
    else {
      flush();
      out.push(isValidElement(child) ? child : child);
    }
  });
  flush();
  return out;
}

export const Card = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(({ className, ...props }, ref) => (
  <section ref={ref} className={cn("adm-card", className)} {...props} />
));
Card.displayName = "AdminCard";

export const CardHeader = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(({ className, ...props }, ref) => (
  <div ref={ref} className={cn("adm-card__head", className)} {...props} />
));
CardHeader.displayName = "AdminCardHeader";

export const CardTitle = forwardRef<HTMLHeadingElement, HTMLAttributes<HTMLHeadingElement>>(({ className, ...props }, ref) => (
  <h3 ref={ref} className={cn("adm-card__title", className)} {...props} />
));
CardTitle.displayName = "AdminCardTitle";

export const CardContent = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(({ className, ...props }, ref) => (
  <div ref={ref} className={cn("adm-card__body", className)} {...props} />
));
CardContent.displayName = "AdminCardContent";

type BadgeVariant = "default" | "secondary" | "destructive" | "outline" | null | undefined;

export function Badge({ variant = "default", className, children, ...props }: HTMLAttributes<HTMLDivElement> & { variant?: BadgeVariant }) {
  return (
    <div className={cn("adm-tag", `adm-tag--${variant ?? "default"}`, className)} {...props}>
      {trimText(children)}
    </div>
  );
}

type ButtonVariant = "default" | "outline" | "ghost" | "destructive" | "secondary" | "link" | null | undefined;
type ButtonSize = "default" | "sm" | "lg" | "icon" | null | undefined;

export const Button = forwardRef<
  HTMLButtonElement,
  ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant; size?: ButtonSize }
>(({ variant = "default", size = "default", className, children, type = "button", ...props }, ref) => (
  <button
    ref={ref}
    type={type}
    className={cn("adm-btn", `adm-btn--${variant ?? "default"}`, `adm-btn--size-${size ?? "default"}`, className)}
    {...props}
  >
    {trimText(children)}
  </button>
));
Button.displayName = "AdminButton";

export function MetricTile({
  label,
  value,
  note,
  icon,
  live,
  testId,
}: {
  label: string;
  value: ReactNode;
  note?: ReactNode;
  icon?: ReactNode;
  live?: boolean;
  testId?: string;
}) {
  return (
    <div className="adm-metric" data-testid={testId}>
      <div className="adm-metric__head">
        <span className="adm-metric__label">
          {live ? <span className="pv-led" aria-hidden="true" /> : null}
          <span className="zo-t">{label}</span>
        </span>
        {icon ? <span className="adm-metric__ic" aria-hidden="true">{icon}</span> : null}
      </div>
      <div className="pv-stat adm-metric__v">{value}</div>
      {note ? <div className="adm-metric__note">{note}</div> : null}
    </div>
  );
}

export function Meter({
  label,
  value,
  total,
  tone = "accent",
  icon,
}: {
  label: ReactNode;
  value: number;
  total: number;
  tone?: "accent" | "ok" | "warn" | "bad" | "mute";
  icon?: ReactNode;
}) {
  const share = total > 0 ? Math.min(100, (value / total) * 100) : 0;
  return (
    <div className="adm-meter">
      <div className="adm-meter__row">
        <span className="adm-meter__label">{icon}{label}</span>
        <span className="adm-meter__v">{value.toLocaleString("en-US")}</span>
      </div>
      <div className="adm-meter__track" aria-hidden="true">
        <span className={`adm-meter__fill adm-meter__fill--${tone}`} style={{ width: `${share}%` }} />
      </div>
    </div>
  );
}

export function AdminSection({ num, title, note, children, label }: { num: string; title: string; note?: ReactNode; children: ReactNode; label?: string }) {
  return (
    <section className="adm-sec" aria-label={label ?? title}>
      <div className="adm-sec__head">
        <span className="adm-sec__num" aria-hidden="true">§{num}</span>
        <h2 className="adm-sec__t">{title}</h2>
        {note ? <span className="adm-sec__note">{note}</span> : null}
      </div>
      {children}
    </section>
  );
}
