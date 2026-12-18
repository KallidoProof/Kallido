import { expect, it } from "vitest";
import * as errors from "../src/errors.js";
import { KallidoClient } from "../src/client.js";
import { api, key, record } from "./api.js";

const client = new KallidoClient({ apiKey: key });
const send = () => client.anchor(record.hash, record.name, "dispatch");
for (const [status, Type] of [
  [400, errors.ValidationError], [401, errors.AuthenticationError], [404, errors.NotFoundError],
  [409, errors.ConflictError], [429, errors.RateLimitError], [500, errors.ServerError],
] as const) {
  it(Type.name + " defaults to " + status, () => {
    expect(new Type()).toBeInstanceOf(errors.KallidoError);
    expect(new Type()).toMatchObject({ name: Type.name, statusCode: status });
    expect(new Type("details").message).toBe("details");
  });
  it("HTTP " + status + " retains error details", async () => {
    const error = { code: status === 429 ? "rate_limited" : "request_error",
      message: "Unavailable", record_id: "dispatch", param: "entries", retry_after: 17 };
    api([status, { error }]);
    const request = status === 404 ? client.getRecord("missing") : send();
    await expect(request).rejects.toBeInstanceOf(Type);
    await expect(request).rejects.toMatchObject({ statusCode: status, message: error.message,
      code: error.code, param: "entries", retry_after: 17, retryAfter: 17, response: { error },
      ...(status === 409 ? { recordId: "dispatch" } : {}) });
  });
}

it.each([["trial_exhausted", "TrialExhausted"], ["payment_required", "PaymentRequired"]])(
  "HTTP 402 preserves %s and payment options", async (code, name) => {
    const response = { error: { code, message: "Payment needed" }, accepts: [{ scheme: "exact", amount: "10000" }] };
    api([402, response]);
    await expect(send()).rejects.toMatchObject({ response, name, code });
  });

it("HTML in a successful response raises a protocol error", async () => {
  api([200, "<html>offline</html>"]);
  await expect(send()).rejects.toThrow(errors.KallidoError);
});

it.each([[0, null], [503, { detail: "busy" }]] as const)("KallidoError captures status %i", (statusCode, response) => {
  const err = response ? new errors.KallidoError("busy", statusCode, response) : new errors.KallidoError("busy");
  expect(err).toBeInstanceOf(Error);
  expect(err).toMatchObject({ message: "busy", name: "KallidoError", response, statusCode });
});

it("ServerError accepts gateway failures", () => expect(new errors.ServerError("gateway", 502).statusCode).toBe(502));
it.each(["", "dispatch"])("ConflictError exposes record %j", id => {
  expect((id ? new errors.ConflictError("duplicate", id) : new errors.ConflictError()).recordId).toBe(id);
});
