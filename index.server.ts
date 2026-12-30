import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { pickInstruction, selectionSettings, type SettingsValues } from "./shared/settings";
import { generatePromptRpc, PROMPT_LIMITS, type GeneratePromptInput } from "./shared/prompt";
import { contextPreviewRpc } from "./shared/preview";
import { anchorMessageId } from "./shared/selection";
import { testEndpointRpc } from "./shared/endpoint";
import { dispatchParentRpc, dispatchRpc, handoffRpc } from "./shared/dispatch";
import { listAnnotations, removeAnnotations, saveAnnotations } from "./shared/annotations";
import { listDrafts, removeDraft, saveDraft } from "./shared/drafts";
import { SelectionUnitStore } from "./server/store";
import { DispatchLinkStore } from "./server/dispatch-store";
import { handoffToParent, previewDispatchTokens, startDispatch } from "./server/dispatch";
import { readRecentConversation } from "./server/context";
import { buildMessages, estimateMessagesTokens, probeEndpoint, requestPrompt } from "./server/llm";

export default function contribute(server: PluginServerContext) {
  const store = new SelectionUnitStore();
  const links = new DispatchLinkStore();
  const settings = server.registerSettings(selectionSettings);

  const draftMessages = async (
    values: SettingsValues,
    paseo: PluginHandlerContext["paseo"],
    input: GeneratePromptInput,
  ) => {
    const recent = await readRecentConversation(
      paseo,
      input.agentId,
      values.context,
      anchorMessageId(input.selection.anchor),
    );
    return buildMessages({
      template: pickInstruction(values, input.instructionId),
      endpoint: values.endpoint,
      skeletons: values.skeletons,
      selection: input.selection,
      rawInstruction: input.instruction,
      recent,
    });
  };

  server.handle(listAnnotations, async () => ({ annotations: await store.annotations() }));
  server.handle(saveAnnotations, async ({ annotations }) => {
    await store.saveAnnotations(annotations);
    return {};
  });
  server.handle(removeAnnotations, async ({ ids }) => {
    await store.removeAnnotations(ids);
    return {};
  });
  server.handle(listDrafts, async () => ({ drafts: await store.drafts() }));
  server.handle(saveDraft, async ({ key, draft }) => {
    await store.saveDraft(key, draft);
    return {};
  });
  server.handle(removeDraft, async ({ key }) => {
    await store.removeDraft(key);
    return {};
  });
  server.handle(testEndpointRpc, async ({ endpoint }) => probeEndpoint(endpoint));
  server.handle(generatePromptRpc, async (input: GeneratePromptInput, context: PluginHandlerContext) => {
    const state = await settings.read();
    if (state.status !== "ready") throw new Error(`设置不可用：${state.error}`);
    if (!input.instruction.trim()) throw new Error("先写一句你的要求，再点生成");
    const messages = await draftMessages(state.values, context.paseo, input);
    return requestPrompt(state.values.endpoint, messages);
  });
  server.handle(contextPreviewRpc, async (input, context: PluginHandlerContext) => {
    const state = await settings.read();
    if (state.status !== "ready") throw new Error(`设置不可用：${state.error}`);
    if (input.kind === "dispatch") {
      const tokens = await previewDispatchTokens(
        { parentAgentId: input.agentId, instruction: input.instruction, selection: input.selection },
        { paseo: context.paseo, links, limits: state.values.context },
      );
      return { tokens };
    }
    const messages = await draftMessages(state.values, context.paseo, input);
    return { tokens: estimateMessagesTokens(messages) };
  });
  server.handle(dispatchRpc, async (input, context: PluginHandlerContext) => {
    const state = await settings.read();
    if (state.status !== "ready") throw new Error(`设置不可用：${state.error}`);
    return startDispatch(input, {
      paseo: server.paseo,
      notifications: server.notifications,
      limits: state.values.context,
      links,
    });
  });
  server.handle(dispatchParentRpc, async ({ childAgentId }) => {
    const link = await links.parentOf(childAgentId);
    return { parentAgentId: link?.parentAgentId ?? null };
  });
  server.handle(handoffRpc, async (input, context: PluginHandlerContext) => {
    const state = await settings.read();
    const limits = state.status === "ready" ? state.values.context : { turns: PROMPT_LIMITS.contextTurns };
    await handoffToParent(input, { paseo: context.paseo, links, limits });
    return {};
  });

  return () => {};
}
