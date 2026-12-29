/**
 * Text shaping shared by the client and the server: selection blocks and short labels.
 * Pure functions, no DOM and no React Native.
 */

import type { SelectionFields } from "./selection";

export type BlockSource = Pick<SelectionFields, "quote" | "code" | "anchor"> & { comment?: string };

/** One attachment block, in the shape Paseo sends annotated browser elements in. */
export function formatBlock(source: BlockSource): string {
  const feedback = (source.comment ?? "").trim();
  const parts = [`text: ${JSON.stringify(source.code ? normalize(source.quote) : normalize(source.quote).trim())}`];
  if (source.code) parts.push(`code: ${source.code.language ?? "true"}`);
  if (feedback) parts.push(`feedback: ${feedback.replace(/\n/g, "\n  ")}`);
  const body = parts.map((part) => `  ${part}`);
  const anchor = source.anchor;
  if (anchor?.kind === "file") {
    const lines =
      anchor.lineStart !== null && anchor.lineEnd !== null
        ? anchor.lineStart === anchor.lineEnd
          ? `${anchor.lineStart}`
          : `${anchor.lineStart}-${anchor.lineEnd}`
        : null;
    const attributes = [`path="${anchor.path}"`, ...(lines ? [`lines="${lines}"`] : [])];
    return [`<file-selection ${attributes.join(" ")}>`, ...body, "</file-selection>"].join("\n");
  }
  const from = anchor?.kind === "chat" && anchor.role !== "other" ? ` from="${anchor.role}"` : "";
  return [`<chat-selection${from}>`, ...body, "</chat-selection>"].join("\n");
}

/** Escapes `&`, `<` and `>` so text cannot open or close an envelope tag. */
export function escapeEnvelopeText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function normalize(text: string): string {
  return text
    .replace(/\u00a0/g, " ")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+$/gm, "")
    .replace(/^\n+|\n+$/g, "");
}

/** One short line of a passage, for lists, titles and notifications. */
export function excerpt(text: string, limit: number): string {
  const line = text
    .replace(/^\s*(?:[•◦▪‣·]|\d+[.)])\s*$/gm, "")
    .replace(/\s+/g, " ")
    .trim();
  return line.length > limit ? `${line.slice(0, limit - 1).trimEnd()}…` : line;
}
