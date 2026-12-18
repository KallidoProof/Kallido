#!/usr/bin/env node
/**
 * Local Solana node for development and tests.
 *
 * Speaks the Solana JSON-RPC methods Kallido uses, accepts real wire-format transactions,
 * verifies their ed25519 signatures and executes the programs Kallido relies on:
 * System (transfer), Memo, Compute Budget, SPL Token, Token-2022 (Transfer, TransferChecked, MintTo)
 * and the Associated Token Account program. Slots advance every SLOT_MS; a transaction is
 * "confirmed" one slot after it lands and "finalized" FINALIZE_SLOTS later.
 *
 *   node scripts/solana-devnode.mjs --port 8899
 *
 * Extra methods for test setup (not part of the Solana API):
 *   devnode_createMint [mint, decimals, tokenProgram]
 *   devnode_mintTo     [owner, mint, amount]          -> associated token account address
 *   devnode_setBondingCurve [mint, virtualSol, virtualToken, complete]
 *   devnode_reset      []
 */
import http from "node:http";
import crypto from "node:crypto";
import bs58 from "bs58";
import {
  address,
  getAddressEncoder,
  getCompiledTransactionMessageDecoder,
  getProgramDerivedAddress,
  getTransactionDecoder,
} from "@solana/kit";

const SYSTEM = "11111111111111111111111111111111";
const MEMO = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
const MEMO_V1 = "Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo";
const COMPUTE_BUDGET = "ComputeBudget111111111111111111111111111111";
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS5EPFLC1PHnBqCXEpPxuEb";
const ATA = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const PUMP = "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P";
const TOKEN_ACCOUNT_RENT = 2_039_280n;
const FEE_PER_SIGNATURE = 5_000n;

const args = Object.fromEntries(process.argv.slice(2).join(" ").split("--").filter(Boolean).map((part) => {
  const [key, ...rest] = part.trim().split(/\s+/);
  return [key, rest.join(" ") || "true"];
}));
const PORT = Number(args.port || process.env.DEVNODE_PORT || 8899);
const SLOT_MS = Number(args["slot-ms"] || process.env.DEVNODE_SLOT_MS || 400);
const FINALIZE_SLOTS = Number(args["finalize-slots"] || process.env.DEVNODE_FINALIZE_SLOTS || 3);

let state;
function reset() {
  state = {
    slot: 1,
    blockHeight: 1,
    /** address -> { lamports: bigint, owner: string, data?: Uint8Array } */
    accounts: new Map(),
    /** mint -> { decimals, program, supply: bigint } */
    mints: new Map(),
    /** token account -> { mint, owner, amount: bigint, program } */
    tokens: new Map(),
    /** blockhash -> last valid block height */
    blockhashes: new Map(),
    /** signature -> landed transaction */
    txs: new Map(),
  };
  issueBlockhash();
}

function issueBlockhash() {
  const hash = bs58.encode(crypto.createHash("sha256").update(`devnode:${state.slot}:${Math.random()}`).digest());
  state.blockhashes.set(hash, state.blockHeight + 150);
  state.latest = hash;
  return hash;
}

reset();
setInterval(() => {
  state.slot += 1;
  state.blockHeight += 1;
  issueBlockhash();
  for (const [hash, lastValid] of state.blockhashes) if (lastValid < state.blockHeight) state.blockhashes.delete(hash);
}, SLOT_MS).unref();

const account = (key) => state.accounts.get(key) ?? { lamports: 0n, owner: SYSTEM };
const u64 = (bytes, offset) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getBigUint64(offset, true);

async function ataFor(owner, mint, program) {
  const encoder = getAddressEncoder();
  const [pda] = await getProgramDerivedAddress({
    programAddress: address(ATA),
    seeds: [encoder.encode(address(owner)), encoder.encode(address(program)), encoder.encode(address(mint))],
  });
  return pda;
}

class ProgramError extends Error {
  constructor(index, error) {
    super(typeof error === "string" ? error : JSON.stringify(error));
    this.index = index;
    this.error = error;
  }
}

function tokenBalances(keys, tokens) {
  const out = [];
  keys.forEach((key, accountIndex) => {
    const t = tokens.get(key);
    if (!t) return;
    const mint = state.mints.get(t.mint);
    const decimals = mint?.decimals ?? 0;
    const ui = Number(t.amount) / 10 ** decimals;
    out.push({
      accountIndex, mint: t.mint, owner: t.owner, programId: t.program,
      uiTokenAmount: { amount: t.amount.toString(), decimals, uiAmount: ui, uiAmountString: String(ui) },
    });
  });
  return out;
}

async function execute(message, signers) {
  const keys = message.staticAccounts;
  const { numSignerAccounts, numReadonlySignerAccounts, numReadonlyNonSignerAccounts } = message.header;
  const writable = (i) => i < numSignerAccounts
    ? i < numSignerAccounts - numReadonlySignerAccounts
    : i < keys.length - numReadonlyNonSignerAccounts;
  const isSigner = (i) => i < numSignerAccounts && signers.has(keys[i]);

  const accounts = new Map([...state.accounts].map(([k, v]) => [k, { ...v }]));
  const tokens = new Map([...state.tokens].map(([k, v]) => [k, { ...v }]));
  const get = (key) => accounts.get(key) ?? { lamports: 0n, owner: SYSTEM };
  const logs = [];

  for (const [index, ix] of message.instructions.entries()) {
    const program = keys[ix.programAddressIndex];
    const accs = (ix.accountIndices ?? []).map((i) => ({ key: keys[i], signer: isSigner(i), writable: writable(i) }));
    const data = Uint8Array.from(ix.data ?? []);
    logs.push(`Program ${program} invoke [1]`);
    const fail = (error) => { logs.push(`Program ${program} failed: ${JSON.stringify(error)}`); throw new ProgramError(index, error); };

    if (program === COMPUTE_BUDGET) {
      // Limits and priority fees do not change execution here.
    } else if (program === SYSTEM) {
      const kind = data.length >= 4 ? new DataView(data.buffer, data.byteOffset).getUint32(0, true) : -1;
      if (kind !== 2) fail("InvalidInstructionData");
      const [from, to] = accs;
      const lamports = u64(data, 4);
      if (!from?.signer) fail("MissingRequiredSignature");
      const source = get(from.key);
      if (source.lamports < lamports) fail({ Custom: 1 });
      accounts.set(from.key, { ...source, lamports: source.lamports - lamports });
      const target = get(to.key);
      accounts.set(to.key, { ...target, lamports: target.lamports + lamports });
    } else if (program === MEMO || program === MEMO_V1) {
      for (const acc of accs) {
        if (!acc.signer) fail("MissingRequiredSignature");
        logs.push(`Program log: Signed by ${acc.key}`);
      }
      let text;
      try { text = new TextDecoder("utf-8", { fatal: true }).decode(data); } catch { fail("InvalidInstructionData"); }
      logs.push(`Program log: Memo (len ${data.length}): ${JSON.stringify(text)}`);
    } else if (program === TOKEN || program === TOKEN_2022) {
      const kind = data[0];
      if (kind === 12 || kind === 3) {
        const [source, a1, a2, a3] = accs;
        const [mintKey, dest, authority] = kind === 12 ? [a1.key, a2, a3] : [null, a1, a2];
        const amount = u64(data, 1);
        const from = tokens.get(source.key);
        const to = tokens.get(dest.key);
        if (!from || !to || from.program !== program || to.program !== program) fail("InvalidAccountData");
        if (mintKey && (from.mint !== mintKey || data[9] !== state.mints.get(mintKey)?.decimals)) fail({ Custom: 18 });
        if (from.mint !== to.mint) fail({ Custom: 3 });
        if (!authority?.signer || authority.key !== from.owner) fail({ Custom: 4 });
        if (from.amount < amount) fail({ Custom: 1 });
        from.amount -= amount;
        to.amount += amount;
        logs.push(`Program log: Instruction: ${kind === 12 ? "TransferChecked" : "Transfer"}`);
      } else {
        fail("InvalidInstructionData");
      }
    } else if (program === ATA) {
      const idempotent = data[0] === 1;
      const [payer, ata, owner, mint, , tokenProgram] = accs;
      const expected = await ataFor(owner.key, mint.key, tokenProgram.key);
      if (ata.key !== expected) fail("InvalidSeeds");
      if (tokens.has(ata.key)) {
        if (!idempotent) fail({ Custom: 0 });
      } else {
        if (!payer?.signer) fail("MissingRequiredSignature");
        const funder = get(payer.key);
        if (funder.lamports < TOKEN_ACCOUNT_RENT) fail({ Custom: 1 });
        accounts.set(payer.key, { ...funder, lamports: funder.lamports - TOKEN_ACCOUNT_RENT });
        accounts.set(ata.key, { lamports: TOKEN_ACCOUNT_RENT, owner: tokenProgram.key });
        tokens.set(ata.key, { mint: mint.key, owner: owner.key, amount: 0n, program: tokenProgram.key });
        logs.push("Program log: Create");
      }
    } else {
      fail("ProgramAccountNotFound");
    }
    logs.push(`Program ${program} success`);
  }
  return { accounts, tokens, logs };
}

async function sendTransaction(wireBase64) {
  const bytes = Uint8Array.from(Buffer.from(wireBase64, "base64"));
  const tx = getTransactionDecoder().decode(bytes);
  const message = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
  const keys = message.staticAccounts;
  const signatureList = Object.entries(tx.signatures);
  if (!signatureList.length) throw rpcError(-32002, "Transaction has no signatures");

  const signers = new Set();
  for (const [key, signature] of signatureList) {
    if (!signature) throw rpcError(-32003, "Transaction did not pass signature verification");
    const pub = crypto.createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: Buffer.from(bs58.decode(key)).toString("base64url") }, format: "jwk" });
    if (!crypto.verify(null, Buffer.from(tx.messageBytes), pub, Buffer.from(signature))) {
      throw rpcError(-32003, "Transaction did not pass signature verification");
    }
    signers.add(key);
  }
  const firstSignature = bs58.encode(Uint8Array.from(signatureList[0][1]));
  if (state.txs.has(firstSignature)) throw rpcError(-32002, "This transaction has already been processed");
  if (!state.blockhashes.has(message.lifetimeToken)) throw rpcError(-32002, "Transaction simulation failed: Blockhash not found");

  const feePayer = keys[0];
  const fee = FEE_PER_SIGNATURE * BigInt(signatureList.length);
  const payer = account(feePayer);
  if (payer.lamports < fee) throw rpcError(-32002, "Transaction simulation failed: Attempt to debit an account but found no record of a prior credit.");

  const preBalances = keys.map((key) => account(key).lamports);
  const preTokenBalances = tokenBalances(keys, state.tokens);
  let err = null;
  let logs = [];
  try {
    const result = await execute(message, signers);
    state.accounts = result.accounts;
    state.tokens = result.tokens;
    logs = result.logs;
  } catch (error) {
    if (!(error instanceof ProgramError)) throw error;
    err = { InstructionError: [error.index, error.error] };
    logs = [`Program failed: ${error.message}`];
  }
  const charged = account(feePayer);
  state.accounts.set(feePayer, { ...charged, lamports: charged.lamports - fee });

  state.txs.set(firstSignature, {
    slot: state.slot,
    blockTime: Math.floor(Date.now() / 1000),
    signatures: signatureList.map(([, s]) => bs58.encode(Uint8Array.from(s))),
    message,
    fee,
    err,
    logs,
    preBalances,
    postBalances: keys.map((key) => account(key).lamports),
    preTokenBalances,
    postTokenBalances: tokenBalances(keys, state.tokens),
  });
  return firstSignature;
}

function commitmentOf(tx) {
  if (state.slot >= tx.slot + FINALIZE_SLOTS) return "finalized";
  if (state.slot > tx.slot) return "confirmed";
  return "processed";
}

const RANK = { processed: 0, confirmed: 1, finalized: 2 };

function renderTransaction(tx, encoding) {
  const m = tx.message;
  const keys = m.staticAccounts;
  const { numSignerAccounts, numReadonlySignerAccounts, numReadonlyNonSignerAccounts } = m.header;
  const writable = (i) => i < numSignerAccounts ? i < numSignerAccounts - numReadonlySignerAccounts : i < keys.length - numReadonlyNonSignerAccounts;
  const instructions = m.instructions.map((ix) => ({
    programIdIndex: ix.programAddressIndex,
    accounts: ix.accountIndices ?? [],
    data: bs58.encode(Uint8Array.from(ix.data ?? [])),
    stackHeight: null,
  }));
  const parsed = encoding === "jsonParsed";
  return {
    slot: tx.slot,
    blockTime: tx.blockTime,
    version: m.version === "legacy" ? "legacy" : 0,
    meta: {
      err: tx.err,
      status: tx.err ? { Err: tx.err } : { Ok: null },
      fee: Number(tx.fee),
      preBalances: tx.preBalances.map(Number),
      postBalances: tx.postBalances.map(Number),
      preTokenBalances: tx.preTokenBalances,
      postTokenBalances: tx.postTokenBalances,
      logMessages: tx.logs,
      innerInstructions: [],
      loadedAddresses: { writable: [], readonly: [] },
      rewards: [],
      computeUnitsConsumed: 0,
    },
    transaction: {
      signatures: tx.signatures,
      message: {
        accountKeys: parsed
          ? keys.map((pubkey, i) => ({ pubkey, signer: i < numSignerAccounts, writable: writable(i), source: "transaction" }))
          : keys,
        header: { numRequiredSignatures: numSignerAccounts, numReadonlySignedAccounts: numReadonlySignerAccounts, numReadonlyUnsignedAccounts: numReadonlyNonSignerAccounts },
        recentBlockhash: m.lifetimeToken,
        instructions: parsed
          ? instructions.map((ix) => ({ programId: keys[ix.programIdIndex], accounts: ix.accounts.map((i) => keys[i]), data: ix.data, stackHeight: null }))
          : instructions,
        addressTableLookups: [],
      },
    },
  };
}

function rpcError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function accountInfo(key, encoding) {
  const mint = state.mints.get(key);
  const token = state.tokens.get(key);
  const acc = state.accounts.get(key);
  if (!acc && !mint && !token) return null;
  const base = { lamports: Number(acc?.lamports ?? 1_461_600n), owner: acc?.owner ?? mint?.program ?? SYSTEM, executable: false, rentEpoch: 0, space: acc?.data?.length ?? 0 };
  if (encoding === "jsonParsed" && mint) {
    return { ...base, owner: mint.program, data: { program: mint.program === TOKEN_2022 ? "spl-token-2022" : "spl-token", parsed: { type: "mint", info: { decimals: mint.decimals, supply: mint.supply.toString(), isInitialized: true, mintAuthority: null, freezeAuthority: null } }, space: 82 } };
  }
  if (encoding === "jsonParsed" && token) {
    return { ...base, owner: token.program, data: tokenParsed(token), space: 165 };
  }
  return { ...base, data: [Buffer.from(acc?.data ?? new Uint8Array()).toString("base64"), "base64"] };
}

function tokenParsed(t) {
  const decimals = state.mints.get(t.mint)?.decimals ?? 0;
  const ui = Number(t.amount) / 10 ** decimals;
  return {
    program: t.program === TOKEN_2022 ? "spl-token-2022" : "spl-token",
    parsed: { type: "account", info: { mint: t.mint, owner: t.owner, state: "initialized", isNative: false, tokenAmount: { amount: t.amount.toString(), decimals, uiAmount: ui, uiAmountString: String(ui) } } },
    space: 165,
  };
}

const methods = {
  getHealth: () => "ok",
  getVersion: () => ({ "solana-core": "devnode", "feature-set": 0 }),
  getGenesisHash: () => "DevnodeGenesis1111111111111111111111111111",
  getSlot: () => state.slot,
  getBlockHeight: () => state.blockHeight,
  getLatestBlockhash: () => ({ context: { slot: state.slot }, value: { blockhash: state.latest, lastValidBlockHeight: state.blockHeight + 150 } }),
  isBlockhashValid: ([hash]) => ({ context: { slot: state.slot }, value: state.blockhashes.has(hash) }),
  getMinimumBalanceForRentExemption: ([size]) => Number(890_880n + BigInt(size ?? 0) * 6_960n),
  getFeeForMessage: () => ({ context: { slot: state.slot }, value: Number(FEE_PER_SIGNATURE) }),
  getBalance: ([key]) => ({ context: { slot: state.slot }, value: Number(account(key).lamports) }),
  requestAirdrop: ([key, lamports]) => {
    const acc = account(key);
    state.accounts.set(key, { ...acc, lamports: acc.lamports + BigInt(lamports) });
    return bs58.encode(crypto.randomBytes(64));
  },
  getAccountInfo: ([key, config]) => ({ context: { slot: state.slot }, value: accountInfo(key, config?.encoding ?? "base64") }),
  getTokenAccountBalance: ([key]) => {
    const t = state.tokens.get(key);
    if (!t) throw rpcError(-32602, "Invalid param: could not find account");
    const decimals = state.mints.get(t.mint)?.decimals ?? 0;
    const ui = Number(t.amount) / 10 ** decimals;
    return { context: { slot: state.slot }, value: { amount: t.amount.toString(), decimals, uiAmount: ui, uiAmountString: String(ui) } };
  },
  getTokenAccountsByOwner: ([owner, filter]) => ({
    context: { slot: state.slot },
    value: [...state.tokens].filter(([, t]) => t.owner === owner && (!filter?.mint || t.mint === filter.mint) && (!filter?.programId || t.program === filter.programId))
      .map(([pubkey, t]) => ({ pubkey, account: { lamports: Number(TOKEN_ACCOUNT_RENT), owner: t.program, executable: false, rentEpoch: 0, space: 165, data: tokenParsed(t) } })),
  }),
  sendTransaction: async ([wire, config]) => {
    const encoding = config?.encoding ?? "base58";
    const base64 = encoding === "base64" ? wire : Buffer.from(bs58.decode(wire)).toString("base64");
    return sendTransaction(base64);
  },
  simulateTransaction: () => ({ context: { slot: state.slot }, value: { err: null, logs: [], accounts: null, unitsConsumed: 0 } }),
  getSignatureStatuses: ([signatures]) => ({
    context: { slot: state.slot },
    value: signatures.map((signature) => {
      const tx = state.txs.get(signature);
      if (!tx) return null;
      const confirmationStatus = commitmentOf(tx);
      return { slot: tx.slot, confirmations: confirmationStatus === "finalized" ? null : state.slot - tx.slot, err: tx.err, status: tx.err ? { Err: tx.err } : { Ok: null }, confirmationStatus };
    }),
  }),
  getTransaction: ([signature, config]) => {
    const tx = state.txs.get(signature);
    if (!tx) return null;
    const wanted = config?.commitment ?? "finalized";
    if (RANK[commitmentOf(tx)] < RANK[wanted === "processed" ? "confirmed" : wanted]) return null;
    return renderTransaction(tx, config?.encoding ?? "json");
  },
  devnode_createMint: ([mint, decimals = 6, program = TOKEN_2022]) => {
    state.mints.set(mint, { decimals: Number(decimals), program, supply: 0n });
    state.accounts.set(mint, { lamports: 1_461_600n, owner: program });
    return mint;
  },
  devnode_mintTo: async ([owner, mint, amount]) => {
    const info = state.mints.get(mint);
    if (!info) throw rpcError(-32602, "Unknown mint");
    const ata = await ataFor(owner, mint, info.program);
    const current = state.tokens.get(ata) ?? { mint, owner, amount: 0n, program: info.program };
    state.tokens.set(ata, { ...current, amount: current.amount + BigInt(amount) });
    state.accounts.set(ata, { lamports: TOKEN_ACCOUNT_RENT, owner: info.program });
    info.supply += BigInt(amount);
    return ata;
  },
  devnode_setBondingCurve: async ([mint, virtualSol, virtualToken, complete = false]) => {
    const [curve] = await getProgramDerivedAddress({ programAddress: address(PUMP), seeds: ["bonding-curve", getAddressEncoder().encode(address(mint))] });
    const data = new Uint8Array(81);
    const view = new DataView(data.buffer);
    data.set([0x17, 0xb7, 0xf8, 0x37, 0x60, 0xd8, 0xac, 0x60]);
    view.setBigUint64(8, BigInt(virtualToken), true);
    view.setBigUint64(16, BigInt(virtualSol), true);
    view.setBigUint64(24, BigInt(virtualToken), true);
    view.setBigUint64(32, BigInt(virtualSol), true);
    view.setBigUint64(40, 1_000_000_000_000_000n, true);
    data[48] = complete ? 1 : 0;
    state.accounts.set(curve, { lamports: 1_000_000n, owner: PUMP, data });
    return curve;
  },
  devnode_reset: () => { reset(); return true; },
};

const toJson = (value) => JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? Number(v) : v));

async function handle(call) {
  const method = methods[call?.method];
  if (!method) return { jsonrpc: "2.0", id: call?.id ?? null, error: { code: -32601, message: "Method not found" } };
  try {
    return { jsonrpc: "2.0", id: call.id, result: await method(call.params ?? []) };
  } catch (error) {
    return { jsonrpc: "2.0", id: call.id, error: { code: error.code ?? -32603, message: error.message } };
  }
}

const server = http.createServer((req, res) => {
  const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type, solana-client", "Access-Control-Allow-Methods": "POST, OPTIONS" };
  if (req.method === "OPTIONS") { res.writeHead(204, cors); return res.end(); }
  if (req.method !== "POST") { res.writeHead(405, cors); return res.end(); }
  let body = "";
  req.on("data", (chunk) => { body += chunk; });
  req.on("end", async () => {
    let payload;
    try { payload = JSON.parse(body); } catch { res.writeHead(400, cors); return res.end(); }
    const reply = Array.isArray(payload) ? await Promise.all(payload.map(handle)) : await handle(payload);
    res.writeHead(200, { ...cors, "Content-Type": "application/json" });
    res.end(toJson(reply));
  });
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`Solana devnode listening on http://127.0.0.1:${PORT} (slot ${SLOT_MS} ms, finalized after ${FINALIZE_SLOTS} slots)`);
});
