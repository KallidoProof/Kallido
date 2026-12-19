import { useEffect, useState } from "react";

export type StatedPlan = { actor?: string; action?: string; rationale: string };

/** The plan an agent chose to publish with its record, or null when there is no stated reason. */
export function statedPlan(metadata: unknown): StatedPlan | null {
  if (!metadata || typeof metadata !== "object") return null;
  const { actor, action, rationale } = metadata as Record<string, unknown>;
  if (typeof rationale !== "string" || !rationale.trim()) return null;
  return {
    ...(typeof actor === "string" ? { actor } : {}),
    ...(typeof action === "string" ? { action } : {}),
    rationale,
  };
}

/** The plan as a file: compact JSON with the keys in the order actor, action, rationale and no trailing newline. */
export function planFile(plan: StatedPlan): string {
  return JSON.stringify({ actor: plan.actor, action: plan.action, rationale: plan.rationale });
}

export async function planMatches(plan: StatedPlan, hash: string): Promise<boolean> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(planFile(plan))));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("") === hash.toLowerCase();
}

/** Recomputes the digest of the published plan in the browser. `matches` is null until that finishes. */
export function useStatedPlan(metadata: unknown, hash: string) {
  const plan = statedPlan(metadata);
  const file = plan && planFile(plan);
  const [result, setResult] = useState<{ key: string; matches: boolean } | null>(null);
  const key = `${hash}:${file}`;
  useEffect(() => {
    if (!plan) return;
    let current = true;
    planMatches(plan, hash).then((matches) => { if (current) setResult({ key, matches }); }, () => {});
    return () => { current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return { plan, matches: result?.key === key ? result.matches : null };
}
