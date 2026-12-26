# 选区动作 (selection-actions)

A Paseo plugin. Select text in a chat transcript or an open file tab and act on it where it is: leave an annotation that rides along with your next message, send a saved quick reply with the passage quoted, or have a configured LLM turn your rough instruction into a ready-to-send prompt.

See [OVERVIEW.md](./OVERVIEW.md) for what it does, the settings it adds, and the data it sends.

## Install

Two ways to get it: from the npm package, or from the Git repository / a local checkout.

### From npm

```sh
paseo plugin install npm:selection-actions
```

Update with `paseo plugin update selection-actions`.

### From Git or a local checkout

```sh
paseo plugin install git:wangcb8i8i/paseo-selection-actions
```

A full URL works too (`paseo plugin install https://github.com/wangcb8i8i/paseo-selection-actions.git`), and `--ref <branch|tag|commit>` picks what to check out. Use this to follow `main` before a version is on npm.

To work on the plugin itself:

```sh
git clone https://github.com/wangcb8i8i/paseo-selection-actions
cd paseo-selection-actions
npm install
paseo plugin install "$PWD"
```

A directory install reloads from your source: run `paseo plugin reload selection-actions` after an edit.

### After installing

Requires Paseo 0.22.1 or later. Works in the desktop app: mobile platforms use the system selection menu, which a plugin cannot extend.

Disable `paseo-annotations` and `paseo-quick-replies` first — this plugin replaces both.

Open **Settings > Plugins > 选区动作** to fill in quick replies, instruction templates, the LLM endpoint for Draft, and the context limits.

## Licence

MIT. Parts of the selection handling, chat markers, composer send hook, and annotation store adapt `paseo-annotations` by neunzig-zehn and `paseo-quote` by Chechulin Serhii; see [NOTICE.md](./NOTICE.md).
