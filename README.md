# 选区动作 (selection-actions)

A Paseo plugin. Select text in a chat transcript or an open file tab and act on it where it is: leave an annotation that rides along with your next message, send a saved quick reply with the passage quoted, or have a configured LLM turn your rough instruction into a ready-to-send prompt.

See [OVERVIEW.md](./OVERVIEW.md) for what it does, the settings it adds, and the data it sends.

## Install

```sh
paseo plugin install npm:selection-actions
```

Requires Paseo 0.22.1 or later. Works in the desktop app: mobile platforms use the system selection menu, which a plugin cannot extend.

Disable `paseo-annotations` and `paseo-quick-replies` first — this plugin replaces both.

After installing, open **Settings > Plugins > 选区动作** to fill in quick replies, instruction templates, the LLM endpoint for Draft, and the context limits.

## Development

```sh
npm install
npm run typecheck
paseo plugin install "$PWD"
paseo plugin reload selection-actions
```

The web layer reads the app's own markup rather than a plugin API, so the selectors in `client/web/dom.ts` are the first thing to check when a Paseo release breaks the toolbar.

## Licence

MIT. Parts of the selection handling, chat markers, composer send hook, and annotation store adapt `paseo-annotations` by neunzig-zehn and `paseo-quote` by Chechulin Serhii; see [NOTICE.md](./NOTICE.md).
