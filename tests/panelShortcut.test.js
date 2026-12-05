// Tests for the keyboard shortcut that opens and closes the panel: the rules
// (shared/panelShortcutRules.js), the settings merge in shared/storage.js, the listener that runs
// in every frame (content/panelShortcut.js, run here in a vm context with a fake window and a
// fake chrome), the four script lists, and the settings row's wiring.
//
// The global-leak test was checked against the first draft of this change, in which the rules
// published themselves on ABChatShared and the listener its teardown on ABChatContent. Both run
// before content/staleCopyRelease.js, which keeps every global already there when it loads, so a
// copy an extension reload left behind would have kept both namespaces. That test fails against
// the draft. The storage tests fail against shared/storage.js before this change, which had no
// panelShortcut field and dropped one on every save.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const REPO_ROOT = path.join(__dirname, '..');
const RULES_SOURCE = fs.readFileSync(path.join(REPO_ROOT, 'shared/panelShortcutRules.js'), 'utf8');
const LISTENER_SOURCE = fs.readFileSync(path.join(REPO_ROOT, 'content/panelShortcut.js'), 'utf8');

const rules = require('../shared/panelShortcutRules.js');

// ---------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------

test('defaults are Cmd+J on a Mac and Alt+J elsewhere, and each passes its own rules', function () {
  assert.deepStrictEqual(rules.defaultStored(), { mac: 'Meta+KeyJ', other: 'Alt+KeyJ' });
  assert.strictEqual(rules.validate(rules.parse(rules.DEFAULT_SHORTCUTS.mac), 'mac').ok, true);
  assert.strictEqual(rules.validate(rules.parse(rules.DEFAULT_SHORTCUTS.other), 'other').ok, true);
});

test('the platform comes from userAgentData, then navigator.platform', function () {
  assert.strictEqual(rules.platformKeyFor({ userAgentData: { platform: 'macOS' } }), 'mac');
  assert.strictEqual(rules.platformKeyFor({ platform: 'MacIntel' }), 'mac');
  assert.strictEqual(rules.platformKeyFor({ userAgentData: { platform: 'Windows' }, platform: 'Win32' }), 'other');
  assert.strictEqual(rules.platformKeyFor({ platform: 'Linux x86_64' }), 'other');
  assert.strictEqual(rules.platformKeyFor(undefined), 'other');
});

test('parse and serialize keep one canonical order, and refuse what is not a combo', function () {
  assert.deepStrictEqual(rules.parse('Shift+Meta+KeyK'), { ctrl: false, alt: false, shift: true, meta: true, code: 'KeyK' });
  assert.strictEqual(rules.serialize(rules.parse('Meta+Shift+KeyK')), 'Shift+Meta+KeyK');
  assert.strictEqual(rules.serialize(rules.parse('Meta+Ctrl+Alt+Digit1')), 'Ctrl+Alt+Meta+Digit1');
  ['', 'KeyJ+Meta', 'Meta+Meta+KeyJ', 'Cmd+KeyJ', 'Meta+Enter', 'Meta+ArrowUp', 'Meta+', null, 7, 'x'.repeat(60)].forEach(function (bad) {
    assert.strictEqual(rules.parse(bad), null, String(bad));
  });
  assert.strictEqual(rules.parse('none'), null);
});

test('labels use Apple symbols on a Mac and names elsewhere', function () {
  assert.strictEqual(rules.label(rules.parse('Meta+KeyJ'), 'mac'), '⌘J');
  assert.strictEqual(rules.label(rules.parse('Alt+Space'), 'mac'), '⌥Space');
  assert.strictEqual(rules.label(rules.parse('Ctrl+Alt+Shift+Meta+Period'), 'mac'), '⌃⌥⇧⌘.');
  assert.strictEqual(rules.label(rules.parse('Alt+KeyJ'), 'other'), 'Alt+J');
  assert.strictEqual(rules.label(rules.parse('Ctrl+Shift+F5'), 'other'), 'Ctrl+Shift+F5');
  // A combo still being pressed has no key yet.
  assert.strictEqual(rules.label({ ctrl: false, alt: false, shift: true, meta: true, code: '' }, 'mac'), '⇧⌘');
});

test('validate accepts usable combos and refuses ones that would take typing or everyday keys', function () {
  const ok = function (value, platform) { return rules.validate(rules.parse(value), platform).ok; };
  // Accepted.
  assert.ok(ok('Meta+KeyJ', 'mac'));
  assert.ok(ok('Alt+Space', 'mac'), 'Option+Space, the shortcut first asked for, stays possible');
  assert.ok(ok('Shift+Meta+KeyK', 'mac'));
  assert.ok(ok('Ctrl+KeyJ', 'mac'));
  assert.ok(ok('Alt+F2', 'mac'));
  assert.ok(ok('Alt+KeyJ', 'other'));
  assert.ok(ok('Ctrl+Shift+KeyK', 'other'));
  // No command modifier: it would take ordinary typing.
  assert.match(rules.validate(rules.parse('KeyJ'), 'mac').reason, /Hold Cmd, Ctrl or Option/);
  assert.match(rules.validate(rules.parse('Shift+KeyJ'), 'other').reason, /Hold Ctrl or Alt/);
  // Option with a letter types a character on a Mac (Option+J is a delta).
  assert.match(rules.validate(rules.parse('Alt+KeyJ'), 'mac').reason, /types a character/);
  assert.match(rules.validate(rules.parse('Shift+Alt+KeyE'), 'mac').reason, /types a character/);
  // The Windows key belongs to the system; Ctrl+Alt is AltGr.
  assert.match(rules.validate(rules.parse('Meta+KeyJ'), 'other').reason, /Windows key/);
  assert.match(rules.validate(rules.parse('Ctrl+Alt+KeyJ'), 'other').reason, /AltGr/);
  // Everyday shortcuts.
  assert.strictEqual(rules.validate(rules.parse('Meta+KeyC'), 'mac').reason, '⌘C is copy. Pick another.');
  assert.strictEqual(rules.validate(rules.parse('Ctrl+KeyZ'), 'other').reason, 'Ctrl+Z is undo. Pick another.');
  assert.match(rules.validate(rules.parse('Ctrl+KeyA'), 'mac').reason, /Mac text fields/);
  assert.strictEqual(rules.validate(rules.parse('Alt+KeyF'), 'other').reason, "Alt+F opens Chrome's menu. Pick another.");
  // An unusable final key.
  assert.match(rules.validate({ ctrl: false, alt: false, shift: false, meta: true, code: 'MetaLeft' }, 'mac').reason, /End the shortcut/);
});

test('matching reads the physical key and needs every modifier to agree', function () {
  const cmdJ = rules.parse('Meta+KeyJ');
  // Option changes event.key on a Mac, so the key value must not matter.
  assert.strictEqual(rules.matches(cmdJ, { code: 'KeyJ', key: '∆', metaKey: true }), true);
  assert.strictEqual(rules.matches(cmdJ, { code: 'KeyJ', key: 'j', metaKey: true, shiftKey: true }), false);
  assert.strictEqual(rules.matches(cmdJ, { code: 'KeyK', key: 'j', metaKey: true }), false);
  const altJ = rules.parse('Alt+KeyJ');
  assert.strictEqual(rules.matches(altJ, { code: 'KeyJ', altKey: true }), true);
  // AltGr reports Ctrl+Alt on Windows and must not count as Alt.
  assert.strictEqual(rules.matches(altJ, { code: 'KeyJ', altKey: true, ctrlKey: true }), false);
});

test('a stored value resolves to off, itself, or the default', function () {
  assert.strictEqual(rules.resolve(undefined, 'mac'), 'Meta+KeyJ');
  assert.strictEqual(rules.resolve({ mac: 'none' }, 'mac'), 'none');
  assert.strictEqual(rules.resolve({ mac: 'Meta+KeyK' }, 'mac'), 'Meta+KeyK');
  assert.strictEqual(rules.resolve({ mac: 'Meta+KeyK' }, 'other'), 'Alt+KeyJ');
  // A value the rules refuse, such as one synced from a build with other rules, is not kept.
  assert.strictEqual(rules.resolve({ mac: 'Meta+KeyC' }, 'mac'), 'Meta+KeyJ');
  assert.strictEqual(rules.resolve({ other: 'Meta+KeyJ' }, 'other'), 'Alt+KeyJ');
  assert.strictEqual(rules.bindingFor({ mac: 'none' }, 'mac'), null);
  assert.deepStrictEqual(rules.bindingFor({}, 'other'), rules.parse('Alt+KeyJ'));
});

test('the merge takes a valid patch for one platform and leaves the other alone', function () {
  assert.deepStrictEqual(rules.mergeStored(null, { mac: 'Meta+KeyK' }), { mac: 'Meta+KeyK', other: 'Alt+KeyJ' });
  assert.deepStrictEqual(rules.mergeStored({ mac: 'Meta+KeyK', other: 'none' }, { other: 'Ctrl+Shift+KeyK' }), { mac: 'Meta+KeyK', other: 'Ctrl+Shift+KeyK' });
  assert.deepStrictEqual(rules.mergeStored({ mac: 'Meta+KeyK' }, { mac: 'Meta+KeyV' }), { mac: 'Meta+KeyK', other: 'Alt+KeyJ' });
  assert.deepStrictEqual(rules.mergeStored({ mac: 'none' }, {}), { mac: 'none', other: 'Alt+KeyJ' });
});

// ---------------------------------------------------------------------------
// The settings merge in shared/storage.js
// ---------------------------------------------------------------------------

function loadStorageWithStub() {
  const syncItems = {};
  globalThis.chrome = {
    runtime: { lastError: undefined },
    storage: {
      sync: {
        get: function (keys, callback) {
          const out = {};
          (Array.isArray(keys) ? keys : [keys]).forEach(function (k) { if (k in syncItems) out[k] = JSON.parse(JSON.stringify(syncItems[k])); });
          setTimeout(function () { callback(out); }, 0);
        },
        set: function (items, callback) {
          Object.assign(syncItems, JSON.parse(JSON.stringify(items)));
          setTimeout(function () { if (callback) callback(); }, 0);
        }
      },
      local: { get: function (k, cb) { cb({}); }, set: function (i, cb) { if (cb) cb(); } }
    }
  };
  delete require.cache[require.resolve('../shared/storage.js')];
  require('../shared/storage.js');
  return { storageManager: globalThis.ABChatShared.storageManager, syncItems };
}

test('settings carry the shortcut by default, keep it across other saves, and refuse a bad one', async function () {
  const { storageManager, syncItems } = loadStorageWithStub();
  assert.deepStrictEqual(storageManager.getDefaultSettings().panelShortcut, { mac: 'Meta+KeyJ', other: 'Alt+KeyJ' });
  assert.deepStrictEqual((await storageManager.getSettings()).panelShortcut, { mac: 'Meta+KeyJ', other: 'Alt+KeyJ' });

  const saved = await storageManager.saveSettingsWithStatus({ panelShortcut: { mac: 'Shift+Meta+KeyK' } });
  assert.strictEqual(saved.ok, true);
  assert.deepStrictEqual(syncItems.abchatSettings.panelShortcut, { mac: 'Shift+Meta+KeyK', other: 'Alt+KeyJ' });

  await storageManager.saveSettings({ alertSound: false });
  assert.deepStrictEqual((await storageManager.getSettings()).panelShortcut, { mac: 'Shift+Meta+KeyK', other: 'Alt+KeyJ' });

  await storageManager.saveSettings({ panelShortcut: { mac: 'Meta+KeyC', other: 'none' } });
  assert.deepStrictEqual((await storageManager.getSettings()).panelShortcut, { mac: 'Shift+Meta+KeyK', other: 'none' });
});

// ---------------------------------------------------------------------------
// The listener in every frame (content/panelShortcut.js)
// ---------------------------------------------------------------------------

// A fake frame: the window's listeners, chrome.storage with one stored settings object, and the
// messages sent to the service worker.
function makeFrame({ platform = 'MacIntel', hasFocus = true, stored, failReads = 0 } = {}) {
  const listeners = [];
  const storageListeners = [];
  const sent = [];
  const reads = [];
  let failuresLeft = failReads;
  const observers = [];
  const sandbox = {
    MutationObserver: function (callback) {
      const observer = { callback, target: null, options: null, disconnected: false };
      this.observe = function (target, options) { observer.target = target; observer.options = options; };
      this.disconnect = function () { observer.disconnected = true; };
      observers.push(observer);
    },
    navigator: { platform },
    document: { hasFocus: function () { return hasFocus; } },
    addEventListener: function (type, fn, capture) { listeners.push({ type, fn, capture: capture === true }); },
    removeEventListener: function (type, fn, capture) {
      const at = listeners.findIndex(function (l) { return l.type === type && l.fn === fn && l.capture === (capture === true); });
      if (at !== -1) listeners.splice(at, 1);
    },
    chrome: {
      runtime: {
        id: 'ext-id',
        lastError: undefined,
        sendMessage: function (message, callback) { sent.push(message); if (callback) callback(); }
      },
      storage: {
        sync: {
          get: function (keys, callback) {
            reads.push(keys);
            if (failuresLeft > 0) {
              failuresLeft -= 1;
              sandbox.chrome.runtime.lastError = { message: 'read failed' };
              callback(undefined);
              sandbox.chrome.runtime.lastError = undefined;
              return;
            }
            callback(stored === undefined ? {} : { abchatSettings: stored });
          }
        },
        onChanged: {
          addListener: function (fn) { storageListeners.push(fn); },
          removeListener: function (fn) { const at = storageListeners.indexOf(fn); if (at !== -1) storageListeners.splice(at, 1); }
        }
      }
    }
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(RULES_SOURCE, sandbox);
  vm.runInContext(LISTENER_SOURCE, sandbox);

  const press = function (init) {
    const evt = Object.assign({ type: 'keydown', code: '', key: '', isTrusted: true, repeat: false, isComposing: false, prevented: false, stopped: false }, init);
    evt.preventDefault = function () { evt.prevented = true; };
    evt.stopImmediatePropagation = function () { evt.stopped = true; };
    listeners.filter(function (l) { return l.type === 'keydown'; }).forEach(function (l) { l.fn(evt); });
    return evt;
  };
  const focus = function () {
    listeners.filter(function (l) { return l.type === 'focus'; }).forEach(function (l) { l.fn({ type: 'focus' }); });
  };
  const changeStored = function (newValue) {
    storageListeners.slice().forEach(function (fn) { fn({ abchatSettings: { newValue } }, 'sync'); });
  };
  // What document.open() does to the frame: every window listener is erased, and the document's
  // old root is removed, which the observer on the document is told about.
  const documentOpen = function () {
    listeners.splice(0);
    observers.filter(function (o) { return !o.disconnected; }).forEach(function (o) { o.callback([{ addedNodes: [], removedNodes: [{}] }]); });
  };
  return { sandbox, listeners, storageListeners, sent, reads, observers, press, focus, changeStored, documentOpen };
}

const CMD_J = { code: 'KeyJ', key: 'j', metaKey: true };

test('the default shortcut sends one toggle message and is kept from the page', function () {
  const frame = makeFrame();
  assert.strictEqual(frame.reads.length, 1, 'a focused frame reads the setting at load');
  const evt = frame.press(CMD_J);
  // The message was made in the frame's realm, so it is compared as JSON.
  assert.strictEqual(JSON.stringify(frame.sent), JSON.stringify([{ action: rules.TOGGLE_PANEL_ACTION }]));
  assert.strictEqual(evt.prevented, true);
  assert.strictEqual(evt.stopped, true);
  // The listener is on the window, in the capture phase.
  assert.ok(frame.listeners.some(function (l) { return l.type === 'keydown' && l.capture; }));
});

test('held keys, script-made events and other combos do not toggle', function () {
  const frame = makeFrame();
  const held = frame.press(Object.assign({ repeat: true }, CMD_J));
  assert.strictEqual(held.prevented, true, 'a held key is still kept from the page');
  const synthetic = frame.press(Object.assign({ isTrusted: false }, CMD_J));
  assert.strictEqual(synthetic.prevented, false);
  const composing = frame.press(Object.assign({ isComposing: true }, CMD_J));
  assert.strictEqual(composing.prevented, false);
  const withShift = frame.press({ code: 'KeyJ', key: 'J', metaKey: true, shiftKey: true });
  assert.strictEqual(withShift.prevented, false);
  const plainJ = frame.press({ code: 'KeyJ', key: 'j' });
  assert.strictEqual(plainJ.prevented, false);
  assert.deepStrictEqual(frame.sent, []);
});

test('Windows and Linux listen for Alt+J, not Cmd+J', function () {
  const frame = makeFrame({ platform: 'Win32' });
  frame.press(CMD_J);
  assert.strictEqual(frame.sent.length, 0);
  frame.press({ code: 'KeyJ', key: 'j', altKey: true });
  assert.strictEqual(frame.sent.length, 1);
  frame.press({ code: 'KeyJ', key: 'j', altKey: true, ctrlKey: true });
  assert.strictEqual(frame.sent.length, 1, 'AltGr+J is typing, not the shortcut');
});

test('a frame without focus reads the setting only when it gets focus', function () {
  const frame = makeFrame({ hasFocus: false });
  assert.strictEqual(frame.reads.length, 0);
  frame.focus();
  assert.strictEqual(frame.reads.length, 1);
  frame.focus();
  assert.strictEqual(frame.reads.length, 1, 'the focus listener is removed after the first focus');
  frame.press(CMD_J);
  assert.strictEqual(frame.sent.length, 1);
});

test('a key that arrives before the read starts it, and the modifier press is enough', function () {
  const frame = makeFrame({ hasFocus: false });
  // Cmd goes down before J, which loads the setting in time for the J.
  const cmdDown = frame.press({ code: 'MetaLeft', key: 'Meta', metaKey: true });
  assert.strictEqual(cmdDown.prevented, false);
  assert.strictEqual(frame.reads.length, 1);
  frame.press(CMD_J);
  assert.strictEqual(frame.sent.length, 1);
});

test('a failed read is retried, and is not taken as the default', function () {
  const frame = makeFrame({ stored: { panelShortcut: { mac: 'none' } }, failReads: 1 });
  assert.strictEqual(frame.reads.length, 1);
  const first = frame.press(CMD_J);
  assert.strictEqual(first.prevented, false, 'nothing is assumed while the setting is unknown');
  assert.strictEqual(frame.reads.length, 2);
  frame.press(CMD_J);
  assert.strictEqual(frame.sent.length, 0, 'the stored "off" is honoured once read');
});

test('a stored shortcut, "off", and a change from another tab apply without a reload', function () {
  const frame = makeFrame({ stored: { panelShortcut: { mac: 'Shift+Meta+KeyK' } } });
  frame.press(CMD_J);
  assert.strictEqual(frame.sent.length, 0);
  frame.press({ code: 'KeyK', key: 'k', metaKey: true, shiftKey: true });
  assert.strictEqual(frame.sent.length, 1);

  frame.changeStored({ panelShortcut: { mac: 'none' } });
  frame.press({ code: 'KeyK', key: 'k', metaKey: true, shiftKey: true });
  assert.strictEqual(frame.sent.length, 1, 'off');

  // Settings reset removes the item, which means the default.
  frame.changeStored(undefined);
  frame.press(CMD_J);
  assert.strictEqual(frame.sent.length, 2);
});

test('while the settings recorder listens, the shortcut is left to it', function () {
  const frame = makeFrame();
  const recorder = { getAttribute: function (name) { return name === 'data-recording' ? '1' : null; } };
  frame.sandbox.ABChatContent = { ui: { panelShadowRoot: { getElementById: function (id) { return id === rules.RECORDER_ELEMENT_ID ? recorder : null; } } } };
  const evt = frame.press(CMD_J);
  assert.strictEqual(evt.prevented, false);
  assert.strictEqual(frame.sent.length, 0);
  recorder.getAttribute = function () { return null; };
  frame.press(CMD_J);
  assert.strictEqual(frame.sent.length, 1);
});

test('a frame the page rewrites with document.open() keeps the shortcut', function () {
  const frame = makeFrame({ hasFocus: false });
  assert.strictEqual(frame.observers.length, 1);
  assert.strictEqual(frame.observers[0].target, frame.sandbox.document);
  assert.strictEqual(JSON.stringify(frame.observers[0].options), JSON.stringify({ childList: true }));
  // The parser adding the first root is not a rewrite, and must not move the listener behind
  // the page's own.
  const keydownBefore = frame.listeners.filter(function (l) { return l.type === 'keydown'; })[0];
  frame.observers[0].callback([{ addedNodes: [{}], removedNodes: [] }]);
  assert.strictEqual(frame.listeners.filter(function (l) { return l.type === 'keydown'; })[0], keydownBefore);
  assert.strictEqual(frame.listeners.length, 2, 'keydown, and focus while the setting is unread');

  frame.documentOpen();
  assert.deepStrictEqual(frame.listeners.map(function (l) { return l.type; }).sort(), ['focus', 'keydown']);
  frame.focus();
  frame.press(CMD_J);
  assert.strictEqual(frame.sent.length, 1);

  // Once read, only the keydown listener is put back.
  frame.documentOpen();
  assert.deepStrictEqual(frame.listeners.map(function (l) { return l.type; }), ['keydown']);
  frame.press(CMD_J);
  assert.strictEqual(frame.sent.length, 2);

  frame.sandbox.ABChatPanelShortcut.teardown();
  assert.strictEqual(frame.observers[0].disconnected, true);
});

test('a copy whose extension was reloaded removes its listeners on the next key', function () {
  const frame = makeFrame();
  delete frame.sandbox.chrome.runtime.id;
  const evt = frame.press(CMD_J);
  assert.strictEqual(evt.prevented, false);
  assert.strictEqual(frame.sent.length, 0);
  assert.strictEqual(frame.listeners.length, 0);
  assert.strictEqual(frame.storageListeners.length, 0);
});

test('a second copy in the same world retires the first', function () {
  const frame = makeFrame();
  vm.runInContext(LISTENER_SOURCE, frame.sandbox);
  frame.press(CMD_J);
  assert.strictEqual(frame.sent.length, 1, 'only the newer copy answers');
  assert.strictEqual(frame.listeners.filter(function (l) { return l.type === 'keydown'; }).length, 1);
});

test('the two files create no shared namespace, and teardown frees what they hold', function () {
  const frame = makeFrame();
  // content/staleCopyRelease.js keeps every global that exists when it loads, and these files
  // load before it. ABChatShared or ABChatContent made here would outlive the copy.
  assert.strictEqual(Object.prototype.hasOwnProperty.call(frame.sandbox, 'ABChatShared'), false);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(frame.sandbox, 'ABChatContent'), false);
  assert.strictEqual(typeof frame.sandbox.ABChatPanelShortcutRules, 'object');
  assert.strictEqual(typeof frame.sandbox.ABChatPanelShortcut.teardown, 'function');
  frame.sandbox.ABChatPanelShortcut.teardown();
  assert.strictEqual(frame.listeners.length, 0);
  assert.strictEqual(frame.storageListeners.length, 0);
  assert.strictEqual(frame.sandbox.ABChatPanelShortcut, undefined);
  frame.press(CMD_J);
  assert.strictEqual(frame.sent.length, 0);
});

// ---------------------------------------------------------------------------
// Script lists and wiring
// ---------------------------------------------------------------------------

function tabMessagingList() {
  const source = fs.readFileSync(path.join(REPO_ROOT, 'background/tabMessaging.js'), 'utf8');
  const block = source.slice(source.indexOf('injectableJsFilesForTabMessaging = ['));
  return block.slice(0, block.indexOf('];')).match(/"[^"]+"/g).map(function (q) { return q.slice(1, -1); });
}

test('every script list that loads shared/storage.js loads the rules first', function () {
  const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'manifest.json'), 'utf8'));
  const entries = manifest.content_scripts;
  const shortcutAt = entries.findIndex(function (e) { return e.js.indexOf('content/panelShortcut.js') !== -1; });
  const bundleAt = entries.findIndex(function (e) { return e.js.indexOf('shared/storage.js') !== -1; });
  const shortcutEntry = entries[shortcutAt];
  assert.ok(shortcutAt !== -1 && bundleAt !== -1);
  assert.deepStrictEqual(shortcutEntry.js, ['shared/panelShortcutRules.js', 'content/panelShortcut.js']);
  assert.strictEqual(shortcutEntry.run_at, 'document_start');
  assert.strictEqual(shortcutEntry.all_frames, true);
  assert.strictEqual(shortcutEntry.match_about_blank, true);
  assert.strictEqual(shortcutEntry.world, undefined, 'the isolated world, with chrome.storage');
  // document_start entries run before the document_idle bundle that holds storage.js.
  assert.strictEqual(entries[bundleAt].run_at, 'document_idle');
  assert.strictEqual(entries.filter(function (e) { return e.js.indexOf('shared/panelShortcutRules.js') !== -1; }).length, 1);

  const list = tabMessagingList();
  const rulesAt = list.indexOf('shared/panelShortcutRules.js');
  assert.strictEqual(list.filter(function (f) { return f === 'shared/panelShortcutRules.js'; }).length, 1);
  assert.strictEqual(list[rulesAt + 1], 'content/panelShortcut.js');
  assert.ok(rulesAt < list.indexOf('content/staleCopyRelease.js'), 'ahead of staleCopyRelease, as in the manifest');
  assert.ok(rulesAt < list.indexOf('shared/storage.js'));

  const worker = fs.readFileSync(path.join(REPO_ROOT, 'background/service-worker.js'), 'utf8');
  const imports = worker.slice(0, worker.indexOf(');'));
  assert.ok(imports.indexOf('"../shared/panelShortcutRules.js",\n  "../shared/storage.js",') !== -1);

  const html = fs.readFileSync(path.join(REPO_ROOT, 'offscreen/offscreen.html'), 'utf8');
  const tag = '<script src="../shared/panelShortcutRules.js"></script>';
  assert.strictEqual(html.split(tag).length - 1, 1);
  assert.ok(html.indexOf(tag) < html.indexOf('<script src="../shared/storage.js"></script>'));
});

test('the settings row, its actions and the worker route are wired', function () {
  const template = fs.readFileSync(path.join(REPO_ROOT, 'panel/panelTemplate.js'), 'utf8');
  assert.ok(template.indexOf('id="' + rules.RECORDER_ELEMENT_ID + '"') !== -1, 'the recorder id the listener looks for');
  const runtime = fs.readFileSync(path.join(REPO_ROOT, 'panel/panelRuntime.js'), 'utf8');
  ['record-panel-shortcut', 'reset-panel-shortcut', 'turn-off-panel-shortcut'].forEach(function (action) {
    assert.ok(template.indexOf('data-action="' + action + '"') !== -1, action + ' in the template');
    assert.ok(runtime.indexOf("case '" + action + "':") !== -1, action + ' in the delegated switch');
  });
  assert.ok(/paintPanelShortcutSettingForPanelRuntime\(settingsForBehaviour\.panelShortcut\)/.test(runtime), 'painted by the loader the sync listener re-runs');
  assert.ok(/removePanelShortcutRecordListenersForPanelRuntime\(\);\s*if \(panelShortcutMessageTimerForPanelRuntime\)/.test(runtime), 'teardown removes the recorder listeners');
  const stale = fs.readFileSync(path.join(REPO_ROOT, 'content/staleCopyRelease.js'), 'utf8');
  assert.ok(stale.indexOf('teardownModuleForStaleCopyRelease(globalScopeForStaleCopyRelease.ABChatPanelShortcut)') !== -1);
});
