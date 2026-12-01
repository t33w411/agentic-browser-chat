// Esc while the content selector is on. One press does one thing: the selector's right-click menu
// closes first, then any open panel layer, then the selector turns off, and only after that does
// Esc hide the panel. Esc pressed on the page turns the selector off too, since a click on the page
// in selection mode moves focus there, but never hides the panel.
//
// Esc with focus in the panel is a real key. Esc with focus on the page is a dispatched keydown,
// because in headless Chrome a real Esc the page leaves to the browser sometimes reports the tab
// hidden, with no extension loaded too, and the worker then closes the panel. The handlers under
// test do not read isTrusted, so both reach them the same way.
//
// Checked against the code before this change, where the first Esc in the panel hides it with the
// selector still on and the suite stops there. Checked too with the menu's Esc not stopping the
// event, where one check fails: closing the menu also turns the selector off on the same press.
import { wait, waitUntil } from '../lib/cdp.mjs';
import { checkList, startWithExtension } from '../lib/extension.mjs';
import { openPage, panelHelpers, prepareExtension, togglePanel, waitForPanelReady } from '../lib/panelPage.mjs';

// How long a key the extension must ignore is given to act, before the check that it did nothing.
// Both Esc handlers act synchronously.
const IGNORED_KEY_SETTLE_MS = 300;

export async function run({ extPath, urls }) {
  const pageUrl = urls.qa;
  const { checks, check, checkSoon } = checkList();
  const ext = await startWithExtension(extPath, { windowSize: '1600,1000' });
  const { chrome } = ext;
  try {
    await prepareExtension(ext);
    const page = await openPage(ext, pageUrl);
    await togglePanel(ext, pageUrl);
    await waitForPanelReady(ext, page);
    const { inPanel, mouseClick, setMode } = panelHelpers(ext, page);
    const ctx = ext.isolatedContextId(page);
    // Expanded mode covers the middle of the window, where the page's questions are.
    await setMode('reduced');

    const state = () => chrome.evaluate(page, `(() => {
      const ns = globalThis.ABChatContent || {};
      const shadowHost = document.getElementById('abchat-panel-shadow-host');
      const root = shadowHost && shadowHost.shadowRoot;
      const btn = root && root.getElementById('selector-tab');
      return {
        panelOpen: !!(ns.ui && ns.ui.panel && ns.ui.panel.isPanelOpen()),
        selectorOn: !!(ns.state && ns.state.isContentSelectorEnabled),
        buttonActive: !!(btn && btn.classList.contains('active')),
        menuOpen: !!(ns.state && ns.state.contextMenuOpen),
        newMenuOpen: !!(root && root.querySelector('#new-menu-dropdown.open')),
        focusInPanel: document.activeElement === shadowHost
      };
    })()`, ctx);

    const key = (type) => chrome.send('Input.dispatchKeyEvent', {
      type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27
    }, page);
    const pressEscInPanel = async () => {
      const where = await state();
      if (!where.focusInPanel) throw new Error('A real Esc was about to go to the page: ' + JSON.stringify(where));
      await key('keyDown');
      await key('keyUp');
    };
    const pressEscOnPage = (repeat) => chrome.evaluate(page, `(() => {
      const target = document.activeElement || document.body;
      target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', repeat: ${!!repeat}, bubbles: true, composed: true, cancelable: true }));
      return 1;
    })()`, ctx);

    // A point on the page's first question, left of where the panel sits.
    const pagePoint = async () => {
      const point = await chrome.evaluate(page, `(() => {
        const item = document.querySelector('.qa-item');
        const r = item.getBoundingClientRect();
        const x = r.left + 40, y = r.top + r.height / 2;
        const hit = document.elementFromPoint(x, y);
        return { x, y, onPage: !!hit && hit.id !== 'abchat-panel-shadow-host' };
      })()`, ctx);
      if (!point || !point.onPage) throw new Error('No point on the page clear of the panel: ' + JSON.stringify(point));
      return point;
    };
    const mouse = (type, x, y, button) => chrome.send('Input.dispatchMouseEvent', { type, x, y, button: button || 'none', clickCount: button ? 1 : 0 }, page);
    const clickPage = async (button) => {
      const p = await pagePoint();
      // Two moves, so the page sees a mousemove even when the pointer is already there.
      await mouse('mouseMoved', p.x - 6, p.y);
      await mouse('mouseMoved', p.x, p.y);
      await mouse('mousePressed', p.x, p.y, button);
      await mouse('mouseReleased', p.x, p.y, button);
    };
    const selectorOnFromButton = async (what) => {
      await mouseClick('#selector-tab');
      return checkSoon(what, state, (s) => s.selectorOn && s.buttonActive && s.panelOpen && s.focusInPanel);
    };
    // The shared open state the service worker decides visibility from. A reopen sent before the
    // hide's write lands can leave it closed while the panel shows, and the next visibility check
    // then closes the panel, so each side waits for it.
    const storedIsOpen = () => chrome.evaluate(page, `new Promise((r) => chrome.storage.local.get('abchat_panel_ui_state_field_isOpen', (v) => r(v.abchat_panel_ui_state_field_isOpen ? v.abchat_panel_ui_state_field_isOpen.value : null)))`, ctx);
    const reopenPanel = async () => {
      await waitUntil(storedIsOpen, (v) => v === false);
      await togglePanel(ext, pageUrl);
      await waitForPanelReady(ext, page);
      await checkSoon('the reopened panel is recorded as open', storedIsOpen, (v) => v === true);
    };

    // 1. Focus in the panel: the first Esc turns the selector off, the second hides the panel.
    await selectorOnFromButton('a real click on the selector button turns it on, with focus in the panel');
    await pressEscInPanel();
    await checkSoon('Esc in the panel turns the selector off and leaves the panel open', state,
      (s) => !s.selectorOn && !s.buttonActive && s.panelOpen);
    await pressEscInPanel();
    await checkSoon('a second Esc in the panel hides it', state, (s) => !s.panelOpen && !s.selectorOn);

    // 2. A panel layer comes before the selector.
    await reopenPanel();
    await selectorOnFromButton('the selector turns on again after the panel reopens');
    await mouseClick('#new-menu-btn');
    await checkSoon('the + New menu opens over the selector', state, (s) => s.newMenuOpen && s.selectorOn && s.focusInPanel);
    await pressEscInPanel();
    await checkSoon('Esc closes the + New menu first and leaves the selector on', state,
      (s) => !s.newMenuOpen && s.selectorOn && s.panelOpen);
    await inPanel(`root.getElementById('selector-tab').focus(); return 1;`);
    await pressEscInPanel();
    await checkSoon('the next Esc turns the selector off', state, (s) => !s.selectorOn && s.panelOpen);

    // 3. Focus on the page: Esc turns the selector off, and never hides the panel.
    await selectorOnFromButton('the selector turns on for the page case');
    await clickPage('left');
    const afterPageClick = await checkSoon('a click on the page in selection mode moves focus out of the panel', state,
      (s) => !s.focusInPanel && s.selectorOn);
    if (afterPageClick.focusInPanel) throw new Error('focus stayed in the panel, so the page cases cannot run');
    await pressEscOnPage(true);
    await wait(IGNORED_KEY_SETTLE_MS);
    const afterRepeat = await state();
    check('a repeated Esc on the page does nothing', afterRepeat.selectorOn && afterRepeat.panelOpen, afterRepeat);
    await pressEscOnPage();
    await checkSoon('Esc on the page turns the selector off', state, (s) => !s.selectorOn && !s.buttonActive && s.panelOpen);
    await pressEscOnPage();
    await wait(IGNORED_KEY_SETTLE_MS);
    const afterSecondPageEsc = await state();
    check('a second Esc on the page leaves the panel open', afterSecondPageEsc.panelOpen, afterSecondPageEsc);

    // 4. The selector's right-click menu closes on its own press.
    await selectorOnFromButton('the selector turns on for the menu case');
    await clickPage('right');
    await checkSoon('a right-click on the highlighted element opens the selector menu', state,
      (s) => s.menuOpen && s.selectorOn && !s.focusInPanel);
    await pressEscOnPage();
    await checkSoon('Esc closes the menu and leaves the selector on', state, (s) => !s.menuOpen && s.selectorOn && s.panelOpen);
    await pressEscOnPage();
    await checkSoon('the next Esc turns the selector off', state, (s) => !s.selectorOn && s.panelOpen);

    // 5. The selector stays on when the panel is hidden another way, and Esc on the page still
    // turns it off.
    await selectorOnFromButton('the selector turns on for the hidden panel case');
    await inPanel(`globalThis.ABChatContent.ui.panel.setVisible(false); return 1;`);
    await checkSoon('hiding the panel another way leaves the selector on', state, (s) => !s.panelOpen && s.selectorOn);
    await clickPage('left');
    await pressEscOnPage();
    await checkSoon('Esc on the page turns the selector off with the panel hidden', state, (s) => !s.selectorOn && !s.panelOpen);

    return checks;
  } finally {
    await chrome.close();
  }
}
