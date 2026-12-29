import { randomUUID } from "node:crypto";
import type { PluginHandlerContext, PluginNotifications } from "@getpaseo/plugin/server";
import {
  DISPATCH_CHILD_TITLE,
  formatDispatchPrompt,
  formatHandoffPrompt,
  type DispatchInput,
  type DispatchOutput,
  type DispatchResult,
  type DispatchSelection,
  type HandoffInput,
} from "../shared/dispatch";
import { excerpt } from "../shared/format";
import { anchorMessageId } from "../shared/selection";
import type { ContextLimits } from "../shared/settings";
import { estimateTokens } from "../shared/token";
import {
  readConversationAfter,
  readDispatchInstructionAt,
  readRecentConversationWithWatermark,
  type TimelineWatermark,
} from "./context";
import type { DispatchLinkStore } from "./dispatch-store";

type Paseo = PluginHandlerContext["paseo"];
type AgentHandle = ReturnType<Paseo["agents"]["ref"]>;
type RunOutcome = Awaited<ReturnType<AgentHandle["run"]>>;

export interface DispatchRuntime {
  paseo: Paseo;
  notifications: PluginNotifications;
  limits: ContextLimits;
  links: DispatchLinkStore;
}

interface Job {
  jobId: string;
  child: AgentHandle;
  parentAgentId: string;
  instruction: string;
  selection: DispatchSelection;
  anchorId: string | null;
  created: boolean;
  runtime: DispatchRuntime;
}

const queues = new Map<string, Promise<void>>();
const parentLocks = new Map<string, Promise<void>>();
const PERMISSION_POLL_MS = 1000;

export function startDispatch(input: DispatchInput, runtime: DispatchRuntime): Promise<DispatchOutput> {
  return withParentLock(input.parentAgentId, () => startDispatchLocked(input, runtime));
}

function withParentLock<Result>(parentAgentId: string, work: () => Promise<Result>): Promise<Result> {
  const previous = parentLocks.get(parentAgentId) ?? Promise.resolve();
  const next = previous.then(work, work);
  const settled = next.then(
    () => undefined,
    () => undefined,
  );
  parentLocks.set(parentAgentId, settled);
  void settled.then(() => {
    if (parentLocks.get(parentAgentId) === settled) parentLocks.delete(parentAgentId);
  });
  return next;
}

async function startDispatchLocked(input: DispatchInput, runtime: DispatchRuntime): Promise<DispatchOutput> {
  const { paseo } = runtime;
  const target = await resolveTarget(input.parentAgentId, runtime);
  const { snapshot, model, provider, cwd } = target;
  let child = target.child;
  const created = child === null;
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
    });
  }

  try {
    await runtime.links.register({
      parentAgentId: input.parentAgentId,
      childAgentId: child.id,
      provider,
      model,
      cwd,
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
      anchorId: anchorMessageId(input.selection.anchor),
      created,
      runtime,
    }),
  );
  return { jobId, childAgentId: childHandle.id, title: DISPATCH_CHILD_TITLE };
}

export async function previewDispatchTokens(
  input: DispatchInput,
  runtime: Pick<DispatchRuntime, "paseo" | "links" | "limits">,
): Promise<number> {
  const target = await resolveTarget(input.parentAgentId, runtime);
  const reused = target.child !== null;
  const background = await readBackground(
    runtime.paseo,
    input.parentAgentId,
    runtime.limits,
    anchorMessageId(input.selection.anchor),
    reused ? target.previous?.watermark ?? null : null,
  );
  const prompt = formatDispatchPrompt({
    selection: input.selection,
    instruction: input.instruction,
    recent: background.recent,
    reused,
    recentDelta: background.recentDelta,
    changedFiles: background.changedFiles,
    anchored: background.anchored,
    resynced: reused && !background.recentDelta,
  });
  return estimateTokens(prompt);
}

async function resolveTarget(
  parentAgentId: string,
  runtime: Pick<DispatchRuntime, "paseo" | "links" | "limits">,
) {
  const { paseo } = runtime;
  const parent = paseo.agents.ref(parentAgentId);
  const snapshot = parent.current() ?? (await parent.refresh())?.agent ?? null;
  if (!snapshot) throw new Error("找不到这个会话，无法派出子 agent");
  const model = snapshot.model?.trim();
  if (!model) throw new Error("当前会话还没有选择模型，先在输入框选好模型再派出");
  const provider = `${snapshot.provider}/${model}`;
  const cwd = snapshot.cwd;

  const previous = await runtime.links.get(parentAgentId).catch(() => null);
  let child: AgentHandle | null = null;
  if (previous && previous.provider === snapshot.provider && previous.model === model && previous.cwd === cwd) {
    child = await liveChild(paseo, previous.childAgentId);
  }
  return { snapshot, model, provider, cwd, previous, child };
}

interface Background {
  recent: string;
  watermark: TimelineWatermark | null;
  recentDelta: boolean;
  changedFiles: string[];
  anchored: boolean;
}

async function readBackground(
  paseo: Paseo,
  parentAgentId: string,
  limits: ContextLimits,
  anchorId: string | null,
  cursor: TimelineWatermark | null,
): Promise<Background> {
  if (cursor) {
    const delta = await readConversationAfter(paseo, parentAgentId, cursor, limits);
    return {
      recent: delta.text,
      watermark: delta.watermark ?? cursor,
      recentDelta: !delta.reset,
      changedFiles: delta.changedFiles,
      anchored: false,
    };
  }
  const initial = await readRecentConversationWithWatermark(paseo, parentAgentId, limits, anchorId);
  return {
    recent: initial.text,
    watermark: initial.watermark,
    recentDelta: false,
    changedFiles: initial.changedFiles,
    anchored: initial.anchored,
  };
}

interface BuiltPrompt {
  text: string;
  watermark: TimelineWatermark | null;
  before: { watermark: TimelineWatermark | null; instruction: string };
}

async function buildPrompt(job: Job): Promise<BuiltPrompt> {
  const link = await job.runtime.links.get(job.parentAgentId).catch(() => null);
  const background = await readBackground(
    job.runtime.paseo,
    job.parentAgentId,
    job.runtime.limits,
    job.anchorId,
    link?.watermark ?? null,
  );
  const reused = !job.created;
  const text = formatDispatchPrompt({
    selection: job.selection,
    instruction: job.instruction,
    recent: background.recent,
    reused,
    recentDelta: background.recentDelta,
    changedFiles: background.changedFiles,
    anchored: background.anchored,
    resynced: reused && !background.recentDelta,
  });
  return {
    text,
    watermark: background.watermark,
    before: { watermark: link?.watermark ?? null, instruction: link?.lastInstruction ?? "" },
  };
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
  await deliver(result, job.runtime);
}

async function runJob(job: Job): Promise<DispatchResult> {
  const prepared = await buildPrompt(job);
  try {
    await job.runtime.links.commit(job.parentAgentId, job.child.id, prepared.watermark, job.instruction);
  } catch (error) {
    console.error("[selection-actions] could not commit the dispatch watermark", error);
  }
  let outcome: RunOutcome;
  try {
    // The SDK default wait is 10 minutes; 0 removes that limit.
    outcome = await job.child.run(prepared.text, { timeoutMs: 0 });
  } catch (error) {
    try {
      await job.runtime.links.restore(
        job.parentAgentId,
        job.child.id,
        prepared.before.watermark,
        prepared.before.instruction,
      );
    } catch (rollbackError) {
      console.error("[selection-actions] could not roll back the dispatch watermark", rollbackError);
    }
    throw error;
  }
  const announced = new Set<string>();

  // The SDK run/waitForFinish calls settle when a turn needs attention, so a
  // permission pause is not the end of the job; keep waiting for the approval
  // and resume watching the same turn. A transient error or timeout signal is
  // not the end either while the child is still running its turn.
  for (;;) {
    if (outcome.status === "permission") {
      const waiting = await announcePermission(job, outcome, announced);
      if (!(await permissionCleared(job.child, waiting))) {
        return errorResult(job, "子 agent 在等待授权时被归档或关闭");
      }
      outcome = await job.child.waitForFinish(0);
      continue;
    }
    if ((outcome.status === "error" || outcome.status === "timeout") && (await childStillRunning(job.child))) {
      await sleep(PERMISSION_POLL_MS);
      outcome = await job.child.waitForFinish(0);
      continue;
    }
    break;
  }
  return buildResult(job, outcome);
}

async function childStillRunning(child: AgentHandle): Promise<boolean> {
  const fetched = await child.refresh().catch(() => null);
  const snapshot = fetched?.agent ?? child.current();
  return snapshot?.status === "running" || snapshot?.status === "initializing";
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
      body: `${detail}批准后会自动接着跑，完成后会再发通知。`,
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
  const fallback = outcome.status === "timeout" ? "子 agent 未结束，等待被中断" : "子 agent 报错结束";
  return {
    ...base,
    status: "error",
    result: outcome.error?.trim() || outcome.lastMessage?.trim() || fallback,
  };
}

function errorResult(job: Job, message: string): DispatchResult {
  return { ...baseOf(job), status: "error", result: message || "Dispatch 失败" };
}

async function deliver(result: DispatchResult, runtime: DispatchRuntime): Promise<void> {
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
  const prefix = result.status === "done" ? "Dispatch 完成" : "Dispatch 失败";
  return `${prefix}：${excerpt(result.instruction, 20)}`;
}

export async function handoffToParent(
  input: HandoffInput,
  runtime: Pick<DispatchRuntime, "paseo" | "links">,
): Promise<void> {
  const link = await runtime.links.parentOf(input.childAgentId);
  if (!link) throw new Error("当前会话不是 Dispatch 子会话，无法交给父会话");
  const task = (await readDispatchInstructionAt(runtime.paseo, input.childAgentId, anchorMessageId(input.selection.anchor))) ?? "";
  const text = formatHandoffPrompt({
    selection: input.selection,
    instruction: task,
    comment: input.comment,
  });
  await runtime.paseo.agents.ref(link.parentAgentId).send(text, { activeTurnBehavior: "queue" });
}
