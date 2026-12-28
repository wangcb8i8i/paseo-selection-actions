import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { annotationSchema, type Annotation } from "../shared/annotations";
import { cardDraftSchema, type CardDraft } from "../shared/drafts";
import { selectionFieldsOf, selectionFieldsSchema, selectionKey } from "../shared/selection";

// Not `<home>/plugins/<id>`: Paseo keeps npm and Git installations there and
// deletes that directory when such a plugin is removed.
const stateDir = join(process.env.PASEO_HOME ?? join(homedir(), ".paseo"), "plugin-data", "selection-actions");
const filePath = join(stateDir, "selection-units.json");
const legacyPath = join(stateDir, "annotations.json");

const noteSchema = z.object({
  id: z.string().min(1),
  agentId: z.string().min(1),
  comment: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

const unitSchema = z.object({
  key: z.string().min(1),
  fields: selectionFieldsSchema.nullable(),
  notes: z.array(noteSchema).default([]),
  draft: cardDraftSchema.nullable().default(null),
  createdAt: z.string(),
  updatedAt: z.string(),
});
type StoredUnit = z.infer<typeof unitSchema>;

const fileSchema = z.object({ version: z.literal(1), units: z.array(unitSchema) });
const legacySchema = z.object({ version: z.literal(1), annotations: z.array(annotationSchema) });

/**
 * Selection-unit state for every agent on this daemon in one JSON file:
 * waiting annotations and card drafts, joined by the selection's stable key.
 */
export class SelectionUnitStore {
  private loaded: Promise<Map<string, StoredUnit>> | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  async annotations(): Promise<Annotation[]> {
    const all = await this.load();
    const out: Annotation[] = [];
    for (const unit of all.values()) {
      if (!unit.fields) continue;
      for (const note of unit.notes) {
        out.push({
          ...unit.fields,
          id: note.id,
          agentId: note.agentId,
          comment: note.comment,
          status: "pending",
          createdAt: note.createdAt,
          updatedAt: note.updatedAt,
        });
      }
    }
    return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  saveAnnotations(annotations: readonly Annotation[]): Promise<void> {
    return this.mutate((all) => {
      for (const annotation of annotations) {
        if (annotation.status !== "pending") continue;
        const key = selectionKey(annotation.agentId, annotation);
        let unit = all.get(key);
        if (!unit) {
          unit = {
            key,
            fields: null,
            notes: [],
            draft: null,
            createdAt: annotation.createdAt,
            updatedAt: annotation.updatedAt,
          };
          all.set(key, unit);
        }
        unit.fields = selectionFieldsOf(annotation);
        unit.updatedAt = annotation.updatedAt;
        const note = {
          id: annotation.id,
          agentId: annotation.agentId,
          comment: annotation.comment,
          createdAt: annotation.createdAt,
          updatedAt: annotation.updatedAt,
        };
        const index = unit.notes.findIndex((entry) => entry.id === note.id);
        if (index >= 0) unit.notes[index] = note;
        else unit.notes.push(note);
      }
    });
  }

  removeAnnotations(ids: readonly string[]): Promise<void> {
    const drop = new Set(ids);
    return this.mutate((all) => {
      for (const [key, unit] of [...all]) {
        const before = unit.notes.length;
        unit.notes = unit.notes.filter((note) => !drop.has(note.id));
        if (unit.notes.length === before) continue;
        unit.updatedAt = new Date().toISOString();
        if (unit.notes.length === 0 && !unit.draft) all.delete(key);
      }
    });
  }

  async drafts(): Promise<Array<{ key: string; draft: CardDraft }>> {
    const all = await this.load();
    const out: Array<{ key: string; draft: CardDraft }> = [];
    for (const unit of all.values()) {
      if (unit.draft) out.push({ key: unit.key, draft: unit.draft });
    }
    return out;
  }

  saveDraft(key: string, draft: CardDraft): Promise<void> {
    return this.mutate((all) => {
      const now = new Date().toISOString();
      let unit = all.get(key);
      if (!unit) {
        unit = { key, fields: null, notes: [], draft: null, createdAt: now, updatedAt: now };
        all.set(key, unit);
      }
      unit.draft = draft;
      unit.updatedAt = now;
    });
  }

  removeDraft(key: string): Promise<void> {
    return this.mutate((all) => {
      const unit = all.get(key);
      if (!unit) return;
      unit.draft = null;
      unit.updatedAt = new Date().toISOString();
      if (unit.notes.length === 0) all.delete(key);
    });
  }

  private mutate(change: (all: Map<string, StoredUnit>) => void): Promise<void> {
    const next = this.queue.then(async () => {
      const all = await this.load();
      change(all);
      await persist(all);
    });
    // A failed write must not wedge every later one.
    this.queue = next.catch(() => undefined);
    return next;
  }

  private load(): Promise<Map<string, StoredUnit>> {
    this.loaded ??= readAll().catch((error: unknown) => {
      this.loaded = null;
      throw error;
    });
    return this.loaded;
  }
}

async function readAll(): Promise<Map<string, StoredUnit>> {
  const current = await readText(filePath);
  if (current !== null) {
    const parsed = fileSchema.parse(JSON.parse(current));
    return new Map(parsed.units.map((unit) => [unit.key, unit]));
  }
  const legacy = await readText(legacyPath);
  if (legacy === null) return new Map();
  const parsed = legacySchema.parse(JSON.parse(legacy));
  const units = new Map<string, StoredUnit>();
  for (const annotation of parsed.annotations) {
    if (annotation.status !== "pending") continue;
    const key = selectionKey(annotation.agentId, annotation);
    const note = {
      id: annotation.id,
      agentId: annotation.agentId,
      comment: annotation.comment,
      createdAt: annotation.createdAt,
      updatedAt: annotation.updatedAt,
    };
    const unit = units.get(key);
    if (unit) {
      unit.notes.push(note);
      unit.updatedAt = annotation.updatedAt;
    } else {
      units.set(key, {
        key,
        fields: selectionFieldsOf(annotation),
        notes: [note],
        draft: null,
        createdAt: annotation.createdAt,
        updatedAt: annotation.updatedAt,
      });
    }
  }
  await persist(units);
  return units;
}

async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function persist(all: Map<string, StoredUnit>): Promise<void> {
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  const temporary = `${filePath}.${process.pid}.tmp`;
  const body: z.infer<typeof fileSchema> = { version: 1, units: [...all.values()] };
  await writeFile(temporary, `${JSON.stringify(body)}\n`, { mode: 0o600 });
  await rename(temporary, filePath);
}
