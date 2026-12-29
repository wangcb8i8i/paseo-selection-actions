import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { excerpt, formatBlock } from "./format";
import { selectionFieldsSchema } from "./selection";

export const DISPATCH_TIMEOUT_MS = 10 * 60 * 1000;
export const DISPATCH_CHILD_TITLE = "Dispatch";

export const dispatchStatusSchema = z.enum(["done", "error", "timeout", "permission"]);
export type DispatchStatus = z.infer<typeof dispatchStatusSchema>;

export const dispatchSelectionSchema = selectionFieldsSchema.extend({
  label: z.string().nullable(),
});
export type DispatchSelection = z.infer<typeof dispatchSelectionSchema>;

export const dispatchResultSchema = z.object({
  jobId: z.string().min(1),
  status: dispatchStatusSchema,
  instruction: z.string().min(1),
  selectionExcerpt: z.string(),
  label: z.string().nullable(),
  result: z.string(),
  childAgentId: z.string().min(1),
  createdAt: z.string(),
});
export type DispatchResult = z.infer<typeof dispatchResultSchema>;

export const dispatchRpc = defineRpc({
  name: "selection-actions.dispatch",
  input: z.object({
    parentAgentId: z.string().min(1),
    instruction: z.string().min(1),
    selection: dispatchSelectionSchema,
  }),
  output: z.object({
    jobId: z.string().min(1),
    childAgentId: z.string().min(1),
    title: z.string().min(1),
  }),
});
export type DispatchInput = z.infer<typeof dispatchRpc.input>;
export type DispatchOutput = z.infer<typeof dispatchRpc.output>;

export const dispatchParentRpc = defineRpc({
  name: "selection-actions.dispatch.parent",
  input: z.object({ childAgentId: z.string().min(1) }),
  output: z.object({ parentAgentId: z.string().min(1).nullable() }),
});

export const handoffRpc = defineRpc({
  name: "selection-actions.dispatch.handoff",
  input: z.object({
    childAgentId: z.string().min(1),
    selection: dispatchSelectionSchema,
  }),
  output: z.object({}),
});
export type HandoffInput = z.infer<typeof handoffRpc.input>;

/** Wraps a passage handed back to the parent so it arrives with its origin and task attached. */
export function formatHandoffPrompt(input: { selection: DispatchSelection; instruction: string }): string {
  const task = excerpt(input.instruction, 40).replace(/"/g, "&quot;");
  const taskAttribute = task.trim() ? ` task="${task}"` : "";
  return [
    `<side-chat-handoff from="Dispatch 子会话"${taskAttribute}>`,
    "以下内容由用户从子会话中选中后交给你，是一段引用：",
    "",
    formatBlock(input.selection),
    "</side-chat-handoff>",
  ].join("\n");
}

export function formatDispatchPrompt(input: {
  selection: DispatchSelection;
  instruction: string;
  recent: string;
  reused?: boolean;
}): string {
  const sections: string[] = [];
  if (input.reused) {
    sections.push("【提示】这是一个新的独立任务；除非用户的指令明确提到之前的内容，否则不要沿用之前任务与结论。");
  }
  sections.push(
    "用户在会话里选中了一段内容，并给你派了这个任务。",
    formatBlock(input.selection),
    `【用户的指令】\n${input.instruction.trim()}`,
  );
  const recent = input.recent.trim();
  if (recent) sections.push(`【父会话最近对话（仅用于理解上下文，不要复述）】\n${recent}`);
  return sections.join("\n\n");
}
