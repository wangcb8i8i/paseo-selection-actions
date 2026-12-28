import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { pickInstruction, selectionSettings } from "./shared/settings";
import { generatePromptRpc, type GeneratePromptInput } from "./shared/prompt";
import { testEndpointRpc } from "./shared/endpoint";
import { dispatchRpc } from "./shared/dispatch";
import {
  deleteDispatchJobs,
  dispatchJobsSubscription,
  listDispatchJobs,
  markDispatchJobsRead,
} from "./shared/dispatch-jobs";
import { listAnnotations, removeAnnotations, saveAnnotations } from "./shared/annotations";
import { listDrafts, removeDraft, saveDraft } from "./shared/drafts";
import { SelectionUnitStore } from "./server/store";
import { DispatchJobStore } from "./server/dispatch-job-store";
import { DispatchLinkStore } from "./server/dispatch-store";
import { startDispatch } from "./server/dispatch";
import { readRecentConversation } from "./server/context";
import { probeEndpoint, requestPrompts } from "./server/llm";

export default function contribute(server: PluginServerContext) {
  const store = new SelectionUnitStore();
  const links = new DispatchLinkStore();
  const jobs = new DispatchJobStore();
  const settings = server.registerSettings(selectionSettings);

  server.handle(listDispatchJobs, async () => ({ jobs: await jobs.list() }));
  server.handle(markDispatchJobsRead, async ({ jobIds }) => {
    await jobs.markRead(jobIds);
    return {};
  });
  server.handle(deleteDispatchJobs, async ({ jobIds }) => {
    await jobs.remove(jobIds);
    return {};
  });
  server.handle(dispatchJobsSubscription, async (_input, context) => {
    const push = () => {
      void jobs
        .list()
        .then((list) => context.push({ jobs: list }))
        .catch((error: unknown) => console.error("[selection-actions] could not push dispatch jobs", error));
    };
    const unsubscribe = jobs.subscribe(push);
    push();
    return () => unsubscribe();
  });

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
      jobs,
    });
  });

  return () => {};
}
