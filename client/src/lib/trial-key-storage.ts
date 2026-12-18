const storageKey = "pv:trial";
type Trial = { key: string; agent: string; saved: boolean };

export function readStoredTrialKey(): Trial | null {
  try {
    const trial = JSON.parse(window.sessionStorage.getItem(storageKey) ?? "null");
    return typeof trial?.key === "string" && trial.key.startsWith("kd_")
      && typeof trial.agent === "string" && typeof trial.saved === "boolean" ? trial : null;
  } catch {
    return null;
  }
}

function persist(trial: Trial | null) {
  try {
    const storage = window.sessionStorage;
    if (trial) storage.setItem(storageKey, JSON.stringify(trial));
    else storage.removeItem(storageKey);
  } catch {
    // Browser policy can disable storage for this tab.
  }
}

export function storeTrialKey(key: string, agent: string) {
  if (typeof key === "string" && key.startsWith("kd_")) persist({ key, agent, saved: false });
}

export function markTrialKeyHandled() {
  const trial = readStoredTrialKey();
  if (trial) persist({ ...trial, saved: true });
}

export function clearStoredTrialKey() {
  persist(null);
}
