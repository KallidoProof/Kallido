import { isAddressText } from "@shared/chain-format";
import { sendError } from "../http-error";
import { type Express } from "express";
import { db } from "../db";
import { logger } from "../logger";
import { anchors, users, endorsements, FINALITY_SNAPSHOT_VERSION } from "@shared/schema";
import { eq, desc, sql, and, gte, count } from "drizzle-orm";
import { z } from "zod";
import { isWalletAuthenticated } from "../walletAuth";
import { endorsementIssuanceRateLimiter, publicSearchRateLimiter, publicPdfRateLimiter, publicReadRateLimiter } from "../reliability";
import { consumeRateLimitUnits } from "../pgRateLimit";
import { computeTrackRecordByWallet, getCalibrationSummaryByWallet } from "../trackRecord";
import { isValidWebhookUrl, safeWebhookFetch } from "../webhook";
import { recordWebhookHeaders } from "../webhookHeaders";
import { generateAgentReportPDF } from "../recordSheet";
import { safeErrMsg } from "./helpers";
import { utcIso, utcRows } from "../utc";

const ENDORSEMENT_TIMES = ["created_at", "expires_at", "revoked_at"];

const WIDGET_PROFILE_CACHE_TTL_MS = 5 * 60 * 1000;
const widgetProfileCache = new Map<string, { isPublicProfile: boolean | null; cachedAt: number }>();

export function registerEndorsementsRoutes(app: Express) {

  app.post("/v1/endorsements", isWalletAuthenticated, endorsementIssuanceRateLimiter, async (req: any, res) => {
    try {
      const endorserWallet = req.walletAddress;
      const schema = z.object({
        subjectWallet: z.string().min(3, "Subject wallet required"),
        endorser_name: z.string().min(1).max(120),
        domain: z.enum(["healthcare", "finance", "legal", "security", "research", "other"]),
        standard: z.string().min(1).max(80),
        title: z.string().min(1).max(200),
        description: z.string().max(500).optional().nullable(),
        expiresAt: z.string().datetime().optional().nullable(),
        webhookUrl: z.string().url().optional().nullable(),
      });

      const data = schema.parse(req.body);

      if (data.subjectWallet === endorserWallet) {
        return sendError(res, 400, { message: "Cannot self-endorse" });
      }

      if (data.webhookUrl && !isValidWebhookUrl(data.webhookUrl)) {
        return sendError(res, 400, {
          message: "webhookUrl must be a public HTTPS URL. Loopback, private IP, and internal network addresses are not permitted.",
        });
      }

      const endorserRecordCheck = await db.execute(sql`
        SELECT COUNT(*) AS cnt
        FROM anchors c
        JOIN users u ON u.id = c.user_id
        WHERE u.wallet_address = ${endorserWallet}
          AND c.chain_status = 'confirmed'
          AND c.finalized_at IS NOT NULL
      `);
      const endorserConfirmedRecords = Number((endorserRecordCheck.rows[0] as any)?.cnt || 0);
      if (endorserConfirmedRecords < 3) {
        return sendError(res, 403, {
          message: "Minimum 3 confirmed on-chain records required to issue endorsements.",
          endorser_confirmed_records: endorserConfirmedRecords,
          required: 3,
        });
      }

      const dupCheck = await db.execute(sql`
        SELECT id FROM endorsements
        WHERE subject_wallet = ${data.subjectWallet}
          AND endorser_wallet = ${endorserWallet}
          AND domain = ${data.domain}
          AND framework = ${data.standard}
          AND status = 'active'
        LIMIT 1
      `);
      if ((dupCheck.rows as any[])[0]?.id) {
        return sendError(res, 409, { message: "An active endorsement for this domain/standard already exists from you for this agent." });
      }

      const crypto = await import("crypto");
      const webhookSecret = data.webhookUrl
        ? crypto.randomBytes(32).toString("hex")
        : null;

      const result = await db.execute(sql`
        INSERT INTO endorsements (subject_wallet, endorser_wallet, endorser_name, domain, framework, title, description, expires_at, status, webhook_url, webhook_secret)
        VALUES (
          ${data.subjectWallet},
          ${endorserWallet},
          ${data.endorser_name},
          ${data.domain},
          ${data.standard},
          ${data.title},
          ${data.description ?? null},
          ${data.expiresAt ? new Date(data.expiresAt) : null},
          'active',
          ${data.webhookUrl ?? null},
          ${webhookSecret}
        )
        RETURNING id, subject_wallet, endorser_wallet, endorser_name, domain, framework, title, description, expires_at, status, created_at
      `);

      const row = (result.rows as any[])[0];
      logger.info("Endorsement issued", { endorser: endorserWallet, subject: data.subjectWallet, domain: data.domain, standard: data.standard });
      res.status(201).json({
        ...row,
        ...(webhookSecret ? { webhook_secret: webhookSecret } : {}),
      });
    } catch (err: any) {
      if (err.name === "ZodError") {
        return sendError(res, 400, { message: "Validation error", errors: err.errors });
      }
      logger.error("Failed to create endorsement", { error: err.message });
      sendError(res, 500, { message: safeErrMsg(err) });
    }
  });

  app.get("/v1/endorsements/expiring", isWalletAuthenticated, async (req: any, res) => {
    try {
      const endorserWallet = req.walletAddress;
      const days = Math.min(Math.max(parseInt(req.query.days as string || "30"), 1), 90);
      const result = await db.execute(sql`
        SELECT id, subject_wallet, endorser_name, domain, framework, title, expires_at, status, created_at
        FROM endorsements
        WHERE endorser_wallet = ${endorserWallet}
          AND status = 'active'
          AND expires_at IS NOT NULL
          AND expires_at BETWEEN NOW() AND NOW() + (${days} || ' days')::interval
        ORDER BY expires_at ASC
      `);
      res.json({ days, expiring: result.rows });
    } catch (err: any) {
      sendError(res, 500, { message: safeErrMsg(err) });
    }
  });

  app.get("/v1/agents/:wallet/endorsements", publicReadRateLimiter, async (req, res) => {
    try {
      res.setHeader("Cache-Control", "private, no-store");
      const { wallet } = req.params;

      const subjectCheck = await db.execute(sql`
        SELECT is_public_profile FROM users WHERE wallet_address = ${wallet} LIMIT 1
      `);
      const subjectUser = (subjectCheck.rows as any[])[0];
      if (!subjectUser || !subjectUser.is_public_profile) {
        return sendError(res, 404, { message: "Wallet not found or not public" });
      }

      const ENDORSEMENTS_MAX_LIMIT = 100;
      const ENDORSEMENTS_DEFAULT_LIMIT = 50;
      const ENDORSEMENTS_MAX_OFFSET = 10_000;
      const limit = Math.min(
        Math.max(parseInt(req.query.limit as string) || ENDORSEMENTS_DEFAULT_LIMIT, 1),
        ENDORSEMENTS_MAX_LIMIT,
      );
      const offset = Math.min(
        Math.max(parseInt(req.query.offset as string) || 0, 0),
        ENDORSEMENTS_MAX_OFFSET,
      );

      const now = new Date();
      const result = await db.execute(sql`
        SELECT a.id, a.subject_wallet, a.endorser_wallet, a.endorser_name, a.domain, a.framework, a.title, a.description, a.expires_at, a.status, a.created_at
        FROM endorsements a
        INNER JOIN users endorser_u ON endorser_u.wallet_address = a.endorser_wallet
        WHERE a.subject_wallet = ${wallet}
          AND a.status = 'active'
          AND (a.expires_at IS NULL OR a.expires_at > ${now})
          AND endorser_u.is_public_profile = true
        ORDER BY a.created_at DESC
        LIMIT ${limit} OFFSET ${offset}
      `);
      res.json({ results: utcRows(result.rows as Record<string, unknown>[], ENDORSEMENT_TIMES), limit, offset });
    } catch (err: any) {
      sendError(res, 500, { message: safeErrMsg(err) });
    }
  });

  app.get("/v1/endorsements/issued", isWalletAuthenticated, async (req: any, res) => {
    try {
      const endorserWallet = req.walletAddress;
      const result = await db.execute(sql`
        SELECT id, subject_wallet, endorser_name, domain, framework, title, description, expires_at, status, created_at, revoked_at
        FROM endorsements
        WHERE endorser_wallet = ${endorserWallet}
        ORDER BY created_at DESC
        LIMIT 50
      `);
      res.json(utcRows(result.rows as Record<string, unknown>[], ENDORSEMENT_TIMES));
    } catch (err: any) {
      sendError(res, 500, { message: safeErrMsg(err) });
    }
  });

  app.get("/v1/endorsements/:id", publicReadRateLimiter, async (req, res) => {
    try {
      res.setHeader("Cache-Control", "private, no-store");
      const { id } = req.params;
      const result = await db.execute(sql`
        SELECT id, subject_wallet, endorser_wallet, endorser_name, domain, framework, title, description, expires_at, status, revoked_at, created_at
        FROM endorsements
        WHERE id = ${id}
          AND status = 'active'
          AND (expires_at IS NULL OR expires_at > NOW())
        LIMIT 1
      `);
      const row = (result.rows as any[])[0];
      if (!row) return sendError(res, 404, { message: "Endorsement not found" });

      const [subjectCheck, endorserCheck] = await Promise.all([
        db.execute(sql`SELECT is_public_profile FROM users WHERE wallet_address = ${row.subject_wallet} LIMIT 1`),
        db.execute(sql`SELECT is_public_profile FROM users WHERE wallet_address = ${row.endorser_wallet} LIMIT 1`),
      ]);
      const subjectUser = (subjectCheck.rows as any[])[0];
      const endorserUser = (endorserCheck.rows as any[])[0];
      if (!subjectUser || !subjectUser.is_public_profile || !endorserUser || !endorserUser.is_public_profile) {
        return sendError(res, 404, { message: "Endorsement not found" });
      }

      res.json(row);
    } catch (err: any) {
      sendError(res, 500, { message: safeErrMsg(err) });
    }
  });

  app.delete("/v1/endorsements/:id", isWalletAuthenticated, async (req: any, res) => {
    try {
      const endorserWallet = req.walletAddress;
      const { id } = req.params;

      const existing = await db.execute(sql`
        SELECT id, endorser_wallet, status FROM endorsements WHERE id = ${id} LIMIT 1
      `);
      const row = (existing.rows as any[])[0];

      if (!row) {
        return sendError(res, 404, { message: "Endorsement not found" });
      }
      if (row.endorser_wallet !== endorserWallet) {
        return sendError(res, 403, { message: "Only the endorser can revoke this endorsement" });
      }
      if (row.status === "revoked") {
        return sendError(res, 409, { message: "Endorsement already revoked" });
      }

      const fullRow = await db.execute(sql`
        SELECT webhook_url, webhook_secret FROM endorsements WHERE id = ${id} LIMIT 1
      `);
      const webhookUrl = (fullRow.rows as any[])[0]?.webhook_url;
      const webhookSecret = (fullRow.rows as any[])[0]?.webhook_secret;

      await db.execute(sql`
        UPDATE endorsements SET status = 'revoked', revoked_at = NOW() WHERE id = ${id}
      `);

      if (webhookUrl && webhookSecret && isValidWebhookUrl(webhookUrl)) {
        (async () => {
          try {
            const timestamp = Math.floor(Date.now() / 1000).toString();
            const payload = JSON.stringify({
              event: "endorsement.revoked",
              endorsement_id: id,
              endorser_wallet: endorserWallet,
              revoked_at: new Date().toISOString(),
            });
            const crypto = await import("crypto");
            const signature = crypto
              .createHmac("sha256", webhookSecret)
              .update(`${timestamp}.${payload}`)
              .digest("hex");
            await safeWebhookFetch(webhookUrl, {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                ...recordWebhookHeaders(signature, timestamp, "endorsement.revoked", id),
                "User-Agent": "Kallido-Webhook/1.0",
              },
              body: payload,
              timeoutMs: 10000,
            });
          } catch {
          }
        })();
      }

      logger.info("Endorsement revoked", { endorser: endorserWallet, endorsementId: id });
      res.json({ success: true, id });
    } catch (err: any) {
      sendError(res, 500, { message: safeErrMsg(err) });
    }
  });

  app.get("/v1/endorsers/:wallet", publicReadRateLimiter, async (req, res) => {
    try {
      res.setHeader("Cache-Control", "private, no-store");
      const { wallet } = req.params;

      const endorserCheck = await db.execute(sql`
        SELECT is_public_profile FROM users WHERE wallet_address = ${wallet} LIMIT 1
      `);
      const endorserUser = (endorserCheck.rows as any[])[0];
      if (!endorserUser || !endorserUser.is_public_profile) {
        return sendError(res, 404, { message: "Wallet not found or not public" });
      }

      const stats = await db.execute(sql`
        SELECT
          COUNT(*) FILTER (WHERE a.status = 'active') AS active_count,
          COUNT(*) FILTER (WHERE a.status = 'revoked') AS revoked_count,
          COUNT(DISTINCT a.domain) AS domain_count,
          COUNT(DISTINCT a.subject_wallet) AS agents_endorsed,
          MIN(a.created_at) AS first_issued_at,
          MAX(a.created_at) AS last_issued_at
        FROM endorsements a
        INNER JOIN users subject_u ON subject_u.wallet_address = a.subject_wallet
        WHERE a.endorser_wallet = ${wallet}
          AND subject_u.is_public_profile = true
      `);

      const issued = await db.execute(sql`
        SELECT a.id, a.subject_wallet, a.endorser_name, a.domain, a.framework, a.title, a.description, a.expires_at, a.status, a.revoked_at, a.created_at
        FROM endorsements a
        INNER JOIN users subject_u ON subject_u.wallet_address = a.subject_wallet
        WHERE a.endorser_wallet = ${wallet}
          AND subject_u.is_public_profile = true
        ORDER BY a.created_at DESC
        LIMIT 100
      `);

      const statsRow = (stats.rows as any[])[0] || {};
      const record = await computeTrackRecordByWallet(wallet);
      res.json({
        score: record?.score ?? null, grade: record?.grade ?? null, rank: record?.rank ?? null,
        endorserWallet: wallet,
        endorser_name: ((issued.rows as any[])[0]?.endorser_name) || null,
        activeCount: Number(statsRow.active_count || 0),
        revokedCount: Number(statsRow.revoked_count || 0),
        domainCount: Number(statsRow.domain_count || 0),
        agentsEndorsed: Number(statsRow.agents_endorsed || 0),
        firstIssuedAt: utcIso(statsRow.first_issued_at),
        lastIssuedAt: utcIso(statsRow.last_issued_at),
        endorsements: utcRows(issued.rows as Record<string, unknown>[], ENDORSEMENT_TIMES),
      });
    } catch (err: any) {
      sendError(res, 500, { message: safeErrMsg(err) });
    }
  });

  app.post("/v1/endorsements/batch", isWalletAuthenticated, async (req: any, res) => {
    try {
      const endorserWallet = req.walletAddress;
      const itemSchema = z.object({
        subjectWallet: z.string().min(3),
        endorser_name: z.string().min(1).max(120),
        domain: z.enum(["healthcare", "finance", "legal", "security", "research", "other"]),
        standard: z.string().min(1).max(80),
        title: z.string().min(1).max(200),
        description: z.string().max(500).optional().nullable(),
        expiresAt: z.string().datetime().optional().nullable(),
      });
      const batchSchema = z.object({
        endorsements: z.array(itemSchema).min(1).max(20),
      });

      const { endorsements: items } = batchSchema.parse(req.body);

      const rl = await consumeRateLimitUnits(endorserWallet, items.length, "endorse", 20, 60 * 60 * 1000);
      if (!rl.allowed) {
        return sendError(res, 429, {
          code: "rate_limited",
          message: "Endorsement rate limit exceeded: max 20 per hour per endorser",
        });
      }

      const endorserRecordCheck = await db.execute(sql`
        SELECT COUNT(*) AS cnt
        FROM anchors c
        JOIN users u ON u.id = c.user_id
        WHERE u.wallet_address = ${endorserWallet}
          AND c.chain_status = 'confirmed'
          AND c.finalized_at IS NOT NULL
      `);
      const endorserConfirmedRecords = Number((endorserRecordCheck.rows[0] as any)?.cnt || 0);
      if (endorserConfirmedRecords < 3) {
        return sendError(res, 403, {
          message: "Minimum 3 confirmed on-chain records required to issue endorsements.",
          endorser_confirmed_records: endorserConfirmedRecords,
          required: 3,
        });
      }

      const results: any[] = [];
      const errors: any[] = [];

      for (const item of items) {
        try {
          if (item.subjectWallet === endorserWallet) {
            errors.push({ subjectWallet: item.subjectWallet, error: "Cannot self-endorse" });
            continue;
          }

          const dup = await db.execute(sql`
            SELECT id FROM endorsements
            WHERE subject_wallet = ${item.subjectWallet}
              AND endorser_wallet = ${endorserWallet}
              AND domain = ${item.domain}
              AND framework = ${item.standard}
              AND status = 'active'
            LIMIT 1
          `);
          if ((dup.rows as any[])[0]?.id) {
            errors.push({ subjectWallet: item.subjectWallet, error: "Duplicate active endorsement" });
            continue;
          }

          const r = await db.execute(sql`
            INSERT INTO endorsements (subject_wallet, endorser_wallet, endorser_name, domain, framework, title, description, expires_at, status)
            VALUES (
              ${item.subjectWallet}, ${endorserWallet}, ${item.endorser_name},
              ${item.domain}, ${item.standard}, ${item.title},
              ${item.description ?? null},
              ${item.expiresAt ? new Date(item.expiresAt) : null},
              'active'
            ) RETURNING *
          `);
          results.push((r.rows as any[])[0]);
        } catch (e: any) {
          errors.push({ subjectWallet: item.subjectWallet, error: e.message });
        }
      }

      logger.info("Batch endorsement", { endorser: endorserWallet, created: results.length, errors: errors.length });
      res.status(201).json({ created: results.length, error_count: errors.length, results, errors });
    } catch (err: any) {
      if (err.name === "ZodError") {
        return sendError(res, 400, { message: "Validation error", errors: err.errors });
      }
      sendError(res, 500, { message: safeErrMsg(err) });
    }
  });

  app.get("/v1/track-record/:wallet/history", publicSearchRateLimiter, async (req, res) => {
    try {
      res.setHeader("Cache-Control", "private, no-store");
      const { wallet } = req.params;
      const days = Math.min(parseInt(req.query.days as string || "90"), 90);

      const [userCheck] = await db
        .select({ isPublicProfile: users.isPublicProfile })
        .from(users)
        .where(eq(users.walletAddress, wallet));
      if (!userCheck || !userCheck.isPublicProfile) {
        return sendError(res, 404, { message: "Agent profile not found or not public" });
      }

      const result = await db.execute(sql`
        SELECT snapshot_date::text AS date, score, level AS grade, NULLIF(rank, 0) AS rank
        FROM track_record_snapshots
        WHERE wallet_address = ${wallet}
          AND finality_version = ${FINALITY_SNAPSHOT_VERSION}
          AND snapshot_date >= CURRENT_DATE - (${days} || ' days')::interval
        ORDER BY snapshot_date ASC
      `);

      res.json(result.rows);
    } catch (err: any) {
      sendError(res, 500, { message: safeErrMsg(err) });
    }
  });

  const PDF_CACHE_TTL_MS = 5 * 60 * 1000;
  const pdfCache = new Map<string, { buf: Buffer; generatedAt: number }>();

  app.get("/v1/agents/:wallet/report.pdf", publicPdfRateLimiter, async (req, res) => {
    try {
      const { wallet } = req.params;

      const [agentUser] = await db
        .select({ id: users.id, isPublicProfile: users.isPublicProfile, agentName: users.agentName })
        .from(users)
        .where(eq(users.walletAddress, wallet));
      if (!agentUser || !agentUser.isPublicProfile) {
        pdfCache.delete(wallet);
        return sendError(res, 404, { message: "Agent not found or not public" });
      }

      const cached = pdfCache.get(wallet);
      if (cached && Date.now() - cached.generatedAt < PDF_CACHE_TTL_MS) {
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader("Content-Disposition", `attachment; filename="kallido-agent-${wallet.slice(0, 10)}.pdf"`);
        res.setHeader("Cache-Control", "private, no-store");
        return res.send(cached.buf);
      }

      const trackRecord = await computeTrackRecordByWallet(wallet);
      if (!trackRecord) {
        return sendError(res, 404, { message: "Agent not found" });
      }

      const endorsementsResult = await db.execute(sql`
        SELECT a.domain, a.framework, a.title, a.endorser_name, a.created_at, a.expires_at
        FROM endorsements a
        INNER JOIN users endorser_u ON endorser_u.wallet_address = a.endorser_wallet
        WHERE a.subject_wallet = ${wallet}
          AND a.status = 'active'
          AND endorser_u.is_public_profile = true
        ORDER BY a.created_at DESC
        LIMIT 100
      `);
      const records = await db.execute(sql`
        SELECT name, hash, chain_status AS status, created_at, tx_hash
        FROM anchors
        WHERE user_id = ${agentUser.id}
          AND is_public = true
          AND created_at >= NOW() - INTERVAL '90 days'
        ORDER BY created_at DESC
        LIMIT 50
      `);

      const pdfBuf = await generateAgentReportPDF({
        wallet,
        agentName: agentUser.agentName,
        trackRecord,
        endorsements: endorsementsResult.rows as any[],
        records: records.rows as any[],
      });

      pdfCache.set(wallet, { buf: pdfBuf, generatedAt: Date.now() });

      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename="kallido-agent-${wallet.slice(0, 10)}.pdf"`);
      res.setHeader("Cache-Control", "private, no-store");
      res.send(pdfBuf);
    } catch (err: any) {
      logger.error("PDF generation error", { error: err.message });
      if (!res.headersSent) sendError(res, 500, { message: safeErrMsg(err) });
    }
  });

  app.get("/widget/agent/:wallet.js", publicReadRateLimiter, async (req, res) => {
    try {
      const { wallet } = req.params;

      if (!isAddressText(wallet)) {
        return sendError(res, 400, { message: "Invalid wallet address", param: "wallet" });
      }

      const baseUrl = `https://${req.get("host")}`;

      let isPublicProfile: boolean | null = null;
      const cachedProfile = widgetProfileCache.get(wallet);
      if (cachedProfile && !cachedProfile.isPublicProfile && Date.now() - cachedProfile.cachedAt < WIDGET_PROFILE_CACHE_TTL_MS) {
        isPublicProfile = cachedProfile.isPublicProfile;
      } else {
        const userCheck = await db.select({ isPublicProfile: users.isPublicProfile })
          .from(users)
          .where(eq(users.walletAddress, wallet))
          .then((rows) => rows[0] ?? null);
        isPublicProfile = userCheck?.isPublicProfile ?? null;
        if (!isPublicProfile) {
          widgetProfileCache.set(wallet, { isPublicProfile, cachedAt: Date.now() });
        } else {
          widgetProfileCache.delete(wallet);
        }
      }

      const calibration = isPublicProfile
        ? await getCalibrationSummaryByWallet(wallet)
        : null;

      const safeCalibration = calibration
        ? JSON.stringify({
            label: calibration.biasLabel.charAt(0).toUpperCase() + calibration.biasLabel.slice(1),
            meanGap: Math.round(calibration.meanGap * 10000) / 10000,
            count: calibration.outcomeCount,
          })
        : "null";

      const safeWallet = JSON.stringify(wallet);
      const safeBase = JSON.stringify(baseUrl);
      const js = `(function(){
  var w=${safeWallet};
  var base=${safeBase};
  var cal=${safeCalibration};
  function inject(el){
    var wrap=document.createElement("span");
    wrap.style.cssText="display:inline-flex;flex-direction:column;align-items:flex-start;gap:4px;vertical-align:middle;";
    var img=document.createElement("img");
    img.src=base+"/badge/agent/"+w+".svg";
    img.alt="kallido trust badge";
    img.style.cssText="height:24px;border:0;cursor:pointer;";
    img.addEventListener("click",function(){window.open(base+"/agent/"+w,"_blank");});
    wrap.appendChild(img);
    if(cal){
      var gap=cal.meanGap>=0?"+"+cal.meanGap.toFixed(4):cal.meanGap.toFixed(4);
      var txt=document.createElement("span");
      txt.textContent="Calibration: "+cal.label+" (gap: "+gap+", n="+cal.count+")";
      txt.style.cssText="font-family:'Segoe UI','Helvetica Neue',Arial,sans-serif;font-size:10px;color:#888;letter-spacing:0.2px;";
      wrap.appendChild(txt);
    }
    el.appendChild(wrap);
  }
  function run(){
    var els=document.querySelectorAll("kallido-badge[wallet='"+w+"'],kallido-badge:not([wallet]),[data-kallido-wallet='"+w+"']");
    if(els.length>0){els.forEach(function(el){inject(el);});}
    else{var d=document.currentScript||document.querySelector("script[src*='"+w+"']");if(d&&d.parentNode){inject(d.parentNode);}}
  }
  if(document.readyState==="loading"){document.addEventListener("DOMContentLoaded",run);}else{run();}
})();`;

      res.setHeader("Content-Type", "application/javascript; charset=utf-8");
      res.setHeader("Cache-Control", "private, no-store");
      res.send(js);
    } catch (err: any) {
      sendError(res, 500, { message: "Unable to render widget" });
    }
  });
}
