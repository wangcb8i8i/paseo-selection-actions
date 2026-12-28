# 选区动作

Select any text in a Paseo chat or in an open file tab and act on it in place: leave an annotation that rides along with your next message, send one of your saved quick replies with the passage attached, have a configured LLM turn your rough instruction and the passage into a ready-to-send prompt, or hand the passage to a child agent in the same workspace.

## What it does

Selecting text in a chat transcript or a file tab shows a toolbar over the selection with four paths and a copy button:

- **批注** writes a comment on the passage (an empty comment still quotes the passage). Waiting annotations collect in an "N 条批注" pill above the composer; the next message you send carries every waiting annotation as a `<chat-selection>` or `<file-selection>` block. Clicking a badge or tinted passage in the chat opens its card; the pill's panel lists them with clear-all and send-now. Once an annotation goes out (with a message, send-now, or the Note card's send button), the plugin drops its record: the block inside the message is the only remaining copy, and the passage loses its badge and tint.
- **快捷回复** lists the quick replies from the plugin settings. Clicking one queues it to the conversation immediately, as the reply text plus the selected passage; it does not touch the composer draft.
- **Draft** asks the configured OpenAI-compatible endpoint to rewrite your own rough instruction into a prompt. The request carries three things: the newest messages of the receiving conversation as background (six by default), the selected passage as the quotation, and the raw instruction you type in the card (required; 生成 stays disabled while it is empty). Waiting annotations are not part of it. Candidates are listed side by side; clicking one puts it into the receiving conversation's composer as a draft, and nothing is sent until you send it yourself. Closing a Note, Draft or Dispatch card without acting on it keeps what you typed (and any generated Draft candidates) for the same passage, and reopening that passage—even after a restart—restores the draft.
- **Dispatch** hands the passage to a child agent in the same workspace for side work that is mostly unrelated to the current conversation. You write one line or click a preset; the first dispatch creates a child agent titled `Dispatch` with the receiving conversation's provider, model, cwd, options and thinking level, and later dispatches of the same conversation reuse it (it is rebuilt when archived or when the conversation's provider, model or cwd changed). The child starts with the selection block, your instruction and the newest messages of the receiving conversation as background; on reuse it only gets the messages added since the previous dispatch, and its instruction says it is a new independent task. Dispatches to the same child run one after another. It shows in the conversation's subagent track and runs while you keep using the conversation. When the child asks for a permission, a notification says so and the job waits: approve or deny in the child, and the job keeps watching the same turn until it actually finishes, fails, or times out after 10 minutes of run time (time spent waiting for your approval does not count). Only then does the outcome arrive as a notification whose tap opens the child agent; ticking 「完成后在父会话插入结果卡片」 in the dispatch card also lands the outcome as a card in the receiving conversation's timeline. The child agent is kept after it settles.

A selection inside a chat belongs to that chat. A selection inside a file tab belongs to the most recently focused conversation of the same workspace; the toolbar names the receiver and lets you pick another conversation of that workspace.

## Setup

Open **Settings > Plugins > 选区动作** and fill in:

- Quick replies: button label and sent text, in order.
- Dispatch presets: capsule label and instruction text, in order.
- Instruction templates: named system instructions; the last one used is preselected next time.
- Message skeletons: the system and user message templates sent to the model. Placeholders `{{指令模板}}`, `{{输出契约}}`, `{{最近对话}}`, `{{引用原文}}`, `{{原始指令}}` are filled in at generation time; a placeholder alone on its line whose value is empty takes that line and the `【…】` heading above it with it; unknown placeholders stay as written.
- LLM endpoint: base URL (for example `https://api.deepseek.com/v1`), API key, and model. Only an OpenAI-compatible `/chat/completions` endpoint is supported. Public endpoints must use https; plain http is accepted for loopback and private LAN addresses (10/8, 172.16/12, 192.168/16, 169.254/16, `.local`, IPv6 unique-local).

Requires Paseo 0.22.1 or later. Works in the desktop app; mobile platforms use the system selection menu, which a plugin cannot extend.

## Data and limits

Waiting annotations and uncommitted card drafts are stored on the daemon in `plugin-data/selection-actions/selection-units.json` inside the Paseo home directory, keyed by the selection they belong to; an annotation is sent to an agent only as part of a message you send, and sending removes its record. Pending annotations left in the older `plugin-data/selection-actions/annotations.json` file are carried over the first time the plugin loads, and records with `status: "sent"` are dropped. Dispatch links and their parent-conversation watermarks stay in `plugin-data/selection-actions/dispatch.json`. Settings, including the API key, are stored per host in the plugin settings document. Prompt generation sends the selected passage, the raw instruction you typed, and the newest messages of the receiving conversation (six by default, and at most 8000 characters; both limits are configurable) to the endpoint you configured; the request is made by the plugin on the daemon and redirects are refused. Dispatching sends the selected passage, your instruction, and either the newest messages of the receiving conversation or, on reuse, the messages added since the previous dispatch (same limits) to the child agent, which runs on the receiving conversation's provider and model.

The toolbar reads the app's own markup rather than a plugin API for selections, so a Paseo release can break it until the selectors in `client/web/dom.ts` are updated. File-selection anchors record the path and the quoted text, not line numbers.
