import { z } from "zod";

export const decisionMetadata = z.record(z.any()).superRefine((metadata, ctx) => {
  if ("anchored_at" in metadata) {
    ctx.addIssue({ code: "custom", path: ["anchored_at"], message: "The server supplies anchored_at." });
  }
});
