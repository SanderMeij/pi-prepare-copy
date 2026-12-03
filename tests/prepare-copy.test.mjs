import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Use the installed Pi distribution, not a second copy of its SDK.
assert.ok(process.env.PI_SDK_DIR, 'Set PI_SDK_DIR to the installed @earendil-works/pi-coding-agent directory (see README).');
const sdk = pathToFileURL(resolve(process.env.PI_SDK_DIR) + '/').href;
const require = createRequire(new URL('package.json', sdk));
const { createJiti } = require('jiti');
const jiti = createJiti(import.meta.url, { alias: {
  '@earendil-works/pi-coding-agent': fileURLToPath(new URL('dist/index.js', sdk)),
  '@earendil-works/pi-tui': require.resolve('@earendil-works/pi-tui'),
  typebox: require.resolve('typebox'),
} });
const path = fileURLToPath(new URL('../extensions/prepare-copy.ts', import.meta.url));
const { default: extension } = await jiti.import(path);
const { visibleWidth } = await jiti.import(require.resolve('@earendil-works/pi-tui'));

function fixture(copy) {
  const tools = new Map(), commands = new Map(), shortcuts = new Map(), hooks = new Map();
  const writes = [], notices = [], widgets = [];
  let selections = 0;
  let onPick = component => component.handleInput('\x1b');
  const pi = {
    registerTool: t => tools.set(t.name, t),
    registerCommand: (n, c) => commands.set(n, c),
    registerShortcut: (n, s) => shortcuts.set(n, s),
    on: (n, h) => hooks.set(n, h),
  };
  extension(pi, { copy: copy ?? (async text => writes.push(text)) });
  const ctx = { mode: 'tui', ui: {
    notify: (...args) => notices.push(args),
    setWidget: (...args) => widgets.push(args),
    custom: factory => new Promise(resolve => {
      selections++;
      const component = factory({ requestRender() {} }, { fg: (_color, text) => text }, undefined, resolve);
      onPick(component);
    }),
  } };
  const prepare = (snippets, context = ctx, signal) => tools.get('prepare_copy').execute('test', { snippets }, signal, undefined, context);
  return { tools, commands, hooks, ctx, writes, notices, widgets, prepare,
    copy: () => shortcuts.get('ctrl+f').handler(ctx), selections: () => selections,
    setPicker: handler => { onPick = handler; } };
}
const draft = { label: 'Slack draft', text: '  Hey team 👋\n\n*Ready* for review.\n' };

test('real Pi loader registers schema, shortcut, command and lifecycle hooks', async () => {
  const { loadExtensions, createExtensionRuntime } = await import(`${sdk}dist/core/extensions/loader.js`);
  const result = await loadExtensions([path], process.cwd(), undefined, createExtensionRuntime());
  assert.deepEqual(result.errors, []);
  const ext = result.extensions[0];
  assert.ok(ext.tools.has('prepare_copy'));
  assert.ok(ext.shortcuts.has('ctrl+f'));
  assert.ok(!ext.shortcuts.has('alt+c'));
  assert.ok(ext.commands.has('copy-ready'));
  const tool = ext.tools.get('prepare_copy').definition;
  assert.equal(tool.parameters.properties.snippets.maxItems, 8);
});

test('explicit keybindings reserve Ctrl+F without Pi shortcut diagnostics', async () => {
  const { loadExtensions, createExtensionRuntime } = await import(`${sdk}dist/core/extensions/loader.js`);
  const { ExtensionRunner } = await import(`${sdk}dist/core/extensions/runner.js`);
  const { KeybindingsManager } = await import(`${sdk}dist/core/keybindings.js`);
  const bindings = { 'tui.editor.cursorRight': ['right'], 'tui.altScreen.search': 'ctrl+shift+f' };
  const runtime = createExtensionRuntime();
  const loaded = await loadExtensions([path], process.cwd(), undefined, runtime);
  assert.deepEqual(loaded.errors, []);
  const runner = new ExtensionRunner(loaded.extensions, runtime, process.cwd(), {}, {});
  runner.setUIContext({}, 'tui');
  runner.getShortcuts(new KeybindingsManager().getEffectiveConfig());
  assert.ok(runner.getShortcutDiagnostics().some(d => /ctrl\+f/.test(d.message)));
  const effective = new KeybindingsManager(bindings).getEffectiveConfig();
  const shortcuts = runner.getShortcuts(effective);
  assert.deepEqual(runner.getShortcutDiagnostics(), []);
  assert.ok(shortcuts.has('ctrl+f'));
  assert.equal(effective['tui.editor.cursorRight'], 'right');
});

test('real clipboard transport emits exact OSC 52 only after shortcut, into an isolated pipe', {
  // On macOS and Windows Pi tries the native clipboard even with OSC 52 forced.
  // Only exercise the real transport on headless Linux, where it skips native writes.
  skip: process.platform !== 'linux' ? 'Linux headless transport only; other platforms use mocked copy tests' : false,
}, () => {
  const script = `
    import assert from 'node:assert/strict';
    const { loadExtensions, createExtensionRuntime } = await import(${JSON.stringify(`${sdk}dist/core/extensions/loader.js`)});
    const loaded = await loadExtensions([${JSON.stringify(path)}], process.cwd(), undefined, createExtensionRuntime());
    assert.deepEqual(loaded.errors, []);
    const extension = loaded.extensions[0];
    const ctx = { mode: 'tui', ui: { setWidget() {}, notify() {} } };
    await extension.tools.get('prepare_copy').definition.execute('test', { snippets: [${JSON.stringify(draft)}] }, undefined, undefined, ctx);
    process.stdout.write('STAGED\\n');
    await extension.shortcuts.get('ctrl+f').handler(ctx);
    process.stdout.write('DONE\\n');
  `;
  // No display, credentials, remote profile, or terminal stdout. Only the child's
  // pipe receives OSC 52; this cannot modify the parent's/host's clipboard.
  const home = mkdtempSync(join(tmpdir(), 'pi-prepare-copy-'));
  try {
    const output = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      encoding: 'utf8', env: { PATH: '', HOME: home, PI_CODING_AGENT_DIR: join(home, '.pi', 'agent'), PI_CLIPBOARD_OSC52: '1' },
    });
    assert.equal(output, `STAGED\n\x1b]52;c;${Buffer.from(draft.text).toString('base64')}\x07DONE\n`);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('plain Slack prose stages without clipboard writes and copies byte-for-byte on shortcut', async () => {
  const f = fixture();
  const result = await f.prepare([draft]);
  assert.deepEqual(f.writes, []);
  assert.match(result.content[0].text, /Clipboard unchanged/);
  assert.deepEqual(result.details, { count: 1 });
  const widget = f.widgets.at(-1)[1](null, { fg: (_color, value) => value });
  assert.match(widget.render(120)[0], /Slack draft ready · Ctrl\+F/);
  assert.ok(widget.render(12).every(line => visibleWidth(line) <= 12));
  await f.copy();
  assert.deepEqual(f.writes, [draft.text]);
  assert.equal(f.selections(), 0);
  await f.copy();
  assert.deepEqual(f.writes, [draft.text]);
  assert.equal(f.widgets.at(-1)[1], undefined);
});

test('multiple labeled snippets support keyboard picker, cancel and exact selection', async () => {
  const f = fixture();
  const second = { label: 'Command', text: 'printf "%s\\n" "hello"' };
  await f.prepare([draft, second]);
  await f.copy(); // cancel
  assert.deepEqual(f.writes, []);
  f.setPicker(component => {
    assert.match(component.render(120).join('\n'), /1\. Slack draft/);
    assert.ok(component.render(12).every(line => visibleWidth(line) <= 12));
    component.handleInput('\x0e'); // Ctrl+N selects the second item.
    component.handleInput('\r');
  });
  await f.copy();
  assert.deepEqual(f.writes, [second.text]);
  const remaining = f.widgets.at(-1)[1](null, { fg: (_color, value) => value });
  assert.match(remaining.render(120)[0], /Slack draft ready/);
  assert.ok(!remaining.render(120).join('\n').includes('2 snippets'));
  await f.copy();
  assert.deepEqual(f.writes, [second.text, draft.text]);
  assert.equal(f.widgets.at(-1)[1], undefined);
  await f.copy();
  assert.deepEqual(f.writes, [second.text, draft.text]);
});

test('Ctrl+P/Ctrl+N and arrows navigate only this picker, wrap, and preserve cancel', async () => {
  for (const [keys, expected] of [
    [['\x10', '\r'], 'third'],
    [['\x0e', '\x10', '\r'], 'first'],
    [['\x1b[B', '\r'], 'second'],
    [['\x1b[A', '\r'], 'third'],
    [['\x0e', '\x03'], undefined],
  ]) {
    const f = fixture();
    await f.prepare(['first', 'second', 'third'].map(text => ({ label: text, text })));
    f.setPicker(component => {
      assert.match(component.render(120).join('\n'), /Ctrl\+P.*Ctrl\+N/);
      for (const key of keys) component.handleInput(key);
    });
    await f.copy();
    assert.deepEqual(f.writes, expected === undefined ? [] : [expected]);
  }
});

test('new preparation replaces prior set; open picker cannot copy an obsolete batch', async () => {
  const f = fixture();
  await f.prepare([draft, { label: 'Alternative', text: 'another draft' }]);
  let picker;
  f.setPicker(component => { picker = component; });
  const pending = f.copy();
  await f.copy(); // duplicate shortcut while picker owns focus is ignored
  await f.prepare([{ label: 'Updated', text: 'updated text' }]);
  picker.handleInput('\r');
  await pending;
  assert.deepEqual(f.writes, []);
  await f.copy();
  assert.deepEqual(f.writes, ['updated text']);
});

test('session changes, tree navigation, reload/shutdown and explicit clear discard prepared state', async () => {
  for (const event of ['session_start', 'session_tree', 'session_shutdown', 'clear']) {
    const f = fixture();
    await f.prepare([draft]);
    if (event === 'clear') await f.commands.get('copy-ready').handler('clear', f.ctx);
    else await f.hooks.get(event)({}, f.ctx);
    await f.copy();
    assert.deepEqual(f.writes, []);
    assert.equal(f.widgets.at(-1)[1], undefined);
  }
});

test('unsupported modes and cancelled staging fail without changing prepared text', async () => {
  const f = fixture();
  await f.prepare([draft]);
  for (const mode of ['print', 'json', 'rpc']) {
    await assert.rejects(f.prepare([draft], { ...f.ctx, mode }), /interactive/);
  }
  await assert.rejects(f.prepare([draft], f.ctx, { aborted: true }), /cancelled/);
  await f.copy();
  assert.deepEqual(f.writes, [draft.text]);
});

test('nonblank and UTF-8 byte bounds preserve previous set on failure', async () => {
  const f = fixture();
  await f.prepare([draft]);
  for (const bad of [{ label: ' ', text: 'x' }, { label: 'x', text: '\n' }, { label: 'x', text: '👋'.repeat(18000) }]) {
    await assert.rejects(f.prepare([bad]), /nonblank/);
  }
  await f.copy();
  assert.deepEqual(f.writes, [draft.text]);
});

test('terminal escapes are inert in preview and picker, but clipboard payload is unchanged', async () => {
  const f = fixture();
  const unsafe = { label: '\x1b[31mRed\x1b[0m\x07', text: '\x1b]52;c;bad\x07hello\tworld' };
  await f.prepare([unsafe]);
  const widget = f.widgets.at(-1)[1](null, { fg: (_color, value) => value });
  assert.ok(widget.render(120).every(line => !/[\x00-\x1f\x7f-\x9f]/.test(line)));
  await f.copy();
  assert.deepEqual(f.writes, [unsafe.text]);
});

test('copy completion cannot dismiss a newer preparation or restore cleared state', async () => {
  for (const replacement of ['prepare', 'clear', 'session_shutdown']) {
    let finish;
    const f = fixture(() => new Promise(resolve => { finish = resolve; }));
    await f.prepare([draft]);
    const pending = f.copy();
    if (replacement === 'prepare') await f.prepare([{ label: 'New', text: 'new text' }]);
    else if (replacement === 'clear') await f.commands.get('copy-ready').handler('clear', f.ctx);
    else await f.hooks.get(replacement)({}, f.ctx);
    const widget = f.widgets.at(-1);
    finish();
    await pending;
    assert.equal(f.widgets.at(-1), widget);
  }
});

test('failed multi-snippet copy retains every choice for retry', async () => {
  let calls = 0;
  const f = fixture(async () => { if (++calls === 1) throw new Error('private'); });
  await f.prepare([draft, { label: 'Second', text: 'second' }]);
  f.setPicker(component => {
    assert.match(component.render(120).join('\n'), /2\. Second/);
    component.handleInput('\r');
  });
  const widget = f.widgets.at(-1);
  await f.copy();
  assert.equal(f.widgets.at(-1), widget);
  await f.copy();
  assert.equal(calls, 2);
  assert.match(f.widgets.at(-1)[1](null, { fg: (_color, value) => value }).render(120)[0], /Second ready/);
});

test('clipboard failure does not leak error payload or discard the draft; command can retry', async () => {
  let calls = 0;
  const f = fixture(async () => { if (++calls === 1) throw new Error('private payload'); });
  await f.prepare([draft]);
  await f.copy();
  assert.equal(f.notices.at(-1)[1], 'error');
  assert.ok(!JSON.stringify(f.notices).includes('private payload'));
  await f.commands.get('copy-ready').handler('', f.ctx);
  assert.equal(calls, 2);
});
