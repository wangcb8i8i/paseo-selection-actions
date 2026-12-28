import type { PluginClientContext } from "@getpaseo/plugin/client";
import {
  listAnnotations,
  removeAnnotations,
  saveAnnotations,
  type Annotation,
} from "../shared/annotations";
import { listDrafts, removeDraft, saveDraft, type CardDraft } from "../shared/drafts";
import type { SelectionFields } from "../shared/selection";
import { logError } from "./log";

export type { CardDraft };

type Rpc = PluginClientContext["rpc"];

const EMPTY: readonly Annotation[] = [];

export type NewAnnotation = SelectionFields & Pick<Annotation, "agentId" | "comment">;

/** A draft card's generation state; dropped once the card closes. */
export interface GenerationState {
  pending: boolean;
  hasCandidates: boolean;
}

const IDLE_GENERATION: GenerationState = { pending: false, hasCandidates: false };

/**
 * The client's copy of the daemon's annotations, grouped by agent.
 *
 * Changes apply locally first, so the composer pill and the chat markers follow
 * at once, then persist on the daemon. A failed write reloads from the daemon
 * and rethrows for the caller to report.
 */
export class AnnotationStore {
  private byAgent = new Map<string, readonly Annotation[]>();
  private readonly generation = new Map<string, GenerationState>();
  private readonly listeners = new Set<() => void>();
  private loading: Promise<void> | null = null;

  constructor(private readonly rpc: Rpc) {}

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** The agent's annotations, oldest first. The array is replaced on every change. */
  get(agentId: string): readonly Annotation[] {
    return this.byAgent.get(agentId) ?? EMPTY;
  }

  /** Annotations still waiting to go out with the agent's next message. */
  pending(agentId: string): Annotation[] {
    return this.get(agentId).filter((annotation) => annotation.status === "pending");
  }

  /** Reads every annotation from the daemon; concurrent calls share one request. */
  load(): Promise<void> {
    this.loading ??= this.rpc(listAnnotations, {})
      .then(({ annotations }) => {
        const byAgent = new Map<string, Annotation[]>();
        for (const annotation of annotations) {
          if (annotation.status !== "pending") continue;
          const list = byAgent.get(annotation.agentId);
          if (list) list.push(annotation);
          else byAgent.set(annotation.agentId, [annotation]);
        }
        this.byAgent = byAgent;
        this.notify();
      })
      .catch((error: unknown) => logError("Could not load annotations", error))
      .finally(() => {
        this.loading = null;
      });
    return this.loading;
  }

  async add(input: NewAnnotation): Promise<Annotation> {
    const now = new Date().toISOString();
    const annotation: Annotation = {
      ...input,
      id: randomId(),
      status: "pending",
      createdAt: now,
      updatedAt: now,
    };
    this.set(input.agentId, [...this.get(input.agentId), annotation]);
    await this.persist(() => this.rpc(saveAnnotations, { annotations: [annotation] }));
    return annotation;
  }

  async setComment(annotation: Annotation, comment: string): Promise<void> {
    if (annotation.comment === comment) return;
    await this.replace(annotation.agentId, [annotation.id], (current) => ({ ...current, comment }));
  }

  async remove(agentId: string, ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    const drop = new Set(ids);
    this.set(
      agentId,
      this.get(agentId).filter((annotation) => !drop.has(annotation.id)),
    );
    await this.persist(() => this.rpc(removeAnnotations, { ids: [...ids] }));
  }

  private async replace(
    agentId: string,
    ids: readonly string[],
    change: (annotation: Annotation) => Annotation,
  ): Promise<void> {
    const targets = new Set(ids);
    const updatedAt = new Date().toISOString();
    const changed: Annotation[] = [];
    const next = this.get(agentId).map((annotation) => {
      if (!targets.has(annotation.id)) return annotation;
      const updated = { ...change(annotation), updatedAt };
      changed.push(updated);
      return updated;
    });
    if (changed.length === 0) return;
    this.set(agentId, next);
    await this.persist(() => this.rpc(saveAnnotations, { annotations: changed }));
  }

  private async persist(write: () => Promise<unknown>): Promise<void> {
    try {
      await write();
    } catch (error) {
      void this.load();
      throw error;
    }
  }

  generationOf(cardKey: string): GenerationState {
    return this.generation.get(cardKey) ?? IDLE_GENERATION;
  }

  /** `cardKey` stays pending until `work` settles, success or failure. */
  async generate(cardKey: string, work: () => Promise<string[]>): Promise<string[]> {
    this.generation.set(cardKey, { ...this.generationOf(cardKey), pending: true });
    this.notify();
    try {
      const prompts = await work();
      this.settleGeneration(cardKey, { pending: false, hasCandidates: true });
      return prompts;
    } catch (error) {
      this.settleGeneration(cardKey, { pending: false });
      throw error;
    }
  }

  /** A request still in flight for a released key must settle into nothing. */
  releaseGeneration(cardKey: string): void {
    if (!this.generation.delete(cardKey)) return;
    this.notify();
  }

  private settleGeneration(cardKey: string, change: Partial<GenerationState>): void {
    const current = this.generation.get(cardKey);
    if (!current) return;
    this.generation.set(cardKey, { ...current, ...change });
    this.notify();
  }

  private set(agentId: string, annotations: readonly Annotation[]): void {
    const next = new Map(this.byAgent);
    next.set(agentId, annotations);
    this.byAgent = next;
    this.notify();
  }

  private notify(): void {
    for (const listener of [...this.listeners]) listener();
  }
}

const EMPTY_DRAFT: CardDraft = {
  note: "",
  prompt: "",
  dispatch: "",
  resultCard: false,
  instructionId: null,
  candidates: [],
};

const DRAFT_CAP = 50;
const DRAFT_SAVE_DELAY_MS = 300;

/**
 * Card drafts keyed by selection unit: kept locally for instant reads and
 * written to the daemon behind a short debounce so they survive restarts.
 */
export class CardDraftStore {
  private readonly drafts = new Map<string, CardDraft>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly touched = new Set<string>();
  private loading: Promise<void> | null = null;

  constructor(private readonly rpc: Rpc) {}

  load(): Promise<void> {
    this.loading ??= this.rpc(listDrafts, {})
      .then(({ drafts }) => {
        for (const { key, draft } of drafts) {
          if (this.touched.has(key) || this.drafts.has(key)) continue;
          this.drafts.set(key, draft);
        }
        this.trim();
      })
      .catch((error: unknown) => logError("Could not load card drafts", error))
      .finally(() => {
        this.loading = null;
      });
    return this.loading;
  }

  get(key: string): CardDraft {
    return this.drafts.get(key) ?? EMPTY_DRAFT;
  }

  update(key: string, patch: Partial<CardDraft>): void {
    const next = { ...this.get(key), ...patch };
    this.drafts.delete(key);
    this.drafts.set(key, next);
    this.touched.add(key);
    this.trim();
    this.schedule(key);
  }

  delete(key: string): void {
    this.touched.add(key);
    this.cancel(key);
    this.drafts.delete(key);
    void this.rpc(removeDraft, { key }).catch((error: unknown) => logError("Could not remove card draft", error));
  }

  /** Flushes pending writes on plugin unload; local copies are dropped after. */
  dispose(): void {
    for (const [key, timer] of this.timers) {
      clearTimeout(timer);
      this.send(key);
    }
    this.timers.clear();
    this.drafts.clear();
    this.touched.clear();
  }

  private trim(): void {
    while (this.drafts.size > DRAFT_CAP) {
      const oldest = this.drafts.keys().next().value;
      if (oldest === undefined) break;
      this.delete(oldest);
    }
  }

  private cancel(key: string): void {
    const timer = this.timers.get(key);
    if (timer === undefined) return;
    clearTimeout(timer);
    this.timers.delete(key);
  }

  private schedule(key: string): void {
    this.cancel(key);
    this.timers.set(
      key,
      setTimeout(() => {
        this.timers.delete(key);
        this.send(key);
      }, DRAFT_SAVE_DELAY_MS),
    );
  }

  private send(key: string): void {
    const draft = this.drafts.get(key);
    if (!draft) return;
    void this.rpc(saveDraft, { key, draft }).catch((error: unknown) =>
      logError("Could not save card draft", error),
    );
  }
}

// Annotations are only created from a selection on the web, where `crypto` exists.
declare const crypto: { getRandomValues(array: Uint8Array): Uint8Array };

function randomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return `sa_${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}
