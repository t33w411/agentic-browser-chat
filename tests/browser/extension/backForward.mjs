// Pages Chrome gives back on Back or Forward from its back/forward cache: the page, the panel in it
// and every variable as they were when the tab left, while every message and stream event sent
// meanwhile went to another page. A chat run that ended while its page was cached left that page
// with the reply still streaming, Stop doing nothing and the chat box locked.
//
// The model is faked in the offscreen document, where the loop runs. "Order for Ada" submits the
// form and answers once the next page has loaded; "Order for Grace" submits it and then waits for
// the suite before answering, so the tab can go Back while the run is still going.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { wait, waitUntil } from '../lib/cdp.mjs';
import { checkList, startWithExtension } from '../lib/extension.mjs';
import { openPage, panelHelpers, prepareExtension, togglePanel, waitForPanelReady } from '../lib/panelPage.mjs';

export async function run({ extPath, urls }) {
  const formUrl = urls.backForward;
  const doneUrl = urls.backForwardDone;
  const shotsDir = process.env.ABCHAT_TEST_SHOTS || '';
  const { checks, check, checkSoon } = checkList();
  const ext = await startWithExtension(extPath, { windowSize: '1400,1000' });
  const { chrome } = ext;
  try {
    const worker = await prepareExtension(ext);

    // The panel's open state follows the user from page to page, so a new page may already show
    // it, and a toggle there would close it.
    const panelOpenIn = (pageForOpen) => chrome.evaluate(pageForOpen, `!!(ABChatContent.ui.panel && ABChatContent.ui.panel.isPanelOpen())`, ext.isolatedContextId(pageForOpen));
    const ensurePanelOpen = async (pageForOpen, url) => {
      await waitForPanelReady(ext, pageForOpen).catch(() => {});
      if ((await panelOpenIn(pageForOpen)) !== true) await togglePanel(ext, url);
      await waitUntil(() => panelOpenIn(pageForOpen), (x) => x === true, { timeout: 8000 });
      await waitForPanelReady(ext, pageForOpen);
    };
    const page = await openPage(ext, formUrl);
    await ensurePanelOpen(page, formUrl);
    let helpers = panelHelpers(ext, page);
    const inPanel = (body) => helpers.inPanel(body);
    const mouseClick = (selector) => helpers.mouseClick(selector);
    const shoot = async (name) => {
      if (!shotsDir) return;
      const shot = await chrome.send('Page.captureScreenshot', { format: 'png' }, page);
      if (shot.result && shot.result.data) writeFileSync(join(shotsDir, name), Buffer.from(shot.result.data, 'base64'));
    };
    await helpers.setViewport(1728, 925, 2);

    let offscreen = null;
    const installModel = async () => {
      await chrome.evaluate(worker, 'ensureOffscreenDocumentForServiceWorker()');
      const target = (await chrome.send('Target.getTargets')).result.targetInfos.find((t) => t.url.indexOf(ext.extId) !== -1 && t.url.endsWith('/offscreen/offscreen.html'));
      offscreen = await chrome.attach(target.targetId);
      return chrome.evaluate(offscreen, `(() => {
        let callsForTest = 0;
        const tool = (name, args) => ({ message: { role: 'assistant', content: '', tool_calls: [{ id: 'bf' + (++callsForTest), type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, usage: null });
        const say = (text) => ({ message: { role: 'assistant', content: text }, usage: null });
        ABChatAgent.client.streamCompletion = async function (params) {
          const messages = params.messages;
          let request = -1;
          for (let i = messages.length - 1; i >= 0; i--) {
            if (messages[i].role === 'user' && /Order for (Ada|Grace)|Thanks/.test(JSON.stringify(messages[i].content))) { request = i; break; }
          }
          const text = request >= 0 ? JSON.stringify(messages[request].content) : '';
          if (text.indexOf('Thanks') !== -1) return say('You are welcome.');
          const name = text.indexOf('Grace') !== -1 ? 'Grace' : 'Ada';
          const results = messages.slice(request + 1).filter((m) => m.role === 'tool');
          const refOf = (label) => {
            for (const m of results.slice().reverse()) {
              let parsed = null;
              try { parsed = JSON.parse(m.content); } catch (e) { continue; }
              const item = (parsed && Array.isArray(parsed.items) ? parsed.items : []).find((it) => it && it.name === label);
              if (item) return item.ref;
            }
            return 0;
          };
          if (results.length === 0) return tool('page_observe', {});
          if (results.length === 1) return tool('page_act', { action: 'click', ref: refOf('Place order'), confirm: true });
          if (name === 'Grace') {
            for (let waited = 0; waited < 600 && !window.__releaseGraceForTest; waited++) await new Promise((resolve) => setTimeout(resolve, 100));
          }
          return say('Placed the order for ' + name + '.');
        };
        return 1;
      })()`);
    };

    // The chat as the user sees it: the send button's role, whether the box is locked, how many
    // live (streaming) bubbles there are, and the assistant's replies. Cached pages keep their
    // extension worlds, and both pages can show the same finished chat, so every read also says
    // which page it came from and whether that page is the one showing.
    const chatState = () => inPanel(`
      const c = root.getElementById('chat-messages-content');
      const btn = root.querySelector('.send-btn');
      const ta = root.querySelector('.chat-textarea');
      return {
        at: location.pathname + '|' + document.visibilityState,
        button: btn ? btn.dataset.action : '',
        locked: ta ? ta.disabled : null,
        live: c ? c.querySelectorAll('.abchat-lt-spinner').length : -1,
        steps: c ? Array.from(c.querySelectorAll('.abchat-lt-tool-label')).map((l) => l.textContent) : [],
        replies: c ? Array.from(c.querySelectorAll('.msg-bubble.asst')).map((b) => b.textContent.trim()).filter(Boolean) : []
      };`);
    const send = async (text, at) => {
      if (at) await waitUntil(() => chatState().then((x) => x && x.at), (x) => x === at, { timeout: 10000 });
      await inPanel(`const ta = root.querySelector('.chat-textarea'); ta.value = ${JSON.stringify(text)}; ta.dispatchEvent(new Event('input', { bubbles: true })); return 1;`);
      await mouseClick('.send-btn');
    };
    // Marks a page in its own world, so a Back or Forward that restores it from the cache can be
    // told apart from a fresh load.
    const mark = (name) => chrome.evaluate(page, `window.__pageMarkForTest = ${JSON.stringify(name)}, 1`);
    const markOf = () => chrome.evaluate(page, `location.pathname + '|' + (window.__pageMarkForTest || '')`);
    const contentReady = () => waitUntil(() => chrome.evaluate(page, `typeof window.abchatMainInitNonce === 'string'`, ext.isolatedContextId(page)), (x) => x === true, { timeout: 15000 });
    // The chat box stays locked while a run is going, so a page reached mid-run is ready once its
    // panel is open and its libraries have loaded.
    const arriveAtDone = async () => {
      await waitUntil(() => chrome.evaluate(page, 'location.pathname'), (x) => x === '/back-forward-done.html', { timeout: 20000 });
      await contentReady();
      if ((await waitUntil(() => panelOpenIn(page), (x) => x === true, { timeout: 8000 })) !== true) await togglePanel(ext, doneUrl);
      await waitUntil(() => panelOpenIn(page), (x) => x === true, { timeout: 8000 });
      helpers = panelHelpers(ext, page);
      // libs-ready starts a 0.2 s fade, so wait for the overlay to be gone, or a shot shows it.
      await waitUntil(() => inPanel(`const o = root.getElementById('abchat-libs-overlay'); return !o || (o.classList.contains('libs-ready') && getComputedStyle(o).opacity === '0');`).catch(() => false), (x) => x === true, { timeout: 20000 });
    };
    // What reaches a page while Chrome keeps it: a storage change made meanwhile, and the events the
    // page gets when it comes back.
    const listenWhileAway = () => inPanel(`
      window.__eventsForTest = [];
      if (!window.__listeningForTest) {
        window.__listeningForTest = true;
        chrome.storage.onChanged.addListener((changes) => { if (changes.abchat_back_forward_probe) window.__eventsForTest.push('storage'); });
        document.addEventListener('visibilitychange', () => window.__eventsForTest.push('visibility:' + document.visibilityState));
        window.addEventListener('pageshow', (e) => window.__eventsForTest.push('pageshow:' + e.persisted));
      }
      return 1;`);
    const changeStorageWhileAway = () => chrome.evaluate(worker, 'chrome.storage.local.set({ abchat_back_forward_probe: Date.now() }).then(() => 1)');

    // ---- Forward: a run that ends while its page is cached ----
    // Grace's run submits the form and goes on in the next page. Back while it waits shows it going
    // on the form page; it ends there. Forward then gives back the next page as Back left it,
    // mid-run.
    await installModel();
    await helpers.showTab('chats');
    await mouseClick('[data-action="new-chat"]');
    await mark('form');
    await send('Order for Grace');
    await arriveAtDone();
    await checkSoon('the next page picks up the run, still going', chatState, (x) => x.at === '/back-forward-done.html|visible' && x.button === 'cancel-send' && x.live === 1, { timeout: 20000 });
    // That page never listed the form's button, and the run was started from the page before it.
    // The loop names the click from the chat's own results; before, this step read "Clicking" alone.
    check('the next page names the click it picked up mid-run', (await chatState()).steps.indexOf('Clicking “Place order”') !== -1, await chatState());
    await shoot('00-next-page-mid-run.png');
    await mark('done');
    await listenWhileAway();
    await chrome.evaluate(page, 'history.back(), 1');
    const backMidRun = await waitUntil(markOf, (x) => x === '/back-forward.html|form', { timeout: 15000 });
    check('Back restores the form page from the back/forward cache', backMidRun === '/back-forward.html|form', { at: backMidRun });
    helpers = panelHelpers(ext, page);
    await checkSoon('back on the form page mid-run, the run shows as still going', chatState, (x) => x.at === '/back-forward.html|visible' && x.button === 'cancel-send' && x.live === 1, { timeout: 10000 });
    await shoot('01-back-mid-run.png');
    await chrome.evaluate(offscreen, 'window.__releaseGraceForTest = true, 1');
    await checkSoon('the run ends on the form page, which is showing', chatState,
      (x) => x.at === '/back-forward.html|visible' && x.button === 'send-chat' && x.live === 0 && x.replies.indexOf('Placed the order for Grace.') !== -1, { timeout: 20000 });
    await changeStorageWhileAway();
    await chrome.evaluate(page, 'history.forward(), 1');
    const forwardAt = await waitUntil(markOf, (x) => x === '/back-forward-done.html|done', { timeout: 15000 });
    check('Forward restores the next page from the back/forward cache', forwardAt === '/back-forward-done.html|done', { at: forwardAt });
    helpers = panelHelpers(ext, page);
    await checkSoon('Forward to the page left mid-run shows the run as it ended, with the chat box open', chatState,
      (x) => x.at === '/back-forward-done.html|visible' && x.button === 'send-chat' && x.locked === false && x.live === 0 && x.replies.indexOf('Placed the order for Grace.') !== -1, { timeout: 10000 });
    await wait(500);
    await shoot('02-forward-run-ended.png');
    const forwardEvents = await inPanel('return window.__eventsForTest || [];');
    check('the cached page heard pageshow and visibilitychange when it came back', Array.isArray(forwardEvents)
      && forwardEvents.indexOf('pageshow:true') !== -1 && forwardEvents.indexOf('visibility:visible') !== -1, forwardEvents);
    check('a storage change made while the page was cached reached it when it came back', Array.isArray(forwardEvents) && forwardEvents.indexOf('storage') !== -1, forwardEvents);

    // ---- Back: a run that ends on the next page ----
    // Ada's run submits the form and finishes in the next page. Back gives the form page back as the
    // submit left it, mid-run.
    await chrome.evaluate(page, `location.href = ${JSON.stringify(formUrl)}, 1`);
    await waitUntil(() => chrome.evaluate(page, 'location.pathname + "|" + (window.__pageMarkForTest || "")'), (x) => x === '/back-forward.html|', { timeout: 15000 });
    await contentReady();
    await ensurePanelOpen(page, formUrl);
    helpers = panelHelpers(ext, page);
    await installModel();
    await helpers.showTab('chats');
    await mouseClick('[data-action="new-chat"]');
    await mark('form again');
    await listenWhileAway();
    await send('Order for Ada');
    await arriveAtDone();
    await checkSoon('the run finishes on the next page', chatState,
      (x) => x.at === '/back-forward-done.html|visible' && x.button === 'send-chat' && x.live === 0 && x.replies.indexOf('Placed the order for Ada.') !== -1, { timeout: 20000 });
    await changeStorageWhileAway();
    await chrome.evaluate(page, 'history.back(), 1');
    const backAfterEnd = await waitUntil(markOf, (x) => x === '/back-forward.html|form again', { timeout: 15000 });
    check('Back restores the form page the submit left', backAfterEnd === '/back-forward.html|form again', { at: backAfterEnd });
    helpers = panelHelpers(ext, page);
    await checkSoon('Back to the page the run left mid-way shows the run as it ended, with the chat box open', chatState,
      (x) => x.at === '/back-forward.html|visible' && x.button === 'send-chat' && x.locked === false && x.live === 0 && x.replies.indexOf('Placed the order for Ada.') !== -1, { timeout: 10000 });
    await wait(500);
    await shoot('03-back-run-ended.png');
    const backEvents = await inPanel('return window.__eventsForTest || [];');
    check('a storage change made while the form page was cached reached it when it came back', Array.isArray(backEvents) && backEvents.indexOf('storage') !== -1, backEvents);
    // A click page_act sees no change from is sent again as trusted input, which with advanced
    // automation off asks for it in a popup window. That window takes focus, and the worker closes
    // the panel in the page's window. The form shows a line as it submits, so the click shows a
    // change, and this check keeps it that way.
    const windowsAtEnd = await chrome.evaluate(worker, 'new Promise((r) => chrome.windows.getAll({}, (ws) => r(ws.map((w) => w.type))))');
    check('no window opened over the page during the runs', Array.isArray(windowsAtEnd) && windowsAtEnd.length === 1, windowsAtEnd);
    await send('Thanks', '/back-forward.html|visible');
    await checkSoon('the chat on the restored page sends, and the reply comes back to it', chatState,
      (x) => x.at === '/back-forward.html|visible' && x.button === 'send-chat' && x.replies.indexOf('You are welcome.') !== -1, { timeout: 20000 });
    await shoot('04-back-chat-sends.png');
    return checks;
  } finally {
    await chrome.close();
  }
}
