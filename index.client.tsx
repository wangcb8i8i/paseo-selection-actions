import type { PluginClientContext } from "@getpaseo/plugin/client";
import { observeAgents } from "./client/agents";
import { DispatchResultCard } from "./client/dispatch-card";
import { createDispatchInboxPill } from "./client/dispatch-inbox";
import { DispatchInboxStore } from "./client/dispatch-inbox-store";
import { createWaitingPill } from "./client/pill";
import { SelectionActionsSettingsScreen } from "./client/settings";
import { AnnotationStore } from "./client/store";
import { installWebSelectionActions } from "./client/web";
import {
  DISPATCH_TIMELINE_KIND,
  DISPATCH_TIMELINE_VERSION,
  dispatchResultSchema,
} from "./shared/dispatch";

const TITLE = "选区动作";
const SETTINGS_SCREEN_ID = "selection-actions";

export default function contribute(client: PluginClientContext) {
  const store = new AnnotationStore(client.rpc.bind(client));
  void store.load();
  const inbox = new DispatchInboxStore(client);
  void inbox.load();
  const agents = observeAgents(client);
  const removeWeb = installWebSelectionActions(client, store, agents);
  const removePill = client.addComposerPillItem({
    id: "selection-waiting",
    title: TITLE,
    Component: createWaitingPill(store),
  });
  const removeDispatchPill = client.addComposerPillItem({
    id: "dispatch-inbox",
    title: TITLE,
    Component: createDispatchInboxPill(inbox),
  });
  const removeSettings = client.addSettingsScreen({
    id: SETTINGS_SCREEN_ID,
    title: TITLE,
    icon: "Zap",
    Component: SelectionActionsSettingsScreen,
  });
  const removeTimeline = client.addTimelineRenderer({
    kind: DISPATCH_TIMELINE_KIND,
    version: DISPATCH_TIMELINE_VERSION,
    schema: dispatchResultSchema,
    Component: DispatchResultCard,
  });
  const removeNotification = client.onNotificationOpen(({ event, navigation }) => {
    const childAgentId = event.data?.childAgentId;
    if (typeof childAgentId === "string" && childAgentId.length > 0) {
      navigation.openAgent({ agentId: childAgentId });
    }
  });
  return () => {
    removeNotification();
    removeTimeline();
    removeSettings();
    removeDispatchPill();
    removePill();
    removeWeb();
    agents.dispose();
    inbox.dispose();
  };
}
