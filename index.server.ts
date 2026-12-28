import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { pickInstruction, selectionSettings } from "./shared/settings";
import { generatePromptRpc, type GeneratePromptInput } from "./shared/prompt";
import { dispatchRpc } from "./shared/dispatch";
import { listAnnotations, removeAnnotations, saveAnnotations } from "./shared/annotations";
import { AnnotationStore } from "./server/store";
import { DispatchLinkStore } from "./server/dispatch-store";
import { startDispatch } from "./server/dispatch";
import { readRecentConversation } from "./server/context";
import { requestPrompts } from "./server/llm";

export default function contribute(server: PluginServerContext) {
  const store = new AnnotationStore();
  const links = new DispatchLinkStore();
  const settings = server.registerSettings(selectionSettings);

  server.handle(listAnnotations, async () => ({ annotations: await store.all() }));
  server.handle(saveAnnotations, async ({ annotations }) => {
    await store.save(annotations);
    return {};
  });
  server.handle(removeAnnotations, async ({ ids }) => {
    await store.remove(ids);
    return {};
  });
  server.handle(generatePromptRpc, async (input: GeneratePromptInput, context: PluginHandlerContext) => {
    const state = await settings.read();
    if (state.status !== "ready") throw new Error(`设置不可用：${state.error}`);
    const template = pickInstruction(state.values, input.instructionId);
    const recent = await readRecentConversation(context.paseo, input.agentId, state.values.context);
    const prompts = await requestPrompts({
      template,
      endpoint: state.values.endpoint,
      skeletons: state.values.skeletons,
      selection: input.selection,
      rawInstruction: input.instruction,
      recent,
    });
    return { prompts };
  });
  server.handle(dispatchRpc, async (input, context: PluginHandlerContext) => {
    const state = await settings.read();
    if (state.status !== "ready") throw new Error(`设置不可用：${state.error}`);
    return startDispatch(input, {
      paseo: context.paseo,
      notifications: server.notifications,
      limits: state.values.context,
      links,
    });
  });

  return () => {};
}
