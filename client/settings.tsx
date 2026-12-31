import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useRpc, useSettings } from "@getpaseo/plugin/client";
import {
  Icon,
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
  type InstructionPreset,
  type InstructionTemplate,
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
  const [expandedPresetId, setExpandedPresetId] = useState<string | null>(null);
  const [expandedInstructionId, setExpandedInstructionId] = useState<string | null>(null);

  if (settings.status === "loading") {
    return (
      <SettingsSection title="Selection Actions">
        <SettingsCard>
          <SettingsRow label="正在读取设置…" />
        </SettingsCard>
      </SettingsSection>
    );
  }
  if (settings.status === "error" || settings.status === "invalid") {
    return (
      <SettingsSection title="Selection Actions">
        <SettingsCard>
          <SettingsRow label="Selection Actions 设置不可用" error={settings.error} />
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
      : { revision: settings.revision, turns: String(values.context.turns) };
  const turnsLimit = parseLimit(texts.turns, CONTEXT_LIMIT_BOUNDS.turns);

  const presetsInvalid = values.presets.some((preset) => preset.text.trim().length === 0);
  const instructionsInvalid = values.instructions.some(
    (instruction) => instruction.name.trim().length === 0 || instruction.body.trim().length === 0,
  );
  const skeletonsInvalid = values.skeletons.system.trim().length === 0 || values.skeletons.user.trim().length === 0;
  const contextInvalid = turnsLimit === null;
  const invalid = presetsInvalid || instructionsInvalid || skeletonsInvalid || contextInvalid;

  const save = async () => {
    if (!dirty || invalid || settings.saving) return;
    const cleaned: SettingsValues = {
      presets: values.presets.map((preset) => ({
        id: preset.id,
        label: preset.label.trim(),
        text: preset.text.trim(),
        inReply: preset.inReply,
        inSpawn: preset.inSpawn,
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
      context: { turns: values.context.turns },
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

  const editContext = (nextTurns: string) => {
    setLimitTexts({ revision: settings.revision, turns: nextTurns });
    const turns = parseLimit(nextTurns, CONTEXT_LIMIT_BOUNDS.turns);
    if (turns !== null) update({ ...values, context: { turns } });
  };

  const editPreset = (id: string, patch: Partial<Pick<InstructionPreset, "label" | "text" | "inReply" | "inSpawn">>) =>
    update({ ...values, presets: values.presets.map((preset) => (preset.id === id ? { ...preset, ...patch } : preset)) });

  const movePreset = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= values.presets.length) return;
    const next = [...values.presets];
    const [item] = next.splice(index, 1);
    if (!item) return;
    next.splice(target, 0, item);
    update({ ...values, presets: next });
  };

  const removePreset = (id: string) => {
    update({ ...values, presets: values.presets.filter((item) => item.id !== id) });
    if (expandedPresetId === id) setExpandedPresetId(null);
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
    if (expandedInstructionId === id) setExpandedInstructionId(null);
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
        title="指令预设"
        info="选中文字后，「Reply」按这里的顺序列出开了「出现在 Reply」的条目，点一下连同选中原文立即发给当前会话；「Spawn」列出开了「出现在 Spawn」的条目，点一下填入输入框，再点「派发」派出子 agent。每条可以分别开关，新增条目默认两边都出现。"
      >
        <SettingsCard>
          {values.presets.length === 0 ? (
            <SettingsRow label="还没有指令预设" hint="点下面的「新增」添加一条" />
          ) : (
            values.presets.map((preset, index) => {
              const expanded = expandedPresetId === preset.id;
              const toggleExpanded = () => setExpandedPresetId(expanded ? null : preset.id);
              const text = preset.text.trim();
              return (
                <View key={preset.id} style={rowStyle(theme, index)}>
                  <View style={listRowStyle}>
                    <RowLabelInput
                      theme={theme}
                      value={preset.label}
                      onChangeText={(label) => editPreset(preset.id, { label })}
                      placeholder="按钮文字"
                      accessibilityLabel={`第 ${index + 1} 条按钮文字`}
                      width={148}
                    />
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`${expanded ? "收起" : "展开"}第 ${index + 1} 条`}
                      accessibilityState={{ expanded }}
                      onPress={toggleExpanded}
                      style={previewStyle}
                    >
                      <Text numberOfLines={1} style={previewTextStyle(theme)}>
                        {text || "（还没写指令文本）"}
                      </Text>
                      <Icon
                        name={expanded ? "chevron-up" : "chevron-down"}
                        size={16}
                        color={theme.colors.foregroundMuted}
                      />
                    </Pressable>
                    <MiniToggle
                      theme={theme}
                      label="Reply"
                      accessibilityLabel={`第 ${index + 1} 条出现在 Reply`}
                      value={preset.inReply}
                      onValueChange={(inReply) => editPreset(preset.id, { inReply })}
                    />
                    <MiniToggle
                      theme={theme}
                      label="Spawn"
                      accessibilityLabel={`第 ${index + 1} 条出现在 Spawn`}
                      value={preset.inSpawn}
                      onValueChange={(inSpawn) => editPreset(preset.id, { inSpawn })}
                    />
                  </View>
                  {expanded ? (
                    <View style={openBlockStyle}>
                      <TextInput
                        value={preset.text}
                        onChangeText={(next) => editPreset(preset.id, { text: next })}
                        placeholder="指令文本"
                        placeholderTextColor={theme.colors.foregroundMuted}
                        accessibilityLabel="指令文本"
                        multiline
                        style={[inputStyle(theme), { minHeight: 64, textAlignVertical: "top" as const }]}
                      />
                      <View style={openActionsStyle}>
                        <View style={openSpacerStyle} />
                        <IconActionButton
                          theme={theme}
                          icon="chevron-up"
                          accessibilityLabel={`把第 ${index + 1} 条上移`}
                          disabled={index === 0}
                          onPress={() => movePreset(index, -1)}
                        />
                        <IconActionButton
                          theme={theme}
                          icon="chevron-down"
                          accessibilityLabel={`把第 ${index + 1} 条下移`}
                          disabled={index === values.presets.length - 1}
                          onPress={() => movePreset(index, 1)}
                        />
                        <IconActionButton
                          theme={theme}
                          icon="trash-2"
                          accessibilityLabel={`删除第 ${index + 1} 条`}
                          danger
                          onPress={() => removePreset(preset.id)}
                        />
                      </View>
                    </View>
                  ) : null}
                </View>
              );
            })
          )}
          {presetsInvalid ? (
            <SettingsRow label="有指令为空的预设" error="每条指令预设都需要填写「指令文本」" />
          ) : null}
          <SettingsAction
            label="新增一条"
            actionLabel="新增"
            disabled={settings.saving}
            onPress={() => {
              const id = newId("preset");
              update({
                ...values,
                presets: [...values.presets, { id, label: "", text: "", inReply: true, inSpawn: true }],
              });
              setExpandedPresetId(id);
            }}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection
        title="指令模板"
        info="Draft 生成 prompt 时发给模型的系统指令。多套模板可在生成时切换，默认用上次选的那套。"
      >
        <SettingsCard>
          {values.instructions.length === 0 ? (
            <SettingsRow label="还没有指令模板" hint="至少留一套，否则无法生成 prompt" />
          ) : (
            values.instructions.map((instruction, index) => {
              const expanded = expandedInstructionId === instruction.id;
              const toggleExpanded = () => setExpandedInstructionId(expanded ? null : instruction.id);
              const body = instruction.body.trim();
              return (
                <View key={instruction.id} style={rowStyle(theme, index)}>
                  <View style={listRowStyle}>
                    <RowLabelInput
                      theme={theme}
                      value={instruction.name}
                      onChangeText={(name) => editInstruction(instruction.id, { name })}
                      placeholder="模板名称"
                      accessibilityLabel={`第 ${index + 1} 套模板名称`}
                      width={168}
                    />
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`${expanded ? "收起" : "展开"}第 ${index + 1} 套`}
                      accessibilityState={{ expanded }}
                      onPress={toggleExpanded}
                      style={previewStyle}
                    >
                      <Text numberOfLines={1} style={previewTextStyle(theme)}>
                        {body || "（还没写指令正文）"}
                      </Text>
                      <Icon
                        name={expanded ? "chevron-up" : "chevron-down"}
                        size={16}
                        color={theme.colors.foregroundMuted}
                      />
                    </Pressable>
                  </View>
                  {expanded ? (
                    <View style={openBlockStyle}>
                      <TextInput
                        value={instruction.body}
                        onChangeText={(next) => editInstruction(instruction.id, { body: next })}
                        placeholder="指令正文"
                        placeholderTextColor={theme.colors.foregroundMuted}
                        accessibilityLabel="指令正文"
                        multiline
                        style={[inputStyle(theme), { minHeight: 96, textAlignVertical: "top" as const }]}
                      />
                      <View style={openActionsStyle}>
                        <View style={openSpacerStyle} />
                        <IconActionButton
                          theme={theme}
                          icon="trash-2"
                          accessibilityLabel={`删除第 ${index + 1} 套指令`}
                          danger
                          onPress={() => removeInstruction(instruction.id)}
                        />
                      </View>
                    </View>
                  ) : null}
                </View>
              );
            })
          )}
          {instructionsInvalid ? (
            <SettingsRow label="有名称或正文为空的模板" error="每套指令都需要名称和正文" />
          ) : null}
          <SettingsAction
            label="新增一套"
            actionLabel="新增"
            disabled={settings.saving}
            onPress={() => {
              const id = newId("instruction");
              update({ ...values, instructions: [...values.instructions, { id, name: "", body: "" }] });
              setExpandedInstructionId(id);
            }}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection
        title="消息骨架"
        info="Draft 生成 prompt 时发给 LLM 的两条消息模板。占位符会在生成时替换成对应内容；占位符单独成行且其值为空时，该行连同它上方紧邻的【…】标题行一起省略；不认识的占位符原样保留。"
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
                {`{{最近对话}} 最多 ${values.context.turns} 条 user/assistant 消息（聊天选区从选区所在消息往前数，文件选区取最新 ${values.context.turns} 条；只限条数，每条全文；宿主自动提示压成一行占位）`}
              </Text>
              <Text style={legendLine(theme)}>{"{{引用原文}} 引用（位置标签）：\"原文\""}</Text>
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
        info="「最近对话」只按条数取：选中聊天里的文字时，从选区所在消息开始往前数最多若干条 user/assistant 消息（该消息本身算第一条）；选中文件里的文字没有对应消息，就取接收会话最新的若干条。每条给全文，不按字符裁剪（保留去 ANSI、图片转文字等归一化；Paseo 写入的 [genui] 宿主自动提示会压成一行占位）。每条全文发送：超大粘贴（如几十万字日志）可能超出模型上下文或导致请求超时。Draft / Spawn 卡片会显示本次发送的估算大小（「将发送约 N token」；Draft 是发给模型的整份请求，Spawn 是发给子 agent 的 prompt；CJK 1 字≈1 token、其他 3.5 字≈1 token，向上取整到 10）。"
      >
        <SettingsCard>
          <FieldBlock
            theme={theme}
            label="消息条数上限"
            hint={`${CONTEXT_LIMIT_BOUNDS.turns.min}–${CONTEXT_LIMIT_BOUNDS.turns.max} 条 user/assistant 消息，默认 ${PROMPT_LIMITS.contextTurns}`}
          >
            <TextInput
              value={texts.turns}
              onChangeText={editContext}
              placeholder="6"
              placeholderTextColor={theme.colors.foregroundMuted}
              accessibilityLabel="最近对话消息条数上限"
              keyboardType="number-pad"
              style={inputStyle(theme)}
            />
          </FieldBlock>
          {contextInvalid ? (
            <SettingsRow
              label="上下文限制无效"
              error={`条数需为 ${CONTEXT_LIMIT_BOUNDS.turns.min}–${CONTEXT_LIMIT_BOUNDS.turns.max} 的整数`}
            />
          ) : null}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection
        title="LLM 端点"
        info="Draft 生成 prompt 时插件直连这个 OpenAI 兼容的 /chat/completions 端点。公开的远程地址必须用 https；本机与内网地址（10 / 172.16-31 / 192.168 段、169.254、.local 等）允许 http。配置按主机保存，各个客户端共用。"
      >
        <SettingsCard>
          <FieldBlock theme={theme} label="接口地址" hint="例如 https://api.deepseek.com/v1（带不带 /chat/completions 都可以）">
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
            hint="恢复成内置的指令预设、一套默认指令、默认消息骨架、6 条上下文限制和空的端点"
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

interface IconActionButtonProps {
  theme: Theme;
  icon: string;
  accessibilityLabel: string;
  disabled?: boolean;
  danger?: boolean;
  onPress(): void;
}

function IconActionButton({ theme, icon, accessibilityLabel, disabled, danger, onPress }: IconActionButtonProps) {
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
        width: 30,
        height: 30,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: 6,
        backgroundColor: pressed || hovered ? theme.colors.surface2 : "transparent",
        opacity: disabled ? 0.35 : 1,
      })}
    >
      <Icon
        name={icon}
        size={16}
        color={danger ? theme.colors.statusDanger : theme.colors.foregroundMuted}
      />
    </Pressable>
  );
}

interface RowLabelInputProps {
  theme: Theme;
  value: string;
  onChangeText(text: string): void;
  placeholder: string;
  accessibilityLabel: string;
  width: number;
}

function RowLabelInput({ theme, value, onChangeText, placeholder, accessibilityLabel, width }: RowLabelInputProps) {
  const [focused, setFocused] = useState(false);
  return (
    <TextInput
      value={value}
      onChangeText={onChangeText}
      placeholder={placeholder}
      placeholderTextColor={theme.colors.foregroundMuted}
      accessibilityLabel={accessibilityLabel}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      style={{
        width,
        flexShrink: 0,
        paddingHorizontal: 6,
        paddingVertical: 5,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: focused ? theme.colors.accent : "transparent",
        backgroundColor: focused ? theme.colors.surface0 : "transparent",
        color: theme.colors.foreground,
        fontSize: 13,
      }}
    />
  );
}

interface MiniToggleProps {
  theme: Theme;
  label: string;
  accessibilityLabel: string;
  value: boolean;
  onValueChange(value: boolean): void;
}

function MiniToggle({ theme, label, accessibilityLabel, value, onValueChange }: MiniToggleProps) {
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ checked: value }}
      onPress={() => onValueChange(!value)}
      hitSlop={6}
      style={miniToggleStyle}
    >
      <View
        style={{
          width: 6,
          height: 6,
          borderRadius: 3,
          backgroundColor: value ? theme.colors.accent : theme.colors.border,
        }}
      />
      <Text style={{ fontSize: 11, color: value ? theme.colors.foreground : theme.colors.foregroundMuted }}>
        {label}
      </Text>
    </Pressable>
  );
}

const listRowStyle = { flexDirection: "row" as const, alignItems: "center" as const, gap: 8, minHeight: 40 };
const previewStyle = {
  flexDirection: "row" as const,
  alignItems: "center" as const,
  gap: 6,
  flex: 1,
  minWidth: 0,
  paddingVertical: 6,
  borderRadius: 6,
};
const openBlockStyle = { gap: 8 };
const openActionsStyle = { flexDirection: "row" as const, alignItems: "center" as const, gap: 2 };
const openSpacerStyle = { flex: 1 };
const miniToggleStyle = { flexDirection: "row" as const, alignItems: "center" as const, gap: 4, paddingVertical: 4 };

function previewTextStyle(theme: Theme) {
  return { flex: 1, minWidth: 0, fontSize: 12, color: theme.colors.foregroundMuted };
}

function rowStyle(theme: Theme, index: number) {
  return {
    gap: 8,
    paddingVertical: 12,
    paddingHorizontal: 12,
    paddingTop: index === 0 ? 0 : 12,
    borderTopWidth: index === 0 ? 0 : 1,
    borderTopColor: theme.colors.border,
  };
}

function inputStyle(theme: Theme) {
  return {
    color: theme.colors.foreground,
    backgroundColor: theme.colors.surface0,
    borderColor: theme.colors.border,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
  };
}
