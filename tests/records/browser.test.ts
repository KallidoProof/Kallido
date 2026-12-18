import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { parsePublicRecordId } from "@/lib/record-lookup";
import { getSafeRedirectTo } from "@/lib/safe-redirect";
import { KALLIDO_AUTH_TOKEN_KEY, handleLogout } from "@/lib/auth-storage";
import * as tab from "@/lib/trial-key-storage";

const origin = "https://desk.example.test";
afterEach(() => { vi.unstubAllGlobals(); });

it("resolves shared record IDs only at the app and canonical site", () => {
  const id = randomUUID();
  const path = "/record/" + id;
  for (const value of [" " + id + " ", path + "?ref=ticket", origin + path, "kallido.xyz" + path, "https://kallido.xyz" + path]) {
    expect(parsePublicRecordId(value, origin)).toBe(id);
  }
  for (const invalid of ["", "javascript:void(0)", "https://kallido.xyz.example.org" + path, origin + "/standard", origin + "/record/q%2Fr"]) {
    expect(parsePublicRecordId(invalid, origin)).toBeNull();
  }
});

it("retains local navigation state and falls back for missing or external paths", () => {
  const destination = "/explorer?q=bus#records";
  expect(getSafeRedirectTo(destination, origin)).toBe(destination);
  for (const target of [undefined, "missing", "//elsewhere.test", "https://elsewhere.test/login"]) {
    expect(getSafeRedirectTo(target, origin)).toBe("/dashboard");
  }
});

it("isolates tab acknowledgement from persistent login and other settings", () => {
  const entries = new Map([["theme", "ink"], ["kallido_auth_token", randomUUID()]]);
  const storage = {
    getItem: (id: string) => entries.get(id) ?? null,
    setItem: (id: string, text: string) => entries.set(id, text),
    removeItem: entries.delete.bind(entries),
  };
  vi.stubGlobal("window", { sessionStorage: storage });
  vi.stubGlobal("localStorage", storage);
  tab.storeTrialKey("invalid", "courier");
  expect(tab.readStoredTrialKey()).toBeNull();
  const access = { agent: "courier", key: "kd_" + randomUUID() };
  tab.storeTrialKey(access.key, access.agent);
  expect(tab.readStoredTrialKey()).toEqual({ ...access, saved: false });
  tab.markTrialKeyHandled();
  expect(KALLIDO_AUTH_TOKEN_KEY).toBe("kallido_auth_token");
  handleLogout();
  handleLogout();
  expect(entries.has(KALLIDO_AUTH_TOKEN_KEY)).toBe(false);
  expect(tab.readStoredTrialKey()).toEqual({ ...access, saved: true });
  tab.clearStoredTrialKey();
  expect(tab.readStoredTrialKey()).toBeNull();
  expect([...entries]).toEqual([["theme", "ink"]]);
});

it("continues without persistence when a tab blocks storage", () => {
  const deny = () => { throw new DOMException("Unavailable", "SecurityError"); };
  vi.stubGlobal("window", { sessionStorage: { getItem: deny, removeItem: deny, setItem: deny } });
  tab.storeTrialKey("kd_demo", "courier");
  tab.markTrialKeyHandled();
  tab.clearStoredTrialKey();
  expect(tab.readStoredTrialKey()).toBeNull();
});
