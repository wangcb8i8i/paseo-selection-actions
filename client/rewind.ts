/*
 * A rewind cuts the messages after its target out of the conversation. A `sent`
 * annotation travels inside the message that carried its block, so once that
 * message is gone the record describes nothing that was ever said; it goes too.
 *
 * The transcript cannot tell which messages a rewind removed: it only mounts the
 * rows around the viewport. The timeline can, so the cleanup follows the
 * timeline's own rewind event and reads the remaining user messages.
 */

import type { PluginClientContext } from "@getpaseo/plugin/client";
import type { Annotation } from "../shared/annotations";
import type { AgentDirectory } from "./agents";
import { formatBlock } from "./format";
import { logError } from "./log";
import type { AnnotationStore } from "./store";

type PaseoApi = PluginClientContext["paseo"];

/** Entries read per timeline page, and how far back one rewind may search. */
const PAGE = 100;
const MAX_PAGES = 20;

export function installRewindCleanup(
  paseo: PaseoApi,
  store: AnnotationStore,
  agents: AgentDirectory,
): () => void {
  /** One live timeline subscription per agent that has sent annotations. */
  const watching = new Map<string, () => void>();
  const running = new Set<string>();
  const rerun = new Set<string>();
  let disposed = false;

  const sentOf = (agentId: string): Annotation[] =>
    store.get(agentId).filter((annotation) => annotation.status === "sent");

  const prune = async (agentId: string): Promise<void> => {
    if (running.has(agentId)) {
      rerun.add(agentId);
      return;
    }
    running.add(agentId);
    try {
      const sent = sentOf(agentId);
      if (sent.length === 0) return;
      const timeline = await readUserTexts(paseo, agentId);
      if (disposed) return;
      // A cap left older messages unread; an unseen block may still be there.
      if (!timeline.complete) return;
      const gone = sent
        .filter((annotation) => !timeline.texts.some((text) => text.includes(formatBlock(annotation))))
        .map((annotation) => annotation.id);
      if (gone.length > 0) await store.remove(agentId, gone);
    } catch (error) {
      logError("Could not drop annotations of rewound messages", error);
    } finally {
      running.delete(agentId);
      if (rerun.delete(agentId)) void prune(agentId);
      else sync();
    }
  };

  const sync = (): void => {
    if (disposed) return;
    const wanted = new Set(
      agents
        .all()
        .filter((agent) => sentOf(agent.id).length > 0)
        .map((agent) => agent.id),
    );
    for (const [agentId, stop] of watching) {
      if (wanted.has(agentId)) continue;
      stop();
      watching.delete(agentId);
    }
    for (const agentId of wanted) {
      if (watching.has(agentId)) continue;
      const subscription = paseo.agents.ref(agentId).timeline.subscribe((event) => {
        if (event.event.type === "rewind") void prune(agentId);
      });
      subscription.ready.catch((error: unknown) => logError("Could not watch an agent's rewinds", error));
      watching.set(agentId, () => subscription());
    }
  };

  const unsubscribeStore = store.subscribe(sync);
  const unsubscribeAgents = agents.subscribe(sync);
  sync();

  return () => {
    disposed = true;
    unsubscribeStore();
    unsubscribeAgents();
    for (const stop of watching.values()) stop();
    watching.clear();
  };
}

/** The user messages still in the agent's conversation, and whether the read reached its start. */
async function readUserTexts(
  paseo: PaseoApi,
  agentId: string,
): Promise<{ texts: string[]; complete: boolean }> {
  const handle = paseo.agents.ref(agentId);
  const texts: string[] = [];
  const collect = (entries: Array<{ item: { type: string; text?: string } }>): void => {
    for (const entry of entries) {
      if (entry.item.type === "user_message" && typeof entry.item.text === "string") texts.push(entry.item.text);
    }
  };
  let page = await handle.timeline.refetch({ direction: "tail", limit: PAGE, projection: "projected" });
  collect(page.entries);
  let pages = 1;
  while (page.hasOlder && page.startCursor && pages < MAX_PAGES) {
    page = await handle.timeline.refetch({
      direction: "before",
      cursor: page.startCursor,
      limit: PAGE,
      projection: "projected",
    });
    collect(page.entries);
    pages += 1;
  }
  return { texts, complete: !page.hasOlder };
}
