import type {
  PluginComposerPillItemProps,
  PluginComposerPillPopoverProps,
} from "@getpaseo/plugin/client";
import { Markdown, ScrollView, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useMemo, useState, useSyncExternalStore, type ComponentType } from "react";
import { Pressable, Text, View } from "react-native";
import { dispatchStatusLabel, dispatchSummary } from "../shared/dispatch";
import type { DispatchJob } from "../shared/dispatch-jobs";
import type { DispatchInboxStore } from "./dispatch-inbox-store";
import { insertIntoAgentComposer, openAgentInTab } from "./web";

type Theme = PluginComposerPillPopoverProps["theme"];

/** "Dispatch · N 条待看" pill above the parent conversation's composer. */
export function createDispatchInboxPill(store: DispatchInboxStore): ComponentType<PluginComposerPillItemProps> {
  const subscribe = (listener: () => void) => store.subscribe(listener);
  const Panel = createDispatchInboxPanel(store);

  return function DispatchInboxPill({ agentId, theme, openPopover }: PluginComposerPillItemProps) {
    const jobs = useSyncExternalStore(subscribe, () => store.get(agentId));
    const [hovered, setHovered] = useState(false);
    if (jobs.length === 0) return null;
    const unread = jobs.filter((job) => job.readAt === null).length;
    const label = unread > 0 ? `Dispatch · ${unread} 条待看` : "Dispatch · 全部已读";
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label}，打开 Dispatch 收件箱`}
        onPress={() => openPopover(Panel)}
        onHoverIn={() => setHovered(true)}
        onHoverOut={() => setHovered(false)}
        style={({ pressed }) => ({
          flexDirection: "row" as const,
          alignItems: "center" as const,
          height: 24,
          paddingHorizontal: 10,
          borderRadius: 999,
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: pressed || hovered ? theme.colors.surface2 : theme.colors.surface1,
        })}
      >
        <Text style={{ fontSize: 12, color: hovered ? theme.colors.foreground : theme.colors.foregroundMuted }}>
          {label}
        </Text>
      </Pressable>
    );
  };
}

function createDispatchInboxPanel(store: DispatchInboxStore): ComponentType<PluginComposerPillPopoverProps> {
  const subscribe = (listener: () => void) => store.subscribe(listener);
  const none: readonly DispatchJob[] = [];

  return function DispatchInboxPanel({ agentId, workspaceId, theme, close }: PluginComposerPillPopoverProps) {
    const jobs = useSyncExternalStore(subscribe, () => store.get(agentId) ?? none);
    const toast = useToast();
    const [expanded, setExpanded] = useState<string | null>(null);
    const styles = useMemo(() => createStyles(theme), [theme]);

    const report = (fallback: string) => (error: unknown) =>
      toast.error(error instanceof Error ? error.message : fallback);

    const openChild = (job: DispatchJob) => {
      if (!openAgentInTab({ workspaceId, agentId: job.childAgentId })) {
        toast.error("只能在桌面端打开子会话");
        return;
      }
      close();
    };

    const copy = (job: DispatchJob) => {
      copyText(job.result).then(
        () => toast.show("已复制结果", { variant: "success" }),
        report("复制失败"),
      );
    };

    const insert = (job: DispatchJob, hand: boolean) => {
      const result = job.result.trim();
      const text = hand
        ? `请根据这条 Dispatch「${job.instruction}」的结果接着处理：\n\n${result}`
        : `引用（Dispatch「${job.instruction}」的结果）：\n\n${result}`;
      void insertIntoAgentComposer({ workspaceId, agentId }, text).then(
        () => {
          toast.show(hand ? "已预填「接着做」的引用与指令（未发送）" : "已插入父会话输入框（未发送）", {
            variant: "success",
          });
          close();
        },
        report(hand ? "交给父会话失败" : "插入输入框失败"),
      );
    };

    const markRead = (job: DispatchJob) => {
      store.markRead([job.jobId]).then(
        () => toast.show("已标为已读", { variant: "success" }),
        report("标记失败"),
      );
    };

    const remove = (job: DispatchJob) => {
      store.remove([job.jobId]).then(
        () => toast.show("已删除这条记录", { variant: "success" }),
        report("删除失败"),
      );
    };

    return (
      <View style={styles.panel}>
        <View style={styles.header}>
          <Text style={styles.headerTitle}>Dispatch 收件箱</Text>
          <Text style={styles.headerHint}>{jobs.length} 条记录</Text>
        </View>
        <ScrollView style={styles.list} contentContainerStyle={styles.listContent}>
          {jobs.length === 0 ? (
            <Text style={styles.empty}>没有记录。派一个 Dispatch 试试。</Text>
          ) : (
            jobs.map((job) => (
              <View key={job.jobId} style={styles.job}>
                <View style={styles.jobHead}>
                  <Text style={[styles.status, { color: statusColor(theme, job.status), borderColor: statusColor(theme, job.status) }]}>
                    {dispatchStatusLabel(job.status)}
                  </Text>
                  <Text style={styles.instr} numberOfLines={1}>
                    {job.instruction}
                  </Text>
                  {job.readAt === null ? <View style={styles.unreadDot} /> : null}
                  <Text style={styles.time}>{relativeTime(job.createdAt)}</Text>
                </View>
                <Text style={styles.summary} numberOfLines={2}>
                  {dispatchSummary(job.result)}
                </Text>
                {expanded === job.jobId ? (
                  <View style={styles.full}>
                    <Markdown>{job.result}</Markdown>
                  </View>
                ) : null}
                <View style={styles.actions}>
                  <ActionButton
                    label={expanded === job.jobId ? "收起" : "展开全文"}
                    theme={theme}
                    onPress={() => setExpanded(expanded === job.jobId ? null : job.jobId)}
                  />
                  <ActionButton label="打开子会话" theme={theme} onPress={() => openChild(job)} />
                  <ActionButton label="复制" theme={theme} onPress={() => copy(job)} />
                  <ActionButton label="插入输入框" theme={theme} primary onPress={() => insert(job, false)} />
                  <ActionButton label="交给父会话" theme={theme} primary onPress={() => insert(job, true)} />
                  <ActionButton
                    label="已读"
                    theme={theme}
                    disabled={job.readAt !== null}
                    onPress={() => markRead(job)}
                  />
                  <ActionButton label="删除" theme={theme} danger onPress={() => remove(job)} />
                </View>
              </View>
            ))
          )}
        </ScrollView>
      </View>
    );
  };
}

function ActionButton({
  label,
  theme,
  onPress,
  primary,
  danger,
  disabled,
}: {
  label: string;
  theme: Theme;
  onPress: () => void;
  primary?: boolean;
  danger?: boolean;
  disabled?: boolean;
}) {
  const [hovered, setHovered] = useState(false);
  const color = disabled
    ? theme.colors.foregroundMuted
    : danger
      ? hovered
        ? "#c0392b"
        : theme.colors.foregroundMuted
      : primary
        ? hovered
          ? theme.colors.foreground
          : theme.colors.accent
        : hovered
          ? theme.colors.foreground
          : theme.colors.foregroundMuted;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      style={{
        paddingHorizontal: 7,
        paddingVertical: 3,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: primary ? theme.colors.accent : theme.colors.border,
        opacity: disabled ? 0.45 : 1,
      }}
    >
      <Text style={{ fontSize: 11, color }}>{label}</Text>
    </Pressable>
  );
}

function statusColor(theme: Theme, status: DispatchJob["status"]): string {
  if (status === "done") return theme.colors.statusSuccess;
  if (status === "error") return theme.colors.statusDanger;
  return theme.colors.statusWarning;
}

function relativeTime(iso: string): string {
  const elapsed = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(elapsed) || elapsed < 60_000) return "刚刚";
  const minutes = Math.floor(elapsed / 60_000);
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  return `${Math.floor(hours / 24)} 天前`;
}

function createStyles(theme: Theme) {
  const { colors } = theme;
  return {
    panel: { flexGrow: 0 },
    header: {
      flexDirection: "row" as const,
      alignItems: "baseline" as const,
      gap: 8,
      paddingHorizontal: 12,
      paddingTop: 8,
      paddingBottom: 4,
    },
    headerTitle: { fontSize: 12, fontWeight: "600" as const, color: colors.foregroundMuted },
    headerHint: { fontSize: 11, color: colors.foregroundMuted },
    list: { flexGrow: 0, flexShrink: 1, maxHeight: 340 },
    listContent: { paddingHorizontal: 8, paddingVertical: 4, gap: 6 },
    empty: { padding: 12, fontSize: 12, color: colors.foregroundMuted },
    job: {
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 8,
      paddingHorizontal: 9,
      paddingVertical: 7,
      gap: 4,
      backgroundColor: colors.surface1,
    },
    jobHead: { flexDirection: "row" as const, alignItems: "center" as const, gap: 6 },
    status: {
      fontSize: 10,
      paddingHorizontal: 6,
      paddingVertical: 1,
      borderWidth: 1,
      borderRadius: 999,
      overflow: "hidden" as const,
    },
    instr: { flexGrow: 1, flexShrink: 1, minWidth: 0, fontSize: 12.5, fontWeight: "600" as const, color: colors.foreground },
    unreadDot: { width: 7, height: 7, borderRadius: 999, backgroundColor: colors.accent },
    time: { fontSize: 10, color: colors.foregroundMuted },
    summary: { fontSize: 12, color: colors.foregroundMuted },
    full: { borderLeftWidth: 2, borderLeftColor: colors.border, paddingLeft: 8 },
    actions: { flexDirection: "row" as const, flexWrap: "wrap" as const, gap: 4, paddingTop: 2 },
  };
}
