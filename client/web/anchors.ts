/*
 * Finding a selection unit's passage in a chat transcript again. The anchor
 * names the message row; the passage's rendered text finds it inside the row,
 * surviving re-renders that rebuild the app's markup. Hits and misses are
 * cached per row signature so repeated scans stay cheap.
 */

import type { SelectionAnchor } from "../../shared/selection";
import {
  MESSAGE_ID_ATTRIBUTE,
  MESSAGE_ROW,
  USER_MESSAGE,
  findPassage,
  type DomElement,
  type DomRange,
} from "./dom";

/** What locating a passage needs: identity for the cache, its anchor and its text. */
export interface LocatableSelection {
  id: string;
  anchor: SelectionAnchor | null;
  anchorText: string;
}

export class ChatPassageLocator {
  private readonly found = new Map<string, { range: DomRange; signature: string }>();
  private readonly misses = new Map<string, string>();

  rangeOf(id: string): DomRange | null {
    return this.found.get(id)?.range ?? null;
  }

  locate(transcript: DomElement, unit: LocatableSelection, signature = rowSignature(transcript)): DomRange | null {
    const anchor = unit.anchor;
    if (!anchor || anchor.kind !== "chat") return null;
    const cached = this.found.get(unit.id);
    if (cached && isPassageIntact(cached.range, unit.anchorText)) return cached.range;
    if (this.misses.get(unit.id) === signature) return null;
    const rows = Array.from(transcript.querySelectorAll(MESSAGE_ROW)).filter(
      (row) => row.getAttribute(MESSAGE_ID_ATTRIBUTE) === anchor.messageId,
    );
    const range =
      (rows.length > 0 ? findPassage(rows, unit.anchorText) : null) ??
      (anchor.role === "user"
        ? findPassage(Array.from(transcript.querySelectorAll(USER_MESSAGE)), unit.anchorText)
        : null);
    if (range) {
      this.found.set(unit.id, { range, signature });
      this.misses.delete(unit.id);
    } else {
      this.found.delete(unit.id);
      this.misses.set(unit.id, signature);
    }
    return range;
  }

  clear(): void {
    this.found.clear();
    this.misses.clear();
  }
}

/** The rendered rows, so a passage that was not found is searched again only when they change. */
export function rowSignature(transcript: DomElement): string {
  const rows = transcript.querySelectorAll("[data-history-row-id]");
  if (rows.length === 0) return "0";
  const first = rows[0]!.getAttribute("data-history-row-id");
  const last = rows[rows.length - 1]!.getAttribute("data-history-row-id");
  return `${rows.length}:${first}:${last}`;
}

export function isPassageIntact(range: DomRange, anchorText: string): boolean {
  return (
    range.startContainer.isConnected &&
    range.endContainer.isConnected &&
    range.toString().replace(/\s+/g, "") === anchorText.replace(/\s+/g, "")
  );
}
