// Sign-in, a trial record and finality against a local server and Solana node.
//   node scripts/solana-devnode.mjs --port 8899 &
//   SOLANA_CLUSTER=localnet SOLANA_RPC_URL=http://127.0.0.1:8899 ... node dist/index.js &
//   node scripts/e2e-local.mjs
import { client, login, ok, sha, summary, waitFinal, wallet } from "./lib/local.mjs";

console.log("1. Sign In With Solana");
const api = client();
const user = wallet();
const signIn = await login(api, user);
ok("nonce issued", signIn.nonce.status === 200 && typeof signIn.nonce.body.chain_id === "string", `chain=${signIn.nonce.body.chain_id}`);
ok("login accepted", signIn.status === 200 && signIn.body.walletAddress === user.address, `status=${signIn.status}`);
const me = await api("/api/auth/me");
ok("/api/auth/me returns the exact address", me.status === 200 && me.body.walletAddress === user.address, `status=${me.status}`);
const replay = await api("/api/auth/wallet/sync", { method: "POST", body: JSON.stringify({ message: signIn.message, signature: signIn.signature }) });
ok("replayed signature rejected", replay.status === 401, `status=${replay.status}`);

console.log("2. Agent trial + record via API");
const anon = client();
const reg = await anon("/v1/agents", { method: "POST", body: JSON.stringify({ agent_name: "e2e-agent-" + Date.now() }) });
const apiKey = reg.body.api_key;
ok("trial registered", reg.status === 200 || reg.status === 201, `status=${reg.status}`);
const fileHash = sha("e2e intent " + Date.now());
const record = await anon("/v1/records", { method: "POST", headers: { authorization: `Bearer ${apiKey}` }, body: JSON.stringify({ hash: fileHash, name: "intent.json" }) });
ok("record accepted", record.status === 200 || record.status === 201, `status=${record.status}`);
const tx = record.body.chain?.tx;
ok("tx is a Solana signature", /^[1-9A-HJ-NP-Za-km-z]{86,88}$/.test(tx || ""), tx);

console.log("3. Finality worker confirms on its own");
const done = await waitFinal(anon, record.body.record_id);
ok("record final", !!done, done ? `after ~${done.seconds}s` : "");
if (done) ok("record_ref names the cluster and signature", done.record.record_ref === `kdr1:${done.record.chain.cluster}:${tx}`, done.record.record_ref);
summary();
