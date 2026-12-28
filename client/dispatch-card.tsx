import type { PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { copyText, Markdown, useToast } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { dispatchStatusLabel, type DispatchResult, type DispatchStatus } from "../shared/dispatch";
import { excerpt } from "../shared/format";

type Theme = PluginTimelineItemProps["theme"];

function statusColor(theme: Theme, status: DispatchStatus): string {
  if (status === "done") return theme.colors.statusSuccess;
  if (status === "error") return theme.colors.statusDanger;
  return theme.colors.statusWarning;
}

/** A dispatch job's outcome, shown inline in the parent conversation's timeline. */
export function DispatchResultCard({ item, theme }: PluginTimelineItemProps<DispatchResult>) {
  const data = item.data;
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  const accent = statusColor(theme, data.status);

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
        gap: 8,
        padding: 12,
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
          {excerpt(data.instruction, 48)}
        </Text>
      </View>
      <Text numberOfLines={2} style={{ fontSize: 12, color: theme.colors.foregroundMuted }}>
        {data.label ? `${data.label} · ` : ""}
        {excerpt(data.selectionExcerpt, 120)}
      </Text>
      <Markdown>{data.result}</Markdown>
      <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="复制结果"
          onPress={() => void copy()}
          style={{ paddingHorizontal: 8, paddingVertical: 4 }}
        >
          <Text style={{ fontSize: 12, color: copied ? theme.colors.statusSuccess : theme.colors.accent }}>
            {copied ? "已复制" : "复制结果"}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}
