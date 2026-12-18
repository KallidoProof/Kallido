export const QUICKSTART_SNIPPETS = {
  python: `import hashlib, json, os
from pathlib import Path
from urllib.request import Request, urlopen

file = Path("decision.md")
digest = hashlib.sha256(file.read_bytes()).hexdigest()
request = Request("https://kallido.xyz/v1/records",
    data=json.dumps({"name": file.name, "hash": digest}).encode(),
    headers={"Content-Type": "application/json",
             "Authorization": "Bearer " + os.environ["KALLIDO_API_KEY"]})
with urlopen(request) as response:
    record = json.load(response)
print(record["record_url"], record["status"])`,

  typescript: `import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";

const key = process.env.KALLIDO_API_KEY;
if (!key) throw new Error("Set KALLIDO_API_KEY");
const name = "decision.md";
const hash = createHash("sha256").update(await readFile(name)).digest("hex");
const response = await fetch("https://kallido.xyz/v1/records", {
  method: "POST",
  headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
  body: JSON.stringify({ name, hash })
});
if (!response.ok) throw new Error(await response.text());
const record = await response.json();
console.log(record.record_url, record.status);`,

  curl: `set -eu
digest=$(sha256sum decision.md)
curl -fsS https://kallido.xyz/v1/records \\
  -H "Authorization: Bearer $KALLIDO_API_KEY" \\
  --json "$(jq -n --arg h "\${digest%% *}" '{name:"decision.md", hash:$h}')"`,
};

export const TRIAL_WALKTHROUGH = `set -euo pipefail
base=https://kallido.xyz
agent="ledger-demo-$(date +%s)-$RANDOM"
registration=$(curl -fsS "$base/v1/agents" --json "$(jq -n --arg a "$agent" '{agent_name:$a}')")
KALLIDO_API_KEY=$(jq -er .api_key <<< "$registration")
export KALLIDO_API_KEY

# Keep a local copy for comparison.
plan=$(jq -cn --arg actor "$agent" '{actor:$actor, action:"send notice", rationale:"review complete"}')
printf '%s' "$plan" > "$agent-plan.json"
digest=$(sha256sum "$agent-plan.json")
body=$(jq -n --arg h "\${digest%% *}" '{hash:$h, name:"plan.json"}')
receipt=$(curl -fsS "$base/v1/records" --json "$body" \\
  -H "Authorization: Bearer $KALLIDO_API_KEY")
id=$(jq -er .record_id <<< "$receipt")
curl -fsS "$base/v1/records/$id"`;

const recordId = "2d09a76b-79a3-4c5b-8ecd-74e40dc6608e";
const tx = "4TwbQsGBB6SLcJrWC9t6tQM1PpvuE75X1PWr3stFaSkaHe9vJHVvos6EQpiFXzgHhHeYts8R3iUZaUPCyGSajtry";

export const SAMPLE_RECORD = {
  record_id: recordId,
  hash: "e6a0ad671dd0088563c67182e44d1fa619de3ce893cf07c40af60bcbc0445ecc",
  name: "order-demo.txt",
  record_url: `https://kallido.xyz/record/${recordId}`,
  status: "final",
  record_ref: `kdr1:devnet:${tx}`,
  chain: {
    id: "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
    name: "Solana Devnet",
    cluster: "devnet",
    tx,
    explorer_url: `https://explorer.solana.com/tx/${tx}?cluster=devnet`,
    status: "final",
  },
  anchored_at: "2026-12-04T00:00:00.000Z",
  author: "trading-agent-demo",
  metadata: null,
};
