import type { PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { usePaseo } from "@getpaseo/plugin/client";
import { Markdown, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { dispatchStatusLabel, dispatchSummary, type DispatchResult } from "../shared/dispatch";
import { insertIntoAgentComposer, openAgentInTab } from "./web";

type Theme = PluginTimelineItemProps["theme"];

function statusColor(theme: Theme, status: DispatchResult["status"]): string {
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

/** A dispatch job's outcome as one summary line in the parent conversation's timeline. */
export function DispatchResultCard({ item, theme, agentId }: PluginTimelineItemProps<DispatchResult>) {
  const data = item.data;
  const paseo = usePaseo();
  const toast = useToast();
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);
  const accent = statusColor(theme, data.status);
  const summary = dispatchSummary(data.result);

  const parentWorkspaceId = async (): Promise<string> => {
    const handle = paseo.agents.ref(agentId);
    const snapshot = handle.current() ?? (await handle.refresh())?.agent ?? null;
    const id = snapshot?.workspaceId ?? null;
    if (!id) throw new Error("找不到这个会话的工作区");
    return id;
  };

  const openChild = () => {
    void (async () => {
      try {
        const workspaceId = await parentWorkspaceId();
        if (!openAgentInTab({ workspaceId, agentId: data.childAgentId })) {
          toast.error("只能在桌面端打开子会话");
        }
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "打开子会话失败");
      }
    })();
  };

  const insert = () => {
    void (async () => {
      try {
        const workspaceId = await parentWorkspaceId();
        await insertIntoAgentComposer(
          { workspaceId, agentId },
          `引用（Dispatch「${data.instruction}」的结果）：\n\n${data.result.trim()}`,
        );
        toast.show("已插入父会话输入框（未发送）", { variant: "success" });
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "插入输入框失败");
      }
    })();
  };

  const copy = async () => {
    try {
      await copyText(data.result);
      setCopied(true);
      toast.show("已复制", { variant: "success" });
      setTimeout(() => setCopied(false), 1200);
    } catch {
      toast.error("复制失败");
    }
  };

  return (
    <View
      style={{
        gap: 6,
        padding: 10,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <View
          style={{
            paddingHorizontal: 8,
            paddingVertical: 2,
            borderRadius: 999,
            borderWidth: 1,
            borderColor: accent,
          }}
        >
          <Text style={{ fontSize: 11, color: accent }}>{dispatchStatusLabel(data.status)}</Text>
        </View>
        <Text
          numberOfLines={1}
          style={{ flex: 1, fontSize: 13, fontWeight: "600", color: theme.colors.foreground }}
        >
          {data.instruction}
        </Text>
        <Text style={{ fontSize: 11, color: theme.colors.foregroundMuted }}>
          {relativeTime(data.createdAt)}
        </Text>
      </View>
      <Text numberOfLines={2} style={{ fontSize: 12, color: theme.colors.foregroundMuted }}>
        {summary}
      </Text>
      {expanded ? (
        <View style={{ gap: 4 }}>
          <Markdown>{data.result}</Markdown>
          {data.label ? (
            <Text style={{ fontSize: 11, color: theme.colors.foregroundMuted }}>
              {data.label} · {data.selectionExcerpt}
            </Text>
          ) : null}
        </View>
      ) : null}
      <View style={{ flexDirection: "row", justifyContent: "flex-end", flexWrap: "wrap", gap: 10 }}>
        <CardAction theme={theme} label={expanded ? "收起" : "展开"} onPress={() => setExpanded(!expanded)} />
        <CardAction theme={theme} label="打开子会话" onPress={openChild} />
        <CardAction theme={theme} label="插入输入框" onPress={insert} />
        <CardAction theme={theme} label={copied ? "已复制" : "复制"} onPress={() => void copy()} />
      </View>
    </View>
  );
}

function CardAction({
  theme,
  label,
  onPress,
}: {
  theme: Theme;
  label: string;
  onPress: () => void;
}) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={{ paddingHorizontal: 4, paddingVertical: 4 }}>
      <Text style={{ fontSize: 12, color: theme.colors.accent }}>{label}</Text>
    </Pressable>
  );
}
