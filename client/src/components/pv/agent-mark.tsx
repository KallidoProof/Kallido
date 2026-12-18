export function AgentMark({ wallet, size = 28, className }: { wallet: string; size?: number; className?: string }) {
  // FNV-1a over the address text: base58 addresses are case-sensitive, so every character counts.
  let h = 0x811c9dc5;
  for (const ch of wallet || "") h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193) >>> 0;
  const bits: boolean[] = [];
  for (let i = 0; i < 15; i++) bits.push(((h >>> i) & 1) === 1);
  const accentCol = (h >>> 16) % 3;
  const cells: { x: number; y: number; acc: boolean }[] = [];
  for (let y = 0; y < 5; y++) {
    for (let x = 0; x < 3; x++) {
      if (!bits[y * 3 + x]) continue;
      const acc = x === accentCol;
      cells.push({ x, y, acc });
      if (x < 2) cells.push({ x: 4 - x, y, acc });
    }
  }
  return (
    <svg
      viewBox="0 0 7 7"
      width={size}
      height={size}
      className={`pv-amark${className ? ` ${className}` : ""}`}
      aria-hidden="true"
      shapeRendering="crispEdges"
    >
      <rect x="0.25" y="0.25" width="6.5" height="6.5" className="pv-amark__frame" />
      {cells.map((c, i) => (
        <rect key={i} x={c.x + 1} y={c.y + 1} width="1" height="1" className={c.acc ? "pv-amark__acc" : "pv-amark__ink"} />
      ))}
    </svg>
  );
}
