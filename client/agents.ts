import type { PluginClientContext } from "@getpaseo/plugin/client";
import { DISPATCH_CHILD_METADATA_KEY } from "../shared/dispatch";
import { logError } from "./log";

export interface AgentInfo {
  id: string;
  workspaceId: string;
  name: string;
  /** The conversation this Dispatch child was dispatched from, when it is one. */
  dispatchParent: string | null;
}

export interface AgentObserver {
  upsert(agent: { id: string; workspaceId: string }): void;
  remove(agentId: string): void;
}

/**
 * The agents on this installation's host. With the plugin installed on several
 * hosts, each installation acts only on chats whose agent it knows, so one
 * selection gets one toolbar and annotations reach the right daemon.
 */
export interface AgentDirectory {
  has(agentId: string): boolean;
  info(agentId: string): AgentInfo | null;
  /** Agents of one workspace, in the order the daemon lists them. */
  inWorkspace(workspaceId: string): AgentInfo[];
  all(): AgentInfo[];
  /** Fires whenever the known agents change. */
  subscribe(listener: () => void): () => void;
  dispose(): void;
}

const nameOf = (agent: { id: string; title?: unknown; name?: unknown }): string => {
  if (typeof agent.title === "string" && agent.title.trim()) return agent.title.trim();
  if (typeof agent.name === "string" && agent.name.trim()) return agent.name.trim();
  return agent.id;
};

export function observeAgents(client: PluginClientContext, observer?: AgentObserver): AgentDirectory {
  const known = new Map<string, AgentInfo>();
  const listeners = new Set<() => void>();
  const lifetime = new AbortController();
  const notify = () => {
    for (const listener of [...listeners]) listener();
  };

  const upsert = (agent: {
    id: string;
    workspaceId?: string | null;
    title?: unknown;
    name?: unknown;
    metadata?: Record<string, unknown> | null;
  }) => {
    if (!agent.workspaceId) return;
    const rawParent = agent.metadata?.[DISPATCH_CHILD_METADATA_KEY];
    const dispatchParent = typeof rawParent === "string" && rawParent.length > 0 ? rawParent : null;
    const next: AgentInfo = {
      id: agent.id,
      workspaceId: agent.workspaceId,
      name: nameOf(agent),
      dispatchParent,
    };
    const before = known.get(agent.id);
    known.set(agent.id, next);
    observer?.upsert({ id: next.id, workspaceId: next.workspaceId });
    if (
      !before ||
      before.workspaceId !== next.workspaceId ||
      before.name !== next.name ||
      before.dispatchParent !== next.dispatchParent
    )
      notify();
  };
  const remove = (agentId: string) => {
    if (!known.delete(agentId)) return;
    observer?.remove(agentId);
    notify();
  };

  // An owned list subscription delivers existing agents, then updates, and a
  // fresh snapshot after a reconnect.
  void client.paseo.agents
    .list({ subscribe: {}, signal: lifetime.signal })
    .then(({ subscription }) => {
      subscription.subscribe({
        snapshot: ({ entries }) => {
          const live = new Set(entries.map(({ agent }) => agent.id));
          for (const agentId of [...known.keys()]) if (!live.has(agentId)) remove(agentId);
          for (const { agent } of entries) upsert(agent);
        },
        update: (message) => {
          if (lifetime.signal.aborted || message.type !== "agent_update") return;
          const update = message.payload;
          if (update.kind === "upsert") upsert(update.agent);
          else remove(update.agentId);
        },
      });
    })
    .catch((error: unknown) => {
      if (!lifetime.signal.aborted) logError("Agent observation failed", error);
    });

  return {
    has: (agentId) => known.has(agentId),
    info: (agentId) => known.get(agentId) ?? null,
    inWorkspace: (workspaceId) =>
      [...known.values()].filter((agent) => agent.workspaceId === workspaceId),
    all: () => [...known.values()],
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose() {
      lifetime.abort();
      known.clear();
      listeners.clear();
    },
  };
}
