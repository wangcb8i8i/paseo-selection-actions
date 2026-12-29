import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { dispatchSelectionSchema } from "./dispatch";

export const contextPreviewRpc = defineRpc({
  name: "selection-actions.context-preview",
  input: z.object({
    agentId: z.string().min(1),
    kind: z.enum(["prompt", "dispatch"]),
    instruction: z.string().default(""),
    instructionId: z.string().nullable().default(null),
    selection: dispatchSelectionSchema,
  }),
  output: z.object({ tokens: z.number().int().nonnegative() }),
});
export type ContextPreviewInput = z.infer<typeof contextPreviewRpc.input>;
