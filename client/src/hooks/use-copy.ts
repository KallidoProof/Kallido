import { useState } from "react";
import { copyToClipboard } from "@/lib/hashUtils";

export function useCopy() {
  const [copied, setCopied] = useState(false);
  async function copy(value: string) {
    const ok = await copyToClipboard(value);
    setCopied(ok);
    if (ok) window.setTimeout(() => setCopied(false), 2000);
    return ok;
  }
  return { copy, copied, resetCopy: () => setCopied(false) };
}
