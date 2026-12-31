# Selection Actions (selection-actions)

A Paseo plugin. Select text in a chat transcript or an open file tab and act on it where it is: leave an annotation that rides along with your next message, send a saved quick reply with the passage quoted, have a configured LLM turn your rough instruction into a ready-to-send prompt, or hand the passage to a child agent.

See [OVERVIEW.md](./OVERVIEW.md) for what it does, the settings it adds, and the data it sends.

## Install

Install from the Git repository, or from a local checkout.

```sh
paseo plugin install git:wangcb8i8i/paseo-selection-actions
```

A full URL works too (`paseo plugin install https://github.com/wangcb8i8i/paseo-selection-actions.git`), and `--ref <branch|tag|commit>` picks what to check out. Use `--ref main` to follow the latest commits before a tag is cut.

To work on the plugin itself:

```sh
git clone https://github.com/wangcb8i8i/paseo-selection-actions
cd paseo-selection-actions
npm install
paseo plugin install "$PWD"
```

A directory install reloads from your source: run `paseo plugin reload selection-actions` after an edit.

### After installing

Requires Paseo 0.23.0 or later. Works in the desktop app: mobile platforms use the system selection menu, which a plugin cannot extend.

Open **Settings > Plugins > Selection Actions** to fill in quick replies, Spawn presets, instruction templates, message skeletons, the LLM endpoint for Draft, and the context limit.

## Licence

MIT. See [LICENSE](./LICENSE).
