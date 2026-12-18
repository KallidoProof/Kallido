import React, { type ReactNode, type SVGProps } from "react";

void React;

const ICONS = {
  decision: <><path d="M5.5 2.75h9l4 4v14.5h-13z" /><path d="M14.5 2.75v4h4" /><path d="M8.5 10.5h7M8.5 13.5h7" /><rect className="f" x="8.25" y="16.25" width="4.5" height="2" /></>,
  hash: <><path className="f" d="M8.4 9h8l-.75 6h-8z" /><path d="M9.5 3.5l-2.1 17M17.5 3.5l-2.1 17M3.5 9h17M2.75 15h17" /></>,
  anchor: <><rect className="f" x="9.75" y="2" width="4.5" height="4.5" /><path d="M12 6.5v14.75M7.5 9.5h9" /><path d="M4 15c.6 3.8 4 6.25 8 6.25s7.4-2.45 8-6.25" /><path d="M2.6 16.6L4 13.4l2.3 2.4M21.4 16.6L20 13.4l-2.3 2.4" /></>,
  block: <><path className="f" d="M12 2.9l8.25 4.6L12 12.1 3.75 7.5z" /><path d="M12 2.9l8.25 4.6v9L12 21.1l-8.25-4.6v-9z" /><path d="M3.75 7.5L12 12.1l8.25-4.6M12 12.1v9" /></>,
  chain: <><rect x="2.75" y="8.75" width="7" height="6.5" /><rect x="14.25" y="8.75" width="7" height="6.5" /><path d="M9.75 12h4.5" /><rect className="f" x="16.25" y="10.75" width="3" height="2.5" /><path d="M6.25 5.5v3.25M17.75 15.25v3.25" /></>,
  verify: <><path d="M12 2.75l7.5 3v5.6c0 4.9-3.2 8.4-7.5 9.9-4.3-1.5-7.5-5-7.5-9.9v-5.6z" /><path className="ia iw" d="M8.4 12.1l2.6 2.6 4.8-5.2" /></>,
  agent: <><rect x="4.75" y="7.25" width="14.5" height="11.5" /><path d="M12 7.25V4.5M2.75 11v4M21.25 11v4M9 21.25h6M9.5 15.75h5" /><rect className="f" x="8" y="10.75" width="2.5" height="2.5" /><rect className="f" x="13.5" y="10.75" width="2.5" height="2.5" /><rect x="11" y="2.25" width="2" height="2" /></>,
  wallet: <><path d="M3.25 7.25h17.5v13.5H3.25z" /><path d="M3.25 7.25l12-3.5v3.5" /><path d="M13.75 11.25h7v5h-7z" /><rect className="f" x="15.5" y="12.75" width="2" height="2" /></>,
  sign: <><path d="M2.75 16.5c2.6 0 3.4-7.5 6-7.5 2.4 0 1.3 6 3.9 6 1.8 0 2.6-2.8 4.1-2.8" /><path d="M2.75 20.25h18.5" /><path className="f" d="M19.25 9.5l2.25 2.5-2.25 2.5-2.25-2.5z" /></>,
  key: <><circle cx="7.5" cy="15.5" r="4.25" /><path d="M10.6 12.4l9.65-9.65M15.25 7.75l2.75 2.75M18 5l2.25 2.25" /><rect className="f" x="6.25" y="14.25" width="2.5" height="2.5" /></>,
  mcp: <><path d="M9 2.75V7.5M15 2.75V7.5" /><path d="M5.75 7.5h12.5v4.25c0 3-2.4 5-6.25 5s-6.25-2-6.25-5z" /><path d="M12 16.75v2.5c0 1.2 1 2 2.2 2h6.05" /><rect className="f" x="9.25" y="10" width="5.5" height="2" /></>,
  terminal: <><rect x="2.75" y="3.75" width="18.5" height="16.5" /><path d="M2.75 7.75h18.5" /><path d="M6.5 11.5l3 2.5-3 2.5" /><rect className="f" x="11.5" y="15.25" width="5.5" height="1.75" /></>,
  webhook: <><circle className="f" cx="12" cy="5.5" r="2.5" /><circle cx="5.5" cy="17.5" r="2.5" /><circle cx="18.5" cy="17.5" r="2.5" /><path d="M10.6 7.6L6.9 15.4M13.4 7.6l3.7 7.8M8 17.5h8" /></>,
  fleet: <><rect x="2.25" y="10.25" width="5.5" height="5.5" /><rect className="f" x="9.25" y="10.25" width="5.5" height="5.5" /><rect x="16.25" y="10.25" width="5.5" height="5.5" /><path d="M5 10.25v-2.5M12 10.25v-2.5M19 10.25v-2.5M2 19.5h20" /></>,
  rank: <><path d="M2.75 20.75h18.5" /><path d="M4 20.75v-7h4.5v7M15.5 20.75v-9.5H20v9.5" /><rect className="f" x="9.75" y="7.25" width="4.5" height="13.5" /><path d="M12 2.75v2" /></>,
  incident: <><path d="M12 3.25l9.25 16.5H2.75z" /><path d="M12 9.25v5" /><rect className="f" x="11" y="16" width="2" height="2" /></>,
  record: <><path d="M12.5 20.75h-7.5V2.75h9l4 4v6" /><path d="M14 2.75v4h4" /><path d="M8 9.5h6.5M8 12.5h4" /><circle cx="16.5" cy="16.5" r="3.25" /><circle className="f" cx="16.5" cy="16.5" r="1.4" /><path d="M15 19.5l-1 2.75M18 19.5l1 2.75" /></>,
  token: <><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="6" strokeDasharray="1.5 2" /><path className="ia iw" d="M9 9l3 6.25L15 9" /></>,
  coins: <><ellipse className="f" cx="12" cy="6.5" rx="7.25" ry="2.75" /><ellipse cx="12" cy="6.5" rx="7.25" ry="2.75" /><path d="M4.75 6.5v5c0 1.5 3.25 2.75 7.25 2.75s7.25-1.25 7.25-2.75v-5" /><path d="M4.75 11.5v5c0 1.5 3.25 2.75 7.25 2.75s7.25-1.25 7.25-2.75v-5" /></>,
  explorer: <><circle cx="10" cy="10" r="6.75" /><path d="M15 15l6.25 6.25" /><rect className="f" x="7.75" y="7.75" width="4.5" height="4.5" /></>,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 6.5V12l3.5 2.25" /><path d="M12 3v1.5M21 12h-1.5M12 21v-1.5M3 12h1.5" /><rect className="f" x="10.9" y="10.9" width="2.2" height="2.2" /></>,
  standard: <><path d="M2.75 4.75h6.5c1.6 0 2.75 1.2 2.75 2.75v13c0-1.2-1-2-2.25-2H2.75z" /><path d="M21.25 4.75h-6.5c-1.6 0-2.75 1.2-2.75 2.75v13c0-1.2 1-2 2.25-2h7z" /><rect className="f" x="5" y="8" width="4.25" height="1.75" /><path d="M5 12h4.25M14.75 8.75h4.25M14.75 12h4.25" /></>,
  outcome: <><path d="M5.25 21.25V2.75" /><path className="f" d="M5.25 4h12.5l-2.75 3.75 2.75 3.75H5.25z" /><path d="M5.25 4h12.5l-2.75 3.75 2.75 3.75H5.25" /><path d="M2.75 21.25h5" /></>,
  lock: <><rect x="4.75" y="10.75" width="14.5" height="10.5" /><path d="M8 10.75V7.5a4 4 0 0 1 8 0v3.25" /><rect className="f" x="11" y="14" width="2" height="4" /></>,
  observe: <><path d="M2 12s3.6-6.25 10-6.25S22 12 22 12s-3.6 6.25-10 6.25S2 12 2 12z" /><circle cx="12" cy="12" r="3.25" /><rect className="f" x="10.9" y="10.9" width="2.2" height="2.2" /></>,
  act: <><path d="M3.25 12h12.5" /><path d="M11.75 6.5l5.5 5.5-5.5 5.5" /><rect className="f" x="18.25" y="4.75" width="2.5" height="14.5" /></>,
  search: <><circle cx="10.5" cy="10.5" r="6.75" /><path d="M15.5 15.5l5.75 5.75" /></>,
  arrow: <path d="M3.5 12h16M14 6.5l5.5 5.5-5.5 5.5" />,
  external: <><path d="M13.75 3.75h6.5v6.5M20.25 3.75l-9 9" /><path d="M17.25 13.75v6.5H3.75V6.75h6.5" /></>,
  copy: <><rect x="8.75" y="8.75" width="12.5" height="12.5" /><path d="M15.25 8.75v-6H2.75v12.5h6" /></>,
  check: <path d="M4.5 12.5l4.75 4.75L19.5 7" />,
  close: <path d="M5 5l14 14M19 5L5 19" />,
  menu: <path d="M3.5 6.5h17M3.5 12h17M3.5 17.5h17" />,
  sun: <><rect x="8" y="8" width="8" height="8" /><path d="M12 2.5v2.5M12 19v2.5M2.5 12H5M19 12h2.5M5.3 5.3l1.8 1.8M16.9 16.9l1.8 1.8M5.3 18.7l1.8-1.8M16.9 7.1l1.8-1.8" /></>,
  moon: <path d="M19.5 14.4A8 8 0 0 1 9.6 4.5a8 8 0 1 0 9.9 9.9z" />,
  filter: <path d="M3.5 5.5h17l-6.75 8v5.75l-3.5 1.75v-7.5z" />,
  refresh: <><path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3" /><path d="M19.75 3.75v4.5h-4.5" /></>,
  download: <><path d="M12 3.25v12M6.75 10.25L12 15.5l5.25-5.25" /><path d="M3.75 20.25h16.5" /></>,
  play: <path d="M7 4.75v14.5L19 12z" />,
} satisfies Record<string, ReactNode>;

export type PvIconName = keyof typeof ICONS;
export const PV_ICON_NAMES = Object.keys(ICONS) as PvIconName[];

type IconProps = Omit<SVGProps<SVGSVGElement>, "name"> & { name: PvIconName; title?: string };

export function PvIcon({ name, title, className, ...rest }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="square"
      strokeLinejoin="miter"
      className={`pv-ic${className ? ` ${className}` : ""}`}
      aria-hidden={title ? undefined : true}
      role={title ? "img" : undefined}
      focusable="false"
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      {ICONS[name]}
    </svg>
  );
}

export function PvMark({ className, blockColor, ...rest }: SVGProps<SVGSVGElement> & { blockColor?: string }) {
  const labelled = Boolean(rest["aria-label"]);
  // The Kallido mark: an ink pixel paw print, the stamp of the mascot, on an acid tile with a hard offset shadow.
  return (
    <svg viewBox="0 0 48 48" className={`pv-mark${className ? ` ${className}` : ""}`} role={labelled ? "img" : undefined} aria-hidden={labelled ? undefined : true} focusable="false" {...rest}>
      <rect className="pv-mark__shadow" x="7" y="7" width="39" height="39" fill="currentColor" />
      <g className="pv-mark__tile">
        <rect x="2" y="2" width="39" height="39" style={{ fill: blockColor ?? "var(--pv-accent)" }} />
        <path d="M16.5 10h4v2h-4zM22.5 10h4v2h-4zM14.5 12h6v2h-6zM22.5 12h6v2h-6zM10.5 14h2v2h-2zM14.5 14h6v2h-6zM22.5 14h6v2h-6zM30.5 14h2v2h-2zM8.5 16h6v2h-6zM16.5 16h4v2h-4zM22.5 16h4v2h-4zM28.5 16h6v2h-6zM8.5 18h6v2h-6zM28.5 18h6v2h-6zM10.5 20h4v2h-4zM18.5 20h6v2h-6zM28.5 20h4v2h-4zM16.5 22h10v2h-10zM14.5 24h14v2h-14zM12.5 26h18v2h-18zM12.5 28h18v2h-18zM14.5 30h14v2h-14zM16.5 32h4v2h-4zM22.5 32h4v2h-4z" style={{ fill: "var(--pv-on-accent, #0B0B0C)" }} />
      </g>
    </svg>
  );
}
