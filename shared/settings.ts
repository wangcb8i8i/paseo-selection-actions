import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { DEFAULT_SKELETONS, PROMPT_LIMITS } from "./prompt";

export const presetSchema = z.object({
  id: z.string().min(1),
  label: z.string(),
  text: z.string().min(1),
  inReply: z.boolean().default(true),
  inDispatch: z.boolean().default(true),
});

export const instructionSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  body: z.string().min(1),
});

export const endpointSchema = z.object({
  baseUrl: z.string(),
  apiKey: z.string(),
  model: z.string(),
});

export const skeletonSchema = z.object({
  system: z.string().min(1),
  user: z.string().min(1),
});

export const CONTEXT_LIMIT_BOUNDS = {
  turns: { min: 1, max: 20 },
} as const;

export const contextLimitsSchema = z.object({
  turns: z
    .number()
    .int()
    .min(CONTEXT_LIMIT_BOUNDS.turns.min)
    .max(CONTEXT_LIMIT_BOUNDS.turns.max)
    .default(PROMPT_LIMITS.contextTurns),
});

export const DEFAULT_INSTRUCTION = "将用户的原始指令翻成以领域专家口吻说出的等价指令";

export const DEFAULT_PRESETS = [
  {
    id: "go-ahead",
    label: "Go ahead",
    text: "Go ahead with this",
    inReply: true,
    inDispatch: true,
  },
  {
    id: "tell-more",
    label: "Tell more",
    text: "Can you expand on this?",
    inReply: true,
    inDispatch: true,
  },
  {
    id: "explain-why",
    label: "Explain why",
    text: "Why is this the case？ Walk me through the reasoning.",
    inReply: true,
    inDispatch: true,
  },
  {
    id: "give-example",
    label: "Give example",
    text: "Can you show a concrete example of this/them?",
    inReply: true,
    inDispatch: true,
  },
  {
    id: "show-me",
    label: "Show me",
    text: "Show me this/them in a visual way.",
    inReply: true,
    inDispatch: true,
  },
  {
    id: "explain",
    label: "讲清这段",
    text: "讲清楚这段在说什么或在做什么：先给一句话结论，再用要点说明关键内容、依据和结论；用白话，不要大段复述原文；信息不足的地方直说",
    inReply: true,
    inDispatch: true,
  },
  {
    id: "cause",
    label: "查原因",
    text: "查清这段里提到的现象、说法或异常是怎么来的：先判断它是不是问题，再给出成因或机制，并给出具体依据或位置；只给结论和可行方向，不要动手改动",
    inReply: true,
    inDispatch: true,
  },
  {
    id: "verify",
    label: "核实它",
    text: "逐条核实这段内容里的说法是否成立：在能查到的资料里找证据（已有材料、上下文或可查资料都可以），每条给出成立、不成立或无法判断，并标出依据；查不到或不确定就直说，不要猜",
    inReply: true,
    inDispatch: true,
  },
  {
    id: "review",
    label: "审一遍",
    text: "审这段内容有没有问题或风险：看事实与逻辑是否站得住、有无遗漏或边界问题、会带来什么风险、是否清楚易懂；按严重度从高到低列点，每条写明问题、依据和改法；只给意见，不要动手改动",
    inReply: true,
    inDispatch: true,
  },
  {
    id: "impact",
    label: "影响面",
    text: "只查和这段直接相关的：它会牵涉哪些地方或对象、有哪些相关材料、后续变化会波及什么、还缺哪些确认；给出具体依据或位置，查不到就直说，不要猜",
    inReply: true,
    inDispatch: true,
  },
  {
    id: "plan",
    label: "拆步骤",
    text: "把这段内容变成一份能照着执行的计划：分几步、每步做什么、要动哪些对象或位置、每步怎么确认；只给计划，先不动手",
    inReply: true,
    inDispatch: true,
  },
];

export const settingsSchema = z.object({
  presets: z.array(presetSchema).default(DEFAULT_PRESETS),
  instructions: z
    .array(instructionSchema)
    .default([{ id: "default", name: "默认", body: DEFAULT_INSTRUCTION }]),
  endpoint: endpointSchema.default({ baseUrl: "", apiKey: "", model: "" }),
  skeletons: skeletonSchema.default({ system: DEFAULT_SKELETONS.system, user: DEFAULT_SKELETONS.user }),
  context: contextLimitsSchema.default({ turns: PROMPT_LIMITS.contextTurns }),
  lastInstructionId: z.string().default(""),
});

export type InstructionPreset = z.output<typeof presetSchema>;
export type InstructionTemplate = z.output<typeof instructionSchema>;
export type Endpoint = z.output<typeof endpointSchema>;
export type Skeletons = z.output<typeof skeletonSchema>;
export type ContextLimits = z.output<typeof contextLimitsSchema>;
export type SettingsValues = z.output<typeof settingsSchema>;

export const selectionSettings = defineSettings({
  id: "selection-actions",
  scope: "host",
  version: 7,
  schema: settingsSchema,
  migrate: (values) => values,
});

export function presetLabel(preset: InstructionPreset): string {
  return preset.label.trim() || preset.text;
}

export function isEndpointConfigured(endpoint: Endpoint): boolean {
  return (
    endpoint.baseUrl.trim().length > 0 &&
    endpoint.apiKey.trim().length > 0 &&
    endpoint.model.trim().length > 0
  );
}

/** The instruction to use: the last one chosen, else the first configured, else the default. */
export function pickInstruction(values: SettingsValues, id: string | null): InstructionTemplate {
  const found = values.instructions.find((item) => item.id === id);
  if (found) return found;
  const last = values.instructions.find((item) => item.id === values.lastInstructionId);
  return last ?? values.instructions[0] ?? { id: "default", name: "默认", body: DEFAULT_INSTRUCTION };
}
