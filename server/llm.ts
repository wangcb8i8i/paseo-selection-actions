import { PROMPT_OUTPUT_CONTRACT, formatQuoteLine, renderSkeleton } from "../shared/prompt";
import type { InstructionTemplate, Endpoint, Skeletons } from "../shared/settings";
import { estimateTokens } from "../shared/token";

export interface PromptRequest {
  template: InstructionTemplate;
  endpoint: Endpoint;
  skeletons: Skeletons;
  /** The passage the user selected; the thing the instruction is about. */
  selection: { quote: string; label: string | null };
  /** What the user typed: the rough instruction to be rewritten into a prompt. */
  rawInstruction: string;
  /** Recent messages of the receiving chat, already normalized and bounded. */
  recent: string;
}

type ChatMessage = { role: "system" | "user"; content: string };

const REQUEST_TIMEOUT_MS = 60_000;
const PROBE_TIMEOUT_MS = 20_000;

function clip(text: string, limit: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= limit) return trimmed;
  return `${trimmed.slice(0, limit - 1)}…`;
}

/** True for names a request may reach over plain http: loopback and private LAN ranges. */
function isLocalNetwork(hostname: string): boolean {
  if (hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]") return true;
  if (hostname.endsWith(".local")) return true;
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    return a === 10 || a === 127 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254);
  }
  return /^\[f[cd]/i.test(hostname);
}

/** Validates the endpoint and returns the URL to POST to. */
export function chatCompletionsUrl(endpoint: Endpoint): URL {
  const base = endpoint.baseUrl.trim();
  if (!base) throw new Error("还没有配置 LLM 端点（设置 → 选区动作 → LLM 端点）");
  if (!endpoint.model.trim()) throw new Error("还没有配置模型名");
  let url: URL;
  try {
    url = new URL(base.endsWith("/chat/completions") ? base : `${base.replace(/\/+$/, "")}/chat/completions`);
  } catch {
    throw new Error(`端点地址不是合法的 URL：${base}`);
  }
  if (url.protocol === "https:") return url;
  if (url.protocol === "http:" && isLocalNetwork(url.hostname)) return url;
  throw new Error("公开的远程端点必须使用 https（本机与内网地址允许 http）");
}

/** The two messages, with every placeholder of the user's skeletons filled in. */
export function buildMessages(request: PromptRequest): ChatMessage[] {
  const raw = request.rawInstruction.trim();
  const values: Record<string, string> = {
    指令模板: request.template.body.trim(),
    输出契约: PROMPT_OUTPUT_CONTRACT,
    最近对话: request.recent,
    引用原文: formatQuoteLine(request.selection.quote, request.selection.label),
    原始指令: raw,
  };
  return [
    { role: "system", content: renderSkeleton(request.skeletons.system, values) },
    { role: "user", content: renderSkeleton(request.skeletons.user, values) },
  ];
}

interface ChatCompletionResponse {
  choices?: Array<{ message?: { content?: unknown } }>;
  error?: { message?: unknown };
}

async function chatCompletion(endpoint: Endpoint, messages: ChatMessage[], timeoutMs: number): Promise<string> {
  const url = chatCompletionsUrl(endpoint);
  const headers: Record<string, string> = { "content-type": "application/json" };
  const apiKey = endpoint.apiKey.trim();
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let body: ChatCompletionResponse;
  try {
    const response = await fetch(url, {
      method: "POST",
      headers,
      redirect: "error",
      signal: controller.signal,
      body: JSON.stringify({
        model: endpoint.model.trim(),
        messages,
      }),
    });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`模型接口返回 ${response.status}：${clip(text, 300)}`);
    }
    try {
      body = JSON.parse(text) as ChatCompletionResponse;
    } catch {
      throw new Error(`模型接口返回的不是 JSON：${clip(text, 200)}`);
    }
  } catch (error) {
    if (controller.signal.aborted) throw new Error("模型接口超时");
    throw error;
  } finally {
    clearTimeout(timer);
  }
  const content = body.choices?.[0]?.message?.content;
  if (typeof content !== "string") {
    const message = typeof body.error?.message === "string" ? `：${body.error.message}` : "";
    throw new Error(`模型没有返回内容${message}`);
  }
  return content;
}

export function estimateMessagesTokens(messages: readonly ChatMessage[]): number {
  return messages.reduce((total, message) => total + estimateTokens(message.content), 0);
}

export async function requestPrompt(request: PromptRequest): Promise<{ prompt: string; tokens: number }> {
  if (!request.rawInstruction.trim()) throw new Error("先写一句你的要求，再点生成");
  const messages = buildMessages(request);
  const prompt = parsePrompt(await chatCompletion(request.endpoint, messages, REQUEST_TIMEOUT_MS));
  return { prompt, tokens: estimateMessagesTokens(messages) };
}

const PROBE_MESSAGES: ChatMessage[] = [
  { role: "system", content: PROMPT_OUTPUT_CONTRACT },
  { role: "user", content: "连通性测试：把「测试连接」四个字改写成一条简短的 prompt，只按输出要求返回 JSON。" },
];

export interface EndpointProbe {
  ms: number;
  sample: string;
}

export async function probeEndpoint(endpoint: Endpoint): Promise<EndpointProbe> {
  const startedAt = Date.now();
  const content = await chatCompletion(endpoint, PROBE_MESSAGES, PROBE_TIMEOUT_MS);
  return { ms: Date.now() - startedAt, sample: clip(parsePrompt(content), 80) };
}

/** Reads the rewritten prompt out of the model's reply. */
export function parsePrompt(content: string): string {
  const trimmed = content.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  const body = (fenced ? fenced[1]! : trimmed).trim();
  const start = body.search(/[[{]/);
  let parsed: unknown = null;
  if (start >= 0) {
    const candidate = body.slice(start);
    try {
      parsed = JSON.parse(candidate);
    } catch {
      const end = Math.max(candidate.lastIndexOf("}"), candidate.lastIndexOf("]"));
      if (end > 0) {
        try {
          parsed = JSON.parse(candidate.slice(0, end + 1));
        } catch {
          parsed = null;
        }
      }
    }
  }
  const prompt = promptFrom(parsed);
  if (!prompt) {
    throw new Error("模型返回的内容无法解析成 prompt");
  }
  return prompt;
}

function promptFrom(parsed: unknown): string {
  if (typeof parsed === "string") return parsed.trim();
  if (Array.isArray(parsed)) {
    const found = parsed.find((item): item is string => typeof item === "string" && item.trim().length > 0);
    return found?.trim() ?? "";
  }
  if (parsed && typeof parsed === "object") {
    const fields = parsed as { prompt?: unknown; prompts?: unknown };
    if (typeof fields.prompt === "string" && fields.prompt.trim().length > 0) return fields.prompt.trim();
    return promptFrom(fields.prompts);
  }
  return "";
}
