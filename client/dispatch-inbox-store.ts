import type { PluginClientContext, PluginSubscriptionHandle } from "@getpaseo/plugin/client";
import {
  deleteDispatchJobs,
  dispatchJobsSubscription,
  listDispatchJobs,
  markDispatchJobsRead,
  type DispatchJob,
} from "../shared/dispatch-jobs";
import { logError } from "./log";

const EMPTY: readonly DispatchJob[] = [];

/** The client's copy of the daemon's dispatch job records, grouped by parent conversation. */
export class DispatchInboxStore {
  private byAgent = new Map<string, readonly DispatchJob[]>();
  private readonly listeners = new Set<() => void>();
  private loading: Promise<void> | null = null;
  private readonly subscription: PluginSubscriptionHandle;

  constructor(private readonly client: PluginClientContext) {
    this.subscription = client.subscribe(dispatchJobsSubscription, {}, (event) => {
      this.apply(event.jobs);
    });
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** The parent conversation's jobs, newest first. The array is replaced on every change. */
  get(agentId: string): readonly DispatchJob[] {
    return this.byAgent.get(agentId) ?? EMPTY;
  }

  load(): Promise<void> {
    this.loading ??= this.client
      .rpc(listDispatchJobs, {})
      .then(({ jobs }) => this.apply(jobs))
      .catch((error: unknown) => logError("Could not load dispatch jobs", error))
      .finally(() => {
        this.loading = null;
      });
    return this.loading;
  }

  async markRead(jobIds: readonly string[]): Promise<void> {
    if (jobIds.length === 0) return;
    const ids = new Set(jobIds);
    const readAt = new Date().toISOString();
    this.mutate((jobs) =>
      jobs.map((job) => (ids.has(job.jobId) && job.readAt === null ? { ...job, readAt } : job)),
    );
    await this.persist(() => this.client.rpc(markDispatchJobsRead, { jobIds: [...jobIds] }));
  }

  async remove(jobIds: readonly string[]): Promise<void> {
    if (jobIds.length === 0) return;
    const ids = new Set(jobIds);
    this.mutate((jobs) => jobs.filter((job) => !ids.has(job.jobId)));
    await this.persist(() => this.client.rpc(deleteDispatchJobs, { jobIds: [...jobIds] }));
  }

  dispose(): void {
    void this.subscription.release();
  }

  private apply(jobs: readonly DispatchJob[]): void {
    const byAgent = new Map<string, DispatchJob[]>();
    for (const job of [...jobs].sort((a, b) => b.createdAt.localeCompare(a.createdAt))) {
      const list = byAgent.get(job.parentAgentId);
      if (list) list.push(job);
      else byAgent.set(job.parentAgentId, [job]);
    }
    this.byAgent = byAgent;
    this.notify();
  }

  private mutate(change: (jobs: readonly DispatchJob[]) => readonly DispatchJob[]): void {
    const next = new Map<string, readonly DispatchJob[]>();
    for (const [agentId, jobs] of this.byAgent) {
      const changed = change(jobs);
      if (changed.length > 0) next.set(agentId, changed);
    }
    this.byAgent = next;
    this.notify();
  }

  private async persist(write: () => Promise<unknown>): Promise<void> {
    try {
      await write();
    } catch (error) {
      void this.load();
      throw error;
    }
  }

  private notify(): void {
    for (const listener of [...this.listeners]) listener();
  }
}
