// The worker's side of telling the agent which tab it is on: the tab a page action opened, and the
// tabs switch_tab, create_tab and close_tab name. The messages go from the page's content-script
// world, which reaches the worker's real handlers the way the offscreen loop does. What the loop
// and the tools make of these replies is covered in tests/tabTools.test.js.
import { checkList, startWithExtension } from '../lib/extension.mjs';
import { openPage } from '../lib/panelPage.mjs';

export async function run({ extPath, urls }) {
  const pageUrl = urls.tabs;
  const { checks, check } = checkList();
  const ext = await startWithExtension(extPath);
  const { chrome } = ext;
  try {
    const page = await openPage(ext, pageUrl);
    const chatId = 77;

    const inWorker = async (expression) => chrome.evaluate(await ext.serviceWorker(), expression);
    const findTab = (urlPart) => inWorker(`chrome.tabs.query({}).then((tabs) => {
      const t = tabs.find((x) => (x.url || x.pendingUrl || '').indexOf(${JSON.stringify(urlPart)}) !== -1);
      return t ? { id: t.id, active: t.active, windowId: t.windowId } : null;
    })`);
    const tabGone = (tabId) => inWorker(`new Promise((r) => chrome.tabs.get(${tabId}, (t) => { void chrome.runtime.lastError; r(!t); }))`);
    // The click watch's own count: the worker also keeps a permanent onCreated listener for moving a
    // guided step to a tab its click opened, so hasListeners() is always true.
    const watcherLeft = () => inWorker('openedTabWatchesListeningForServiceWorker !== 0');
    const toWorker = (message) => chrome.evaluate(page, `new Promise((resolve) => chrome.runtime.sendMessage(${JSON.stringify(message)},
      (resp) => resolve(resp || { error: 'no response: ' + (chrome.runtime.lastError && chrome.runtime.lastError.message) })))`, ext.isolatedContextId(page));

    const pageTab = await findTab('/tabs.html');
    const pageTabId = pageTab ? pageTab.id : -1;
    check('the fixture page is open in a tab', pageTab, pageTab);
    const delegate = (tool, args) => toWorker({ action: 'delegatePageTool', tool, args, chatId, targetTabId: pageTabId, runId: 'tabs-test', toolCallId: 'tc-' + tool, iteration: 1 });

    const observed = await delegate('page_observe', {});
    const items = (observed && observed.result && observed.result.items) || [];
    const link = items.find((i) => i.name === 'Open the help page');
    const button = items.find((i) => i.name === 'Count clicks');
    check('page_observe lists the link and the button', link && button, { ok: observed && observed.ok, error: observed && observed.error, names: items.map((i) => i.name) });

    // A link with target="_blank". The click opens a tab, and the reply names it.
    const clicked = await delegate('page_act', { action: 'click', ref: link ? link.ref : -1 });
    const opened = await findTab('qa.html?opened=1');
    const facts = clicked && clicked.result && clicked.result._openedTabs;
    const named = facts && Array.isArray(facts.tabs) ? facts.tabs[0] : null;
    check('the click opened a tab', opened, { opened, clicked: clicked && clicked.result && { ok: clicked.result.ok, error: clicked.result.error, effect: clicked.result.effect } });
    check('the reply names the tab the click opened, with its URL', named && opened && named.id === opened.id && named.url.indexOf('qa.html?opened=1') !== -1 && facts.tabs.length === 1, facts);
    const pageAfter = await inWorker(`chrome.tabs.get(${pageTabId}).then((t) => t.active)`);
    check('the reply says whether the acting tab is still in front, as Chrome reports it', facts && typeof facts.actingTabInFront === 'boolean' && facts.actingTabInFront === pageAfter, { facts, pageAfter });
    check('the reply says whether the opened tab is in front, as Chrome reports it', named && opened && named.active === opened.active, { named, opened });
    check('the watch stopped after the click', (await watcherLeft()) === false);

    // A click that changes the page and opens nothing.
    const noop = await delegate('page_act', { action: 'click', ref: button ? button.ref : -1 });
    check('a click that opens no tab names none', noop && noop.ok && noop.result && noop.result.ok && !('_openedTabs' in noop.result), noop && noop.result);
    check('the watch stopped after that click too', (await watcherLeft()) === false);

    // switch_tab back from the opened tab names the opened tab as the one left.
    const openedId = opened ? opened.id : -1;
    const switched = await toWorker({ action: 'abchatSwitchTab', tabId: pageTabId, fromTabId: openedId });
    check('switch_tab names the tab it moved to', switched && switched.ok && switched.tab && switched.tab.id === pageTabId && switched.tab.title === 'Tab fixture', switched);
    check('switch_tab names the tab it left, with its URL', switched && switched.previous_tab && switched.previous_tab.id === openedId && switched.previous_tab.url.indexOf('qa.html?opened=1') !== -1, switched);
    const switchedSame = await toWorker({ action: 'abchatSwitchTab', tabId: pageTabId, fromTabId: pageTabId });
    check('switch_tab to the tab already in use names no previous tab', switchedSame && switchedSame.ok && switchedSame.previous_tab === null, switchedSame);

    // create_tab in the background names the tab page tools stay on.
    const makeTab = (n) => toWorker({ action: 'abchatCreateTab', chatId, url: pageUrl.replace('/tabs.html', '/qa.html?created=' + n), active: false, fromTabId: pageTabId });
    const made = await makeTab(1);
    check('create_tab names the new tab and the tab page tools act on', made && made.ok && made.tab && typeof made.tab.id === 'number' && made.from_tab && made.from_tab.id === pageTabId && made.from_tab.url.indexOf('/tabs.html') !== -1, made);

    // close_tab of the tab page tools act on falls back to the start tab and names it.
    const madeId = made && made.tab ? made.tab.id : -1;
    const closedCurrent = await toWorker({ action: 'abchatCloseTab', chatId, tabId: madeId, fromTabId: madeId, startTabId: pageTabId });
    check('closing the current tab falls back to the start tab and names it', closedCurrent && closedCurrent.ok && closedCurrent.was_current_tab === true && closedCurrent.reverted_target_to === pageTabId && closedCurrent.current_tab && closedCurrent.current_tab.id === pageTabId && closedCurrent.current_tab.title === 'Tab fixture', closedCurrent);
    check('the closed tab is gone', await tabGone(madeId));

    // A run started from a tab an earlier run created, closing that tab: nothing to fall back to.
    const made2 = await makeTab(2);
    const made2Id = made2 && made2.tab ? made2.tab.id : -1;
    const closedStart = await toWorker({ action: 'abchatCloseTab', chatId, tabId: made2Id, fromTabId: made2Id, startTabId: made2Id });
    check('closing the current tab that is also the start tab names no current tab', closedStart && closedStart.ok && closedStart.was_current_tab === true && closedStart.reverted_target_to === null && closedStart.current_tab === null, closedStart);

    // Closing a tab page tools are not on leaves them where they are.
    const made3 = await makeTab(3);
    const made3Id = made3 && made3.tab ? made3.tab.id : -1;
    const closedOther = await toWorker({ action: 'abchatCloseTab', chatId, tabId: made3Id, fromTabId: pageTabId, startTabId: pageTabId });
    check('closing another tab names the unchanged current tab', closedOther && closedOther.ok && closedOther.was_current_tab === false && closedOther.current_tab && closedOther.current_tab.id === pageTabId, closedOther);
  } finally {
    await chrome.close();
  }
  return checks;
}
