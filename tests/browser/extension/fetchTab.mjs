// web_fetch's background tab, in the worker (handleAgentWebFetchViaTabForServiceWorker). The agent
// loop's half, deciding when to ask, is covered in tests/webFetchTabFallback.test.js. Here the
// worker opens site/fetchTab.html, a page its script fills in after it loads, the way the offscreen
// loop asks: the handler is called in the worker itself, since a message from a page's content
// script is refused, which is checked too.
import { checkList, startWithExtension } from '../lib/extension.mjs';
import { openPage } from '../lib/panelPage.mjs';

export async function run({ extPath, urls }) {
  const { checks, check } = checkList();
  const ext = await startWithExtension(extPath);
  const { chrome } = ext;
  const fixtureUrl = urls.fetchTab;
  try {
    const page = await openPage(ext, urls.tabs);
    const inWorker = async (expression) => chrome.evaluate(await ext.serviceWorker(), expression);
    const fixtureTabs = () => inWorker(`chrome.tabs.query({}).then((tabs) => tabs
      .filter((t) => (t.url || t.pendingUrl || '').indexOf('/fetchTab.html') !== -1)
      .map((t) => ({ id: t.id, active: t.active, index: t.index, windowId: t.windowId, muted: !!(t.mutedInfo && t.mutedInfo.muted) })))`);
    const storedIds = () => inWorker(`chrome.storage.session.get('abchatWebFetchTabs').then((s) => s.abchatWebFetchTabs || [])`);
    const pageTab = await inWorker(`chrome.tabs.query({}).then((tabs) => {
      const t = tabs.find((x) => (x.url || '').indexOf('/tabs.html') !== -1);
      return t ? { id: t.id, index: t.index, windowId: t.windowId, active: t.active } : null;
    })`);
    check('the page the run is on is open in a tab', pageTab, pageTab);
    const pageTabId = pageTab ? pageTab.id : -1;

    // Calls the handler as the loop's message would, and watches the fixture's tabs while it runs:
    // the most open at once and the first sighting of each.
    const fetchViaTab = (requests, cancelAfterMs) => inWorker(`(async () => {
      const seen = {};
      let mostOpen = 0;
      let watching = true;
      const watch = (async () => {
        while (watching) {
          const open = (await chrome.tabs.query({})).filter((t) => (t.url || t.pendingUrl || '').indexOf('/fetchTab.html') !== -1);
          mostOpen = Math.max(mostOpen, open.length);
          open.forEach((t) => { if (!seen[t.id]) seen[t.id] = { active: t.active, index: t.index, windowId: t.windowId, muted: !!(t.mutedInfo && t.mutedInfo.muted) }; });
          await new Promise((r) => setTimeout(r, 40));
        }
      })();
      const requests = ${JSON.stringify(requests)};
      ${cancelAfterMs ? `setTimeout(() => cancelAgentToolRequestForServiceWorker(requests[0].agentToolRequestId), ${cancelAfterMs});` : ''}
      const started = Date.now();
      const replies = await Promise.all(requests.map((m) => new Promise((resolve) => handleAgentWebFetchViaTabForServiceWorker(m, resolve))));
      const elapsedMs = Date.now() - started;
      const leftOpen = (await chrome.tabs.query({})).filter((t) => (t.url || t.pendingUrl || '').indexOf('/fetchTab.html') !== -1).length;
      watching = false;
      await watch;
      return { replies, elapsedMs, leftOpen, mostOpen, seen: Object.values(seen) };
    })()`);

    // One page its script fills in.
    const one = await fetchViaTab([{ url: fixtureUrl + '?delay=400', nearTabId: pageTabId, enoughTextChars: 200, agentToolRequestId: 'fetch-tab-1' }]);
    const reply = one && one.replies && one.replies[0];
    check('the page is read after its script filled it in', reply && reply.ok && /Rendered by script/.test(reply.content || '') && /Paragraph 7 was written by the page script/.test(reply.content || ''), reply && { ok: reply.ok, error: reply.error, head: String(reply.content || '').slice(0, 300) });
    check('the reply says it came from a background tab, with the tab\'s title', reply && reply.fromTab === true && reply.viaBackgroundTab === true && reply.isHtml === true && reply.title === 'Fetch tab fixture', reply && { title: reply.title, fromTab: reply.fromTab, via: reply.viaBackgroundTab });
    const opened = one && one.seen && one.seen[0];
    check('the tab opened in the background, muted, next to the run\'s tab', opened && opened.active === false && opened.muted === true && pageTab && opened.windowId === pageTab.windowId && opened.index === pageTab.index + 1, { opened, pageTab });
    check('the tab was closed before the reply went out', one && one.leftOpen === 0, one && one.leftOpen);
    check('no tab id is left in the store', (await storedIds()).length === 0);
    const pageAfter = await inWorker(`chrome.tabs.get(${pageTabId}).then((t) => t.active)`);
    check('the run\'s tab stayed in front', pageAfter === true, pageAfter);
    const cached = await inWorker(`globalThis.ABChatShared.db.webFetchCache.get(${JSON.stringify(fixtureUrl + '?delay=400')}).then((e) => e ? { via: e.data.viaBackgroundTab, fromTab: e.data.fromTab, has: /Rendered by script/.test(e.data.content) } : null)`);
    check('the page read in the tab is cached under its URL', cached && cached.via === true && cached.fromTab === true && cached.has === true, cached);

    // A redirect to another site, as a sign-in page would be.
    const away = await fetchViaTab([{ url: fixtureUrl + '?go=' + encodeURIComponent(urls.fetchTabOtherOrigin), nearTabId: pageTabId, agentToolRequestId: 'fetch-tab-2' }]);
    const awayReply = away && away.replies && away.replies[0];
    check('a page that goes to another site in the tab is not read, and says where it went', awayReply && awayReply.ok === false && /went to localhost instead/.test(awayReply.error || ''), awayReply);
    check('and its tab is closed', away && away.leftOpen === 0, away && away.leftOpen);

    // A redirect on the same site is read, and the reply names the page the tab ended on. Before, it
    // named the URL asked for (here the one with ?go=), and the first check failed.
    const landedUrl = fixtureUrl + '?delay=300&landed=1';
    const moved = await fetchViaTab([{ url: fixtureUrl + '?go=' + encodeURIComponent(landedUrl), nearTabId: pageTabId, enoughTextChars: 200, agentToolRequestId: 'fetch-tab-moved' }]);
    const movedReply = moved && moved.replies && moved.replies[0];
    check('a page that moves on the same site is read, and the reply gives where it ended', movedReply && movedReply.ok && movedReply.url === landedUrl && /Rendered by script/.test(movedReply.content || ''), movedReply && { ok: movedReply.ok, url: movedReply.url, error: movedReply.error });
    check('and its tab is closed', moved && moved.leftOpen === 0, moved && moved.leftOpen);

    // A network fetch that a redirect on the same host moved (PayPal's /docs/checkout/pay-later/fr/
    // goes to /pay-later/overview) reports where it ended, and is cached with that. Before, both
    // named the URL asked for. fetch is swapped for one whose response says it was redirected.
    const network = await inWorker(`(async () => {
      const realFetch = globalThis.fetch;
      const asked = 'https://docs.example.test/guide?n=' + Date.now();
      globalThis.fetch = async () => {
        const res = new Response('<!doctype html><html><head><title>Guide</title></head><body><main><p>Guide text.</p></main></body></html>',
          { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
        Object.defineProperty(res, 'url', { value: 'https://docs.example.test/guide/' });
        return res;
      };
      try {
        const reply = await new Promise((resolve) => handleAgentWebFetchForServiceWorker({ url: asked, agentToolRequestId: 'fetch-network-moved' }, resolve));
        const cached = await globalThis.ABChatShared.db.webFetchCache.get(asked);
        return { ok: reply.ok, url: reply.url, error: reply.error, cachedUrl: cached && cached.data ? cached.data.url : null };
      } finally {
        globalThis.fetch = realFetch;
      }
    })()`);
    check('a fetched page a same-host redirect moved names where it ended', network && network.ok === true && network.url === 'https://docs.example.test/guide/', network);
    check('and is cached under the URL asked for, naming where it ended', network && network.cachedUrl === 'https://docs.example.test/guide/', network);

    // Three at once: two tabs at a time, and the third waits its turn.
    const three = await fetchViaTab([1, 2, 3].map((n) => ({ url: fixtureUrl + '?delay=900&n=' + n, nearTabId: pageTabId, agentToolRequestId: 'fetch-tab-3-' + n })));
    check('three requests at once never have more than two tabs open', three && three.mostOpen === 2, three && { mostOpen: three.mostOpen, seen: three.seen.length });
    check('and all three are read', three && three.replies.every((r) => r && r.ok && /Rendered by script/.test(r.content || '')), three && three.replies.map((r) => r && (r.ok || r.error)));
    check('and every tab is closed', three && three.leftOpen === 0 && (await storedIds()).length === 0, three && three.leftOpen);

    // A stop while a page that never fills in is still being waited on.
    const stopped = await fetchViaTab([{ url: fixtureUrl + '?empty=1', nearTabId: pageTabId, agentToolRequestId: 'fetch-tab-4' }], 1500);
    const stoppedReply = stopped && stopped.replies && stopped.replies[0];
    check('a stop answers cancelled without waiting out the page', stoppedReply && stoppedReply.cancelled === true && stopped.elapsedMs < 4000, stopped && { reply: stoppedReply, elapsedMs: stopped.elapsedMs });
    check('and closes the tab', stopped && stopped.leftOpen === 0 && (await storedIds()).length === 0, stopped && stopped.leftOpen);

    // A content script cannot have pages opened in the user's signed-in browser.
    const fromPage = await chrome.evaluate(page, `new Promise((resolve) => chrome.runtime.sendMessage({ action: 'agentWebFetchViaTab', url: ${JSON.stringify(fixtureUrl)} },
      (resp) => resolve(resp || { error: 'no response: ' + (chrome.runtime.lastError && chrome.runtime.lastError.message) })))`, ext.isolatedContextId(page));
    check('a content script asking for a background tab is refused', fromPage && fromPage.ok === false && /Only the agent loop/.test(fromPage.error || ''), fromPage);
    check('and no tab was opened', (await fixtureTabs()).length === 0);

    // A tab left by a worker that stopped while it was open is closed by the start-up sweep.
    const leftover = await inWorker(`(async () => {
      const tab = await chrome.tabs.create({ url: ${JSON.stringify(fixtureUrl + '?empty=1&leftover=1')}, active: false });
      await updateFetchTabsStoreForServiceWorker((ids) => ids.concat([tab.id]));
      await closeLeftoverFetchTabsForServiceWorker();
      await new Promise((r) => setTimeout(r, 300));
      const still = await new Promise((r) => chrome.tabs.get(tab.id, (t) => { void chrome.runtime.lastError; r(!!t); }));
      return { still };
    })()`);
    check('the start-up sweep closes a tab left in the store', leftover && leftover.still === false, leftover);
    check('and empties the store', (await storedIds()).length === 0);
  } finally {
    await chrome.close();
  }
  return checks;
}
