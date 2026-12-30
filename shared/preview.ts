import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { spawnSelectionSchema } from "./spawn";

export const contextPreviewRpc = defineRpc({
  name: "selection-actions.context-preview",
  input: z.object({
    agentId: z.string().min(1),
    kind: z.enum(["prompt", "spawn"]),
    instruction: z.string().default(""),
    instructionId: z.string().nullable().default(null),
    selection: spawnSelectionSchema,
  }),
  output: z.object({ tokens: z.number().int().nonnegative() }),
});
export type ContextPreviewInput = z.infer<typeof contextPreviewRpc.input>;
