import { settingsRpc } from "@getpaseo/plugin";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { Platform } from "react-native";
import type { Annotation } from "../shared/annotations";
import { generatePromptRpc } from "../shared/prompt";
import { contextPreviewRpc } from "../shared/preview";
import { dispatchParentRpc, dispatchRpc, handoffRpc } from "../shared/dispatch";
import { selectionFieldsOf } from "../shared/selection";
import { selectionSettings, settingsSchema, type SettingsValues } from "../shared/settings";
import { sendQueued } from "./actions";
import type { AgentDirectory } from "./agents";
import { anchorLabel, formatBlock, formatQuickReply, paragraphAfter } from "./format";
import { CardDraftStore, type AnnotationStore } from "./store";
import {
  currentServerId,
  composerAround,
  composerForAgent,
  insertIntoComposer,
  isVisible,
  isWebDom,
  openAgentTab,
  watchAgentTabFocus,
  web,
  type DomTextArea,
} from "./web/dom";
import { installMarkers, type Markers } from "./web/markers";
import { installPopover, type Passage, type TargetInfo } from "./web/popover";
import { installSendHook } from "./web/send-hook";
import { installPageStyle } from "./web/theme";

/** How long a newly opened chat may take to show its composer. */
const COMPOSER_WAIT_MS = 4000;

type Rpc = PluginClientContext["rpc"];

/** The installed chat markers, for the composer pill's "show in chat". */
let installedMarkers: Markers | null = null;

/**
 * The selection-side features: the selection toolbar, comment cards, chat
 * markers, quick replies, prompt generation, and annotations joining sent
 * messages. Desktop app only; elsewhere the waiting list is the whole plugin.
 */
export function installWebSelectionActions(
  client: PluginClientContext,
  store: AnnotationStore,
  agents: AgentDirectory,
): () => void {
  if (Platform.OS !== "web" || !isWebDom()) return () => {};

  // Most recently focused chat per workspace, for a file selection's default
  // recipient. A chat tab that is showing when the plugin starts counts too.
  const focusOrder = new Map<string, string[]>();
  const noteFocus = (agentId: string) => {
    const info = agents.info(agentId);
    if (!info) return;
    const history = focusOrder.get(info.workspaceId) ?? [];
    focusOrder.set(info.workspaceId, [agentId, ...history.filter((id) => id !== agentId)]);
  };
  const stopWatchingTabs = watchAgentTabFocus(noteFocus);

  const removePageStyle = installPageStyle();
  const drafts = new CardDraftStore(client.rpc.bind(client));
  void drafts.load();
  let markers: Markers | null = null;
  const popover = installPopover({
    ownsChat: (agentId) => agents.has(agentId),
    targets(workspaceId): TargetInfo[] {
      const sameWorkspace = workspaceId ? agents.inWorkspace(workspaceId) : [];
      // The workspace id read from the page can differ from the agents' own
      // key; fall back to every known agent rather than offering nothing.
      const pool = sameWorkspace.length > 0 ? sameWorkspace : agents.all();
      const inWorkspace = pool.map((info) => ({ id: info.id, name: info.name }));
      const history = focusOrder.get(workspaceId ?? "") ?? [];
      const byId = new Map(inWorkspace.map((info) => [info.id, info]));
      const ordered: TargetInfo[] = [];
      for (const agentId of history) {
        const info = byId.get(agentId);
        if (!info) continue;
        ordered.push(info);
        byId.delete(agentId);
      }
      for (const info of inWorkspace) if (byId.has(info.id)) ordered.push(info);
      return ordered;
    },
    async annotate(passage: Passage, targetAgentId: string, comment: string) {
      await store.add({
        agentId: targetAgentId,
        ...selectionFieldsOf(passage),
        comment,
      });
      const active = web.document.activeElement;
      const fromCard =
        !active || active === web.document.body || active.getAttribute("data-paseo-selection-field") !== null;
      if (fromCard && passage.source === "chat") composerAround(passage.container)?.focus({ preventScroll: true });
    },
    async sendAnnotation(passage: Passage, targetAgentId: string, comment: string) {
      const fields = selectionFieldsOf(passage);
      await sendQueued(client.paseo, targetAgentId, formatBlock({ ...fields, comment }));
    },
    async quickReply(passage: Passage, targetAgentId: string, text: string) {
      await sendQueued(
        client.paseo,
        targetAgentId,
        formatQuickReply(text, selectionFieldsOf(passage)),
      );
    },
    async dispatch(passage: Passage, targetAgentId: string, instruction: string) {
      await client.rpc(dispatchRpc, {
        parentAgentId: targetAgentId,
        instruction,
        selection: {
          ...selectionFieldsOf(passage),
          label: anchorLabel(passage.anchor),
        },
      });
    },
    async isDispatchChild(agentId: string): Promise<boolean> {
      const result = await client.rpc(dispatchParentRpc, { childAgentId: agentId });
      return result.parentAgentId !== null;
    },
    async handoff(passage: Passage, childAgentId: string, comment: string) {
      await client.rpc(handoffRpc, {
        childAgentId,
        comment,
        selection: {
          ...selectionFieldsOf(passage),
          label: anchorLabel(passage.anchor),
        },
      });
    },
    generationOf: (cardKey) => store.generationOf(cardKey),
    previewContext: async (kind, passage, targetAgentId, instructionId, instruction) => {
      const result = await client.rpc(contextPreviewRpc, {
        agentId: targetAgentId,
        kind: kind === "prompt" ? "draft" : "dispatch",
        instruction,
        instructionId,
        selection: {
          ...selectionFieldsOf(passage),
          label: anchorLabel(passage.anchor),
        },
      });
      return result.tokens;
    },
    generate: (cardKey, passage, targetAgentId, instructionId, rawInstruction) =>
      store.generate(cardKey, async () => {
        const result = await client.rpc(generatePromptRpc, {
          agentId: targetAgentId,
          instructionId,
          instruction: rawInstruction,
          selection: { quote: passage.quote, label: anchorLabel(passage.anchor) },
        });
        return result;
      }),
    releaseGeneration: (cardKey) => store.releaseGeneration(cardKey),
    onStoreChange: (listener) => store.subscribe(listener),
    async fillComposer(_passage: Passage, targetAgentId: string, text: string) {
      const input = await composerOf(targetAgentId);
      if (!input) throw new Error("找不到这个会话的输入框，可能它已被关闭");
      const block = paragraphAfter(input.value, text.trim());
      if (!insertIntoComposer(input, input.value.length, block)) {
        throw new Error("没能把生成的 prompt 写进输入框");
      }
      if (!isVisible(input)) revealAgentTab(targetAgentId);
      input.focus({ preventScroll: true });
    },
    async readSettings(): Promise<SettingsValues> {
      const result = await client.rpc(settingsRpc(selectionSettings.id).read, {});
      if (result.status !== "ready") throw new Error(`设置不可用：${result.error}`);
      return settingsSchema.parse(result.values);
    },
    async rememberInstruction(id: string): Promise<void> {
      const result = await client.rpc(settingsRpc(selectionSettings.id).read, {});
      if (result.status !== "ready") return;
      const values = settingsSchema.parse(result.values);
      if (values.lastInstructionId === id) return;
      await client.rpc(settingsRpc(selectionSettings.id).write, {
        revision: result.revision,
        values: { ...values, lastInstructionId: id },
      });
    },
    save: (annotation: Annotation, comment: string) => store.setComment(annotation, comment),
    remove: (annotation: Annotation) => store.remove(annotation.agentId, [annotation.id]),
    closed: (annotation: Annotation) => markers?.release(annotation.id),
  }, drafts);
  const installed = installMarkers(store, popover.showAnnotation);
  markers = installed;
  installedMarkers = installed;
  const removeSendHook = installSendHook(store);

  return () => {
    if (installedMarkers === installed) installedMarkers = null;
    drafts.dispose();
    removeSendHook();
    installed.dispose();
    popover.dispose();
    removePageStyle();
    stopWatchingTabs();
  };

  function revealAgentTab(agentId: string): void {
    const info = agents.info(agentId);
    const serverId = currentServerId();
    if (!info || !serverId) return;
    openAgentTab({ serverId, workspaceId: info.workspaceId, agentId });
  }

  function composerOf(agentId: string): Promise<DomTextArea | null> {
    const existing = composerForAgent(agentId);
    if (existing) return Promise.resolve(existing);
    revealAgentTab(agentId);
    return new Promise((resolve) => {
      const deadline = Date.now() + COMPOSER_WAIT_MS;
      const attempt = () => {
        const found = composerForAgent(agentId);
        if (found) return resolve(found);
        if (Date.now() < deadline) web.window.requestAnimationFrame(attempt);
        else resolve(null);
      };
      web.window.requestAnimationFrame(attempt);
    });
  }
}

/** Shows an annotated chat passage and opens its card there; false when it is not on screen. */
export function editAnnotationInChat(annotation: Annotation): boolean {
  return installedMarkers?.reveal(annotation, { edit: true }) ?? false;
}

/** Opens an agent's tab on the web client; false when the DOM route is unavailable. */
export function openAgentInTab(target: { workspaceId: string; agentId: string }): boolean {
  if (Platform.OS !== "web" || !isWebDom()) return false;
  const serverId = currentServerId();
  if (!serverId) return false;
  openAgentTab({ serverId, workspaceId: target.workspaceId, agentId: target.agentId });
  return true;
}

/** Appends a paragraph to an agent's composer as a real edit, opening its tab when needed. */
export async function insertIntoAgentComposer(
  target: { workspaceId: string; agentId: string },
  text: string,
): Promise<void> {
  if (Platform.OS !== "web" || !isWebDom()) throw new Error("只能在桌面端把内容写进输入框");
  let input: DomTextArea | null = composerForAgent(target.agentId);
  if (!input) {
    if (!openAgentInTab(target)) throw new Error("找不到这个会话的输入框，可能它已被关闭");
    input = await waitForComposer(target.agentId);
  }
  if (!input) throw new Error("找不到这个会话的输入框，可能它已被关闭");
  const block = paragraphAfter(input.value, text.trim());
  if (!insertIntoComposer(input, input.value.length, block)) {
    throw new Error("没能把内容写进输入框");
  }
  if (!isVisible(input)) openAgentInTab(target);
  input.focus({ preventScroll: true });
}

function waitForComposer(agentId: string): Promise<DomTextArea | null> {
  return new Promise((resolve) => {
    const deadline = Date.now() + COMPOSER_WAIT_MS;
    const attempt = () => {
      const found = composerForAgent(agentId);
      if (found) return resolve(found);
      if (Date.now() < deadline) web.window.requestAnimationFrame(attempt);
      else resolve(null);
    };
    web.window.requestAnimationFrame(attempt);
  });
}
