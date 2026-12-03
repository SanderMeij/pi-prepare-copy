import { stripVTControlCharacters } from "node:util";
import { Type } from "typebox";
import { copyToClipboard, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { matchesKey, SelectList, Text, truncateToWidth } from "@earendil-works/pi-tui";

const SHORTCUT = "ctrl+f";
const WIDGET = "prepare-copy";
type Snippet = { label: string; text: string };

// Presentation only: never alter the actual clipboard payload.
function preview(text: string): string {
  return stripVTControlCharacters(text).replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, " ");
}

export default function prepareCopy(
  pi: ExtensionAPI,
  io = { copy: copyToClipboard },
) {
  let snippets: Snippet[] = [];
  let copying = false;

  function renderPrepared(ctx: ExtensionContext) {
    if (ctx.mode !== "tui") return;
    if (!snippets.length) {
      ctx.ui.setWidget(WIDGET, undefined);
      return;
    }
    const lines = [
      `${snippets.length === 1 ? preview(snippets[0].label) : `${snippets.length} snippets`} ready · Ctrl+F or /copy-ready to copy · /copy-ready clear to dismiss`,
      ...snippets[0].text.split(/\r?\n/).slice(0, 3).map(line => preview(line)),
    ];
    if (snippets[0].text.split(/\r?\n/).length > 3 || snippets.length > 1) lines.push("… (preview; copy uses the full exact text)");
    ctx.ui.setWidget(WIDGET, (_tui, theme) => ({
      render: width => lines.map((line, i) => truncateToWidth(theme.fg(i === 0 ? "accent" : "muted", line), width)),
      invalidate() {},
    }));
  }

  function clear(ctx: ExtensionContext) {
    snippets = [];
    renderPrepared(ctx);
  }

  async function copy(ctx: ExtensionContext) {
    if (ctx.mode !== "tui" || copying) return;
    const batch = snippets;
    if (!batch.length) {
      ctx.ui.notify("No prepared text. Ask Pi for a draft or snippet first.", "info");
      return;
    }
    copying = true;
    try {
      let index = 0;
      if (batch.length > 1) {
        const choices = batch.map((item, i) =>
          `${i + 1}. ${preview(item.label)} — ${truncateToWidth(preview(item.text), 80)}`);
        const selected = await ctx.ui.custom<number | undefined>((tui, theme, _kb, done) => {
          const list = new SelectList(choices.map((label, i) => ({ value: String(i), label })), 8, {
            selectedPrefix: text => theme.fg("accent", text),
            selectedText: text => theme.fg("accent", text),
            description: text => theme.fg("muted", text),
            scrollInfo: text => theme.fg("dim", text),
            noMatch: text => theme.fg("dim", text),
          });
          list.onSelect = item => done(Number(item.value));
          list.onCancel = () => done(undefined);
          return {
            render: width => [
              theme.fg("accent", "Copy prepared text"),
              ...list.render(width),
              theme.fg("dim", "Ctrl+P/↑ up · Ctrl+N/↓ down · Enter copy · Esc cancel"),
            ].map(line => truncateToWidth(line, width)),
            invalidate: () => list.invalidate(),
            handleInput(data) {
              if (matchesKey(data, "ctrl+p") || matchesKey(data, "up")) {
                list.setSelectedIndex((Number(list.getSelectedItem()?.value ?? 0) - 1 + batch.length) % batch.length);
              } else if (matchesKey(data, "ctrl+n") || matchesKey(data, "down")) {
                list.setSelectedIndex((Number(list.getSelectedItem()?.value ?? 0) + 1) % batch.length);
              } else {
                list.handleInput(data);
              }
              tui.requestRender();
            },
          };
        });
        if (selected === undefined) return;
        index = selected;
      }
      // A picker can outlive a new tool call, a session switch or a tree jump.
      if (snippets !== batch || index < 0) {
        ctx.ui.notify("Prepared text changed; press Ctrl+F or run /copy-ready again.", "warning");
        return;
      }
      await io.copy(batch[index].text);
      // Only consume the copied item, and never overwrite newer staged state.
      if (snippets === batch) {
        snippets = batch.filter((_item, i) => i !== index);
        renderPrepared(ctx);
      }
      ctx.ui.notify(`Copy sent: ${preview(batch[index].label)}`, "info");
    } catch {
      // Clipboard implementations may include payloads in errors; do not echo them.
      ctx.ui.notify("Clipboard copy failed. Prepared text is still available; check terminal clipboard support.", "error");
    } finally {
      copying = false;
    }
  }

  pi.registerTool({
    name: "prepare_copy",
    label: "Prepare copyable text",
    description: "Stage exact paste-ready text for the user to copy with Ctrl+F or /copy-ready. Use proactively for Slack/email drafts, commands, URLs or other parts of your reply the user will want to paste. Accepts plain prose, not just code. Never writes the clipboard or submits/executes anything. Each call replaces the prepared set; put alternatives in one call. Include only the intended payload, without explanatory prose or Markdown fences unless those belong in the pasted text. Requires interactive TUI mode.",
    promptSnippet: "Prepare labeled text for the user's copy shortcut, without touching the clipboard.",
    promptGuidelines: ["When a reply contains text the user will want to paste elsewhere (including Slack drafts), proactively use prepare_copy with that exact text. Explain separately; do not ask the user to select text. Never claim staging copied, sent or executed the text."],
    executionMode: "sequential",
    parameters: Type.Object({
      snippets: Type.Array(Type.Object({
        label: Type.String({ minLength: 1, maxLength: 120, description: "Short picker label, e.g. Slack draft" }),
        text: Type.String({ minLength: 1, maxLength: 70000, description: "Exact text to paste; maximum 70000 UTF-8 bytes" }),
      }), { minItems: 1, maxItems: 8 }),
    }),
    async execute(_id, params, signal, _update, ctx) {
      if (ctx.mode !== "tui") throw new Error("prepare_copy needs an interactive Pi TUI; no text was staged.");
      if (signal?.aborted) throw new Error("Copy preparation cancelled.");
      const next = params.snippets.map(item => {
        if (!item.label.trim() || !item.text.trim() || Buffer.byteLength(item.text, "utf8") > 70000) {
          throw new Error("Use nonblank labels/text and at most 70000 UTF-8 bytes per snippet. Previous prepared text is unchanged.");
        }
        return { label: item.label, text: item.text };
      });
      snippets = next;
      renderPrepared(ctx);
      return {
        content: [{ type: "text", text: `Prepared ${next.length} snippet(s). The user can press Ctrl+F or run /copy-ready to copy. Clipboard unchanged.` }],
        details: { count: next.length },
      };
    },
    renderCall: () => new Text("Preparing paste-ready text", 0, 0),
    renderResult: result => new Text(result.content.filter(item => item.type === "text").map(item => item.text).join("\n"), 0, 0),
  });

  pi.registerShortcut(SHORTCUT, { description: "Copy agent-prepared text", handler: copy });
  pi.registerCommand("copy-ready", {
    description: "Copy prepared text, or clear it with /copy-ready clear",
    handler: async (args, ctx) => {
      if (args.trim() === "clear") clear(ctx);
      else if (!args.trim()) await copy(ctx);
      else ctx.ui.notify("Usage: /copy-ready [clear]", "info");
    },
  });
  pi.on("session_start", (_event, ctx) => clear(ctx));
  pi.on("session_tree", (_event, ctx) => clear(ctx));
  pi.on("session_shutdown", (_event, ctx) => clear(ctx));
}
