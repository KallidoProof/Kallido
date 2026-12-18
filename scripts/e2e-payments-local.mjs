// $KALLIDO payments on the website and through ACP, against a local server and
// scripts/solana-devnode.mjs. The server and this script share KALLIDO_MINT and
// KALLIDO_TREASURY_ADDRESS; use fixed pricing so the quote is predictable:
//   KALLIDO_PRICE_MODE=fixed KALLIDO_FIXED_USD=0.002  → 5 KALLIDO per $0.01 record
import {
  address, appendTransactionMessageInstructions, createKeyPairSignerFromBytes, createTransactionMessage,
  getBase64EncodedWireTransaction, getSignatureFromTransaction, pipe, setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash, signTransactionMessageWithSigners,
} from "@solana/kit";
import { getTransferSolInstruction } from "@solana-program/system";
import { findAssociatedTokenPda, getCreateAssociatedTokenIdempotentInstruction, getTransferCheckedInstruction } from "@solana-program/token";
import { client, login, ok, rpc, settled, sha, summary, waitFinal, wallet } from "./lib/local.mjs";

const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS5EPFLC1PHnBqCXEpPxuEb";
const MINT = process.env.KALLIDO_MINT;
const TREASURY = process.env.KALLIDO_TREASURY_ADDRESS;
if (!MINT || !TREASURY) throw new Error("Set KALLIDO_MINT and KALLIDO_TREASURY_ADDRESS to the values the server uses.");
const DECIMALS = 6;
const units = (kallido) => BigInt(Math.round(kallido * 10 ** DECIMALS));
await rpc("devnode_createMint", [MINT, DECIMALS, TOKEN_2022]);

async function newUser() {
  const w = wallet();
  await rpc("requestAirdrop", [w.address, 1_000_000_000]);
  await rpc("devnode_mintTo", [w.address, MINT, String(units(1000))]);
  return w;
}

async function send(w, instructions) {
  const signer = await createKeyPairSignerFromBytes(w.secretKey);
  const { value: blockhash } = await rpc("getLatestBlockhash");
  const signed = await signTransactionMessageWithSigners(pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(signer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: blockhash.blockhash, lastValidBlockHeight: BigInt(blockhash.lastValidBlockHeight) }, m),
    (m) => appendTransactionMessageInstructions(instructions(signer), m),
  ));
  await rpc("sendTransaction", [getBase64EncodedWireTransaction(signed), { encoding: "base64" }]);
  const signature = getSignatureFromTransaction(signed);
  await settled(signature);
  return signature;
}

async function pay(w, amount) {
  const mint = address(MINT), tokenProgram = address(TOKEN_2022);
  const [source] = await findAssociatedTokenPda({ owner: address(w.address), mint, tokenProgram });
  const [destination] = await findAssociatedTokenPda({ owner: address(TREASURY), mint, tokenProgram });
  return send(w, (signer) => [
    getCreateAssociatedTokenIdempotentInstruction({ payer: signer, ata: destination, owner: address(TREASURY), mint, tokenProgram }),
    getTransferCheckedInstruction({ source, mint, destination, authority: signer, amount, decimals: DECIMALS }, { programAddress: tokenProgram }),
  ]);
}

const record = (api, fileHash, paymentTxHash) => api("/api/anchors", { method: "POST", body: JSON.stringify({
  name: "contract.pdf", hash: fileHash, fileType: "pdf", fileSize: 10, author: "Alice", ...(paymentTxHash ? { paymentTxHash } : {}),
}) });
const signature = /^[1-9A-HJ-NP-Za-km-z]{86,88}$/;

console.log("A. Website: pay $KALLIDO from the signed-in wallet");
const alice = await newUser();
const api = client();
ok("login", (await login(api, alice)).status === 200);
const price = BigInt((await api("/v1/pricing")).body.kallido.price_kallido);
ok("price = 5 KALLIDO", price === units(5), `price=${price}`);
ok("no payment → 402", (await record(api, sha("a0" + Date.now()))).status === 402);
const p1 = await pay(alice, price);
const c1 = await record(api, sha("a1" + Date.now()), p1);
ok("paid → 201 + record transaction", c1.status === 201 && signature.test(c1.body.txHash || ""), `status=${c1.status} ${JSON.stringify(c1.body).slice(0, 160)}`);
ok("payment transaction ≠ record transaction", c1.body.txHash !== p1);
// A wallet's records stay private until it opts into a public profile, so read the owner's own list.
async function ownRecordConfirmed(id) {
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    const list = await api("/api/anchors");
    const row = Array.isArray(list.body) ? list.body.find((a) => a.id === id) : null;
    if (row?.chainStatus === "confirmed") return i + 1;
  }
  return null;
}
const final1 = c1.body.id ? await ownRecordConfirmed(c1.body.id) : null;
ok("record final on Solana", !!final1, final1 ? `after ~${final1}s` : "");
ok("same payment reused for another file → 409", (await record(api, sha("a2" + Date.now()), p1)).status === 409);
const cu = await record(api, sha("a3" + Date.now()), await pay(alice, units(1)));
ok("underpaid (1 of 5 KALLIDO) → 402", cu.status === 402 && /Insufficient/i.test(JSON.stringify(cu.body)), JSON.stringify(cu.body).slice(0, 120));
ok("4.6 KALLIDO (within 10% tolerance) → 201", (await record(api, sha("a4" + Date.now()), await pay(alice, units(4.6)))).status === 201);
const bob = await newUser();
const stolen = await record(api, sha("a5" + Date.now()), await pay(bob, price));
ok("someone else's payment → 403", stolen.status === 403, `status=${stolen.status}`);
const solOnly = await send(alice, (signer) => [getTransferSolInstruction({ source: signer, destination: address(TREASURY), amount: 10_000_000n })]);
ok("plain SOL transfer is not a KALLIDO payment → 402", (await record(api, sha("a6" + Date.now()), solOnly)).status === 402);

console.log("B. ACP: agent pays $KALLIDO via checkout");
const anon = client();
const reg = await anon("/v1/agents", { method: "POST", body: JSON.stringify({ agent_name: "acp-e2e-" + Date.now() }) });
const auth = { authorization: `Bearer ${reg.body.api_key}` };
const payer = await newUser();
const checkoutMessage = (hash, w) => `Kallido checkout v1\nproduct: anchor\nhash: ${hash}\npayer: ${w.address}`;
const checkout = (hash, w, signer = w) => anon("/v1/commerce/checkout", { method: "POST", headers: auth, body: JSON.stringify({
  product_id: "anchor", inputs: { hash, name: "agent-intent.json", author: "acp-e2e" },
  payer_wallet: w.address, payer_wallet_signature: signer.sign(checkoutMessage(hash, w)),
}) });
const fh = sha("acp" + Date.now());
const co = await checkout(fh, payer);
ok("checkout created", co.status === 201 && co.body.execution?.type === "spl_token_transfer", `status=${co.status} ${JSON.stringify(co.body).slice(0, 220)}`);
const badSig = await checkout(sha("x" + Date.now()), payer, bob);
ok("checkout signed by another wallet → 403", badSig.status === 403, `status=${badSig.status}`);
const acpPay = await pay(payer, BigInt(co.body.execution.amount_base_units));
const confirm = (id, tx) => anon("/v1/commerce/confirm", { method: "POST", headers: auth, body: JSON.stringify({ checkout_id: id, tx_hash: tx }) });
const cf = await confirm(co.body.checkout_id, acpPay);
ok("confirm → 200", cf.status === 200, `status=${cf.status} ${JSON.stringify(cf.body).slice(0, 200)}`);
const acpFinal = cf.body.record_id ? await waitFinal(anon, cf.body.record_id) : null;
ok("ACP record final on Solana", !!acpFinal, acpFinal ? `after ~${acpFinal.seconds}s` : "");
ok("repeat confirm is idempotent (200)", (await confirm(co.body.checkout_id, acpPay)).status === 200);
const early = await pay(payer, units(5));
await new Promise((r) => setTimeout(r, 2500));
const co2 = await checkout(sha("acp2" + Date.now()), payer);
const cf2 = await confirm(co2.body.checkout_id, early);
ok("payment made before the checkout → 402", cf2.status === 402, `status=${cf2.status} ${JSON.stringify(cf2.body).slice(0, 140)}`);
ok("payment already used by another checkout → 409", (await confirm(co2.body.checkout_id, acpPay)).status === 409);
summary();
