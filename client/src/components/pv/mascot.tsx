type Pose = "ready" | "stamped";

const SRC: Record<Pose, { light: string; dark: string }> = {
  ready: { light: "/mascot/cat-black.svg", dark: "/mascot/cat-white.svg" },
  stamped: { light: "/mascot/cat-black-stamped.svg", dark: "/mascot/cat-white-stamped.svg" },
};

/** Kalli, the stamp-paw cat. Black on paper, white on dark backgrounds. Decorative. */
export function Mascot({ pose = "ready", className }: { pose?: Pose; className?: string }) {
  const src = SRC[pose];
  return (
    <span className={`pv-cat${className ? ` ${className}` : ""}`} aria-hidden="true">
      <img src={src.light} alt="" className="pv-cat__img pv-cat__img--light" draggable={false} />
      <img src={src.dark} alt="" className="pv-cat__img pv-cat__img--dark" draggable={false} />
    </span>
  );
}
