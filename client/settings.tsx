import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useRpc, useSettings } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsRow,
  SettingsSection,
  TextInput,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { DEFAULT_SKELETONS, PROMPT_LIMITS } from "../shared/prompt";
import { testEndpointRpc } from "../shared/endpoint";
import {
  CONTEXT_LIMIT_BOUNDS,
  selectionSettings,
  type DispatchPreset,
  type InstructionTemplate,
  type QuickReply,
  type SettingsValues,
} from "../shared/settings";

type Theme = PluginSurfaceProps["theme"];

interface Draft {
  revision: string;
  values: SettingsValues;
}

interface LimitTexts {
  revision: string;
  turns: string;
  chars: string;
}

interface ProbeState {
  key: string;
  ok: boolean;
  text: string;
}

function parseLimit(text: string, bounds: { min: number; max: number }): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isSafeInteger(value) && value >= bounds.min && value <= bounds.max ? value : null;
}

let idCounter = 0;
function newId(prefix: string): string {
  idCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${idCounter}`;
}

export function SelectionActionsSettingsScreen({ theme }: PluginSurfaceProps) {
  const settings = useSettings(selectionSettings);
  const toast = useToast();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [limitTexts, setLimitTexts] = useState<LimitTexts | null>(null);
  const testEndpoint = useRpc(testEndpointRpc);
  const [probe, setProbe] = useState<ProbeState | null>(null);
  const [probePending, setProbePending] = useState(false);

  if (settings.status === "loading") {
    return (
      <SettingsSection title="选区动作">
        <SettingsCard>
          <SettingsRow label="正在读取设置…" />
        </SettingsCard>
      </SettingsSection>
    );
  }
  if (settings.status === "error" || settings.status === "invalid") {
    return (
      <SettingsSection title="选区动作">
        <SettingsCard>
          <SettingsRow label="选区动作设置不可用" error={settings.error} />
          <SettingsAction label="重新读取" actionLabel="重试" onPress={() => void settings.reload()} />
        </SettingsCard>
      </SettingsSection>
    );
  }

  const values: SettingsValues =
    draft && draft.revision === settings.revision ? draft.values : settings.values;
  const dirty = draft !== null && draft.revision === settings.revision;
  const update = (next: SettingsValues) => setDraft({ revision: settings.revision, values: next });

  const endpointDraft = {
    baseUrl: values.endpoint.baseUrl.trim(),
    apiKey: values.endpoint.apiKey.trim(),
    model: values.endpoint.model.trim(),
  };
  const endpointKey = JSON.stringify([endpointDraft.baseUrl, endpointDraft.apiKey, endpointDraft.model]);
  const shownProbe = probe && probe.key === endpointKey ? probe : null;

  const testConnection = async () => {
    if (probePending || !endpointDraft.baseUrl || !endpointDraft.model) return;
    const key = endpointKey;
    setProbePending(true);
    setProbe(null);
    try {
      const { ms, sample } = await testEndpoint({ endpoint: endpointDraft });
      setProbe({ key, ok: true, text: `连通正常 · ${(ms / 1000).toFixed(1)}s · 示例：${sample}` });
    } catch (error) {
      setProbe({ key, ok: false, text: error instanceof Error ? error.message : String(error) });
    } finally {
      setProbePending(false);
    }
  };

  const texts =
    limitTexts && limitTexts.revision === settings.revision
      ? limitTexts
      : { revision: settings.revision, turns: String(values.context.turns), chars: String(values.context.chars) };
  const turnsLimit = parseLimit(texts.turns, CONTEXT_LIMIT_BOUNDS.turns);
  const charsLimit = parseLimit(texts.chars, CONTEXT_LIMIT_BOUNDS.chars);

  const repliesInvalid = values.replies.some((reply) => reply.text.trim().length === 0);
  const dispatchInvalid = values.dispatchPresets.some((preset) => preset.text.trim().length === 0);
  const instructionsInvalid = values.instructions.some(
    (instruction) => instruction.name.trim().length === 0 || instruction.body.trim().length === 0,
  );
  const skeletonsInvalid = values.skeletons.system.trim().length === 0 || values.skeletons.user.trim().length === 0;
  const contextInvalid = turnsLimit === null || charsLimit === null;
  const invalid = repliesInvalid || dispatchInvalid || instructionsInvalid || skeletonsInvalid || contextInvalid;

  const save = async () => {
    if (!dirty || invalid || settings.saving) return;
    const cleaned: SettingsValues = {
      replies: values.replies.map((reply) => ({
        id: reply.id,
        label: reply.label.trim(),
        text: reply.text.trim(),
      })),
      dispatchPresets: values.dispatchPresets.map((preset) => ({
        id: preset.id,
        label: preset.label.trim(),
        text: preset.text.trim(),
      })),
      instructions: values.instructions.map((instruction) => ({
        id: instruction.id,
        name: instruction.name.trim(),
        body: instruction.body.trim(),
      })),
      endpoint: {
        baseUrl: values.endpoint.baseUrl.trim(),
        apiKey: values.endpoint.apiKey.trim(),
        model: values.endpoint.model.trim(),
      },
      skeletons: {
        system: values.skeletons.system.trim(),
        user: values.skeletons.user.trim(),
      },
      context: { turns: values.context.turns, chars: values.context.chars },
      lastInstructionId: values.lastInstructionId,
    };
    if (await settings.save(cleaned, settings.revision)) toast.show("已保存", { variant: "success" });
    else toast.error("保存失败");
  };

  const restore = async () => {
    if (settings.saving) return;
    if (await settings.reset()) {
      setDraft(null);
      setLimitTexts(null);
      toast.show("已恢复默认", { variant: "success" });
    } else toast.error("恢复默认失败");
  };

  const editContext = (nextTurns: string, nextChars: string) => {
    setLimitTexts({ revision: settings.revision, turns: nextTurns, chars: nextChars });
    const turns = parseLimit(nextTurns, CONTEXT_LIMIT_BOUNDS.turns);
    const chars = parseLimit(nextChars, CONTEXT_LIMIT_BOUNDS.chars);
    if (turns !== null && chars !== null) update({ ...values, context: { turns, chars } });
  };

  const editReply = (id: string, patch: Partial<Pick<QuickReply, "label" | "text">>) =>
    update({ ...values, replies: values.replies.map((reply) => (reply.id === id ? { ...reply, ...patch } : reply)) });

  const moveReply = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= values.replies.length) return;
    const next = [...values.replies];
    const [item] = next.splice(index, 1);
    if (!item) return;
    next.splice(target, 0, item);
    update({ ...values, replies: next });
  };

  const editDispatchPreset = (id: string, patch: Partial<Pick<DispatchPreset, "label" | "text">>) =>
    update({
      ...values,
      dispatchPresets: values.dispatchPresets.map((preset) =>
        preset.id === id ? { ...preset, ...patch } : preset,
      ),
    });

  const moveDispatchPreset = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= values.dispatchPresets.length) return;
    const next = [...values.dispatchPresets];
    const [item] = next.splice(index, 1);
    if (!item) return;
    next.splice(target, 0, item);
    update({ ...values, dispatchPresets: next });
  };

  const editInstruction = (id: string, patch: Partial<Pick<InstructionTemplate, "name" | "body">>) =>
    update({
      ...values,
      instructions: values.instructions.map((instruction) =>
        instruction.id === id ? { ...instruction, ...patch } : instruction,
      ),
    });

  const removeInstruction = (id: string) => {
    const remaining = values.instructions.filter((instruction) => instruction.id !== id);
    update({
      ...values,
      instructions: remaining,
      lastInstructionId: values.lastInstructionId === id ? "" : values.lastInstructionId,
    });
  };

  const saveAction = (
    <SettingsAction
      label={dirty ? "有未保存的更改" : "所有更改已保存"}
      actionLabel={settings.saving ? "保存中…" : "保存"}
      disabled={!dirty || invalid || settings.saving}
      onPress={() => void save()}
    />
  );

  return (
    <>
      <SettingsSection
        title="快捷回复"
        info="选中文字后，工具条的「快捷回复」会按这里的顺序列出。点其中一条，会把它的「发送内容」连同选中原文一并排队发给当前会话。"
      >
        <SettingsCard>
          {values.replies.length === 0 ? (
            <SettingsRow label="还没有快捷回复" hint="点下面的「新增」添加一条" />
          ) : (
            values.replies.map((reply, index) => (
              <View key={reply.id} style={rowStyle(theme, index)}>
                <TextInput
                  value={reply.label}
                  onChangeText={(label) => editReply(reply.id, { label })}
                  placeholder="按钮文字（留空则显示发送内容）"
                  placeholderTextColor={theme.colors.foregroundMuted}
                  accessibilityLabel="按钮文字"
                  style={inputStyle(theme)}
                />
                <TextInput
                  value={reply.text}
                  onChangeText={(text) => editReply(reply.id, { text })}
                  placeholder="发送内容"
                  placeholderTextColor={theme.colors.foregroundMuted}
                  accessibilityLabel="发送内容"
                  style={inputStyle(theme)}
                />
                <View style={{ flexDirection: "row", gap: 8 }}>
                  <RowButton
                    theme={theme}
                    label="上移"
                    accessibilityLabel={`把第 ${index + 1} 条上移`}
                    disabled={index === 0}
                    onPress={() => moveReply(index, -1)}
                  />
                  <RowButton
                    theme={theme}
                    label="下移"
                    accessibilityLabel={`把第 ${index + 1} 条下移`}
                    disabled={index === values.replies.length - 1}
                    onPress={() => moveReply(index, 1)}
                  />
                  <RowButton
                    theme={theme}
                    label="删除"
                    accessibilityLabel={`删除第 ${index + 1} 条`}
                    danger
                    onPress={() =>
                      update({ ...values, replies: values.replies.filter((item) => item.id !== reply.id) })
                    }
                  />
                </View>
              </View>
            ))
          )}
          {repliesInvalid ? (
            <SettingsRow label="有发送内容为空的条目" error="每条快捷回复都需要填写「发送内容」" />
          ) : null}
          <SettingsAction
            label="新增一条"
            actionLabel="新增"
            disabled={settings.saving}
            onPress={() =>
              update({ ...values, replies: [...values.replies, { id: newId("reply"), label: "", text: "" }] })
            }
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection
        title="Dispatch"
        info="选中文字后，工具条的「Dispatch」卡片顶部会按这里的顺序列出胶囊。点一条会把它填入下方输入框，再点「派发」派出子 agent。默认只在完成时发通知；勾选卡片里的「完成后在父会话插入结果卡片」才会把摘要卡写进父会话时间线。每次派发的结果都会进这个会话的 Dispatch 收件箱（输入框上方的 pill）；在 Dispatch 子会话里选中一段，工具栏会多一个「送回父会话」，把引用写进父会话输入框。"
      >
        <SettingsCard>
          {values.dispatchPresets.length === 0 ? (
            <SettingsRow label="还没有 Dispatch 预设" hint="点下面的「新增」添加一条，或直接在卡片里写一句话" />
          ) : (
            values.dispatchPresets.map((preset, index) => (
              <View key={preset.id} style={rowStyle(theme, index)}>
                <TextInput
                  value={preset.label}
                  onChangeText={(label) => editDispatchPreset(preset.id, { label })}
                  placeholder="胶囊文字（留空则显示指令）"
                  placeholderTextColor={theme.colors.foregroundMuted}
                  accessibilityLabel="胶囊文字"
                  style={inputStyle(theme)}
                />
                <TextInput
                  value={preset.text}
                  onChangeText={(text) => editDispatchPreset(preset.id, { text })}
                  placeholder="指令文本"
                  placeholderTextColor={theme.colors.foregroundMuted}
                  accessibilityLabel="指令文本"
                  multiline
                  style={[inputStyle(theme), { minHeight: 64, textAlignVertical: "top" as const }]}
                />
                <View style={{ flexDirection: "row", gap: 8 }}>
                  <RowButton
                    theme={theme}
                    label="上移"
                    accessibilityLabel={`把第 ${index + 1} 条上移`}
                    disabled={index === 0}
                    onPress={() => moveDispatchPreset(index, -1)}
                  />
                  <RowButton
                    theme={theme}
                    label="下移"
                    accessibilityLabel={`把第 ${index + 1} 条下移`}
                    disabled={index === values.dispatchPresets.length - 1}
                    onPress={() => moveDispatchPreset(index, 1)}
                  />
                  <RowButton
                    theme={theme}
                    label="删除"
                    accessibilityLabel={`删除第 ${index + 1} 条`}
                    danger
                    onPress={() =>
                      update({
                        ...values,
                        dispatchPresets: values.dispatchPresets.filter((item) => item.id !== preset.id),
                      })
                    }
                  />
                </View>
              </View>
            ))
          )}
          {dispatchInvalid ? (
            <SettingsRow label="有指令为空的预设" error="每条 Dispatch 预设都需要填写「指令文本」" />
          ) : null}
          <SettingsAction
            label="新增一条"
            actionLabel="新增"
            disabled={settings.saving}
            onPress={() =>
              update({
                ...values,
                dispatchPresets: [...values.dispatchPresets, { id: newId("dispatch"), label: "", text: "" }],
              })
            }
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection
        title="指令模板"
        info="生成 prompt 时发给模型的系统指令。多套模板可在生成时切换，默认用上次选的那套。"
      >
        <SettingsCard>
          {values.instructions.length === 0 ? (
            <SettingsRow label="还没有指令模板" hint="至少留一套，否则无法生成 prompt" />
          ) : (
            values.instructions.map((instruction, index) => (
              <View key={instruction.id} style={rowStyle(theme, index)}>
                <TextInput
                  value={instruction.name}
                  onChangeText={(name) => editInstruction(instruction.id, { name })}
                  placeholder="模板名称"
                  placeholderTextColor={theme.colors.foregroundMuted}
                  accessibilityLabel="模板名称"
                  style={inputStyle(theme)}
                />
                <TextInput
                  value={instruction.body}
                  onChangeText={(body) => editInstruction(instruction.id, { body })}
                  placeholder="指令正文"
                  placeholderTextColor={theme.colors.foregroundMuted}
                  accessibilityLabel="指令正文"
                  multiline
                  style={[inputStyle(theme), { minHeight: 96, textAlignVertical: "top" as const }]}
                />
                <View style={{ flexDirection: "row", gap: 8 }}>
                  <RowButton
                    theme={theme}
                    label="删除"
                    accessibilityLabel={`删除第 ${index + 1} 套指令`}
                    danger
                    onPress={() => removeInstruction(instruction.id)}
                  />
                </View>
              </View>
            ))
          )}
          {instructionsInvalid ? (
            <SettingsRow label="有名称或正文为空的模板" error="每套指令都需要名称和正文" />
          ) : null}
          <SettingsAction
            label="新增一套"
            actionLabel="新增"
            disabled={settings.saving}
            onPress={() =>
              update({
                ...values,
                instructions: [...values.instructions, { id: newId("instruction"), name: "", body: "" }],
              })
            }
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection
        title="消息骨架"
        info="生成 prompt 时发给 LLM 的两条消息模板。占位符会在生成时替换成对应内容；占位符单独成行且其值为空时，该行连同它上方紧邻的【…】标题行一起省略；不认识的占位符原样保留。"
      >
        <SettingsCard>
          <FieldBlock theme={theme} label="系统消息">
            <TextInput
              value={values.skeletons.system}
              onChangeText={(system) => update({ ...values, skeletons: { ...values.skeletons, system } })}
              placeholder="{{指令模板}}"
              placeholderTextColor={theme.colors.foregroundMuted}
              accessibilityLabel="系统消息骨架"
              multiline
              style={[inputStyle(theme), skeletonInputStyle]}
            />
          </FieldBlock>
          <FieldBlock theme={theme} label="用户消息" topBorder>
            <TextInput
              value={values.skeletons.user}
              onChangeText={(user) => update({ ...values, skeletons: { ...values.skeletons, user } })}
              placeholder="{{最近对话}} …"
              placeholderTextColor={theme.colors.foregroundMuted}
              accessibilityLabel="用户消息骨架"
              multiline
              style={[inputStyle(theme), skeletonInputStyle, { minHeight: 168 }]}
            />
          </FieldBlock>
          <FieldBlock theme={theme} label="占位符" topBorder>
            <View style={legendStyles(theme)}>
              <Text style={legendLine(theme)}>{"{{指令模板}} 选定的指令模板正文"}</Text>
              <Text style={legendLine(theme)}>{"{{输出契约}} 内置的 JSON 输出契约（不可改）"}</Text>
              <Text style={legendLine(theme)}>
                {`{{最近对话}} 最多最近 ${values.context.turns} 条 user/assistant 消息，总 ${values.context.chars} 字封顶（单条不截断；超限先 strip 降噪，再丢最老消息）`}
              </Text>
              <Text style={legendLine(theme)}>
                {`{{引用原文}} 引用（位置标签）："原文"，原文裁 ${PROMPT_LIMITS.quoteChars} 字`}
              </Text>
              <Text style={legendLine(theme)}>{"{{原始指令}} 卡片里写的原始要求"}</Text>
            </View>
          </FieldBlock>
          {skeletonsInvalid ? <SettingsRow label="消息骨架不能为空" error="系统消息与用户消息骨架都需要内容" /> : null}
          <SettingsAction
            label="恢复默认骨架"
            hint="恢复成内置的 system / user 骨架"
            actionLabel="恢复默认"
            disabled={settings.saving}
            onPress={() =>
              update({
                ...values,
                skeletons: { system: DEFAULT_SKELETONS.system, user: DEFAULT_SKELETONS.user },
              })
            }
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection
        title="上下文限制"
        info="「最近对话」只取最近若干条 user/assistant 消息，并按总字符封顶。单条消息不截断；超限时先对每条消息 strip 降噪（去 HTML、base64、冗余空白等），仍超才从最老整条丢弃。"
      >
        <SettingsCard>
          <FieldBlock
            theme={theme}
            label="消息条数上限"
            hint={`${CONTEXT_LIMIT_BOUNDS.turns.min}–${CONTEXT_LIMIT_BOUNDS.turns.max} 条 user/assistant 消息，默认 ${PROMPT_LIMITS.contextTurns}`}
          >
            <TextInput
              value={texts.turns}
              onChangeText={(turns) => editContext(turns, texts.chars)}
              placeholder="6"
              placeholderTextColor={theme.colors.foregroundMuted}
              accessibilityLabel="最近对话消息条数上限"
              keyboardType="number-pad"
              style={inputStyle(theme)}
            />
          </FieldBlock>
          <FieldBlock
            theme={theme}
            label="总字符上限"
            hint={`${CONTEXT_LIMIT_BOUNDS.chars.min}–${CONTEXT_LIMIT_BOUNDS.chars.max} 字，默认 ${PROMPT_LIMITS.contextChars}`}
            topBorder
          >
            <TextInput
              value={texts.chars}
              onChangeText={(chars) => editContext(texts.turns, chars)}
              placeholder="8000"
              placeholderTextColor={theme.colors.foregroundMuted}
              accessibilityLabel="最近对话总字符上限"
              keyboardType="number-pad"
              style={inputStyle(theme)}
            />
          </FieldBlock>
          {contextInvalid ? (
            <SettingsRow
              label="上下文限制无效"
              error={`条数需为 ${CONTEXT_LIMIT_BOUNDS.turns.min}–${CONTEXT_LIMIT_BOUNDS.turns.max} 的整数，总字符需为 ${CONTEXT_LIMIT_BOUNDS.chars.min}–${CONTEXT_LIMIT_BOUNDS.chars.max} 的整数`}
            />
          ) : null}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection
        title="LLM 端点"
        info="生成 prompt 时插件直连这个 OpenAI 兼容的 /chat/completions 端点。公开的远程地址必须用 https；本机与内网地址（10 / 172.16-31 / 192.168 段）允许 http。配置按主机保存，各个客户端共用。"
      >
        <SettingsCard>
          <FieldBlock theme={theme} label="接口地址" hint="例如 https://api.deepseek.com/v1，不要带 /chat/completions">
            <TextInput
              value={values.endpoint.baseUrl}
              onChangeText={(baseUrl) => update({ ...values, endpoint: { ...values.endpoint, baseUrl } })}
              placeholder="https://…/v1"
              placeholderTextColor={theme.colors.foregroundMuted}
              accessibilityLabel="接口地址"
              autoCapitalize="none"
              style={inputStyle(theme)}
            />
          </FieldBlock>
          <FieldBlock theme={theme} label="API Key" hint="只保存在本机 daemon 的设置里，界面以掩码显示" topBorder>
            <TextInput
              value={values.endpoint.apiKey}
              onChangeText={(apiKey) => update({ ...values, endpoint: { ...values.endpoint, apiKey } })}
              placeholder="sk-…"
              placeholderTextColor={theme.colors.foregroundMuted}
              accessibilityLabel="API Key"
              autoCapitalize="none"
              secureTextEntry
              style={inputStyle(theme)}
            />
          </FieldBlock>
          <FieldBlock theme={theme} label="模型" hint="例如 deepseek-chat、gpt-4o-mini" topBorder>
            <TextInput
              value={values.endpoint.model}
              onChangeText={(model) => update({ ...values, endpoint: { ...values.endpoint, model } })}
              placeholder="模型名"
              placeholderTextColor={theme.colors.foregroundMuted}
              accessibilityLabel="模型"
              autoCapitalize="none"
              style={inputStyle(theme)}
            />
          </FieldBlock>
          <SettingsAction
            label="测试连接"
            hint="用上面当前填的值发一条最小请求；通过代表地址、Key、模型名与 JSON 输出契约都通。不会保存设置"
            actionLabel={probePending ? "测试中…" : "测试"}
            disabled={probePending || !endpointDraft.baseUrl || !endpointDraft.model || settings.saving}
            onPress={() => void testConnection()}
          />
          {shownProbe ? (
            <SettingsRow
              label={shownProbe.ok ? "连接正常" : "连接失败"}
              hint={shownProbe.ok ? shownProbe.text : undefined}
              error={shownProbe.ok ? undefined : shownProbe.text}
            />
          ) : null}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="保存">
        <SettingsCard>
          {saveAction}
          <SettingsAction
            label="恢复默认"
            hint="恢复成内置的快捷回复、Dispatch 预设、一套默认指令和空的端点"
            actionLabel="恢复默认"
            disabled={settings.saving}
            onPress={() => void restore()}
          />
        </SettingsCard>
      </SettingsSection>
    </>
  );
}

const skeletonInputStyle = {
  minHeight: 96,
  textAlignVertical: "top" as const,
  fontFamily: "monospace",
  fontSize: 13,
  lineHeight: 18,
};

/** A labeled field that takes the full card width: the host's SettingsRow gives its child only the right column. */
function FieldBlock({
  theme,
  label,
  hint,
  topBorder,
  children,
}: {
  theme: Theme;
  label: string;
  hint?: string;
  topBorder?: boolean;
  children: ReactNode;
}) {
  return (
    <View
      style={{
        gap: 6,
        paddingVertical: 12,
        ...(topBorder ? { borderTopWidth: 1, borderTopColor: theme.colors.border } : {}),
      }}
    >
      <Text style={{ fontSize: 14, color: theme.colors.foreground }}>{label}</Text>
      {hint ? <Text style={{ fontSize: 12, color: theme.colors.foregroundMuted }}>{hint}</Text> : null}
      {children}
    </View>
  );
}

function legendStyles(theme: Theme) {
  return { gap: 4, paddingTop: 2 };
}

function legendLine(theme: Theme) {
  return { fontSize: 12, lineHeight: 18, color: theme.colors.foregroundMuted };
}

interface RowButtonProps {
  theme: Theme;
  label: string;
  accessibilityLabel: string;
  disabled?: boolean;
  danger?: boolean;
  onPress(): void;
}

function RowButton({ theme, label, accessibilityLabel, disabled, danger, onPress }: RowButtonProps) {
  const [hovered, setHovered] = useState(false);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      disabled={disabled}
      onPress={onPress}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      style={({ pressed }) => ({
        paddingHorizontal: 10,
        paddingVertical: 6,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: pressed || hovered ? theme.colors.surface2 : theme.colors.surface1,
        opacity: disabled ? 0.4 : 1,
      })}
    >
      <Text style={{ color: danger ? theme.colors.statusDanger : theme.colors.foreground, fontSize: 13 }}>
        {label}
      </Text>
    </Pressable>
  );
}

function rowStyle(theme: Theme, index: number) {
  return {
    gap: 8,
    paddingVertical: 12,
    paddingTop: index === 0 ? 0 : 12,
    borderTopWidth: index === 0 ? 0 : 1,
    borderTopColor: theme.colors.border,
  };
}

function inputStyle(theme: Theme) {
  return {
    color: theme.colors.foreground,
    backgroundColor: theme.colors.surface1,
    borderColor: theme.colors.border,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
  };
}
