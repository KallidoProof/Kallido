

export function FleetConstellation() {
  const agents = [
    { x: 40, y: 34, ok: true }, { x: 128, y: 18, ok: true }, { x: 214, y: 34, ok: false },
    { x: 26, y: 112, ok: true }, { x: 228, y: 112, ok: true }, { x: 128, y: 142, ok: true },
  ];
  return (
    <svg className="fl-constellation" viewBox="0 0 256 160" aria-hidden="true">
      {agents.map((a, i) => (
        <line key={`l${i}`} x1={a.x} y1={a.y} x2={128} y2={80} className={a.ok ? "fl-con__link" : "fl-con__link fl-con__link--broken"} />
      ))}
      <circle cx="128" cy="80" r="22" className="fl-con__hub" />
      <text x="128" y="84" textAnchor="middle" className="fl-con__hub-t">score</text>
      {agents.map((a, i) => (
        <g key={`a${i}`}>
          <rect x={a.x - 9} y={a.y - 9} width="18" height="18" className={a.ok ? "fl-con__agent" : "fl-con__agent fl-con__agent--broken"} />
          <rect x={a.x - 3} y={a.y - 3} width="6" height="6" className={a.ok ? "fl-con__dot" : "fl-con__dot fl-con__dot--broken"} />
        </g>
      ))}
    </svg>
  );
}
