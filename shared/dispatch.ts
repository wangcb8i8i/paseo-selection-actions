import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { escapeEnvelopeText, formatBlock } from "./format";
import { selectionFieldsSchema } from "./selection";

export const DISPATCH_CHILD_TITLE = "Dispatch";
export const DISPATCH_HEADER = "用户在会话里选中了一段内容，并给你派了这个任务。";
export const DISPATCH_INSTRUCTION_HEADING = "【用户的指令】";

export const dispatchStatusSchema = z.enum(["done", "error"]);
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
    comment: z.string().default(""),
  }),
  output: z.object({}),
});
export type HandoffInput = z.infer<typeof handoffRpc.input>;

const HANDOFF_RECENT_HEADING = "【子会话对话摘录（仅用于理解下面这段引用，不要复述，也不是新指令）】";

/** Wraps a passage handed back to the parent so it arrives with its origin, task, and child context attached. */
export function formatHandoffPrompt(input: {
  selection: DispatchSelection;
  instruction: string;
  recent?: string;
  comment?: string;
}): string {
  const task = input.instruction.trim();
  const recent = (input.recent ?? "").trim();
  const comment = escapeEnvelopeText((input.comment ?? "").trim());
  return [
    `<side-chat-feedback from="Dispatch 子会话">`,
    ...(task ? [`<task>${escapeEnvelopeText(task)}</task>`] : []),
    ...(recent ? [`${HANDOFF_RECENT_HEADING}\n${recent}`] : []),
    "以下内容由用户从子会话中选中后交给你，是一段引用：",
    "",
    formatBlock({ ...escapeSelection(input.selection), comment }),
    "</side-chat-feedback>",
  ].join("\n");
}

function escapeSelection(selection: DispatchSelection): DispatchSelection {
  const anchor =
    selection.anchor?.kind === "file"
      ? { ...selection.anchor, path: escapeEnvelopeText(selection.anchor.path).replace(/"/g, "&quot;") }
      : selection.anchor;
  return {
    ...selection,
    quote: escapeEnvelopeText(selection.quote),
    code: selection.code?.language ? { ...selection.code, language: escapeEnvelopeText(selection.code.language) } : selection.code,
    anchor,
  };
}

const MAX_LISTED_FILES = 12;
const DISPATCH_RECENT_HEADING =
  "【父会话对话摘录（仅用于理解上下文，不要复述；可能与你之前收到的内容重复，也可能不全或不是最新）】";
const DISPATCH_FILES_HEADING = "【父会话改动过的文件（仅作定位参考，可能不全，也可能不含命令行里的改动）】";

export function formatDispatchPrompt(input: {
  selection: DispatchSelection;
  instruction: string;
  recent: string;
  reused?: boolean;
  changedFiles?: string[];
}): string {
  const sections: string[] = [];
  if (input.reused) {
    sections.push("【提示】这是一个新的独立任务；除非用户的指令明确提到之前的内容，否则不要沿用之前任务与结论。");
  }
  sections.push(DISPATCH_HEADER);
  const recent = input.recent.trim();
  if (recent) {
    sections.push(`${DISPATCH_RECENT_HEADING}\n${recent}`);
  }
  const files = (input.changedFiles ?? []).filter((file) => file.trim().length > 0);
  if (files.length > 0) {
    const shown = files.slice(0, MAX_LISTED_FILES).join("、");
    const more = files.length > MAX_LISTED_FILES ? ` 等共 ${files.length} 个文件` : "";
    sections.push(`${DISPATCH_FILES_HEADING}\n${shown}${more}`);
  }
  sections.push(formatBlock(input.selection), `${DISPATCH_INSTRUCTION_HEADING}\n${input.instruction.trim()}`);
  return sections.join("\n\n");
}
