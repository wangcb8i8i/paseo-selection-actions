import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/** What a selection's card holds before the user commits it. */
export const cardDraftSchema = z.object({
  note: z.string(),
  prompt: z.string(),
  dispatch: z.string(),
  feedback: z.string().default(""),
  instructionId: z.string().nullable(),
  candidates: z.array(z.string()),
});
export type CardDraft = z.infer<typeof cardDraftSchema>;

export const listDrafts = defineRpc({
  name: "selection-actions.drafts.list",
  input: z.object({}),
  output: z.object({
    drafts: z.array(z.object({ key: z.string().min(1), draft: cardDraftSchema })),
  }),
});

export const saveDraft = defineRpc({
  name: "selection-actions.drafts.save",
  input: z.object({ key: z.string().min(1), draft: cardDraftSchema }),
  output: z.object({}),
});

export const removeDraft = defineRpc({
  name: "selection-actions.drafts.remove",
  input: z.object({ key: z.string().min(1) }),
  output: z.object({}),
});
