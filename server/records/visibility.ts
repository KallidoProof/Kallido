import { eq } from "drizzle-orm";
import { anchors, users } from "@shared/schema";
import { db } from "../db";

export async function mayReturnExistingRecord(
  row: Pick<typeof anchors.$inferSelect, "isPublic" | "userId">,
  requester: string | null | undefined,
): Promise<boolean> {
  if (requester && row.userId === requester) return true;
  if (!row.isPublic || !row.userId) return false;
  const [owner] = await db.select({ visible: users.isPublicProfile, trial: users.isTrial })
    .from(users).where(eq(users.id, row.userId));
  return !!(owner?.visible || owner?.trial);
}
