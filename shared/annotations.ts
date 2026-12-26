import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const chatAnchorSchema = z.object({
  kind: z.literal("chat"),
  messageId: z.string().min(1),
  role: z.enum(["user", "assistant", "other"]),
});

export const fileAnchorSchema = z.object({
  kind: z.literal("file"),
  path: z.string().min(1),
  lineStart: z.number().int().positive().nullable(),
  lineEnd: z.number().int().positive().nullable(),
});

export const annotationSchema = z.object({
  id: z.string().min(1),
  agentId: z.string().min(1),
  /** The selection as Markdown when the host could serialize it, rendered text otherwise. */
  quote: z.string().min(1),
  /** Set when the whole selection sits in one code block, code span, or tool output. */
  code: z.object({ language: z.string().nullable() }).nullable(),
  /** The selection's rendered text; finds the passage again to place its marker. */
  anchorText: z.string(),
  anchor: z.union([chatAnchorSchema, fileAnchorSchema]).nullable(),
  comment: z.string(),
  /** Pending annotations wait in the composer; sent ones went out with a message. */
  status: z.enum(["pending", "sent"]),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type Annotation = z.infer<typeof annotationSchema>;
export type ChatAnchor = z.infer<typeof chatAnchorSchema>;
export type FileAnchor = z.infer<typeof fileAnchorSchema>;

export const listAnnotations = defineRpc({
  name: "selection-actions.list",
  input: z.object({}),
  output: z.object({ annotations: z.array(annotationSchema) }),
});

export const saveAnnotations = defineRpc({
  name: "selection-actions.save",
  input: z.object({ annotations: z.array(annotationSchema).min(1) }),
  output: z.object({}),
});

export const removeAnnotations = defineRpc({
  name: "selection-actions.remove",
  input: z.object({ ids: z.array(z.string().min(1)).min(1) }),
  output: z.object({}),
});
