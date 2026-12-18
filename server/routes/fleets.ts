import { sendError } from "../http-error";
import { type Express } from "express";
import crypto from "crypto";
import { z } from "zod";
import { verifyWalletSignature } from "../walletLogin";
import { isSolanaAddress } from "../solana";
import { db } from "../db";
import { logger } from "../logger";
import { fleets, fleetMembers, users, apiKeys } from "@shared/schema";
import { eq, and, sql, gte, count } from "drizzle-orm";
import { isWalletAuthenticated } from "../walletAuth";


export const MAX_FLEETS_PER_USER = 10;
export const MAX_FLEET_MEMBERS = 100;
export const FLEET_SLUG_REGEX = /^[a-z0-9][a-z0-9-]{1,58}[a-z0-9]$/;

export function fleetMemberOwnershipMessage(slug: string, walletAddress: string): string {
  return `kallido-fleet-member:${slug}:${walletAddress}`;
}

function slugify(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
}

const createFleetSchema = z.object({
  name: z.string().trim().min(2, "name must be at least 2 characters").max(80, "name must be at most 80 characters"),
  slug: z.string().trim().toLowerCase().regex(FLEET_SLUG_REGEX, "Use 3–60 lowercase letters, digits or internal hyphens for the slug.").optional(),
});

const addMemberSchema = z.object({
  wallet_address: z.string().trim().min(1, "wallet_address is required"),
  signature: z.string().trim().optional(),
  api_key: z.string().trim().optional(),
});

async function getSessionUser(req: any) {
  const walletAddress: string | undefined = req.walletAddress || req.session?.walletAddress;
  if (!walletAddress) return null;
  const [user] = await db.select({ id: users.id, walletAddress: users.walletAddress }).from(users).where(eq(users.walletAddress, walletAddress));
  return user ?? null;
}

async function getOwnedFleet(slug: string, ownerUserId: string) {
  const [fleet] = await db.select().from(fleets).where(eq(fleets.slug, slug));
  if (!fleet) return { fleet: null, error: { status: 404, body: { code: "fleet_not_found", message: "No fleet with this slug" } } };
  if (fleet.ownerUserId !== ownerUserId) {
    return { fleet: null, error: { status: 403, body: { code: "not_fleet_owner", message: "You do not own this fleet" } } };
  }
  return { fleet, error: null };
}

export function registerFleetsRoutes(app: Express) {
  app.post("/v1/fleets", isWalletAuthenticated, async (req: any, res) => {
    try {
      const user = await getSessionUser(req);
      if (!user) return sendError(res, 401, { code: "authentication_required", message: "No account for this session wallet" });

      const parsed = createFleetSchema.safeParse(req.body);
      if (!parsed.success) {
        return sendError(res, 400, { code: "invalid_request", message: parsed.error.errors[0]?.message || "Invalid request body" });
      }
      const { name } = parsed.data;
      const slug = parsed.data.slug || slugify(name);
      if (!FLEET_SLUG_REGEX.test(slug)) {
        return sendError(res, 400, { code: "slug_invalid", message: "Could not derive a valid slug from this name — provide a slug explicitly (3-60 chars, lowercase letters, digits, hyphens)" });
      }

      const [{ value: fleetCount }] = await db.select({ value: count() }).from(fleets).where(eq(fleets.ownerUserId, user.id));
      if (Number(fleetCount) >= MAX_FLEETS_PER_USER) {
        return sendError(res, 409, { code: "fleet_limit_reached", message: `You can own at most ${MAX_FLEETS_PER_USER} fleets` });
      }

      let fleet;
      try {
        [fleet] = await db.insert(fleets).values({ ownerUserId: user.id, name, slug }).returning();
      } catch (e: any) {
        const code = e?.code ?? e?.cause?.code;
        const msg = String(e?.message || "") + String(e?.cause?.message || "");
        if (code === "23505" || msg.includes("duplicate key") || msg.includes("fleets_slug_unique")) {
          return sendError(res, 409, { code: "slug_taken", message: `The slug "${slug}" is already taken — choose another` });
        }
        throw e;
      }

      logger.info("Fleet created", { fleetId: fleet.id, slug, ownerUserId: user.id });
      return res.status(201).json({ fleet: serializeFleet(fleet, []) });
    } catch (err: any) {
      logger.error("POST /v1/fleets error", { error: err?.message ?? String(err) });
      return sendError(res, 500, { code: "internal_error", message: "Failed to create fleet" });
    }
  });

  app.get("/v1/fleets", isWalletAuthenticated, async (req: any, res) => {
    try {
      const user = await getSessionUser(req);
      if (!user) return sendError(res, 401, { code: "authentication_required", message: "No account for this session wallet" });

      const ownFleets = await db.select().from(fleets).where(eq(fleets.ownerUserId, user.id)).orderBy(fleets.createdAt);
      const results = [];
      for (const fleet of ownFleets) {
        const members = await db.select().from(fleetMembers).where(eq(fleetMembers.fleetId, fleet.id)).orderBy(fleetMembers.addedAt);
        results.push(serializeFleet(fleet, members));
      }
      return res.json({ fleets: results });
    } catch (err: any) {
      logger.error("GET /v1/fleets error", { error: err?.message ?? String(err) });
      return sendError(res, 500, { code: "internal_error", message: "Failed to list fleets" });
    }
  });

  app.patch("/v1/fleets/:slug", isWalletAuthenticated, async (req: any, res) => {
    try {
      const user = await getSessionUser(req);
      if (!user) return sendError(res, 401, { code: "authentication_required", message: "No account for this session wallet" });

      const parsed = z.object({
        name: z.string().trim().min(2, "name must be at least 2 characters").max(80, "name must be at most 80 characters"),
      }).safeParse(req.body);
      if (!parsed.success) {
        return sendError(res, 400, { code: "invalid_request", message: parsed.error.issues[0]?.message ?? "Invalid input" });
      }

      const { fleet, error } = await getOwnedFleet(String(req.params.slug || "").toLowerCase(), user.id);
      if (!fleet) return sendError(res, error!.status, error!.body);

      const [updated] = await db.update(fleets)
        .set({ name: parsed.data.name })
        .where(eq(fleets.id, fleet.id))
        .returning({ id: fleets.id, name: fleets.name, slug: fleets.slug });

      logger.info("Fleet renamed", { fleetId: fleet.id, slug: fleet.slug, name: parsed.data.name, ownerUserId: user.id });
      return res.json({ fleet: updated });
    } catch (err: any) {
      logger.error("PATCH /v1/fleets/:slug error", { error: err?.message ?? String(err) });
      return sendError(res, 500, { code: "internal_error", message: "Failed to rename fleet" });
    }
  });

  app.delete("/v1/fleets/:slug", isWalletAuthenticated, async (req: any, res) => {
    try {
      const user = await getSessionUser(req);
      if (!user) return sendError(res, 401, { code: "authentication_required", message: "No account for this session wallet" });

      const { fleet, error } = await getOwnedFleet(String(req.params.slug || "").toLowerCase(), user.id);
      if (!fleet) return sendError(res, error!.status, error!.body);

      await db.delete(fleets).where(eq(fleets.id, fleet.id));
      logger.info("Fleet deleted", { fleetId: fleet.id, slug: fleet.slug, ownerUserId: user.id });
      return res.json({ success: true });
    } catch (err: any) {
      logger.error("DELETE /v1/fleets/:slug error", { error: err?.message ?? String(err) });
      return sendError(res, 500, { code: "internal_error", message: "Failed to delete fleet" });
    }
  });

  app.post("/v1/fleets/:slug/members", isWalletAuthenticated, async (req: any, res) => {
    try {
      const user = await getSessionUser(req);
      if (!user) return sendError(res, 401, { code: "authentication_required", message: "No account for this session wallet" });

      const { fleet, error } = await getOwnedFleet(String(req.params.slug || "").toLowerCase(), user.id);
      if (!fleet) return sendError(res, error!.status, error!.body);

      const parsed = addMemberSchema.safeParse(req.body);
      if (!parsed.success) {
        return sendError(res, 400, { code: "invalid_request", message: parsed.error.errors[0]?.message || "Invalid request body" });
      }
      if (!isSolanaAddress(parsed.data.wallet_address)) {
        return sendError(res, 400, { code: "wallet_invalid", message: "wallet_address must be a valid Solana address" });
      }
      const walletAddress = parsed.data.wallet_address;

      const ownershipMessage = fleetMemberOwnershipMessage(fleet.slug, walletAddress);
      let recordMethod: "owner_wallet" | "signature" | "api_key";
      if (walletAddress === user.walletAddress) {
        recordMethod = "owner_wallet";
      } else if (parsed.data.signature) {
        let valid = false;
        try {
          valid = await verifyWalletSignature(walletAddress, ownershipMessage, parsed.data.signature);
        } catch {   }
        if (!valid) {
          return sendError(res, 403, {
            code: "signature_invalid",
            message: `Signature does not prove control of ${walletAddress}. Sign "${ownershipMessage}" with that wallet (signMessage, base58 signature).`,
            message_to_sign: ownershipMessage,
          });
        }
        recordMethod = "signature";
      } else if (parsed.data.api_key) {
        const keyHash = crypto.createHash("sha256").update(parsed.data.api_key).digest("hex");
        const [match] = await db
          .select({ id: apiKeys.id })
          .from(apiKeys)
          .innerJoin(users, eq(apiKeys.userId, users.id))
          .where(and(
            eq(apiKeys.keyHash, keyHash),
            eq(apiKeys.isActive, true),
            eq(users.walletAddress, walletAddress),
          ));
        if (!match) {
          return sendError(res, 403, {
            code: "key_invalid_record",
            message: "The provided API key is not an active key of the account owning this wallet address",
          });
        }
        recordMethod = "api_key";
      } else {
        return sendError(res, 400, {
          code: "ownership_signature_required",
          message: `Prove you control ${walletAddress}: provide either "signature" (the wallet's base58 signMessage signature of the message below) or "api_key" (an active API key of that wallet's account).`,
          message_to_sign: ownershipMessage,
        });
      }

      const [alreadyMember] = await db.select().from(fleetMembers)
        .where(and(eq(fleetMembers.fleetId, fleet.id), eq(fleetMembers.walletAddress, walletAddress)));
      if (alreadyMember) {
        return res.json({ success: true, already_member: true, member: serializeMember(alreadyMember) });
      }

      const [{ value: memberCount }] = await db.select({ value: count() }).from(fleetMembers).where(eq(fleetMembers.fleetId, fleet.id));
      if (Number(memberCount) >= MAX_FLEET_MEMBERS) {
        return sendError(res, 409, { code: "member_limit_reached", message: `A fleet can have at most ${MAX_FLEET_MEMBERS} member wallets` });
      }

      const [inserted] = await db.insert(fleetMembers)
        .values({ fleetId: fleet.id, walletAddress, recordMethod })
        .onConflictDoNothing()
        .returning();
      if (!inserted) {
        const [existing] = await db.select().from(fleetMembers)
          .where(and(eq(fleetMembers.fleetId, fleet.id), eq(fleetMembers.walletAddress, walletAddress)));
        return res.json({ success: true, already_member: true, member: serializeMember(existing) });
      }

      logger.info("Fleet member added", { fleetId: fleet.id, slug: fleet.slug, walletAddress, recordMethod });
      return res.status(201).json({ success: true, member: serializeMember(inserted) });
    } catch (err: any) {
      logger.error("POST /v1/fleets/:slug/members error", { error: err?.message ?? String(err) });
      return sendError(res, 500, { code: "internal_error", message: "Failed to add fleet member" });
    }
  });

  app.delete("/v1/fleets/:slug/members/:wallet", isWalletAuthenticated, async (req: any, res) => {
    try {
      const user = await getSessionUser(req);
      if (!user) return sendError(res, 401, { code: "authentication_required", message: "No account for this session wallet" });

      const { fleet, error } = await getOwnedFleet(String(req.params.slug || "").toLowerCase(), user.id);
      if (!fleet) return sendError(res, error!.status, error!.body);

      const [removed] = await db.delete(fleetMembers)
        .where(and(eq(fleetMembers.fleetId, fleet.id), eq(fleetMembers.walletAddress, String(req.params.wallet))))
        .returning();
      if (!removed) {
        return sendError(res, 404, { code: "member_not_found", message: "This wallet is not a member of the fleet" });
      }

      logger.info("Fleet member removed", { fleetId: fleet.id, slug: fleet.slug, walletAddress: removed.walletAddress });
      return res.json({ success: true });
    } catch (err: any) {
      logger.error("DELETE /v1/fleets/:slug/members/:wallet error", { error: err?.message ?? String(err) });
      return sendError(res, 500, { code: "internal_error", message: "Failed to remove fleet member" });
    }
  });
}

function serializeFleet(fleet: typeof fleets.$inferSelect, members: (typeof fleetMembers.$inferSelect)[]) {
  return {
    id: fleet.id,
    name: fleet.name,
    slug: fleet.slug,
    created_at: fleet.createdAt ? new Date(fleet.createdAt).toISOString() : null,
    members: members.map(serializeMember),
  };
}

function serializeMember(m: typeof fleetMembers.$inferSelect) {
  return {
    wallet_address: m.walletAddress,
    record_method: m.recordMethod,
    added_at: m.addedAt ? new Date(m.addedAt).toISOString() : null,
  };
}
