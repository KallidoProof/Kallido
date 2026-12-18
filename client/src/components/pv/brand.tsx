import { PvMark } from "@/components/pv/icons";

export function BrandLogo({ className }: { className?: string }) {
  return (
    <span className={`pv-brand${className ? ` ${className}` : ""}`}>
      <PvMark />
      <span className="pv-brand__word">Kallido</span>
    </span>
  );
}
