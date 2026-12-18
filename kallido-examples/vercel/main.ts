import { KallidoClient } from "kallido";
import { kallidoMiddleware } from "kallido/vercel";

async function main() {
  const client = new KallidoClient();

  const mw = kallidoMiddleware({
    client,
    agentName: "example-chatbot",
    rationale: "customer-support",
  });

  console.log("--- Anchoring AI generation 1 ---");
  const record1 = await mw.anchorGeneration({
    model: "gpt-4o",
    prompt: "What is the capital of France?",
    result: "Paris is the capital of France.",
    functionId: "geography-qa",
  });
  console.log(`  Record ID: ${record1.record_id}`);
  console.log(`  Hash:     ${record1.hash.slice(0, 16)}...`);
  console.log(`  Verify:   ${record1.record_url}`);
  console.log();

  console.log("--- Anchoring AI generation 2 ---");
  const record2 = await mw.anchorGeneration({
    model: "gpt-4o",
    prompt: "Translate 'hello' to Spanish",
    result: "Hola",
    functionId: "translation",
    metadata: { target_language: "es" },
  });
  console.log(`  Record ID: ${record2.record_id}`);
  console.log(`  Hash:     ${record2.hash.slice(0, 16)}...`);
  console.log();

  console.log("--- Record trail verification ---");
  for (const record of mw.records) {
    const verified = await client.getRecord(record.record_id);
    const status = verified.record_id === record.record_id ? "verified" : "FAILED";
    console.log(`  ${record.record_id}: ${status}`);
  }

  console.log();
  console.log("All AI interactions are independently verifiable on-chain.");
}

main().catch(console.error);
