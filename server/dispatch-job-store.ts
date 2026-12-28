import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { dispatchJobSchema, type DispatchJob } from "../shared/dispatch-jobs";

const stateDir = join(process.env.PASEO_HOME ?? join(homedir(), ".paseo"), "plugin-data", "selection-actions");
const filePath = join(stateDir, "dispatch-jobs.json");

const fileSchema = z.object({ version: z.literal(1), jobs: z.array(dispatchJobSchema) });

/** How many finished jobs one parent conversation keeps; older read ones go first. */
const JOBS_PER_PARENT_CAP = 50;

/** Dispatch job records for the conversation inbox, persisted across reloads and restarts. */
export class DispatchJobStore {
  private loaded: Promise<DispatchJob[]> | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly listeners = new Set<() => void>();

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async list(): Promise<DispatchJob[]> {
    const jobs = await this.load();
    return [...jobs].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  append(job: DispatchJob): Promise<void> {
    return this.mutate((jobs) => {
      jobs.push(job);
      pruneParent(jobs, job.parentAgentId);
    });
  }

  markRead(jobIds: readonly string[]): Promise<void> {
    const ids = new Set(jobIds);
    const readAt = new Date().toISOString();
    return this.mutate((jobs) => {
      for (const job of jobs) {
        if (ids.has(job.jobId) && job.readAt === null) job.readAt = readAt;
      }
    });
  }

  remove(jobIds: readonly string[]): Promise<void> {
    const ids = new Set(jobIds);
    return this.mutate((jobs) => {
      for (let index = jobs.length - 1; index >= 0; index -= 1) {
        if (ids.has(jobs[index]!.jobId)) jobs.splice(index, 1);
      }
    });
  }

  private mutate(change: (jobs: DispatchJob[]) => void): Promise<void> {
    const next = this.queue.then(async () => {
      const jobs = await this.load();
      change(jobs);
      await persist(jobs);
      this.notify();
    });
    this.queue = next.catch(() => undefined);
    return next;
  }

  private load(): Promise<DispatchJob[]> {
    this.loaded ??= readAll().catch((error: unknown) => {
      this.loaded = null;
      throw error;
    });
    return this.loaded;
  }

  private notify(): void {
    for (const listener of [...this.listeners]) listener();
  }
}

function pruneParent(jobs: DispatchJob[], parentAgentId: string): void {
  for (;;) {
    const indexes: number[] = [];
    for (let index = 0; index < jobs.length; index += 1) {
      if (jobs[index]!.parentAgentId === parentAgentId) indexes.push(index);
    }
    if (indexes.length <= JOBS_PER_PARENT_CAP) return;
    const read = indexes.filter((index) => jobs[index]!.readAt !== null);
    const pool = read.length > 0 ? read : indexes;
    const victim = pool.reduce((oldest, index) =>
      jobs[index]!.createdAt < jobs[oldest]!.createdAt ? index : oldest,
    );
    jobs.splice(victim, 1);
  }
}

async function readAll(): Promise<DispatchJob[]> {
  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const parsed = fileSchema.parse(JSON.parse(raw));
  return parsed.jobs;
}

async function persist(jobs: DispatchJob[]): Promise<void> {
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  const temporary = `${filePath}.${process.pid}.tmp`;
  const body: z.infer<typeof fileSchema> = { version: 1, jobs };
  await writeFile(temporary, `${JSON.stringify(body)}\n`, { mode: 0o600 });
  await rename(temporary, filePath);
}
