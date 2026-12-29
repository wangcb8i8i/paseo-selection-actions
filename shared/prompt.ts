import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { collapseBlankLinesOutsideFences } from "./text";
import { selectionAnchorSchema } from "./selection";

export const generatePromptRpc = defineRpc({
  name: "selection-actions.generate-prompt",
  input: z.object({
    agentId: z.string().min(1),
    instructionId: z.string().nullable(),
    /** What the user typed: the rough instruction to be rewritten into a prompt. */
    instruction: z.string().min(1),
    selection: z.object({
      quote: z.string().min(1),
      label: z.string().nullable(),
      anchor: selectionAnchorSchema.nullable().optional(),
    }),
  }),
  output: z.object({ prompt: z.string().min(1), tokens: z.number().int().nonnegative() }),
});

export type GeneratePromptInput = z.infer<typeof generatePromptRpc.input>;
export type GeneratePromptOutput = z.infer<typeof generatePromptRpc.output>;

/** The JSON contract appended to every system message unless the skeleton leaves it out. */
export const PROMPT_OUTPUT_CONTRACT = [
  "输出要求（必须遵守）：",
  "- 只改写出一条 prompt。",
  "- 只输出一个 JSON 对象，不要任何解释、前后缀或代码块标记。",
  '- 形如 {"prompt": "..."}',
].join("\n");

/** How many recent messages the request reads, shared by the server and the settings screen. */
export const PROMPT_LIMITS = {
  contextTurns: 6,
} as const;

/** Placeholders a message skeleton may carry; anything else stays as written. */
export const PROMPT_PLACEHOLDERS = ["指令模板", "输出契约", "最近对话", "引用原文", "原始指令"] as const;

export const DEFAULT_SYSTEM_SKELETON = ["{{指令模板}}", "", "{{输出契约}}"].join("\n");

export const DEFAULT_USER_SKELETON = [
  "【最近对话（背景上下文；只用来理解在说什么，不要在生成的 prompt 里复述）】",
  "{{最近对话}}",
  "",
  "【引用的原文（用户选中的内容）】",
  "{{引用原文}}",
  "",
  "【用户的原始指令】",
  "{{原始指令}}",
].join("\n");

export const DEFAULT_SKELETONS = {
  system: DEFAULT_SYSTEM_SKELETON,
  user: DEFAULT_USER_SKELETON,
} as const;

const PLACEHOLDER = /\{\{\s*([^{}]*?)\s*\}\}/g;
/** A line that is nothing but one placeholder. */
const PLACEHOLDER_LINE = /^\s*\{\{\s*([^{}]*?)\s*\}\}\s*$/;
/** A section heading line such as `【最近对话…】`. */
const HEADING_LINE = /^【[^】]*】$/;

/**
 * Fills a message skeleton. A placeholder alone on its line takes its whole
 * line; when its value is empty that line goes, and so does the `【…】` heading
 * line right above it. Unknown placeholders stay as written.
 */
export function renderSkeleton(template: string, values: Readonly<Record<string, string>>): string {
  const out: string[] = [];
  for (const line of template.split("\n")) {
    const single = PLACEHOLDER_LINE.exec(line);
    if (single) {
      const name = single[1] ?? "";
      const value = values[name];
      if (value === undefined) {
        out.push(line);
        continue;
      }
      if (!value.trim()) {
        const above = out.length > 0 ? (out[out.length - 1] ?? "").trim() : "";
        if (HEADING_LINE.test(above)) out.pop();
        continue;
      }
      out.push(value.trim());
      continue;
    }
    out.push(
      line.replace(PLACEHOLDER, (whole, raw: string) => {
        const value = values[raw];
        return value === undefined ? whole : value;
      }),
    );
  }
  return collapseBlankLinesOutsideFences(out.join("\n")).replace(/^\n+|\n+$/g, "");
}

/** The quoted passage line: `引用（<label>）："<quote>"`. */
export function formatQuoteLine(quote: string, label: string | null): string {
  const text = label?.replace(/[\r\n\t]+/g, " ").trim() ?? "";
  const where = text ? `（${text}）` : "";
  return `引用${where}：${JSON.stringify(quote)}`;
}
