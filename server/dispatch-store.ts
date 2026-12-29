import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

const stateDir = join(process.env.PASEO_HOME ?? join(homedir(), ".paseo"), "plugin-data", "selection-actions");
const filePath = join(stateDir, "dispatch.json");

const watermarkSchema = z.object({ epoch: z.string(), seq: z.number().int().nonnegative() });

export const dispatchLinkSchema = z.object({
  parentAgentId: z.string().min(1),
  childAgentId: z.string().min(1),
  provider: z.string().min(1),
  model: z.string().min(1),
  cwd: z.string().min(1),
  watermark: watermarkSchema.nullable(),
  pendingWatermark: watermarkSchema.nullable().default(null),
  lastInstruction: z.string().default(""),
  updatedAt: z.string(),
});
export type DispatchLink = z.infer<typeof dispatchLinkSchema>;

const fileSchema = z.object({ version: z.literal(1), links: z.array(dispatchLinkSchema) });

/** One reusable dispatch child per parent conversation, kept across reloads and restarts. */
export class DispatchLinkStore {
  private loaded: Promise<Map<string, DispatchLink>> | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  async get(parentAgentId: string): Promise<DispatchLink | null> {
    const all = await this.load();
    return all.get(parentAgentId) ?? null;
  }

  async parentOf(childAgentId: string): Promise<DispatchLink | null> {
    const all = await this.load();
    for (const link of all.values()) {
      if (link.childAgentId === childAgentId) return link;
    }
    return null;
  }

  /** Advances the delivered watermark once the queued prompt is handed to the child. */
  commit(parentAgentId: string, watermark: z.infer<typeof watermarkSchema> | null, instruction: string): Promise<void> {
    return this.mutate((all) => {
      const link = all.get(parentAgentId);
      if (!link) return;
      const pending = link.pendingWatermark;
      const pendingIsThis = watermark !== null && sameWatermark(pending, watermark);
      all.set(parentAgentId, {
        ...link,
        watermark: watermark ?? link.watermark,
        pendingWatermark: pendingIsThis ? null : pending,
        lastInstruction: instruction,
        updatedAt: new Date().toISOString(),
      });
    });
  }

  set(link: DispatchLink): Promise<void> {
    return this.mutate((all) => {
      all.set(link.parentAgentId, link);
    });
  }

  private mutate(change: (all: Map<string, DispatchLink>) => void): Promise<void> {
    const next = this.queue.then(async () => {
      const all = await this.load();
      change(all);
      await persist(all);
    });
    this.queue = next.catch(() => undefined);
    return next;
  }

  private load(): Promise<Map<string, DispatchLink>> {
    this.loaded ??= readAll().catch((error: unknown) => {
      this.loaded = null;
      throw error;
    });
    return this.loaded;
  }
}

function sameWatermark(
  left: { epoch: string; seq: number } | null,
  right: { epoch: string; seq: number },
): boolean {
  return left !== null && left.epoch === right.epoch && left.seq === right.seq;
}

async function readAll(): Promise<Map<string, DispatchLink>> {
  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Map();
    throw error;
  }
  const parsed = fileSchema.parse(JSON.parse(raw));
  // Plugins restart without their in-memory job queue, so an uncommitted watermark has no job behind it.
  return new Map(parsed.links.map((link) => [link.parentAgentId, { ...link, pendingWatermark: null }]));
}

async function persist(all: Map<string, DispatchLink>): Promise<void> {
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  const temporary = `${filePath}.${process.pid}.tmp`;
  const body: z.infer<typeof fileSchema> = { version: 1, links: [...all.values()] };
  await writeFile(temporary, `${JSON.stringify(body)}\n`, { mode: 0o600 });
  await rename(temporary, filePath);
}
