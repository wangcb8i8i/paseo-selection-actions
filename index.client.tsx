import type { PluginClientContext } from "@getpaseo/plugin/client";
import { observeAgents } from "./client/agents";
import { createWaitingPill } from "./client/pill";
import { SelectionActionsSettingsScreen } from "./client/settings";
import { AnnotationStore } from "./client/store";
import { installWebSelectionActions } from "./client/web";

const TITLE = "Selection Actions";
const SETTINGS_SCREEN_ID = "selection-actions";

export default function contribute(client: PluginClientContext) {
  const store = new AnnotationStore(client.rpc.bind(client));
  void store.load();
  const agents = observeAgents(client);
  const removeWeb = installWebSelectionActions(client, store, agents);
  const removePill = client.addComposerPillItem({
    id: "selection-waiting",
    title: TITLE,
    Component: createWaitingPill(store),
  });
  const removeSettings = client.addSettingsScreen({
    id: SETTINGS_SCREEN_ID,
    title: TITLE,
    icon: "Zap",
    Component: SelectionActionsSettingsScreen,
  });
  const removeNotification = client.onNotificationOpen(({ event, navigation }) => {
    const childAgentId = event.data?.childAgentId;
    if (typeof childAgentId === "string" && childAgentId.length > 0) {
      navigation.openAgent({ agentId: childAgentId });
    }
  });
  return () => {
    removeNotification();
    removeSettings();
    removePill();
    removeWeb();
    agents.dispose();
  };
}
