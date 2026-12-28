import { settingsRpc } from "@getpaseo/plugin";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { Platform } from "react-native";
import type { Annotation } from "../shared/annotations";
import { generatePromptRpc } from "../shared/prompt";
import { dispatchRpc } from "../shared/dispatch";
import { selectionSettings, settingsSchema, type SettingsValues } from "../shared/settings";
import { sendQueued } from "./actions";
import type { AgentDirectory } from "./agents";
import { anchorLabel, formatBlock, formatQuickReply, paragraphAfter } from "./format";
import { installRewindCleanup } from "./rewind";
import type { AnnotationStore } from "./store";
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
        quote: passage.quote,
        code: passage.code,
        anchorText: passage.anchorText,
        anchor: passage.anchor,
        comment,
      });
      const active = web.document.activeElement;
      const fromCard =
        !active || active === web.document.body || active.getAttribute("data-paseo-selection-field") !== null;
      if (fromCard && passage.source === "chat") composerAround(passage.container)?.focus({ preventScroll: true });
    },
    async sendAnnotation(passage: Passage, targetAgentId: string, comment: string) {
      await sendQueued(
        client.paseo,
        targetAgentId,
        formatBlock({ quote: passage.quote, code: passage.code, anchor: passage.anchor, comment }),
      );
      const saved = await store.add({
        agentId: targetAgentId,
        quote: passage.quote,
        code: passage.code,
        anchorText: passage.anchorText,
        anchor: passage.anchor,
        comment,
      });
      await store.markSent(targetAgentId, [saved.id]);
    },
    async quickReply(passage: Passage, targetAgentId: string, text: string) {
      await sendQueued(
        client.paseo,
        targetAgentId,
        formatQuickReply(text, { quote: passage.quote, code: passage.code, anchor: passage.anchor }),
      );
    },
    async dispatch(passage: Passage, targetAgentId: string, instruction: string, resultCard: boolean) {
      await client.rpc(dispatchRpc, {
        parentAgentId: targetAgentId,
        instruction,
        resultCard,
        selection: {
          quote: passage.quote,
          code: passage.code,
          anchor: passage.anchor,
          label: anchorLabel(passage.anchor),
        },
      });
    },
    generationOf: (cardKey) => store.generationOf(cardKey),
    generate: (cardKey, passage, targetAgentId, instructionId, rawInstruction) =>
      store.generate(cardKey, async () => {
        const result = await client.rpc(generatePromptRpc, {
          agentId: targetAgentId,
          instructionId,
          instruction: rawInstruction,
          selection: { quote: passage.quote, label: anchorLabel(passage.anchor) },
        });
        return result.prompts;
      }),
    releaseGeneration: (cardKey) => store.releaseGeneration(cardKey),
    onStoreChange: (listener) => store.subscribe(listener),
    async fillComposer(_passage: Passage, targetAgentId: string, text: string) {
      const input = await composerOf(targetAgentId);
      if (!input) throw new Error("找不到这个会话的输入框，可能它已被关闭");
      const block = paragraphAfter(input.value, text.trim());
      if (!insertIntoComposer(input, input.value.length, block)) {
        throw new Error("没能把候选写进输入框");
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
  });
  const installed = installMarkers(store, popover.showAnnotation);
  markers = installed;
  installedMarkers = installed;
  const removeSendHook = installSendHook(store);
  const removeRewindCleanup = installRewindCleanup(client.paseo, store, agents);

  return () => {
    if (installedMarkers === installed) installedMarkers = null;
    removeRewindCleanup();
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
