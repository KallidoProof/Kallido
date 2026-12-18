import {
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createNoopSigner,
  createTransactionMessage,
  getTransactionEncoder,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  type Blockhash,
} from "@solana/kit";
import {
  findAssociatedTokenPda,
  getCreateAssociatedTokenIdempotentInstruction,
  getTransferCheckedInstruction,
} from "@solana-program/token";
import bs58 from "bs58";
import { getActiveWallet, getChainConfig, getWalletAccount, isUserRejection, standardChain } from "@/lib/solanaWallet";

export type KallidoQuoteInfo = Record<"token" | "price_kallido" | "receiver_address" | "token_program", string>
  & Record<"decimals" | "kallido_usd_rate", number>;

type PaymentStage = "quote" | "wallet" | "network" | "account" | "rejected" | "send" | "receipt";
export class KallidoPaymentError extends Error {
  constructor(readonly stage: PaymentStage, message: string) {
    super(message);
    this.name = "KallidoPaymentError";
  }
}

export async function fetchKallidoQuote(): Promise<{ priceUsd: number; kallido: KallidoQuoteInfo }> {
  const r = await fetch("/v1/pricing", { credentials: "include" });
  if (!r.ok) throw new KallidoPaymentError("quote", "Could not load the current price.");
  const body = await r.json();
  if (!body?.kallido?.available) {
    throw new KallidoPaymentError("quote", body?.kallido?.reason ? `$KALLIDO price unavailable: ${body.kallido.reason}` : "$KALLIDO payments are not available yet.");
  }
  return { priceUsd: body.price_usd, kallido: body.kallido as KallidoQuoteInfo };
}

export function formatKallido(baseUnits: string, decimals: number): string {
  const v = BigInt(baseUnits);
  const d = 10n ** BigInt(decimals);
  const whole = v / d;
  const frac = (v % d).toString().padStart(decimals, "0").slice(0, 4).replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole.toString();
}

/** Unsigned transfer: create the treasury token account if missing, then TransferChecked from the payer. */
export async function buildKallidoTransfer(payer: string, quote: KallidoQuoteInfo, blockhash: { blockhash: string; last_valid_block_height: number }) {
  const owner = createNoopSigner(address(payer));
  const mint = address(quote.token);
  const tokenProgram = address(quote.token_program);
  const treasury = address(quote.receiver_address);
  const [source] = await findAssociatedTokenPda({ owner: owner.address, mint, tokenProgram });
  const [destination] = await findAssociatedTokenPda({ owner: treasury, mint, tokenProgram });
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(owner, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash({
      blockhash: blockhash.blockhash as Blockhash,
      lastValidBlockHeight: BigInt(blockhash.last_valid_block_height),
    }, m),
    (m) => appendTransactionMessageInstructions([
      getCreateAssociatedTokenIdempotentInstruction({ payer: owner, ata: destination, owner: treasury, mint, tokenProgram }),
      getTransferCheckedInstruction(
        { source, mint, destination, authority: owner, amount: BigInt(quote.price_kallido), decimals: quote.decimals },
        { programAddress: tokenProgram },
      ),
    ], m),
  );
  return Uint8Array.from(getTransactionEncoder().encode(compileTransaction(message)) as unknown as ArrayLike<number>);
}

async function signatureStatus(signature: string): Promise<"ok" | "failed" | null> {
  const r = await fetch(`/v1/chain/signature/${encodeURIComponent(signature)}`, { credentials: "include" }).catch(() => null);
  if (!r?.ok) return null;
  const body = await r.json().catch(() => null) as { status?: string } | null;
  return body?.status === "confirmed" || body?.status === "finalized" ? "ok" : body?.status === "failed" ? "failed" : null;
}

export async function payKallido(expectedWallet: string, quote: KallidoQuoteInfo, onStep?: (step: string) => void): Promise<string> {
  const entry = await getActiveWallet();
  if (!entry) throw new KallidoPaymentError("wallet", "Reconnect your wallet before paying.");
  const sender = entry.wallet.features["solana:signAndSendTransaction"];
  if (!sender) throw new KallidoPaymentError("wallet", `${entry.info.name} cannot send transactions from this site.`);

  const account = await getWalletAccount(entry, expectedWallet);
  if (!account) {
    throw new KallidoPaymentError("account", `Select the account ${expectedWallet.slice(0, 4)}…${expectedWallet.slice(-4)} to pay from the account used for sign-in.`);
  }

  const chain = await getChainConfig();
  const latest = await fetch("/v1/chain/blockhash", { credentials: "include" }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (!latest?.blockhash) throw new KallidoPaymentError("network", "Solana is not reachable right now. Try again in a moment.");

  const transaction = await buildKallidoTransfer(expectedWallet, quote, latest);
  onStep?.(`Confirm the payment of ${formatKallido(quote.price_kallido, quote.decimals)} KALLIDO in your wallet…`);
  let signature: string;
  try {
    const [result] = await sender.signAndSendTransaction({ account, transaction, chain: standardChain(chain.cluster) });
    signature = bs58.encode(result.signature);
  } catch (e) {
    if (isUserRejection(e)) throw new KallidoPaymentError("rejected", "You declined the transfer. No payment was submitted.");
    throw new KallidoPaymentError("send", "Transfer submission failed. Check the $KALLIDO balance and a little SOL for the network fee.");
  }

  onStep?.("Waiting for Solana to confirm the payment…");
  for (let i = 0; i < 60; i++) {
    const status = await signatureStatus(signature);
    if (status === "ok") return signature;
    if (status === "failed") throw new KallidoPaymentError("receipt", "Solana rejected the transfer. Only the network fee was spent.");
    await new Promise((r) => setTimeout(r, 1000));
  }
  return signature;
}
