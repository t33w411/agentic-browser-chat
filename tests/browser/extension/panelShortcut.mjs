// The keyboard shortcut that opens and closes the panel, with the real extension and real key
// presses (Input.dispatchKeyEvent, which the page sees as trusted). The default opens the panel
// with the cursor in the chat box and closes it with the cursor back on the page; it works with
// the cursor in a cross-origin iframe and in an about:blank frame the page writes into; the page
// never sees the keys; a key event a script makes does nothing; the settings recorder takes the
// current shortcut instead of closing the panel, refuses Option+J on a Mac, cancels on Esc and on
// a click elsewhere, and a new shortcut, "Turn off" and "Reset" apply in the top frame and in the
// iframes at once.
import { wait, waitUntil } from '../lib/cdp.mjs';
import { checkList, startWithExtension } from '../lib/extension.mjs';
import { openPage, panelHelpers, prepareExtension, waitForPanelReady } from '../lib/panelPage.mjs';

// CDP modifier bits.
const ALT = 1;
const CTRL = 2;
const META = 4;
const SHIFT = 8;
// After a key that should change nothing, how long to wait before checking that it did not.
const QUIET_MS = 600;

export async function run({ extPath, urls }) {
  const pageUrl = urls.shortcut;
  const { checks, check, checkSoon } = checkList();
  const ext = await startWithExtension(extPath, { windowSize: '1440,900' });
  const { chrome } = ext;
  try {
    const worker = await prepareExtension(ext);
    const page = await openPage(ext, pageUrl);
    const { inPanel, mouseClick, setMode } = panelHelpers(ext, page);
    const inWorld = (expression) => chrome.evaluate(page, expression, ext.isolatedContextId(page));
    const inPage = (expression) => chrome.evaluate(page, expression);

    const isMac = await inPage(`/mac/i.test((navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform)`);
    const primary = isMac ? META : ALT;
    const shortcutName = isMac ? '⌘J' : 'Alt+J';

    const key = async (code, modifiers) => {
      const letter = code.startsWith('Key') ? code.slice(3).toLowerCase() : code === 'Escape' ? 'Escape' : code;
      const keyCode = code.startsWith('Key') ? letter.toUpperCase().charCodeAt(0) : code === 'Escape' ? 27 : 0;
      await chrome.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: letter, code, windowsVirtualKeyCode: keyCode, modifiers }, page);
      await chrome.send('Input.dispatchKeyEvent', { type: 'keyUp', key: letter, code, windowsVirtualKeyCode: keyCode, modifiers }, page);
    };
    const typeLetter = async (letter) => {
      const code = 'Key' + letter.toUpperCase();
      const keyCode = letter.toUpperCase().charCodeAt(0);
      await chrome.send('Input.dispatchKeyEvent', { type: 'keyDown', key: letter, code, text: letter, windowsVirtualKeyCode: keyCode }, page);
      await chrome.send('Input.dispatchKeyEvent', { type: 'keyUp', key: letter, code, windowsVirtualKeyCode: keyCode }, page);
    };
    const clickAt = async (x, y) => {
      await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, page);
      await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }, page);
      await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }, page);
    };
    const clickPageElement = async (selector, dx = 12, dy = 12) => {
      const box = await inPage(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
      await clickAt(box.x + dx, box.y + dy);
    };
    const panelOpen = () => inWorld(`!!(ABChatContent.ui.panel && ABChatContent.ui.panel.isPanelOpen())`);
    const focusState = () => inWorld(`(() => {
      const host = document.getElementById('abchat-panel-shadow-host');
      const root = host && host.shadowRoot;
      const inner = root && root.activeElement;
      return {
        open: !!(ABChatContent.ui.panel && ABChatContent.ui.panel.isPanelOpen()),
        top: document.activeElement ? (document.activeElement.id || document.activeElement.tagName) : null,
        panel: inner ? (inner.className || inner.id || inner.tagName) : null
      };
    })()`);
    const pageSaw = () => inPage('window.__pageSawShortcutKeys');
    const stored = () => chrome.evaluate(worker, `new Promise((r) => chrome.storage.sync.get(['abchatSettings'], (o) => r(((o || {}).abchatSettings || {}).panelShortcut || null)))`);

    // ---- The default shortcut from the top page ----
    await clickPageElement('#top-input');
    const before = await pageSaw();
    await key('KeyJ', primary);
    await waitForPanelReady(ext, page);
    await checkSoon('the default shortcut (' + shortcutName + ') opens the panel with the cursor in the chat box', focusState,
      (s) => s.open && s.top === 'abchat-panel-shadow-host' && typeof s.panel === 'string' && s.panel.indexOf('chat-textarea') !== -1, { timeout: 8000 });
    await key('KeyJ', primary);
    await checkSoon('pressed again, it closes the panel and puts the cursor back in the page input', focusState,
      (s) => !s.open && s.top === 'top-input');
    check('the page never saw the shortcut keys', (await pageSaw()) === before, { before, after: await pageSaw() });
    await typeLetter('a');
    check('typing in the page input still works', (await inPage(`document.getElementById('top-input').value`)) === 'a');

    // ---- From inside the iframes ----
    await clickPageElement('#cross', 120, 24);
    await key('KeyJ', primary);
    await checkSoon('with the cursor in a cross-origin iframe, the shortcut opens the panel', panelOpen, (v) => v === true);
    await key('KeyJ', primary);
    await checkSoon('and closes it, with the cursor back in that iframe', focusState, (s) => !s.open && s.top === 'cross');

    // Moving focus out of the cross-origin frame by a click is unreliable in headless Chrome, so
    // focus goes to the top page first and then into the frame's editable body.
    await clickPageElement('#top-input');
    await inPage(`(() => { const body = document.getElementById('blank').contentDocument.body; body.focus(); return 1; })()`);
    await checkSoon('the cursor is in the about:blank frame', () => inPage(`(() => { const f = document.getElementById('blank'); return document.activeElement === f && f.contentDocument.activeElement === f.contentDocument.body; })()`), (v) => v === true);
    await key('KeyJ', primary);
    await checkSoon('with the cursor in an about:blank frame the page wrote with document.open(), the shortcut opens the panel', panelOpen, (v) => v === true);
    await key('KeyJ', primary);
    await checkSoon('and closes it', panelOpen, (v) => v === false);

    // ---- A key event a script makes ----
    await inPage(`window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyJ', key: 'j', ${isMac ? 'metaKey' : 'altKey'}: true, bubbles: true })), 1`);
    await wait(QUIET_MS);
    check('a keydown made by a page script does not open the panel', (await panelOpen()) === false);

    // ---- The recorder ----
    await key('KeyJ', primary);
    await checkSoon('the panel is open for the settings checks', panelOpen, (v) => v === true);
    await inPanel(`root.querySelector('.ctrl-btn[data-action="set-tab"][data-tab="settings"]').click(); return 1;`);
    await checkSoon('the settings view opens', () => inPanel(`const view = root.getElementById('view-settings'); return !!view && !view.classList.contains('hidden');`), (v) => v === true);
    const row = () => inPanel(`const rec = root.getElementById('settings-panel-shortcut-recorder'); const msg = root.getElementById('settings-panel-shortcut-msg');
      return { label: rec.textContent, recording: rec.getAttribute('data-recording') === '1', off: rec.getAttribute('data-off') === '1',
        msg: msg.textContent, error: msg.classList.contains('is-error'),
        resetDisabled: root.getElementById('settings-panel-shortcut-reset').disabled, offDisabled: root.getElementById('settings-panel-shortcut-off').disabled };`);
    await inPanel(`root.getElementById('settings-panel-shortcut-recorder').scrollIntoView({ block: 'center' }); return 1;`);
    await checkSoon('the row shows the default, with Reset disabled', row, (r) => r.label === shortcutName && !r.off && r.resetDisabled && !r.offDisabled);

    await mouseClick('#settings-panel-shortcut-recorder');
    await checkSoon('clicking the shortcut starts recording', row, (r) => r.recording && /Press keys/.test(r.label) && /Esc cancels/.test(r.msg));
    await key('KeyJ', primary);
    await wait(QUIET_MS);
    check('pressing the current shortcut while recording records it rather than closing the panel', (await panelOpen()) === true && (await row()).recording === false, await row());

    await mouseClick('#settings-panel-shortcut-recorder');
    await checkSoon('recording again', row, (r) => r.recording);
    if (isMac) {
      await key('KeyJ', ALT);
      await checkSoon('Option+J is refused with the reason, and recording goes on', row, (r) => r.recording && r.error && /types a character/.test(r.msg));
    } else {
      await key('KeyJ', CTRL | ALT);
      await checkSoon('Ctrl+Alt+J is refused with the reason, and recording goes on', row, (r) => r.recording && r.error && /AltGr/.test(r.msg));
    }
    await key('Escape', 0);
    await checkSoon('Esc cancels and puts the label back', row, (r) => !r.recording && r.label === shortcutName && r.msg === '');

    await mouseClick('#settings-panel-shortcut-recorder');
    await key('KeyK', primary | SHIFT);
    const newName = isMac ? '⇧⌘K' : 'Alt+Shift+K';
    await checkSoon('a new shortcut is saved and shown', row, (r) => !r.recording && r.label === newName && /Saved/.test(r.msg) && !r.resetDisabled);
    check('it is stored for this platform only', JSON.stringify(await stored()) === JSON.stringify(isMac ? { mac: 'Shift+Meta+KeyK', other: 'Alt+KeyJ' } : { mac: 'Meta+KeyJ', other: 'Shift+Alt+KeyK' }), await stored());

    await key('KeyJ', primary);
    await wait(QUIET_MS);
    check('the old shortcut no longer closes the panel', (await panelOpen()) === true);
    await key('KeyK', primary | SHIFT);
    await checkSoon('the new one does', panelOpen, (v) => v === false);
    await clickPageElement('#cross', 120, 24);
    await key('KeyK', primary | SHIFT);
    await checkSoon('the new one works in the iframe at once, with no reload', panelOpen, (v) => v === true);

    // ---- Turn off and Reset ----
    await inPanel(`root.getElementById('settings-panel-shortcut-recorder').scrollIntoView({ block: 'center' }); return 1;`);
    await mouseClick('#settings-panel-shortcut-off');
    await checkSoon('Turn off shows Off', row, (r) => r.off && r.label === 'Off' && r.offDisabled);
    await key('KeyK', primary | SHIFT);
    await wait(QUIET_MS);
    check('with the shortcut off, pressing it leaves the panel open', (await panelOpen()) === true);
    check('off is stored as "none"', (await stored() || {})[isMac ? 'mac' : 'other'] === 'none', await stored());

    await mouseClick('#settings-panel-shortcut-reset');
    await checkSoon('Reset brings the default back', row, (r) => !r.off && r.label === shortcutName && r.resetDisabled);

    // ---- A click elsewhere cancels recording, and the page gets its keys back ----
    await mouseClick('#settings-panel-shortcut-recorder');
    await checkSoon('recording once more', row, (r) => r.recording);
    await mouseClick('.stg-section-title');
    await checkSoon('a click elsewhere in the panel cancels recording', row, (r) => !r.recording && r.label === shortcutName);
    // Reduced mode leaves page to click beside the panel.
    await setMode('reduced');
    await inPanel(`root.getElementById('settings-panel-shortcut-recorder').scrollIntoView({ block: 'center' }); return 1;`);
    await mouseClick('#settings-panel-shortcut-recorder');
    await checkSoon('recording again, in reduced mode', row, (r) => r.recording);
    // The page heading, left of the panel.
    const spot = await inPage(`(() => { const r = document.querySelector('h1').getBoundingClientRect(); const x = r.left + 8, y = r.top + r.height / 2; const hit = document.elementFromPoint(x, y); return { x, y, onPage: !!hit && hit.id !== 'abchat-panel-shadow-host' }; })()`);
    check('there is page left of the panel to click', spot.onPage === true, spot);
    await clickAt(spot.x, spot.y);
    await checkSoon('a click on the page cancels recording', row, (r) => !r.recording && r.label === shortcutName);
    await inPage(`(() => { const input = document.getElementById('top-input'); input.value = ''; input.focus(); return 1; })()`);
    await typeLetter('b');
    check('the page input takes typing again', (await inPage(`document.getElementById('top-input').value`)) === 'b');
    await key('KeyJ', primary);
    await checkSoon('and the default closes the panel again', panelOpen, (v) => v === false);

    // ---- Every frame has the listener, and none of them made a shared namespace early ----
    const frames = ext.isolatedContextIds(page, { allFrames: true });
    const topIds = ext.isolatedContextIds(page);
    check('the about:blank frame has an extension world of its own', frames.length > topIds.length, { frames, topIds });
    const frameState = await Promise.all(frames.filter((id) => topIds.indexOf(id) === -1).map((id) => chrome.evaluate(page, `({
      listener: typeof ABChatPanelShortcut === 'object' && !!ABChatPanelShortcut,
      shared: typeof ABChatShared !== 'undefined',
      content: typeof ABChatContent !== 'undefined'
    })`, id)));
    check('the frame world has the listener and neither shared namespace', frameState.length > 0 && frameState.every((s) => s.listener && !s.shared && !s.content), frameState);

    const workerErrors = await chrome.evaluate(worker, `typeof toggleFloatingPanelFromActionButtonForServiceWorker`);
    check('the worker still has its toggle', workerErrors === 'function');
  } finally {
    await chrome.close();
  }
  return checks;
}
