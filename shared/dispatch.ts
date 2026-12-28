import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { excerpt, formatBlock } from "./format";
import { selectionFieldsSchema } from "./selection";

export const DISPATCH_TIMEOUT_MS = 10 * 60 * 1000;
export const DISPATCH_TIMELINE_KIND = "selection-actions-dispatch-result";
export const DISPATCH_TIMELINE_VERSION = 1;
export const DISPATCH_CHILD_TITLE = "Dispatch";
export const DISPATCH_CHILD_METADATA_KEY = "selection-actions.dispatchParent";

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
    resultCard: z.boolean().default(false),
  }),
  output: z.object({
    jobId: z.string().min(1),
    childAgentId: z.string().min(1),
    title: z.string().min(1),
  }),
});
export type DispatchInput = z.infer<typeof dispatchRpc.input>;
export type DispatchOutput = z.infer<typeof dispatchRpc.output>;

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
  sections.push("答复时先写一行「结论：…」，再按需给依据、改动或未决问题，方便父会话一眼看到结论。");
  return sections.join("\n\n");
}

/** The one line a dispatch result shows in lists and summaries: the conclusion, else the first line. */
export function dispatchSummary(result: string): string {
  const lines = result
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").trim())
    .map((line) => line.replace(/[#*_`>]/g, "").trim())
    .filter((line) => line.length > 0);
  const conclusion = lines.find((line) => /^结论[:：]/.test(line));
  const chosen = (conclusion ?? lines[0] ?? "").replace(/^结论[:：]\s*/, "");
  return excerpt(chosen, 140) || "（子 agent 没有返回文本）";
}

export function dispatchStatusLabel(status: DispatchStatus): string {
  switch (status) {
    case "done":
      return "已完成";
    case "error":
      return "失败";
    case "timeout":
      return "超时";
    case "permission":
      return "等待授权";
  }
}
