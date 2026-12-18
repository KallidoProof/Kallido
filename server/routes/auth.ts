import { sendError } from "../http-error";
import { type Express } from "express";
import crypto from "crypto";
import { db } from "../db";
import { logger } from "../logger";
import { users } from "@shared/schema";
import { getClientIp } from "./helpers";
import { eq } from "drizzle-orm";
import { isWalletAuthenticated, createWalletSession, destroyWalletSession } from "../walletAuth";
import { authRateLimiter } from "../reliability";

function sessionAccount(user: typeof users.$inferSelect) {
  const { registrationIpHash: _ipHash, webhookSecret: _secret, ...account } = user;
  const admins = (process.env.ADMIN_WALLETS || "").split(",").map((wallet) => wallet.trim());
  return { ...account, isAdmin: admins.includes(user.walletAddress) };
}

export function registerAuthRoutes(app: Express) {
  app.get("/v1/chain", async (_req, res) => {
    const sol = await import("../solana");
    const { getKallidoTokenAddress, getKallidoTreasury } = await import("../kallidoPrice");
    const operator = await Promise.resolve(sol.getOperatorSigner()).catch(() => null);
    res.set("Cache-Control", "public, max-age=300").json({
      chain_id: sol.getChainId(),
      cluster: sol.getNetwork(),
      name: sol.getChainName(),
      rpc_url: sol.getPublicRpcUrl(),
      official_rpc_url: sol.getOfficialRpcUrl(),
      explorer_url: sol.getExplorerBaseUrl(),
      memo_program: sol.MEMO_PROGRAM_ID,
      memo_prefix: sol.MEMO_PREFIX,
      // Records count only when this key signed the memo.
      signer_address: operator?.address ?? null,
      kallido_mint: getKallidoTokenAddress(),
      treasury: getKallidoTreasury(),
    });
  });

  // Recent blockhash for wallets that build a payment transaction in the browser.
  app.get("/v1/chain/blockhash", authRateLimiter, async (_req, res) => {
    try {
      const { getRpc } = await import("../solana");
      const { value } = await getRpc().getLatestBlockhash({ commitment: "confirmed" }).send();
      res.set("Cache-Control", "no-store").json({ blockhash: value.blockhash, last_valid_block_height: Number(value.lastValidBlockHeight) });
    } catch {
      sendError(res, 503, { message: "Solana RPC unavailable" });
    }
  });

  // Lets a browser follow its own payment without a direct RPC connection.
  app.get("/v1/chain/signature/:signature", authRateLimiter, async (req, res) => {
    try {
      const { getRpc, isTransactionSignature } = await import("../solana");
      const { signature } = req.params;
      if (!isTransactionSignature(signature)) return sendError(res, 400, { message: "Invalid transaction signature" });
      const { value: [status] } = await getRpc().getSignatureStatuses([signature as never], { searchTransactionHistory: true }).send();
      const state = !status ? "unknown" : status.err !== null ? "failed" : status.confirmationStatus ?? "processed";
      res.set("Cache-Control", "no-store").json({ signature, status: state, slot: status ? Number(status.slot) : null });
    } catch {
      sendError(res, 503, { message: "Solana RPC unavailable" });
    }
  });

  // Step 1 of Sign In With Solana: one-time nonce bound to this session.
  app.get("/api/auth/nonce", authRateLimiter, async (req: any, res) => {
    const { issueSignInNonce } = await import("../walletLogin");
    const { getNetwork } = await import("../solana");
    const { SIGN_IN_STATEMENT } = await import("@shared/signin");
    const nonce = issueSignInNonce(req.session);
    req.session.save(() => {
      res.set("Cache-Control", "no-store").json({ nonce, chain_id: getNetwork(), statement: SIGN_IN_STATEMENT });
    });
  });

  app.post("/api/auth/wallet/sync", authRateLimiter, async (req: any, res) => {
    try {
      const { verifySignIn, SignInError } = await import("../walletLogin");
      let walletAddress: string;
      try {
        walletAddress = await verifySignIn(req.session, req.body?.message, req.body?.signature);
      } catch (e) {
        const reason = e instanceof SignInError ? e.reason : "verification_failed";
        logger.withRequest(req).warn("Wallet sign-in rejected", { reason });
        return sendError(res, 401, { message: "Authentication failed. Please sign in again.", reason });
      }

      if (req.body.walletAddress && String(req.body.walletAddress) !== walletAddress) {
        return sendError(res, 403, { message: "Wallet address mismatch - signed address does not match request" });
      }

      let [user] = await db.select().from(users).where(eq(users.walletAddress, walletAddress));
      if (!user) {
        const regIp = getClientIp(req);
        const regIpHash = crypto.createHash("sha256").update(regIp).digest("hex");
        [user] = await db
          .insert(users)
          .values({
            walletAddress,
            registrationIpHash: regIpHash,
          })
          .returning();
      }

      await createWalletSession(req, walletAddress);
      res.json(sessionAccount(user));
    } catch (error: any) {
      logger.withRequest(req).error("Wallet sync failed", { error: error.message });
      sendError(res, 401, { message: "Authentication failed. Please try again." });
    }
  });

  app.get('/api/auth/me', isWalletAuthenticated, async (req: any, res) => {
    try {
      const walletAddress = req.walletAddress;
      const [user] = await db.select().from(users).where(eq(users.walletAddress, walletAddress));
      
      if (!user) {
        return sendError(res, 404, { message: "User not found" });
      }
      
      res.json(sessionAccount(user));
    } catch (error) {
      logger.withRequest(req).error("Failed to fetch current user");
      sendError(res, 500, { message: "Failed to fetch user" });
    }
  });

  app.post("/api/auth/logout", async (req: any, res) => {
    try {
      const { getAcceptedOrigins } = await import("../walletLogin");
      const allowedOrigins = getAcceptedOrigins();

      const origin = (req.headers.origin as string | undefined) || "";
      const referer = (req.headers.referer as string | undefined) || "";
      const checkHeader = origin || referer;

      if (checkHeader) {
        const originAllowed = allowedOrigins.some(
          (o) => checkHeader === o || checkHeader.startsWith(o + "/")
        );
        if (!originAllowed) {
          logger.withRequest(req).warn("Logout blocked: untrusted origin", {
            origin,
            referer,
          });
          return sendError(res, 403, { message: "Forbidden" });
        }
      }
      if (!req.session?.walletAddress) {
        return res.json({ message: "Already logged out" });
      }
      await destroyWalletSession(req);
      res.json({ message: "Logged out successfully" });
    } catch (error: any) {
      logger.withRequest(req).error("Logout failed");
      sendError(res, 500, { message: "Failed to log out" });
    }
  });
}
