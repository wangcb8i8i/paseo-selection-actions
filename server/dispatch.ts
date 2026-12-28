import { randomUUID } from "node:crypto";
import type { PluginHandlerContext, PluginNotifications } from "@getpaseo/plugin/server";
import {
  DISPATCH_CHILD_METADATA_KEY,
  DISPATCH_CHILD_TITLE,
  DISPATCH_TIMELINE_KIND,
  DISPATCH_TIMELINE_VERSION,
  DISPATCH_TIMEOUT_MS,
  formatDispatchPrompt,
  type DispatchInput,
  type DispatchOutput,
  type DispatchResult,
  type DispatchSelection,
} from "../shared/dispatch";
import { excerpt } from "../shared/format";
import type { ContextLimits } from "../shared/settings";
import {
  readConversationAfter,
  readRecentConversationWithWatermark,
  type TimelineWatermark,
} from "./context";
import type { DispatchJobStore } from "./dispatch-job-store";
import type { DispatchLinkStore } from "./dispatch-store";

type Paseo = PluginHandlerContext["paseo"];
type AgentHandle = ReturnType<Paseo["agents"]["ref"]>;
type RunOutcome = Awaited<ReturnType<AgentHandle["run"]>>;

export interface DispatchRuntime {
  paseo: Paseo;
  notifications: PluginNotifications;
  limits: ContextLimits;
  links: DispatchLinkStore;
  jobs: DispatchJobStore;
}

interface Job {
  jobId: string;
  child: AgentHandle;
  parentAgentId: string;
  instruction: string;
  selection: DispatchSelection;
  prompt: string;
  runtime: DispatchRuntime;
  resultCard: boolean;
}

const queues = new Map<string, Promise<void>>();
const PERMISSION_POLL_MS = 1000;

export async function startDispatch(input: DispatchInput, runtime: DispatchRuntime): Promise<DispatchOutput> {
  const { paseo } = runtime;
  const parent = paseo.agents.ref(input.parentAgentId);
  const snapshot = parent.current() ?? (await parent.refresh())?.agent ?? null;
  if (!snapshot) throw new Error("找不到这个会话，无法派出子 agent");
  const model = snapshot.model?.trim();
  if (!model) throw new Error("当前会话还没有选择模型，先在输入框选好模型再派出");
  const provider = `${snapshot.provider}/${model}`;
  const cwd = snapshot.cwd;

  const previous = await runtime.links.get(input.parentAgentId).catch(() => null);
  let child: AgentHandle | null = null;
  let reused = false;
  if (previous && previous.provider === snapshot.provider && previous.model === model && previous.cwd === cwd) {
    child = await liveChild(paseo, previous.childAgentId);
    reused = child !== null;
  }
  if (reused && child) {
    const known = child.current()?.metadata?.[DISPATCH_CHILD_METADATA_KEY];
    if (known !== input.parentAgentId) {
      try {
        await child.setMetadata({ [DISPATCH_CHILD_METADATA_KEY]: input.parentAgentId });
      } catch (error) {
        console.error("[selection-actions] could not mark dispatch child", error);
      }
    }
  }

  let recent = "";
  let watermark: TimelineWatermark | null = null;
  if (reused && previous?.watermark) {
    const delta = await readConversationAfter(paseo, input.parentAgentId, previous.watermark, runtime.limits);
    recent = delta.text;
    watermark = delta.watermark ?? previous.watermark;
  } else {
    const initial = await readRecentConversationWithWatermark(paseo, input.parentAgentId, runtime.limits);
    recent = initial.text;
    watermark = initial.watermark;
  }

  if (!child) {
    child = await paseo.agents.create({
      parent: input.parentAgentId,
      config: {
        provider,
        options: snapshot.options ?? undefined,
        thinkingOptionId: snapshot.thinkingOptionId ?? undefined,
      },
      cwd,
      title: DISPATCH_CHILD_TITLE,
      metadata: { [DISPATCH_CHILD_METADATA_KEY]: input.parentAgentId },
    });
    reused = false;
  }

  const prompt = formatDispatchPrompt({
    selection: input.selection,
    instruction: input.instruction,
    recent,
    reused,
  });

  try {
    await runtime.links.set({
      parentAgentId: input.parentAgentId,
      childAgentId: child.id,
      provider: snapshot.provider,
      model,
      cwd,
      watermark,
      updatedAt: new Date().toISOString(),
    });
  } catch (error) {
    console.error("[selection-actions] could not persist dispatch link", error);
  }

  const jobId = randomUUID();
  const childHandle = child;
  enqueue(childHandle.id, () =>
    settle({
      jobId,
      child: childHandle,
      parentAgentId: input.parentAgentId,
      instruction: input.instruction,
      selection: input.selection,
      prompt,
      runtime,
      resultCard: input.resultCard,
    }),
  );
  return { jobId, childAgentId: childHandle.id, title: DISPATCH_CHILD_TITLE };
}

async function liveChild(paseo: Paseo, childAgentId: string): Promise<AgentHandle | null> {
  try {
    const handle = paseo.agents.ref(childAgentId);
    const snapshot = handle.current() ?? (await handle.refresh())?.agent ?? null;
    if (!snapshot || snapshot.archivedAt) return null;
    return handle;
  } catch {
    return null;
  }
}

function enqueue(childAgentId: string, work: () => Promise<void>): void {
  const previous = queues.get(childAgentId) ?? Promise.resolve();
  const next = previous.then(work).catch((error: unknown) => {
    console.error("[selection-actions] dispatch job failed", error);
  });
  queues.set(childAgentId, next);
  void next.then(() => {
    if (queues.get(childAgentId) === next) queues.delete(childAgentId);
  });
}

async function settle(job: Job): Promise<void> {
  let result: DispatchResult;
  try {
    result = await runJob(job);
  } catch (error) {
    result = errorResult(job, error instanceof Error ? error.message : String(error));
  }
  await deliver(job.parentAgentId, result, job.runtime, job.resultCard);
}

async function runJob(job: Job): Promise<DispatchResult> {
  let remaining = DISPATCH_TIMEOUT_MS;
  let startedAt = Date.now();
  let outcome = await job.child.run(job.prompt, { timeoutMs: remaining });
  const announced = new Set<string>();

  // The SDK run/waitForFinish calls settle when a turn needs attention, so a
  // permission pause is not the end of the job; keep waiting for the approval
  // and resume watching the same turn.
  while (outcome.status === "permission") {
    remaining -= Date.now() - startedAt;
    const waiting = await announcePermission(job, outcome, announced);
    if (!(await permissionCleared(job.child, waiting))) {
      return errorResult(job, "子 agent 在等待授权时被归档或关闭");
    }
    if (remaining <= 0) return timeoutResult(job);
    startedAt = Date.now();
    outcome = await job.child.waitForFinish(remaining);
  }
  return buildResult(job, outcome);
}

async function announcePermission(
  job: Job,
  outcome: RunOutcome,
  announced: Set<string>,
): Promise<string[]> {
  const pending = outcome.final?.pendingPermissions ?? job.child.current()?.pendingPermissions ?? [];
  const ids = pending.map((request) => request.id);
  let first = pending.find((request) => !announced.has(request.id));
  if (first) {
    for (const request of pending) announced.add(request.id);
  } else if (pending.length === 0 && !announced.has("pending")) {
    announced.add("pending");
    first = undefined;
  } else {
    return ids;
  }
  const detail = first?.title?.trim() ? `需要批准：${first.title.trim()}。` : "";
  try {
    await job.runtime.notifications.send({
      title: `Dispatch 等待授权：${excerpt(job.instruction, 20)}`,
      body: `${detail}批准后会自动接着跑，完成后送回结果。`,
      key: `dispatch:${job.jobId}:permission:${first?.id ?? "pending"}`,
      data: { childAgentId: job.child.id },
    });
  } catch (error) {
    console.error("[selection-actions] could not notify dispatch permission", error);
  }
  return ids;
}

async function permissionCleared(child: AgentHandle, requestIds: string[]): Promise<boolean> {
  if (requestIds.length === 0) {
    await sleep(PERMISSION_POLL_MS);
    return true;
  }
  let failures = 0;
  for (;;) {
    const fetched = await child.refresh().catch(() => null);
    if (!fetched) {
      failures += 1;
      if (failures >= 5) return false;
    } else {
      failures = 0;
      if (fetched.agent.archivedAt) return false;
      const pending = new Set(fetched.agent.pendingPermissions.map((request) => request.id));
      if (requestIds.every((id) => !pending.has(id))) return true;
    }
    await sleep(PERMISSION_POLL_MS);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function baseOf(job: Job) {
  return {
    jobId: job.jobId,
    instruction: job.instruction,
    selectionExcerpt: excerpt(job.selection.quote, 80),
    label: job.selection.label,
    childAgentId: job.child.id,
    createdAt: new Date().toISOString(),
  };
}

function buildResult(job: Job, outcome: RunOutcome): DispatchResult {
  const base = baseOf(job);
  if (outcome.status === "idle") {
    return { ...base, status: "done", result: outcome.lastMessage?.trim() || "（子 agent 没有返回文本）" };
  }
  if (outcome.status === "error") {
    return {
      ...base,
      status: "error",
      result: outcome.error?.trim() || outcome.lastMessage?.trim() || "子 agent 报错结束",
    };
  }
  return timeoutResult(job);
}

function timeoutResult(job: Job): DispatchResult {
  return {
    ...baseOf(job),
    status: "timeout",
    result: "子 agent 超过 10 分钟仍未完成，点开它可以查看当前进度",
  };
}

function errorResult(job: Job, message: string): DispatchResult {
  return { ...baseOf(job), status: "error", result: message || "Dispatch 失败" };
}

async function deliver(
  parentAgentId: string,
  result: DispatchResult,
  runtime: DispatchRuntime,
  insertCard: boolean,
): Promise<void> {
  try {
    await runtime.jobs.append({
      ...result,
      parentAgentId,
      readAt: null,
    });
  } catch (error) {
    console.error("[selection-actions] could not persist dispatch job", error);
  }
  if (insertCard) {
    try {
      await runtime.paseo.agents.ref(parentAgentId).timeline.append({
        type: "plugin",
        id: result.jobId,
        kind: DISPATCH_TIMELINE_KIND,
        version: DISPATCH_TIMELINE_VERSION,
        data: result,
      });
    } catch (error) {
      console.error("[selection-actions] could not append dispatch result", error);
    }
  }
  try {
    await runtime.notifications.send({
      title: notificationTitle(result),
      body: excerpt(result.result, 140),
      key: `dispatch:${result.jobId}`,
      data: { childAgentId: result.childAgentId },
    });
  } catch (error) {
    console.error("[selection-actions] could not notify dispatch result", error);
  }
}

function notificationTitle(result: DispatchResult): string {
  const prefix =
    result.status === "done"
      ? "Dispatch 完成"
      : result.status === "error"
        ? "Dispatch 失败"
        : result.status === "timeout"
          ? "Dispatch 超时"
          : "Dispatch 等待授权";
  return `${prefix}：${excerpt(result.instruction, 20)}`;
}
