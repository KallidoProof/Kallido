import { KallidoClient } from "../../src/index.js";
import { kallidoMiddleware } from "../../src/integrations/vercel.js";

export async function inspect(client: KallidoClient) {
  const app = kallidoMiddleware({ client, agentName: "dispatch", rationale: "route-planning" });
  for (const [functionId, prompt, result] of [
    ["direction", "Which route?", "North"],
    ["translation", "Say north in Spanish", "Norte"],
  ]) {
    const row = await app.anchorGeneration({ model: "gpt-4o", prompt, result, functionId,
      metadata: functionId === "translation" ? { target_language: "es" } : {} });
    const detail = await client.getRecord(row.record_id);
    if (detail.record_id !== row.record_id || detail.hash !== row.hash) throw new Error("Receipt mismatch");
  }
  return app.records;
}

if (process.argv[1]?.endsWith("main.ts")) {
  inspect(new KallidoClient()).then(rows => {
    for (const row of rows) console.log(row.record_id, row.hash, row.record_url);
    console.log("Matched receipts:", rows.length);
  }).catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}
