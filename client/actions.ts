import type { PluginClientContext } from "@getpaseo/plugin/client";

type PaseoApi = PluginClientContext["paseo"];

/**
 * Sends `text` as an ordinary user message, queued behind the current turn so
 * the agent finishes what it is doing first. The composer draft is untouched.
 */
export async function sendQueued(paseo: PaseoApi, agentId: string, text: string): Promise<void> {
  await paseo.agents.ref(agentId).send(text, { activeTurnBehavior: "queue" });
}
