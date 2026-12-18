import { Fragment, useState, type ReactNode } from "react";
import { PvIcon } from "@/components/pv/icons";

const KEYWORDS: Record<string, string> = {
  python: "import|from|print|def|return|open|for|in|if|not|raise|with|as",
  typescript: "import|from|const|let|await|async|new|return|function|export",
  curl: "curl|jq|awk|sha256sum|POST|GET",
  text: "POST|GET",
};

export function highlight(code: string, lang: string): ReactNode[] {
  const kw = KEYWORDS[lang] ?? KEYWORDS.text;
  const comment = lang === "typescript" ? "\\/\\/.*$" : "#.*$";
  const re = new RegExp(`(${comment})|("(?:[^"\\\\]|\\\\.)*"|'(?:[^'\\\\]|\\\\.)*')|\\b(${kw})\\b|\\b([a-zA-Z_][\\w.]*)(?=\\()`, "gm");
  return code.split("\n").map((line, n) => {
    const out: ReactNode[] = [];
    let last = 0;
    for (const m of line.matchAll(re)) {
      const i = m.index ?? 0;
      if (i > last) out.push(line.slice(last, i));
      const cls = m[1] ? "tk-c" : m[2] ? "tk-s" : m[3] ? "tk-k" : "tk-n";
      out.push(<span key={i} className={cls}>{m[0]}</span>);
      last = i + m[0].length;
    }
    if (last < line.length) out.push(line.slice(last));
    return <span key={n} className="pv-code__l">{out.length ? out : " "}</span>;
  });
}

type Props = {
  code: string;
  lang?: string;
  title?: ReactNode;
  tabs?: ReactNode;
  footer?: ReactNode;
  onCopy?: () => void;
  copyTestId?: string;
  className?: string;
};

export function CodeBlock({ code, lang = "text", title, tabs, footer, onCopy, copyTestId, className }: Props) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    navigator.clipboard?.writeText(code).catch(() => undefined);
    onCopy?.();
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };
  return (
    <div className={`pv-code dark${className ? ` ${className}` : ""}`}>
      <div className="pv-code__top">
        <span className="pv-code__dots" aria-hidden="true"><i /><i /><i /></span>
        {title ? <span className="pv-code__title zo-t">{title}</span> : null}
        {tabs ? <div className="pv-code__tabs">{tabs}</div> : <span style={{ marginLeft: "auto" }} />}
        <button type="button" className={`pv-code__copy${copied ? " is-ok" : ""}`} onClick={copy} data-testid={copyTestId} aria-label="Copy code">
          <PvIcon name={copied ? "check" : "copy"} />
          <span className="zo-t">{copied ? "Copied" : "Copy"}</span>
        </button>
      </div>
      <pre className="pv-code__src"><code>{highlight(code, lang).map((l, i) => <Fragment key={i}>{l}</Fragment>)}</code></pre>
      {footer ? <div className="pv-code__foot">{footer}</div> : null}
    </div>
  );
}
