/**
 * Text shaping for annotations and quick replies. Pure functions, no DOM and no
 * React Native.
 *
 * `normalize` and the block layout are adapted from paseo-annotations; see
 * NOTICE.md.
 */

import type { Annotation } from "../shared/annotations";

export interface BlockSource {
  quote: string;
  code: { language: string | null } | null;
  anchor: Annotation["anchor"];
  comment?: string;
}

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

/** Every waiting annotation as one block of text, in the order the panel lists them. */
export function formatAnnotations(annotations: readonly Annotation[]): string {
  return annotations.map((annotation) => formatBlock(annotation)).join("\n\n");
}

/** A quick reply sent with the selection it was clicked on: the words, then the passage. */
export function formatQuickReply(text: string, source: BlockSource): string {
  return `${text.trim()}\n\n${formatBlock(source)}`;
}

/** Where `block` lands after `existing` text: always its own paragraph. */
export function paragraphAfter(existing: string, block: string): string {
  if (!existing.trim()) return block;
  if (existing.endsWith("\n\n")) return block;
  if (existing.endsWith("\n")) return `\n${block}`;
  return `\n\n${block}`;
}

/**
 * Where a passage sits, in words the prompt model can repeat: "assistant 消息"
 * or "src/a.ts:12-20".
 */
export function anchorLabel(anchor: Annotation["anchor"]): string | null {
  if (!anchor) return null;
  if (anchor.kind === "file") {
    const range =
      anchor.lineStart !== null && anchor.lineEnd !== null
        ? anchor.lineStart === anchor.lineEnd
          ? `:${anchor.lineStart}`
          : `:${anchor.lineStart}-${anchor.lineEnd}`
        : "";
    return `${anchor.path}${range}`;
  }
  if (anchor.role === "user") return "用户消息";
  if (anchor.role === "assistant") return "assistant 消息";
  return "会话消息";
}

export function annotationLabel(count: number): string {
  return count === 1 ? "1 条批注" : `${count} 条批注`;
}

/** One short line of the passage, for lists and titles. */
export function excerpt(text: string, limit: number): string {
  const line = text
    .replace(/^\s*(?:[•◦▪‣·]|\d+[.)])\s*$/gm, "")
    .replace(/\s+/g, " ")
    .trim();
  return line.length > limit ? `${line.slice(0, limit - 1).trimEnd()}…` : line;
}

function normalize(text: string): string {
  return text
    .replace(/\u00a0/g, " ")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+$/gm, "")
    .replace(/^\n+|\n+$/g, "");
}
