# Pi prepare-copy

A [Pi](https://pi.dev) extension for copying exactly the part of an assistant's reply you want to paste elsewhere: message drafts, commands, URLs, code, or plain text. The assistant stages labeled snippets using `prepare_copy`; the clipboard changes only when you choose to copy one.

## Install

Use Pi 1.7.0 (tested) or a compatible newer version. From this repository:

```sh
pi install .
```

Alternatively, try it for one session with `pi -e .`. No separate build or dependency installation is needed. Pi provides the extension's dependencies.

### Ctrl+F shortcut

Pi normally uses Ctrl+F to move the cursor right. To reserve it for prepared copying, merge the following into your agent directory's `keybindings.json` (usually `~/.pi/agent/keybindings.json`), keeping your other settings:

```json
{
  "tui.editor.cursorRight": ["right"]
}
```

Right Arrow still moves the cursor. On Windows and WSL, Ctrl+F is also the default fullscreen transcript search shortcut; rebind `tui.altScreen.search` to `ctrl+shift+f` if needed. The extension never edits your keybindings. Pi may report a shortcut conflict until you resolve it. Run `/reload` after installing or changing bindings.

## Workflow

- Ask Pi to draft something you can paste. The extension's tool description and prompt guidance encourage the assistant to stage the exact payload and explain separately.
- A compact widget previews the prepared text near the editor.
- **Ctrl+F** copies a single prepared snippet directly. With multiple snippets, a picker shows numbered labels and previews. Use **Ctrl+P / Ctrl+N** or arrow keys to navigate, Enter to copy, and Escape or Ctrl+C to cancel. These navigation shortcuts are local to the picker.
- `/copy-ready` is the command fallback for copying.
- `/copy-ready clear` dismisses prepared text without touching the clipboard.
- Successfully copied snippets are removed from the buffer, leaving any other choices ready.

Each tool call supplies 1–8 labeled snippets and replaces the previous set. Whitespace, Unicode, and formatting are preserved. The extension does not strip Markdown fences or otherwise transform the clipboard payload. Terminal control characters are suppressed in previews only. Each snippet is limited to 70,000 UTF-8 bytes to fit Pi's OSC 52 transport limit.

Preparing text does not copy, paste, send, or execute anything. Only the user's shortcut or command calls Pi's `copyToClipboard`. No separate clipboard reader, network service, or host bridge is needed. Headless sessions require a terminal that supports clipboard forwarding via OSC 52. A “Copy sent” notification means Pi's clipboard function returned, not that the receiving terminal necessarily accepted the payload.

Prepared state is in memory and is lost on session replacement, tree navigation, reload, or shutdown. Tool arguments still belong to normal Pi session history and may be sent to your model provider. Do not treat prepared text as a private or ephemeral conversation. If the buffer changes while a picker is open, the obsolete picker cannot copy its selection. Clipboard errors retain the current snippets for retry.

## Development

Run the tests using a supported Node runtime and the installed Pi distribution. For an npm installation:

```sh
PI_SDK_DIR="$(npm root -g)/@earendil-works/pi-coding-agent" npm test
```

For Pi's managed launcher, set `PI_SDK_DIR` to the corresponding release's `node_modules/@earendil-works/pi-coding-agent` directory. For example, for version 1.7.0:

```sh
PI_SDK_DIR="$HOME/.pi/agent/install/releases/1.7.0/node_modules/@earendil-works/pi-coding-agent" \
  node --test tests/*.test.mjs
```

The suite uses Pi's real extension loader and TUI components, with a mocked clipboard to check exact payloads, keyboard selection, cancellation, bounds, lifecycle cleanup, and retry behavior. On Linux, an additional subprocess verifies the real headless OSC 52 transport using captured output and an isolated environment. This transport test is skipped on other platforms because Pi may write to the native clipboard before emitting OSC 52. No test calls a model provider or changes your clipboard.

For a manual smoke check, ask Pi for a short message draft, copy it, and paste into a scratch editor. Then request two alternatives and check selection, cancellation, and copying the remaining snippet.

Originally developed as part of the Sem workflow; extracted here as a standalone Pi package.
