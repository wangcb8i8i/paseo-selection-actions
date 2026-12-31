/*
 * The floating UI: a toolbar over a selection (chat transcript or file pane),
 * the cards it opens (comment, quick replies, prompt generation), and the card
 * a chat marker opens for an existing annotation.
 *
 * Plugins have no portal, so it lives in a shadow root on `document.body`. The
 * comment field is the one light-DOM element, slotted into the shadow tree:
 * the app's keyboard shortcuts classify the event target, and a textarea reads
 * as editable while anything inside a shadow root reads as its host.
 */

import { copyText } from "@getpaseo/plugin/client/ui";
import type { Annotation } from "../../shared/annotations";
import { selectionKey, type SelectionFields } from "../../shared/selection";
import { isEndpointConfigured, presetLabel, type SettingsValues } from "../../shared/settings";
import type { CardDraft, CardDraftStore, GenerationState } from "../store";
import { logError } from "../log";
import {
  CHAT_SCROLL,
  FILE_PANE,
  agentIdAround,
  elementOf,
  fileContextAround,
  isVisible,
  readPassage,
  rowAnchor,
  visibleWorkspaceId,
  web,
  type DomButton,
  type DomElement,
  type DomEvent,
  type DomHighlight,
  type DomInput,
  type DomKeyboardEvent,
  type DomListener,
  type DomMouseEvent,
  type DomRange,
  type DomRect,
  type DomTextArea,
  type PassageSource,
} from "./dom";
import { DRAFT_HIGHLIGHT, SURFACE_CSS, applyThemeTokens, clamp, createLayer, icon } from "./theme";

/** A selected passage, in a chat transcript or a file pane, ready to be acted on. */
export interface Passage extends SelectionFields {
  source: "chat" | "file";
  /** The chat the selection sits in; null for a file selection. */
  agentId: string | null;
  /** The workspace the file pane shows; null for a chat selection. */
  workspaceId: string | null;
  /** The transcript or file pane the selection came from. */
  container: DomElement;
}

export interface TargetInfo {
  id: string;
  name: string;
}

export interface PopoverActions {
  /** Whether the selected chat's agent lives on this installation's host. */
  ownsChat(agentId: string): boolean;
  /** Receiving chats of a workspace, most recently focused first. */
  targets(workspaceId: string | null): TargetInfo[];
  annotate(passage: Passage, targetAgentId: string, comment: string): Promise<void>;
  /** Sends the note at once, as its own message, instead of queueing it for the next one. */
  sendAnnotation(passage: Passage, targetAgentId: string, comment: string): Promise<void>;
  quickReply(passage: Passage, targetAgentId: string, text: string): Promise<void>;
  /** Spawns a background child agent for this passage and instruction. */
  spawn(passage: Passage, targetAgentId: string, instruction: string): Promise<void>;
  /** Whether this chat is a Spawn child with a parent conversation. */
  isSpawnChild(agentId: string): Promise<boolean>;
  /** Sends the selected passage back to the child's parent conversation. */
  handoff(passage: Passage, childAgentId: string, comment: string): Promise<void>;
  generationOf(cardKey: string): GenerationState;
  /** The store keeps `cardKey` pending until the request settles. */
  generate(cardKey: string, passage: Passage, targetAgentId: string, instructionId: string | null, rawInstruction: string): Promise<{ prompt: string; tokens: number }>;
  /** Rough token count of what the card would send right now. */
  previewContext(kind: "prompt" | "spawn", passage: Passage, targetAgentId: string, instructionId: string | null, instruction: string): Promise<number>;
  releaseGeneration(cardKey: string): void;
  onStoreChange(listener: () => void): () => void;
  fillComposer(passage: Passage, targetAgentId: string, text: string): Promise<void>;
  readSettings(): Promise<SettingsValues>;
  /** Records which instruction template was last picked, so the settings page can show its body. */
  rememberInstruction(id: string): Promise<void>;
  save(annotation: Annotation, comment: string): Promise<void>;
  remove(annotation: Annotation): Promise<void>;
  closed(annotation: Annotation): void;
}

export interface Popover {
  showAnnotation(annotation: Annotation, anchor: () => DomRect | null, reference: DomElement): void;
  dispose(): void;
}

interface Selected {
  passage: Passage;
  /** A copy of the selection's range, painted while a card is open. */
  range: DomRange;
  first: DomRect;
  last: DomRect;
  anchor: DomElement;
}

type Mode =
  | { kind: "hidden" }
  | { kind: "toolbar"; selected: Selected; copied?: boolean }
  | { kind: "annotate"; selected: Selected }
  | { kind: "quick"; selected: Selected }
  | { kind: "prompt"; selected: Selected }
  | { kind: "spawn"; selected: Selected }
  | { kind: "feedback"; selected: Selected }
  | { kind: "annotation"; annotation: Annotation };

const GAP = 8;
/** How long a keyboard or touch selection must hold still before the toolbar shows. */
const SELECTION_SETTLE_MS = 300;
/** How long a copy button shows its check; the toolbar closes when it ends. */
const COPY_CONFIRM_MS = 700;
/** Hover dwell before the Reply card opens or closes. */
const HOVER_MS = 100;
/** Typing pause before re-estimating the context size. */
const PREVIEW_DEBOUNCE_MS = 250;

const POPOVER_CSS = `
.panel { position: fixed; display: none; }
.panel[data-mode] { display: flex; flex-direction: column; }
.toolbar { display: flex; align-items: center; gap: 2px; width: max-content; padding: 4px; }
.divider { width: 1px; align-self: stretch; margin: 4px 2px; background: var(--colors-border-accent); }
.toolbar .icon-button { width: 28px; height: 28px; }
.view { display: none; }
.panel[data-mode="toolbar"] .view[data-view="toolbar"],
.panel[data-mode="annotate"] .view[data-view="toolbar"],
.panel[data-mode="quick"] .view[data-view="toolbar"],
.panel[data-mode="prompt"] .view[data-view="toolbar"],
.panel[data-mode="spawn"] .view[data-view="toolbar"],
.panel[data-mode="feedback"] .view[data-view="toolbar"] { display: block; }
.panel:not([data-mode="toolbar"]) .view[data-view="card"] { display: flex; flex-direction: column; gap: 8px; padding: 12px; width: min(420px, var(--pa-card-max-width, calc(100vw - 16px))); max-height: var(--pa-card-max-height, none); overflow-y: auto; border-top: 1px solid var(--colors-border); }
.panel[data-mode="annotation"] .view[data-view="card"] { border-top: none; }
.header { display: none; align-items: center; justify-content: space-between; gap: 8px; }
.panel[data-mode="annotation"] .header { display: flex; }
.title { flex: 1 1 auto; min-width: 0; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.close { width: 24px; height: 24px; padding: 0; border-radius: 6px; color: var(--colors-foreground-muted); }
.section { display: none; }
.panel[data-mode="annotate"] .section[data-section="annotate"],
.panel[data-mode="annotation"] .section[data-section="annotate"],
.panel[data-mode="quick"] .section[data-section="quick"],
.panel[data-mode="prompt"] .section[data-section="prompt"],
.panel[data-mode="spawn"] .section[data-section="spawn"],
.panel[data-mode="feedback"] .section[data-section="feedback"] { display: flex; flex-direction: column; gap: 8px; }
.panel[data-mode="prompt"] .section[data-section="prompt"] > .action.default,
.panel[data-mode="spawn"] .section[data-section="spawn"] > .action.default { align-self: flex-start; }
.target { display: flex; flex-direction: column; gap: 4px; }
.target[hidden] { display: none; }
.chip { display: inline-flex; align-items: center; gap: 4px; max-width: 100%; min-width: 0; height: 24px; padding: 0 8px; border-radius: 6px; border: 1px solid var(--colors-border); background: var(--colors-surface1); color: var(--colors-foreground); font-size: 12px; align-self: flex-start; }
.chip:hover:not(:disabled) { background: var(--colors-surface2); }
.chip > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.chip::after { content: "▾"; flex: 0 0 auto; font-size: 10px; color: var(--colors-foreground-muted); }
.picker { display: flex; flex-direction: column; gap: 2px; max-height: 180px; overflow-y: auto; overflow-x: hidden; border: 1px solid var(--colors-border); border-radius: 6px; padding: 2px; background: var(--colors-surface1); }
.picker[hidden] { display: none; }
.options { display: flex; flex-direction: column; gap: 2px; max-height: 180px; overflow-y: auto; overflow-x: hidden; }
.pills { display: flex; flex-wrap: wrap; gap: 6px; max-height: 96px; overflow-y: auto; overflow-x: hidden; }
.pill { max-width: 100%; min-width: 0; height: 24px; padding: 0 10px; border-radius: 999px; border: 1px solid var(--colors-border); background: var(--colors-surface1); color: var(--colors-foreground-muted); font-size: 12px; }
.pill:hover:not(:disabled) { background: var(--colors-surface2); color: var(--colors-foreground); }
.pill[data-selected="true"] { border-color: var(--colors-accent); color: var(--colors-foreground); }
.pill > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.option { display: flex; align-items: center; gap: 6px; width: 100%; min-height: 28px; padding: 4px 8px; border-radius: 6px; justify-content: flex-start; text-align: left; color: var(--colors-foreground); }
.option:hover:not(:disabled), .option[data-selected="true"] { background: var(--colors-surface2); }
.option-mark { flex: 0 0 14px; width: 14px; font-size: 12px; color: var(--colors-accent); text-align: center; }
.option-label { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.option-static { font-size: 12px; color: var(--colors-foreground-muted); }
.list { display: flex; flex-direction: column; }
.check { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--colors-foreground-muted); cursor: pointer; user-select: none; }
.check input { margin: 0; accent-color: var(--colors-accent); }
.candidates { display: flex; flex-direction: column; gap: 6px; max-height: 260px; overflow-y: auto; overflow-x: hidden; }
.candidate { position: relative; border-radius: 6px; border: 1px solid var(--colors-border); background: var(--colors-surface1); color: var(--colors-foreground); }
.candidate:hover { background: var(--colors-surface2); }
.candidate-text { display: block; width: 100%; justify-content: flex-start; gap: 0; padding: 8px 36px 8px 8px; text-align: left; white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; line-height: 20px; border: none; border-radius: 6px; background: transparent; color: inherit; }
.candidate-copy { position: absolute; top: 4px; right: 4px; width: 24px; height: 24px; padding: 0; border-radius: 6px; color: var(--colors-foreground-muted); }
.candidate-copy:hover:not(:disabled) { background: var(--colors-surface1); color: var(--colors-foreground); }
.error:empty { display: none; }
.error { font-size: 12px; line-height: 16px; color: var(--colors-destructive); overflow-wrap: anywhere; }
.usage:empty { display: none; }
.usage { font-size: 11px; color: var(--colors-foreground-muted); margin-right: auto; align-self: center; }
.divider[hidden] { display: none; }
button[hidden] { display: none; }
.actions { display: flex; justify-content: flex-end; gap: 8px; }
.action { min-height: 32px; padding: 0 12px; border-radius: 12px; line-height: 18px; }
.action:active:not(:disabled) { opacity: 0.85; }
.action.ghost { color: var(--colors-foreground-muted); }
.action.ghost:hover:not(:disabled) { color: var(--colors-foreground); }
.action.default { background: var(--colors-accent); border-color: var(--colors-accent); color: var(--colors-accent-foreground); }
.action.outline { border-color: var(--colors-border); color: var(--colors-foreground); }
.action.outline:hover:not(:disabled) { background: var(--colors-surface2); }
`;

const MARKUP = `
<style>${SURFACE_CSS}${POPOVER_CSS}</style>
<div class="surface panel">
  <div class="view" data-view="toolbar">
    <div class="toolbar" role="toolbar" aria-label="选区动作">
      <button class="item" data-action="annotate">Note</button>
      <span class="divider" aria-hidden="true"></span>
      <button class="item" data-action="quick">Reply</button>
      <span class="divider" data-role="prompt-divider" aria-hidden="true" hidden></span>
      <button class="item" data-action="prompt" hidden>Draft</button>
      <span class="divider" aria-hidden="true"></span>
      <button class="item" data-action="spawn">Spawn</button>
      <span class="divider" data-role="handoff-divider" aria-hidden="true" hidden></span>
      <button class="item" data-action="feedback" hidden>Feedback</button>
      <span class="divider" aria-hidden="true"></span>
      <button class="icon-button" data-action="copy" title="复制" aria-label="复制选区">${icon("copy")}</button>
    </div>
  </div>
  <div class="view" data-view="card" role="dialog" aria-labelledby="selection-card-title">
    <div class="header">
      <span class="title" id="selection-card-title" data-role="title"></span>
      <button class="close" data-action="close" aria-label="关闭">${icon("x", 16)}</button>
    </div>
    <div class="target" data-role="target" hidden>
      <button class="chip" data-action="pick-target" aria-expanded="false"><span data-role="target-label"></span></button>
      <div class="picker" data-role="target-list" hidden></div>
    </div>
    <div class="section" data-section="annotate"><slot name="note"></slot></div>
    <div class="section" data-section="quick"><div class="pills" data-role="quick-list"></div></div>
    <div class="section" data-section="prompt">
      <div class="pills" data-role="instruction-list"></div>
      <slot name="prompt"></slot>
      <div class="candidates" data-role="candidates"></div>
    </div>
    <div class="section" data-section="spawn">
      <div class="pills" data-role="preset-list"></div>
      <slot name="spawn"></slot>
    </div>
    <div class="section" data-section="feedback"><slot name="feedback"></slot></div>
    <div class="error" role="alert" data-role="error"></div>
    <div class="actions">
      <div class="usage" data-role="usage"></div>
      <button class="action ghost" data-action="remove" hidden>删除</button>
      <button class="action ghost" data-action="cancel">取消</button>
      <button class="action outline" data-action="submit">加入</button>
      <button class="action default" data-action="send-note" hidden>发送</button>
      <button class="action default" data-action="generate" hidden>生成</button>
      <button class="action default" data-action="spawn-go" hidden>派发</button>
      <button class="action default" data-action="feedback-go" hidden>发回父会话</button>
    </div>
  </div>
</div>
`;

export function installPopover(actions: PopoverActions, drafts: CardDraftStore): Popover {
  const { host, root } = createLayer("popover", 2147483000);
  root.innerHTML = MARKUP;
  const panel = root.querySelector(".panel")!;
  const titleNode = root.querySelector('[data-role="title"]')!;
  const errorNode = root.querySelector('[data-role="error"]')!;
  const usageNode = root.querySelector('[data-role="usage"]')!;
  const targetRow = root.querySelector('[data-role="target"]')!;
  const targetLabel = root.querySelector('[data-role="target-label"]')!;
  const targetList = root.querySelector('[data-role="target-list"]')!;
  const quickList = root.querySelector('[data-role="quick-list"]')!;
  const candidatesNode = root.querySelector('[data-role="candidates"]')!;
  const instructionList = root.querySelector('[data-role="instruction-list"]')!;
  const presetList = root.querySelector('[data-role="preset-list"]')!;
  const submitButton = root.querySelector('[data-action="submit"]') as DomButton;
  const sendNoteButton = root.querySelector('[data-action="send-note"]') as DomButton;
  const removeButton = root.querySelector('[data-action="remove"]') as DomButton;
  const generateButton = root.querySelector('[data-action="generate"]') as DomButton;
  const spawnGoButton = root.querySelector('[data-action="spawn-go"]') as DomButton;
  const feedbackGoButton = root.querySelector('[data-action="feedback-go"]') as DomButton;
  const copyButton = root.querySelector('[data-action="copy"]') as DomButton;
  const handoffButton = root.querySelector('[data-action="feedback"]') as DomButton;
  const handoffDivider = root.querySelector('[data-role="handoff-divider"]') as DomElement;
  const promptButton = root.querySelector('[data-action="prompt"]') as DomButton;
  const promptDivider = root.querySelector('[data-role="prompt-divider"]') as DomElement;
  const toolbarBar = root.querySelector(".toolbar") as DomElement;
  const cardView = root.querySelector('[data-view="card"]') as DomElement;
  const replyButton = root.querySelector('[data-action="quick"]') as DomButton;
  const button = (action: string) => root.querySelector(`[data-action="${action}"]`) as DomButton;

  const setFieldStyle = (field: DomTextArea, entries: ReadonlyArray<readonly [string, string]>) => {
    for (const [property, value] of entries) field.style.setProperty(property, value, "important");
  };
  /** A light-DOM textarea, slotted into the shadow tree so the app's key handling reads it as editable. */
  const makeField = (slot: string): DomTextArea => {
    const element = web.document.createElement("textarea");
    element.setAttribute("slot", slot);
    element.setAttribute("data-paseo-selection-field", "");
    element.setAttribute("spellcheck", "true");
    element.rows = 3;
    setFieldStyle(element, [
      ["all", "unset"],
      ["box-sizing", "border-box"],
      ["display", "none"],
      ["width", "100%"],
      ["min-height", "64px"],
      ["max-height", "200px"],
      ["padding", "8px"],
      ["border", "1px solid var(--colors-border)"],
      ["border-radius", "6px"],
      ["outline", "none"],
      ["background", "var(--colors-surface1)"],
      ["color", "var(--colors-foreground)"],
      ["caret-color", "var(--colors-foreground)"],
      ["font-family", "var(--pa-font)"],
      ["font-size", "14px"],
      ["line-height", "20px"],
      ["white-space", "pre-wrap"],
      ["overflow-wrap", "anywhere"],
      ["overflow-y", "auto"],
      ["resize", "none"],
      ["user-select", "text"],
      ["-webkit-user-select", "text"],
      ["cursor", "text"],
    ]);
    host.appendChild(element);
    return element;
  };
  const showField = (field: DomTextArea, visible: boolean) => {
    field.hidden = !visible;
    setFieldStyle(field, [["display", visible ? "block" : "none"]]);
  };
  const noteField = makeField("note");
  const promptField = makeField("prompt");
  const spawnField = makeField("spawn");
  const feedbackField = makeField("feedback");
  noteField.addEventListener("input", () => {
    syncNoteDisabled();
    persistDraft();
  });
  promptField.addEventListener("input", () => {
    syncGenerateDisabled();
    persistDraft();
    previewUsage(PREVIEW_DEBOUNCE_MS);
  });
  spawnField.addEventListener("input", () => {
    spawnPresetId = null;
    syncSpawnPresetSelection();
    syncSpawnDisabled();
    persistDraft();
    previewUsage(PREVIEW_DEBOUNCE_MS);
  });
  feedbackField.addEventListener("input", () => {
    syncFeedbackDisabled();
    persistDraft();
  });
  const visibleField = (): DomTextArea => {
    if (!noteField.hidden) return noteField;
    if (!promptField.hidden) return promptField;
    if (!feedbackField.hidden) return feedbackField;
    return spawnField;
  };

  const draft = createDraftHighlight();

  let mode: Mode = { kind: "hidden" };
  let busy = false;
  let pending = 0;
  let flashTimer = 0;
  let cardChat: DomElement | null = null;
  let annotationAnchor: (() => DomRect | null) | null = null;
  let targets: TargetInfo[] = [];
  let targetAgentId: string | null = null;
  let presetsById = new Map<string, string>();
  let spawnPresetId: string | null = null;
  let instructionId: string | null = null;
  let cardKey = "";
  let draftKey = "";
  let cardSerial = 0;
  let usageSerial = 0;
  let usageTimer = 0;
  let hoverTimer = 0;
  let quickHover = false;
  let draftCheckSerial = 0;

  const liveSelectionRect = (selected: Selected): DomRect => {
    const rects = selected.range.getClientRects();
    return rects.length > 0 ? rects[0]! : selected.first;
  };

  const placePanel = () => {
    if (mode.kind === "hidden") return;
    if (mode.kind === "annotation") {
      const rect = annotationAnchor?.() ?? null;
      panel.style.setProperty("--pa-card-max-width", "calc(100vw - 16px)");
      panel.style.setProperty("--pa-card-max-height", "none");
      if (rect) place(rect, "below", "end");
      return;
    }
    const rect = liveSelectionRect(mode.selected);
    const toolbarWidth = toolbarBar.offsetWidth;
    const toolbarHeight = toolbarBar.offsetHeight;
    const { innerWidth, innerHeight } = web.window;
    const toolbarLeft = rect.left + rect.width / 2 - toolbarWidth / 2;
    const left = clamp(toolbarLeft, GAP, innerWidth - toolbarWidth - GAP);
    const aboveTop = rect.top - toolbarHeight - GAP;
    const belowTop = rect.bottom + GAP;
    const top = clamp(aboveTop >= GAP ? aboveTop : belowTop, GAP, innerHeight - toolbarHeight - GAP);
    panel.style.setProperty("--pa-card-max-width", `${Math.round(Math.max(200, innerWidth - left - GAP))}px`);
    panel.style.setProperty("--pa-card-max-height", `${Math.round(Math.max(120, innerHeight - GAP - top - toolbarHeight))}px`);
    panel.style.setProperty("left", `${Math.round(left)}px`);
    panel.style.setProperty("top", `${Math.round(top)}px`);
  };

  const place = (anchor: DomRect, prefer: "above" | "below", align: "center" | "end") => {
    const width = panel.offsetWidth;
    const height = panel.offsetHeight;
    const { innerWidth, innerHeight } = web.window;
    const preferredLeft = align === "center" ? anchor.left + anchor.width / 2 - width / 2 : anchor.right - width;
    const left = clamp(preferredLeft, GAP, innerWidth - width - GAP);
    const above = anchor.top - height - GAP;
    const below = anchor.bottom + GAP;
    const fitsAbove = above >= GAP;
    const fitsBelow = below + height <= innerHeight - GAP;
    const top =
      prefer === "above"
        ? fitsAbove || !fitsBelow
          ? above
          : below
        : fitsBelow || !fitsAbove
          ? below
          : above;
    panel.style.setProperty("left", `${Math.round(left)}px`);
    panel.style.setProperty("top", `${Math.round(clamp(top, GAP, innerHeight - height - GAP))}px`);
  };

  const clearHoverTimer = () => {
    web.window.clearTimeout(hoverTimer);
    hoverTimer = 0;
  };

  const inQuickHoverZone = (x: number, y: number): boolean => {
    const within = (rect: DomRect) => x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
    return within(replyButton.getBoundingClientRect()) || within(cardView.getBoundingClientRect());
  };

  const releaseCard = () => {
    const key = cardKey;
    cardKey = "";
    if (key) actions.releaseGeneration(key);
  };

  /** What an open card currently holds, stored under its selection's stable key. */
  const persistDraft = () => {
    if (!draftKey) return;
    const patch: Partial<CardDraft> = {};
    if (mode.kind === "annotate") patch.note = noteField.value;
    else if (mode.kind === "prompt") patch.prompt = promptField.value;
    else if (mode.kind === "spawn") {
      patch.spawn = spawnField.value;
    } else if (mode.kind === "feedback") {
      patch.feedback = feedbackField.value;
    } else return;
    drafts.update(draftKey, patch);
  };

  const renderCandidate = (text: string) => {
    candidatesNode.innerHTML = "";
    if (!text.trim()) return;
    const block = web.document.createElement("div");
    block.setAttribute("class", "candidate");
    const entry = web.document.createElement("button") as DomButton;
    entry.setAttribute("class", "candidate-text");
    entry.setAttribute("data-action", "candidate");
    entry.textContent = text;
    const copyNode = web.document.createElement("button") as DomButton;
    copyNode.setAttribute("class", "candidate-copy");
    copyNode.setAttribute("data-action", "copy-candidate");
    copyNode.setAttribute("title", "复制");
    copyNode.setAttribute("aria-label", "复制生成的 prompt");
    copyNode.innerHTML = icon("copy");
    block.appendChild(entry);
    block.appendChild(copyNode);
    candidatesNode.appendChild(block);
  };

  const showUsage = (tokens: number) => {
    usageNode.textContent = `将发送约 ${tokens} token`;
  };

  const clearUsageTimer = () => {
    if (usageTimer === 0) return;
    web.window.clearTimeout(usageTimer);
    usageTimer = 0;
  };

  const forgetUsage = () => {
    clearUsageTimer();
    usageSerial += 1;
    usageNode.textContent = "";
  };

  const previewUsage = (delayMs = 0) => {
    const current = mode;
    if (current.kind !== "prompt" && current.kind !== "spawn") return;
    const kind = current.kind;
    const selected = current.selected;
    const target = resolveTarget(selected);
    if (!target) return;
    clearUsageTimer();
    const ticket = ++usageSerial;
    const key = cardKey;
    const instruction = kind === "prompt" ? promptField.value : spawnField.value;
    const instructionChoice = kind === "prompt" ? instructionId : null;
    const send = () => {
      usageTimer = 0;
      void actions
        .previewContext(kind, selected.passage, target, instructionChoice, instruction)
        .then((tokens) => {
          if (mode.kind !== kind || cardKey !== key || ticket !== usageSerial) return;
          showUsage(tokens);
        })
        .catch((cause: unknown) => logError("Could not estimate the context tokens", cause));
    };
    if (delayMs > 0) usageTimer = web.window.setTimeout(send, delayMs);
    else send();
  };

  const syncGenerateDisabled = () => {
    if (mode.kind !== "prompt") return;
    const state = actions.generationOf(cardKey);
    generateButton.disabled = busy || state.pending || promptField.value.trim().length === 0;
  };

  const syncSpawnDisabled = () => {
    if (mode.kind !== "spawn") return;
    spawnGoButton.disabled = busy || spawnField.value.trim().length === 0;
  };

  const syncNoteDisabled = () => {
    if (mode.kind !== "annotate" && mode.kind !== "annotation") return;
    const empty = noteField.value.trim().length === 0;
    submitButton.disabled = busy || empty;
    sendNoteButton.disabled = busy || empty;
  };

  const syncFeedbackDisabled = () => {
    if (mode.kind !== "feedback") return;
    feedbackGoButton.disabled = busy || feedbackField.value.trim().length === 0;
  };

  const syncGenerateState = () => {
    if (mode.kind !== "prompt") return;
    const state = actions.generationOf(cardKey);
    const hasCandidates = state.hasCandidates || candidatesNode.querySelectorAll(".candidate").length > 0;
    generateButton.textContent = state.pending ? "生成中…" : hasCandidates ? "重新生成" : "生成";
    syncGenerateDisabled();
  };

  const setBusy = (value: boolean) => {
    busy = value;
    noteField.readOnly = value;
    promptField.readOnly = value;
    spawnField.readOnly = value;
    feedbackField.readOnly = value;
    for (const action of ["submit", "cancel", "remove", "close", "generate", "pick-target", "send-note", "spawn-go", "feedback-go"]) {
      button(action).disabled = value;
    }
    syncGenerateDisabled();
    syncSpawnDisabled();
    syncNoteDisabled();
    syncFeedbackDisabled();
  };

  const hide = () => {
    web.window.clearTimeout(flashTimer);
    clearHoverTimer();
    quickHover = false;
    draftCheckSerial += 1;
    const closing = mode;
    mode = { kind: "hidden" };
    releaseCard();
    cardChat = null;
    annotationAnchor = null;
    draft?.clear();
    setBusy(false);
    noteField.value = "";
    promptField.value = "";
    spawnField.value = "";
    feedbackField.value = "";
    errorNode.textContent = "";
    forgetUsage();
    panel.removeAttribute("data-mode");
    if (closing.kind === "annotation") actions.closed(closing.annotation);
  };

  const selectMode = (kind: string, reference: DomElement) => {
    applyThemeTokens(host, reference);
    errorNode.textContent = "";
    panel.setAttribute("data-mode", kind);
    for (const action of ["annotate", "quick", "prompt", "spawn", "feedback"]) {
      const tab = button(action);
      const selected = action === kind;
      tab.setAttribute("data-selected", String(selected));
      tab.setAttribute("aria-pressed", String(selected));
    }
  };

  const setDraftVisible = (visible: boolean) => {
    promptButton.hidden = !visible;
    promptDivider.hidden = !visible;
    if (mode.kind !== "hidden") placePanel();
  };

  const refreshDraftVisibility = () => {
    const serial = ++draftCheckSerial;
    void actions
      .readSettings()
      .then((values) => {
        if (serial !== draftCheckSerial) return;
        setDraftVisible(isEndpointConfigured(values.endpoint));
      })
      .catch(() => {
        if (serial === draftCheckSerial) setDraftVisible(false);
      });
  };

  const showToolbar = (selected: Selected) => {
    clearHoverTimer();
    quickHover = false;
    mode = { kind: "toolbar", selected };
    copyButton.innerHTML = icon("copy");
    handoffButton.hidden = true;
    handoffDivider.hidden = true;
    handoffButton.textContent = "Feedback";
    handoffButton.disabled = false;
    selectMode("toolbar", selected.anchor);
    placePanel();
    refreshDraftVisibility();
    const { passage } = selected;
    if (passage.source === "chat" && passage.agentId) {
      const agentId = passage.agentId;
      void actions
        .isSpawnChild(agentId)
        .then((isChild) => {
          if (!isChild || mode.kind !== "toolbar" || mode.selected !== selected) return;
          handoffButton.hidden = false;
          handoffDivider.hidden = false;
          placePanel();
        })
        .catch((cause: unknown) => logError("Could not check whether the chat is a spawn child", cause));
    }
  };

  const showError = (cause: unknown) => {
    errorNode.textContent = cause instanceof Error ? cause.message : String(cause);
  };

  /** Runs `work` with the controls disabled; closes on success, shows the error otherwise. */
  const run = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    errorNode.textContent = "";
    try {
      await work();
      hide();
    } catch (cause) {
      setBusy(false);
      showError(cause);
      const field = visibleField();
      if (!field.hidden) field.focus({ preventScroll: true });
    }
  };

  /** The chat selection's recipient is its own chat; a file selection picks one. */
  const resolveTarget = (selected: Selected): string | null => {
    const { passage } = selected;
    if (passage.source === "chat") return passage.agentId;
    if (targetAgentId && targets.some((item) => item.id === targetAgentId)) return targetAgentId;
    return targets[0]?.id ?? null;
  };

  /** One single-select row: a fixed check slot, then a label that truncates. */
  const optionRow = (
    action: string,
    attributes: Record<string, string>,
    label: string,
    selected: boolean,
  ): DomButton => {
    const entry = web.document.createElement("button") as DomButton;
    entry.setAttribute("class", "option");
    entry.setAttribute("data-action", action);
    entry.setAttribute("data-selected", String(selected));
    for (const [name, value] of Object.entries(attributes)) entry.setAttribute(name, value);
    const mark = web.document.createElement("span");
    mark.setAttribute("class", "option-mark");
    mark.textContent = selected ? "✓" : "";
    const text = web.document.createElement("span");
    text.setAttribute("class", "option-label");
    text.textContent = label;
    entry.appendChild(mark);
    entry.appendChild(text);
    entry.title = label;
    return entry;
  };

  /** One pill of a single-select group: the label only, selection carried by colour. */
  const pillRow = (
    action: string,
    attributes: Record<string, string>,
    label: string,
    selected: boolean,
    title = label,
  ): DomButton => {
    const entry = web.document.createElement("button") as DomButton;
    entry.setAttribute("class", "pill");
    entry.setAttribute("data-action", action);
    entry.setAttribute("data-selected", String(selected));
    entry.setAttribute("aria-pressed", String(selected));
    for (const [name, value] of Object.entries(attributes)) entry.setAttribute(name, value);
    const text = web.document.createElement("span");
    text.textContent = label;
    entry.appendChild(text);
    entry.title = title;
    return entry;
  };

  const emptyHint = (container: DomElement, what: string, tail = "") => {
    const line = web.document.createElement("div");
    line.setAttribute("class", "option-static");
    line.textContent = `还没有可用的 ${what}，去「设置 → Selection Actions」里添加${tail}`;
    container.appendChild(line);
  };

  const renderTargetRow = (selected: Selected) => {
    const { passage } = selected;
    if (passage.source !== "file") {
      targetRow.hidden = true;
      return;
    }
    targets = actions.targets(passage.workspaceId);
    const chosen = resolveTarget(selected);
    targetRow.hidden = false;
    targetLabel.textContent = chosen ? `发到：${targets.find((item) => item.id === chosen)?.name ?? chosen}` : "这个工作区还没有会话";
    targetList.innerHTML = "";
    for (const item of targets) {
      targetList.appendChild(optionRow("target", { "data-agent-id": item.id }, item.name, item.id === chosen));
    }
  };

  const openCard = (kind: "annotate" | "quick" | "prompt" | "spawn" | "feedback", selected: Selected, byHover = false) => {
    clearHoverTimer();
    quickHover = kind === "quick" && byHover;
    releaseCard();
    cardSerial += 1;
    cardKey = `card-${cardSerial}`;
    mode = { kind, selected };
    const { passage } = selected;
    draftKey = selectionKey(passage.agentId ?? passage.workspaceId ?? "", passage);
    selectMode(kind, selected.anchor);
    cardChat = passage.source === "chat" ? passage.container : null;
    draft?.clear();
    draft?.add(selected.range);
    forgetUsage();
    titleNode.textContent = kind === "annotate" ? "Note" : kind === "quick" ? "Reply" : kind === "spawn" ? "Spawn" : kind === "feedback" ? "Feedback" : "Draft";
    targetList.hidden = true;
    candidatesNode.innerHTML = "";
    showField(noteField, kind === "annotate");
    showField(promptField, kind === "prompt");
    showField(spawnField, kind === "spawn");
    showField(feedbackField, kind === "feedback");
    noteField.value = "";
    promptField.value = "";
    spawnField.value = "";
    feedbackField.value = "";
    const saved = drafts.get(draftKey);
    if (kind === "annotate") {
      noteField.value = saved.note;
    } else if (kind === "prompt") {
      promptField.value = saved.prompt;
      if (saved.instructionId) instructionId = saved.instructionId;
      renderCandidate(saved.candidates[0] ?? "");
    } else if (kind === "spawn") {
      spawnField.value = saved.spawn;
    } else if (kind === "feedback") {
      feedbackField.value = saved.feedback;
    }
    noteField.placeholder = "写一句批注…";
    promptField.placeholder = "写一句你的要求，例如：把这段改短一点…";
    spawnField.placeholder = "写一句话，或点上面的预设…";
    feedbackField.placeholder = "补充一句说明…";
    submitButton.hidden = kind !== "annotate";
    submitButton.textContent = "加入";
    sendNoteButton.hidden = kind !== "annotate";
    generateButton.hidden = kind !== "prompt";
    spawnGoButton.hidden = kind !== "spawn";
    feedbackGoButton.hidden = kind !== "feedback";
    button("cancel").hidden = false;
    removeButton.hidden = true;
    syncNoteDisabled();
    syncFeedbackDisabled();
    renderTargetRow(selected);
    spawnPresetId = null;
    placePanel();
    if (kind === "annotate") noteField.focus({ preventScroll: true });
    if (kind === "prompt") promptField.focus({ preventScroll: true });
    if (kind === "feedback") feedbackField.focus({ preventScroll: true });
    if (kind === "spawn") {
      syncSpawnDisabled();
      spawnField.focus({ preventScroll: true });
    }
    if (kind === "quick") void fillQuickList();
    if (kind === "prompt") {
      syncGenerateState();
      void fillPromptCard();
      previewUsage();
    }
    if (kind === "spawn") {
      void fillSpawnCard();
      previewUsage();
    }
  };

  const loadSettings = async (): Promise<SettingsValues | null> => {
    try {
      const values = await actions.readSettings();
      instructionId = instructionId ?? (values.lastInstructionId || values.instructions[0]?.id || null);
      return values;
    } catch (cause) {
      showError(cause);
      return null;
    }
  };

  const fillQuickList = async () => {
    const values = await loadSettings();
    if (!values || mode.kind !== "quick") return;
    presetsById = new Map(values.presets.map((preset) => [preset.id, preset.text]));
    const replies = values.presets.filter((preset) => preset.inReply);
    quickList.innerHTML = "";
    if (replies.length === 0) {
      emptyHint(quickList, "Reply 指令", "或打开开关");
      placePanel();
      return;
    }
    for (const reply of replies) {
      quickList.appendChild(
        pillRow("reply", { "data-reply-id": reply.id }, presetLabel(reply), false, reply.text),
      );
    }
    placePanel();
  };

  const syncSpawnPresetSelection = () => {
    for (const node of Array.from(presetList.querySelectorAll("button[data-preset-id]"))) {
      const selected = node.getAttribute("data-preset-id") === spawnPresetId;
      node.setAttribute("data-selected", String(selected));
      node.setAttribute("aria-pressed", String(selected));
    }
  };

  const fillSpawnCard = async () => {
    const values = await loadSettings();
    if (!values || mode.kind !== "spawn") return;
    presetsById = new Map(values.presets.map((preset) => [preset.id, preset.text]));
    const presets = values.presets.filter((preset) => preset.inSpawn);
    const matched = presets.find((preset) => preset.text === spawnField.value);
    spawnPresetId = matched?.id ?? null;
    presetList.innerHTML = "";
    if (presets.length === 0) {
      emptyHint(presetList, "Spawn 指令", "或打开开关，也可以直接写一句话");
    } else {
      for (const preset of presets) {
        presetList.appendChild(
          pillRow(
            "spawn-preset",
            { "data-preset-id": preset.id },
            presetLabel(preset),
            preset.id === spawnPresetId,
            preset.text,
          ),
        );
      }
    }
    placePanel();
  };

  const fillPromptCard = async () => {
    const values = await loadSettings();
    if (!values || mode.kind !== "prompt") return;
    instructionList.innerHTML = "";
    if (values.instructions.length === 0) {
      emptyHint(instructionList, "Draft 指令模板");
    } else {
      for (const item of values.instructions) {
        instructionList.appendChild(
          pillRow("instruction", { "data-instruction-id": item.id }, item.name, item.id === instructionId),
        );
      }
    }
    placePanel();
  };

  const showAnnotation = (annotation: Annotation, anchor: () => DomRect | null, reference: DomElement) => {
    releaseCard();
    mode = { kind: "annotation", annotation };
    draft?.clear();
    forgetUsage();
    selectMode("annotation", reference);
    cardChat = reference;
    titleNode.textContent = "批注";
    showField(noteField, true);
    showField(promptField, false);
    showField(spawnField, false);
    showField(feedbackField, false);
    noteField.value = annotation.comment;
    noteField.placeholder = "写一句批注…";
    removeButton.hidden = false;
    button("cancel").hidden = true;
    submitButton.hidden = false;
    submitButton.textContent = "保存";
    sendNoteButton.hidden = true;
    generateButton.hidden = true;
    spawnGoButton.hidden = true;
    feedbackGoButton.hidden = true;
    targetRow.hidden = true;
    candidatesNode.innerHTML = "";
    annotationAnchor = anchor;
    syncNoteDisabled();
    placePanel();
    noteField.focus({ preventScroll: true });
    noteField.setSelectionRange(noteField.value.length, noteField.value.length);
  };

  const currentSelected = (): Selected | null => {
    const current = mode;
    if (
      current.kind === "annotate" ||
      current.kind === "quick" ||
      current.kind === "prompt" ||
      current.kind === "spawn" ||
      current.kind === "feedback"
    ) {
      return current.selected;
    }
    return null;
  };

  const toolbarSelected = (): Selected | null => {
    if (mode.kind === "toolbar") return mode.selected;
    return currentSelected();
  };

  const submit = () => {
    const current = mode;
    if (current.kind === "annotate") {
      const target = resolveTarget(current.selected);
      if (!target) {
        showError("这个工作区还没有会话，先开一个会话再批注");
        return;
      }
      const text = noteField.value.trim();
      if (!text) return;
      const key = draftKey;
      void run(async () => {
        await actions.annotate(current.selected.passage, target, text);
        drafts.delete(key);
      });
    } else if (current.kind === "annotation") {
      const text = noteField.value.trim();
      if (!text) return;
      void run(() => actions.save(current.annotation, text));
    }
  };

  const sendNote = () => {
    const current = mode;
    if (current.kind !== "annotate") return;
    const target = resolveTarget(current.selected);
    if (!target) {
      showError("这个工作区还没有会话，先开一个会话再发送");
      return;
    }
    const text = noteField.value.trim();
    if (!text) return;
    const key = draftKey;
    void run(async () => {
      await actions.sendAnnotation(current.selected.passage, target, text);
      drafts.delete(key);
    });
  };

  const sendReply = (replyId: string) => {
    const current = mode;
    if (current.kind !== "quick") return;
    const target = resolveTarget(current.selected);
    if (!target) {
      showError("这个工作区还没有会话");
      return;
    }
    const text = presetsById.get(replyId);
    if (!text) return;
    void run(() => actions.quickReply(current.selected.passage, target, text));
  };

  const spawnNow = () => {
    const current = mode;
    if (current.kind !== "spawn") return;
    const target = resolveTarget(current.selected);
    if (!target) {
      showError("这个工作区还没有会话");
      return;
    }
    const instruction = spawnField.value.trim();
    if (!instruction) {
      showError("先写一句话，或点一个预设");
      spawnField.focus({ preventScroll: true });
      return;
    }
    const key = draftKey;
    void run(async () => {
      await actions.spawn(current.selected.passage, target, instruction);
      drafts.delete(key);
    });
  };

  const generate = () => {
    const current = mode;
    if (current.kind !== "prompt") return;
    const target = resolveTarget(current.selected);
    if (!target) {
      showError("这个工作区还没有会话");
      return;
    }
    const rawInstruction = promptField.value.trim();
    if (!rawInstruction) {
      showError("先写一句你的要求，再点生成");
      promptField.focus({ preventScroll: true });
      return;
    }
    const key = cardKey;
    if (actions.generationOf(key).pending) return;
    errorNode.textContent = "";
    candidatesNode.innerHTML = "";
    drafts.update(draftKey, { candidates: [] });
    syncGenerateState();
    void (async () => {
      try {
        const result = await actions.generate(key, current.selected.passage, target, instructionId, rawInstruction);
        if (mode.kind !== "prompt" || cardKey !== key) return;
        renderCandidate(result.prompt);
        clearUsageTimer();
        usageSerial += 1;
        showUsage(result.tokens);
        drafts.update(draftKey, { candidates: [result.prompt], prompt: promptField.value });
        syncGenerateState();
        placePanel();
      } catch (cause) {
        if (mode.kind === "prompt" && cardKey === key) showError(cause);
      }
    })();
  };

  const chooseCandidate = (buttonNode: DomButton) => {
    const current = mode;
    if (current.kind !== "prompt") return;
    const target = resolveTarget(current.selected);
    const text = buttonNode.textContent ?? "";
    if (!target || !text.trim()) return;
    const key = draftKey;
    void run(async () => {
      await actions.fillComposer(current.selected.passage, target, text);
      drafts.delete(key);
    });
  };

  const copy = () => {
    const selected = toolbarSelected();
    if (!selected) return;
    const target = copyButton;
    copyText(selected.passage.quote.trim()).then(
      () => {
        if (mode.kind === "toolbar") mode = { ...mode, copied: true };
        target.innerHTML = icon("check");
        web.window.clearTimeout(flashTimer);
        flashTimer = web.window.setTimeout(hide, COPY_CONFIRM_MS);
      },
      (cause: unknown) => logError("Could not copy the selection", cause),
    );
  };

  const sendFeedback = () => {
    const current = mode;
    if (current.kind !== "feedback") return;
    const { passage } = current.selected;
    if (passage.source !== "chat" || !passage.agentId) return;
    const agentId = passage.agentId;
    const comment = feedbackField.value.trim();
    if (!comment) return;
    const key = draftKey;
    void run(async () => {
      await actions.handoff(passage, agentId, comment);
      drafts.delete(key);
    });
  };

  const handlers: Record<string, (pressed: DomButton) => void> = {
    annotate: () => {
      const selected = toolbarSelected();
      if (selected) openCard("annotate", selected);
    },
    quick: () => {
      const selected = toolbarSelected();
      if (!selected) return;
      if (mode.kind === "quick") showToolbar(selected);
      else openCard("quick", selected);
    },
    prompt: () => {
      const selected = toolbarSelected();
      if (selected) openCard("prompt", selected);
    },
    spawn: () => {
      const selected = toolbarSelected();
      if (selected) openCard("spawn", selected);
    },
    "spawn-preset": (pressed) => {
      const id = pressed.getAttribute("data-preset-id");
      const text = id ? presetsById.get(id) : undefined;
      if (!id || !text) return;
      spawnPresetId = id;
      spawnField.value = text;
      syncSpawnPresetSelection();
      syncSpawnDisabled();
      if (draftKey) drafts.update(draftKey, { spawn: text });
      previewUsage();
      spawnField.focus({ preventScroll: true });
    },
    "spawn-go": spawnNow,
    copy,
    feedback: () => {
      const selected = toolbarSelected();
      if (selected) openCard("feedback", selected);
    },
    "feedback-go": sendFeedback,
    cancel: hide,
    close: hide,
    submit,
    "send-note": sendNote,
    remove: () => {
      const current = mode;
      if (current.kind === "annotation") void run(() => actions.remove(current.annotation));
    },
    generate,
    "pick-target": () => {
      const open = targetList.hidden;
      targetList.hidden = !open;
      button("pick-target").setAttribute("aria-expanded", String(open));
      placePanel();
    },
    target: (pressed) => {
      const agentId = pressed.getAttribute("data-agent-id");
      if (!agentId) return;
      targetAgentId = agentId;
      targetList.hidden = true;
      const selected = currentSelected();
      if (selected) renderTargetRow(selected);
      previewUsage();
      placePanel();
    },
    instruction: (pressed) => {
      const id = pressed.getAttribute("data-instruction-id");
      if (!id) return;
      instructionId = id;
      if (mode.kind === "prompt" && draftKey) drafts.update(draftKey, { instructionId: id });
      void actions.rememberInstruction(id).catch((error: unknown) => logError("Could not remember the instruction", error));
      if (mode.kind === "prompt") {
        void fillPromptCard();
        previewUsage();
      }
    },
    reply: (pressed) => {
      const id = pressed.getAttribute("data-reply-id");
      if (id) sendReply(id);
    },
    candidate: (pressed) => chooseCandidate(pressed),
    "copy-candidate": (pressed) => {
      const text = pressed.parentElement?.querySelector(".candidate-text")?.textContent?.trim() ?? "";
      if (!text) return;
      copyText(text).then(
        () => {
          pressed.innerHTML = icon("check");
          web.window.setTimeout(() => {
            if (pressed.isConnected) pressed.innerHTML = icon("copy");
          }, COPY_CONFIRM_MS);
        },
        (cause: unknown) => logError("Could not copy the generated prompt", cause),
      );
    },
  };

  const onPanelPointerDown: DomListener = (event) => {
    if (event.target === noteField || event.target === promptField || event.target === spawnField || event.target === feedbackField) return;
    if (elementOf(event.target)?.closest(".check")) return;
    event.preventDefault();
  };
  const onPanelClick: DomListener = (event) => {
    const pressed = elementOf(event.target)?.closest("button[data-action]") as DomButton | null;
    const action = pressed?.getAttribute("data-action");
    if (!pressed || !action || pressed.disabled) return;
    handlers[action]?.(pressed);
  };
  panel.addEventListener("mousedown", onPanelPointerDown);
  panel.addEventListener("click", onPanelClick);

  const onReplyEnter: DomListener = () => {
    if (mode.kind !== "toolbar" || mode.copied) return;
    clearHoverTimer();
    hoverTimer = web.window.setTimeout(() => {
      hoverTimer = 0;
      if (mode.kind !== "toolbar" || mode.copied) return;
      openCard("quick", mode.selected, true);
    }, HOVER_MS);
  };
  const onReplyLeave: DomListener = () => {
    if (mode.kind === "toolbar") clearHoverTimer();
  };
  const scheduleHoverClose = () => {
    if (hoverTimer !== 0) return;
    hoverTimer = web.window.setTimeout(() => {
      hoverTimer = 0;
      if (mode.kind === "quick" && quickHover) showToolbar(mode.selected);
    }, HOVER_MS);
  };
  const onHoverPointerMove: DomListener = (raw) => {
    if (!quickHover) return;
    const event = raw as DomMouseEvent;
    if (inQuickHoverZone(event.clientX, event.clientY)) clearHoverTimer();
    else scheduleHoverClose();
  };
  const onHoverPointerGone: DomListener = () => {
    if (quickHover) scheduleHoverClose();
  };
  replyButton.addEventListener("pointerenter", onReplyEnter);
  replyButton.addEventListener("pointerleave", onReplyLeave);
  web.document.addEventListener("pointermove", onHoverPointerMove, true);
  web.document.addEventListener("pointerleave", onHoverPointerGone);

  const onCardKeyDown: DomListener = (raw) => {
    if (mode.kind === "hidden" || mode.kind === "toolbar") return;
    const event = raw as DomKeyboardEvent;
    if (event.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      hide();
    } else if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.altKey &&
      (event.target === noteField || event.target === promptField || event.target === spawnField || event.target === feedbackField)
    ) {
      event.preventDefault();
      event.stopPropagation();
      if (mode.kind === "prompt") generate();
      else if (mode.kind === "spawn") spawnNow();
      else if (mode.kind === "feedback") sendFeedback();
      else if (mode.kind === "annotate" && event.target === noteField) sendNote();
      else submit();
    }
  };
  web.window.addEventListener("keydown", onCardKeyDown, true);
  const stopStoreWatch = actions.onStoreChange(syncGenerateState);

  const sync = () => {
    pending = 0;
    if (mode.kind !== "hidden" && mode.kind !== "toolbar") return;
    if (mode.kind === "toolbar" && mode.copied) return;
    const selected = readSelection(host, actions);
    if (selected) showToolbar(selected);
    else if (mode.kind === "toolbar") hide();
  };
  const schedule = (delay = 0) => {
    web.window.clearTimeout(pending);
    pending = web.window.setTimeout(sync, delay);
  };
  const inside = (event: DomEvent) => event.target !== null && host.contains(event.target);

  let pointerDown = false;
  const onPointerDown: DomListener = (event) => {
    pointerDown = true;
    if (mode.kind === "hidden" || inside(event)) return;
    if (mode.kind === "annotate") {
      if (noteField.value.trim()) submit();
      else hide();
    } else hide();
  };
  const onPointerUp: DomListener = (event) => {
    pointerDown = false;
    if (!inside(event)) schedule();
  };
  const onSelectionChange: DomListener = () => {
    const selection = web.window.getSelection();
    if (!selection || selection.isCollapsed) {
      if (mode.kind === "toolbar" && !mode.copied) hide();
      return;
    }
    if (!pointerDown && (mode.kind === "hidden" || mode.kind === "toolbar")) schedule(SELECTION_SETTLE_MS);
  };
  const onViewportChange: DomListener = () => {
    if (mode.kind === "toolbar") schedule();
    else if (mode.kind !== "hidden") placePanel();
  };

  const { document, window } = web;
  document.addEventListener("pointerdown", onPointerDown, true);
  document.addEventListener("pointerup", onPointerUp, true);
  document.addEventListener("pointercancel", onPointerUp, true);
  document.addEventListener("selectionchange", onSelectionChange);
  window.addEventListener("scroll", onViewportChange, true);
  window.addEventListener("resize", onViewportChange);

  let watchFrame = 0;
  const watchCard = () => {
    watchFrame = 0;
    if (cardChat && !(cardChat.isConnected && isVisible(cardChat))) hide();
  };
  const cardObserver = new web.MutationObserver(() => {
    if (cardChat && watchFrame === 0) watchFrame = window.requestAnimationFrame(watchCard);
  });
  cardObserver.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["style", "class"],
  });

  return {
    showAnnotation,
    dispose() {
      stopStoreWatch();
      mode = { kind: "hidden" };
      releaseCard();
      clearHoverTimer();
      quickHover = false;
      replyButton.removeEventListener("pointerenter", onReplyEnter);
      replyButton.removeEventListener("pointerleave", onReplyLeave);
      document.removeEventListener("pointermove", onHoverPointerMove, true);
      document.removeEventListener("pointerleave", onHoverPointerGone);
      window.clearTimeout(pending);
      window.clearTimeout(flashTimer);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("pointerup", onPointerUp, true);
      document.removeEventListener("pointercancel", onPointerUp, true);
      document.removeEventListener("selectionchange", onSelectionChange);
      window.removeEventListener("scroll", onViewportChange, true);
      window.removeEventListener("resize", onViewportChange);
      window.removeEventListener("keydown", onCardKeyDown, true);
      cardObserver.disconnect();
      window.cancelAnimationFrame(watchFrame);
      draft?.clear();
      web.CSS?.highlights?.delete(DRAFT_HIGHLIGHT);
      host.remove();
    },
  };
}

/**
 * The live selection, or null unless it is non-empty and sits inside one chat
 * transcript or one file pane this installation can act on.
 */
function readSelection(ignore: DomElement, actions: PopoverActions): Selected | null {
  const selection = web.window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return null;
  const anchorText = selection.toString();
  if (!anchorText.trim()) return null;

  const range = selection.getRangeAt(0);
  const start = elementOf(range.startContainer);
  const end = elementOf(range.endContainer);
  if (!start || !end || ignore.contains(start)) return null;

  const rects = range.getClientRects();
  const bounds = range.getBoundingClientRect();
  const first = rects.length > 0 ? rects[0]! : bounds;
  const last = rects.length > 0 ? rects[rects.length - 1]! : bounds;
  if (first.width === 0 && first.height === 0) return null;

  const transcript = start.closest(CHAT_SCROLL);
  if (transcript && end.closest(CHAT_SCROLL) === transcript) {
    const agentId = agentIdAround(transcript);
    if (!agentId || !actions.ownsChat(agentId)) return null;
    return {
      passage: {
        source: "chat",
        agentId,
        workspaceId: null,
        ...readPassage(selection, range, start),
        anchorText,
        anchor: rowAnchor(start),
        container: transcript,
      },
      range: range.cloneRange(),
      first,
      last,
      anchor: start,
    };
  }

  const pane = start.closest(FILE_PANE);
  if (pane && isVisible(pane) && end.closest(FILE_PANE) === pane) {
    const context = fileContextAround(start);
    if (!context.path) return null;
    return {
      passage: {
        source: "file",
        agentId: null,
        workspaceId: context.workspaceId ?? visibleWorkspaceId(),
        quote: selection.toString(),
        code: null,
        anchorText,
        anchor: { kind: "file", path: context.path, lineStart: null, lineEnd: null },
        container: pane,
      },
      range: range.cloneRange(),
      first,
      last,
      anchor: start,
    };
  }
  return null;
}

function createDraftHighlight(): DomHighlight | null {
  const { Highlight, CSS } = web;
  if (!Highlight || !CSS?.highlights) return null;
  const highlight = new Highlight();
  CSS.highlights.set(DRAFT_HIGHLIGHT, highlight);
  return highlight;
}
