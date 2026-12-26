/*
 * Pending annotations join the next message sent from the agent's composer.
 *
 * Paseo has no hook before a message is sent, so this listens in the capture
 * phase, ahead of the composer: on Enter, or a press of the send button, the
 * annotations are appended to the message box through the browser's editing
 * path. The composer then reads its live text and sends it. One task later the
 * outcome is visible: an emptied composer means the message went out; text
 * still in place means the key did something else (a newline on a narrow
 * layout, an autocomplete pick, a busy composer) and the block is taken out.
 *
 * Rewinding a chat puts the rewound user message back into the composer, and a
 * message sent with annotations carries their blocks. Those blocks are taken
 * out of the box again, so a rewind gives back the user's own words only.
 */

import type { Annotation } from "../../shared/annotations";
import { formatAnnotations, paragraphAfter } from "../format";
import { logError } from "../log";
import type { AnnotationStore } from "../store";
import {
  COMPOSER,
  COMPOSER_ROOT,
  agentIdAround,
  deleteFromComposer,
  elementOf,
  insertIntoComposer,
  web,
  type DomButton,
  type DomKeyboardEvent,
  type DomListener,
  type DomTextArea,
} from "./dom";

/** A block this plugin wrote into a sent message: `<chat-selection …>…</chat-selection>`. */
const BLOCK = /<(?:chat|file)-selection\b[^>]*>[\s\S]*?<\/(?:chat|file)-selection>/g;
/** Any block opening, for the cheap check in the sweep. */
const BLOCK_MARK = /<(?:chat|file)-selection\b/;

/** How often the composer is checked for a block a rewind put back. */
const SWEEP_MS = 400;

/** Removes every selection block from `input`, with the blank lines around it. */
export function stripSelectionBlocks(input: DomTextArea): boolean {
  const value = input.value;
  BLOCK.lastIndex = 0;
  const ranges: Array<[number, number]> = [];
  for (const match of value.matchAll(BLOCK)) {
    if (match.index === undefined) continue;
    ranges.push([match.index, match.index + match[0].length]);
  }
  if (ranges.length === 0) return false;
  // From the last block backwards, so earlier offsets stay valid.
  for (const [start, end] of ranges.reverse()) {
    let from = start;
    while (from > 0 && value[from - 1] === "\n") from -= 1;
    let to = end;
    while (to < value.length && value[to] === "\n") to += 1;
    deleteFromComposer(input, from, to);
  }
  return true;
}

export function installSendHook(store: AnnotationStore): () => void {
  /** True while this hook is writing a block itself; the sweep must not take it out. */
  let appending = false;

  const attach = (input: DomTextArea) => {
    if (input.readOnly || input.disabled) return;
    // A rewind may have put an earlier message's annotation block back first.
    stripSelectionBlocks(input);
    // Slash commands run in the app and never reach the agent.
    if (input.value.trimStart().startsWith("/")) return;
    const agentId = agentIdAround(input);
    if (!agentId) return;
    const annotations = store.pending(agentId);
    if (annotations.length === 0) return;
    const block = paragraphAfter(input.value, formatAnnotations(annotations));
    appending = true;
    if (!insertIntoComposer(input, input.value.length, block)) {
      appending = false;
      return;
    }
    web.window.setTimeout(() => {
      settle(input, agentId, annotations, block);
      appending = false;
    }, 0);
  };

  const settle = (input: DomTextArea, agentId: string, annotations: Annotation[], block: string) => {
    const at = input.value.lastIndexOf(block);
    if (at >= 0) {
      deleteFromComposer(input, at, at + block.length);
      return;
    }
    const ids = annotations.map((annotation) => annotation.id);
    store.markSent(agentId, ids).catch((error: unknown) => logError("Could not mark annotations sent", error));
  };

  const onKeyDown: DomListener = (raw) => {
    const event = raw as DomKeyboardEvent;
    if (event.key !== "Enter" || event.shiftKey || event.altKey || event.isComposing) return;
    const target = elementOf(event.target);
    if (target?.matches(COMPOSER)) attach(target as DomTextArea);
  };

  /** The send button is the composer's last button, shown only while it holds text. */
  const onClick: DomListener = (event) => {
    const pressed = elementOf(event.target)?.closest("button") as DomButton | null;
    const root = pressed?.closest(COMPOSER_ROOT);
    if (!pressed || !root || pressed.disabled) return;
    const buttons = root.querySelectorAll("button");
    if (buttons[buttons.length - 1] !== pressed) return;
    const input = root.querySelector(COMPOSER) as DomTextArea | null;
    if (input?.value.trim()) attach(input);
  };

  const sweep = () => {
    if (appending) return;
    for (const element of Array.from(web.document.querySelectorAll(COMPOSER))) {
      const input = element as DomTextArea;
      if (input.readOnly || input.disabled) continue;
      if (BLOCK_MARK.test(input.value)) stripSelectionBlocks(input);
    }
  };
  const sweepTimer = web.window.setInterval(sweep, SWEEP_MS);

  web.document.addEventListener("keydown", onKeyDown, true);
  web.document.addEventListener("click", onClick, true);
  return () => {
    web.window.clearInterval(sweepTimer);
    web.document.removeEventListener("keydown", onKeyDown, true);
    web.document.removeEventListener("click", onClick, true);
  };
}
