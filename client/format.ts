/**
 * Text shaping for annotations and quick replies. Pure functions, no DOM and no
 * React Native.
 */

import type { Annotation } from "../shared/annotations";
import { excerpt, formatBlock, type BlockSource } from "../shared/format";
import type { SelectionAnchor } from "../shared/selection";

export { excerpt, formatBlock };
export type { BlockSource };

/** Every waiting annotation as one block of text, in the order the panel lists them. */
export function formatAnnotations(annotations: readonly (Annotation | BlockSource)[]): string {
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
export function anchorLabel(anchor: SelectionAnchor | null): string | null {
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
