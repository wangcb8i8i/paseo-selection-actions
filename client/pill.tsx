import type {
  PluginComposerPillItemProps,
  PluginComposerPillPopoverProps,
} from "@getpaseo/plugin/client";
import { usePaseo } from "@getpaseo/plugin/client";
import { Icon, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useMemo, useState, useSyncExternalStore, type ComponentType, type ReactNode } from "react";
import { Platform, Pressable, Text, View, type PressableStateCallbackType } from "react-native";
import type { Annotation } from "../shared/annotations";
import { sendQueued } from "./actions";
import { annotationLabel, excerpt, formatAnnotations } from "./format";
import type { AnnotationStore } from "./store";
import { editAnnotationInChat } from "./web";
import { BADGE_COLOR } from "./web/theme";

type Theme = PluginComposerPillPopoverProps["theme"];

/**
 * One "N 条批注" pill per visible agent tab, drawn like the other composer
 * pills (24px tall, 999 radius, 12px label) and shown while that agent has
 * annotations waiting for its next message. Its popover lists them, with
 * clear-all and send-now below.
 */
export function createWaitingPill(store: AnnotationStore): ComponentType<PluginComposerPillItemProps> {
  const subscribe = (listener: () => void) => store.subscribe(listener);
  const Panel = createWaitingPanel(store);

  return function WaitingPill({ agentId, theme, openPopover }: PluginComposerPillItemProps) {
    const all = useSyncExternalStore(subscribe, () => store.get(agentId));
    const pending = useMemo(() => all.filter((annotation) => annotation.status === "pending"), [all]);
    const [hovered, setHovered] = useState(false);
    if (pending.length === 0) return null;
    const label = annotationLabel(pending.length);
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label}，打开待发批注`}
        onPress={() => openPopover(Panel)}
        onHoverIn={() => setHovered(true)}
        onHoverOut={() => setHovered(false)}
        style={({ pressed }) => ({
          flexDirection: "row" as const,
          alignItems: "center" as const,
          gap: 6,
          height: 24,
          paddingHorizontal: 10,
          borderRadius: 999,
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: pressed || hovered ? theme.colors.surface2 : theme.colors.surface1,
        })}
      >
        <Icon name="Highlighter" size={14} color={theme.colors.foregroundMuted} />
        <Text style={{ fontSize: 12, color: hovered ? theme.colors.foreground : theme.colors.foregroundMuted }}>
          {label}
        </Text>
      </Pressable>
    );
  };
}

function createWaitingPanel(store: AnnotationStore): ComponentType<PluginComposerPillPopoverProps> {
  const subscribe = (listener: () => void) => store.subscribe(listener);
  const none: readonly Annotation[] = [];

  return function WaitingPanel({ agentId, theme, layout, close }: PluginComposerPillPopoverProps) {
    const all = useSyncExternalStore(subscribe, () => (agentId ? store.get(agentId) : none));
    const pending = useMemo(() => all.filter((annotation) => annotation.status === "pending"), [all]);
    const paseo = usePaseo();
    const toast = useToast();
    const [sending, setSending] = useState(false);
    const [editing, setEditing] = useState<string | null>(null);
    const styles = useMemo(() => createStyles(theme), [theme]);

    const report = (fallback: string) => (error: unknown) =>
      toast.error(error instanceof Error ? error.message : fallback);

    const sendNow = async () => {
      if (sending || pending.length === 0) return;
      setSending(true);
      try {
        await sendQueued(paseo, agentId, formatAnnotations(pending));
        await store.remove(agentId, pending.map((annotation) => annotation.id));
        close();
      } catch (error) {
        report("发送失败")(error);
      } finally {
        setSending(false);
      }
    };

    const busy = sending || pending.length === 0;
    return (
      <View style={styles.panel}>
        <View style={styles.header}>
          <Text style={styles.headerTitle}>待发批注</Text>
          <Text style={styles.headerHint}>随下一条消息发出</Text>
        </View>
        <ScrollView style={styles.list} contentContainerStyle={styles.listContent}>
          {pending.map((annotation, index) =>
            editing === annotation.id ? (
              <EditRow
                key={annotation.id}
                annotation={annotation}
                theme={theme}
                onDone={(comment) => {
                  setEditing(null);
                  if (comment !== null) store.setComment(annotation, comment).catch(report("保存失败"));
                }}
              />
            ) : (
              <AnnotationRow
                key={annotation.id}
                annotation={annotation}
                number={index + 1}
                theme={theme}
                actionsAlwaysVisible={Platform.OS !== "web" || layout.compact}
                onPress={() => {
                  // On the web the card opens at a chat passage; a file passage, or
                  // a chat that is not on screen, edits the comment here instead.
                  if (editAnnotationInChat(annotation)) close();
                  else setEditing(annotation.id);
                }}
                onRemove={() => store.remove(agentId, [annotation.id]).catch(report("删除失败"))}
              />
            ),
          )}
        </ScrollView>
        <View style={styles.separator} />
        <View style={styles.footer}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="清空全部批注"
            disabled={busy}
            onPress={() => {
              store.remove(agentId, pending.map((annotation) => annotation.id)).catch(report("清空失败"));
              close();
            }}
            style={(state) => [styles.button, state.pressed && styles.pressed, busy && styles.disabled]}
          >
            {(state) => (
              <Text style={isHovered(state) ? styles.ghostTextHovered : styles.ghostText}>清空</Text>
            )}
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="发送这些批注"
            disabled={busy}
            onPress={() => void sendNow()}
            style={(state) => [styles.button, styles.primary, state.pressed && styles.pressed, busy && styles.disabled]}
          >
            <Text style={styles.primaryText}>{sending ? "发送中…" : "发送"}</Text>
          </Pressable>
        </View>
      </View>
    );
  };
}

const ROW_ICON_SIZE = 14;

/** Paseo's track panel row: a rounded fill inset from the panel edge, 40px tall for two lines. */
function PanelRow({
  theme,
  disabled,
  accessibilityLabel,
  onPress,
  children,
}: {
  theme: Theme;
  disabled?: boolean;
  accessibilityLabel: string;
  onPress: () => void;
  children: (state: { active: boolean }) => ReactNode;
}) {
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [hovered, setHovered] = useState(false);
  return (
    <View onPointerEnter={() => setHovered(true)} onPointerLeave={() => setHovered(false)}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        disabled={disabled}
        onPress={onPress}
      >
        {({ pressed }) => {
          const active = !disabled && (hovered || pressed);
          return (
            <View style={[active ? styles.rowActive : styles.row, disabled && styles.disabled]}>
              {children({ active })}
            </View>
          );
        }}
      </Pressable>
    </View>
  );
}

function AnnotationRow({
  annotation,
  number,
  theme,
  actionsAlwaysVisible,
  onPress,
  onRemove,
}: {
  annotation: Annotation;
  number: number;
  theme: Theme;
  actionsAlwaysVisible: boolean;
  onPress: () => void;
  onRemove: () => void;
}) {
  const styles = useMemo(() => createStyles(theme), [theme]);
  const comment = annotation.comment.trim();
  const passage = excerpt(annotation.anchorText || annotation.quote, 80);
  return (
    <PanelRow theme={theme} accessibilityLabel={`批注 ${number}：${comment || passage}`} onPress={onPress}>
      {({ active }) => (
        <>
          <View style={styles.badge}>
            <Text style={styles.badgeText}>{number}</Text>
          </View>
          <View style={styles.rowText}>
            <Text style={comment ? styles.commentLabel : styles.rowLabelMuted} numberOfLines={1}>
              {comment || passage}
            </Text>
            {comment ? (
              <Text style={styles.rowTrailing} numberOfLines={1}>
                {passage}
              </Text>
            ) : null}
          </View>
          <View
            style={actionsAlwaysVisible || active ? styles.actions : styles.actionsHidden}
            pointerEvents={actionsAlwaysVisible || active ? "auto" : "none"}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`删除批注 ${number}`}
              onPress={onRemove}
              hitSlop={8}
              style={styles.actionButton}
            >
              {(state) => (
                <Icon
                  name="Trash2"
                  size={ROW_ICON_SIZE}
                  color={isHovered(state) || state.pressed ? theme.colors.foreground : theme.colors.foregroundMuted}
                />
              )}
            </Pressable>
          </View>
        </>
      )}
    </PanelRow>
  );
}

/** Edits a comment in place where the chat's own card is not available. */
function EditRow({
  annotation,
  theme,
  onDone,
}: {
  annotation: Annotation;
  theme: Theme;
  onDone: (comment: string | null) => void;
}) {
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [draft, setDraft] = useState(annotation.comment);
  const commit = () => {
    const text = draft.trim();
    onDone(text ? text : null);
  };
  return (
    <View style={styles.editRow}>
      <TextInput
        value={draft}
        onChangeText={setDraft}
        onBlur={commit}
        onSubmitEditing={commit}
        placeholder="写一句批注…"
        placeholderTextColor={theme.colors.foregroundMuted}
        autoFocus
        multiline
        accessibilityLabel="批注"
        style={styles.input}
      />
    </View>
  );
}

/** React Native Web reports hover in the state callback; native platforms do not. */
function isHovered(state: PressableStateCallbackType): boolean {
  return "hovered" in state && state.hovered === true;
}

/** The Tasks and Subagents panel geometry, laid out inside the plugin popover's own canvas. */
function createStyles(theme: Theme) {
  const { colors } = theme;
  const row = {
    flexDirection: "row" as const,
    alignItems: "center" as const,
    gap: 8,
    minHeight: 40,
    marginHorizontal: 4,
    paddingHorizontal: 8,
    paddingVertical: 6,
    borderRadius: 6,
  };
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
    list: { flexGrow: 0, flexShrink: 1, maxHeight: 320 },
    listContent: { paddingVertical: 2 },
    row,
    rowActive: { ...row, backgroundColor: colors.surface2 },
    disabled: { opacity: 0.5 },
    separator: { height: 1, marginTop: 4, backgroundColor: colors.border },
    footer: {
      flexDirection: "row" as const,
      justifyContent: "flex-end" as const,
      gap: 8,
      paddingHorizontal: 12,
      paddingVertical: 8,
    },
    button: {
      minHeight: 32,
      paddingHorizontal: 12,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: "transparent",
      alignItems: "center" as const,
      justifyContent: "center" as const,
    },
    primary: { backgroundColor: colors.accent, borderColor: colors.accent },
    pressed: { opacity: 0.85 },
    primaryText: { fontSize: 14, color: colors.accentForeground },
    ghostText: { fontSize: 14, color: colors.foregroundMuted },
    ghostTextHovered: { fontSize: 14, color: colors.foreground },
    rowText: { flexGrow: 1, flexShrink: 1, flexBasis: "auto" as const, minWidth: 0, gap: 2 },
    rowLabelMuted: { fontSize: 14, color: colors.foregroundMuted },
    commentLabel: { fontSize: 14, color: colors.foreground },
    rowTrailing: { fontSize: 12, color: colors.foregroundMuted },
    badge: {
      minWidth: 18,
      height: 18,
      paddingHorizontal: 4,
      borderRadius: 9,
      backgroundColor: BADGE_COLOR,
      alignItems: "center" as const,
      justifyContent: "center" as const,
    },
    badgeText: { fontSize: 11, lineHeight: 18, fontWeight: "600" as const, color: "#ffffff" },
    actions: { flexDirection: "row" as const, alignItems: "center" as const, gap: 4, opacity: 1 },
    actionsHidden: { flexDirection: "row" as const, alignItems: "center" as const, gap: 4, opacity: 0 },
    actionButton: { padding: 4, alignItems: "center" as const, justifyContent: "center" as const },
    editRow: { marginHorizontal: 4, paddingHorizontal: 4, paddingVertical: 4 },
    input: {
      minHeight: 64,
      paddingHorizontal: 8,
      paddingVertical: 8,
      borderRadius: 6,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface1,
      fontSize: 14,
      color: colors.foreground,
      textAlignVertical: "top" as const,
    },
  };
}
