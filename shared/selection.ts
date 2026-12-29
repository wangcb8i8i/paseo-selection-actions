/**
 * The selection unit shared by annotations, quick replies, drafts and dispatches:
 * where a passage sits, what it says, and how to recognise it again. Pure types
 * and functions, no DOM and no React Native.
 */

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

export const selectionAnchorSchema = z.union([chatAnchorSchema, fileAnchorSchema]);

export type ChatAnchor = z.infer<typeof chatAnchorSchema>;
export type FileAnchor = z.infer<typeof fileAnchorSchema>;
export type SelectionAnchor = ChatAnchor | FileAnchor;

/** The chat message a selection sits in; null for a file selection. */
export function anchorMessageId(anchor: SelectionAnchor | null | undefined): string | null {
  return anchor?.kind === "chat" ? anchor.messageId : null;
}

export const selectionFieldsSchema = z.object({
  /** The selection as Markdown when the host could serialize it, rendered text otherwise. */
  quote: z.string().min(1),
  /** Set when the whole selection sits in one code block, code span, or tool output. */
  code: z.object({ language: z.string().nullable() }).nullable(),
  /** The selection's rendered text; finds the passage again to place its marker. */
  anchorText: z.string(),
  anchor: selectionAnchorSchema.nullable(),
});
export type SelectionFields = z.infer<typeof selectionFieldsSchema>;

export const selectionUnitSchema = selectionFieldsSchema.extend({
  id: z.string().min(1),
  agentId: z.string().min(1),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type SelectionUnit = z.infer<typeof selectionUnitSchema>;

/** The part of a passage every action carries over: everything but the DOM context. */
export function selectionFieldsOf(source: SelectionFields): SelectionFields {
  return {
    quote: source.quote,
    code: source.code,
    anchorText: source.anchorText,
    anchor: source.anchor,
  };
}

/**
 * Identity of one selection, stable across cards opening and closing. The
 * anchor and the normalised passage text both take part: file line numbers
 * shift, and chat rows re-render, but the words the user pointed at do not.
 */
export function selectionKey(owner: string, fields: SelectionFields): string {
  const text = (fields.anchorText || fields.quote).replace(/\s+/g, " ").trim();
  const material = `${owner}\u0000${JSON.stringify(fields.anchor ?? null)}\u0000${text}`;
  return `su_${fingerprint(material)}`;
}

function fingerprint(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${hash.toString(36)}_${text.length.toString(36)}`;
}
