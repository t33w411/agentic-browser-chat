// page_guide with the real extension, on site/guide.html: a sign-in form on the right of the page,
// under where the panel opens in reduced mode. A real agent run with only the model stubbed in the
// offscreen document observes the page and points at the password field. Checked here:
//
// - the run ends once the step is on the page, with the instruction saved as the reply;
// - the ring sits around the field, the card beside it and inside the window, in the top layer, and
//   the panel is closed for the step because it covered the field;
// - a click on the card's Done never reaches the page's own click listener, the panel comes back,
//   and the next request carries the comparison: the field now filled in, its value nowhere;
// - a step on the Sign in button, clicked for real, loads a new page that answers the chat by
//   itself ("Continue"), with the address change and without the query the form put the password in;
// - a load the user did not cause (the address bar) shows the "page changed" card instead, and Stop
//   takes it away without a request and brings back the panel the earlier page's step closed;
// - I'm stuck opens the chat, and the message written there carries the comparison;
// - a round that asks for a click on Sign in beside the step shows the step and never clicks;
// - a control scrolled out of view gets the hint and Show me; a destructive one gets the warning;
// - the card fits at 390, 820, 1440, 1920 and 1728x925 at 2x, in light and dark.
//
// Checked against the extension without this change's overlay (tools/pageGuide.js left out of both
// script lists): the step never shows, the run goes on to a third request, and 8 of the 9 checks
// recorded fail before the suite stops at the first click on the card. Checked too against an
// overlay whose touch throttle was shared by every step: the click on Sign in came under 3 seconds
// after the previous step's click, was never reported, and the new page asked instead of answering,
// so 5 checks fail. And against a gate (agent/pageMutatorBatchGate.js) with no page_guide rule: the
// click in the "click and point" round ran, the form submitted under the step, and 6 of the 37
// checks recorded fail before the suite stops. And against a "page changed" card that did not carry
// the earlier step's closed panel: Stop left the panel closed, and the suite stopped at the next
// page, which never built one. Before the wait for the saved closed state below, that showed only
// when the save beat the address-bar load, about one run in four. And against a panel state sync
// whose first read applied the saved state over the open Stop had queued: the panel opened and
// closed 17 ms later, one run in about twelve, and every run with the slowed read below.
//
// Set ABCHAT_TEST_SHOTS to a folder to save screenshots of the step and of the chat.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { wait, waitUntil } from '../lib/cdp.mjs';
import { checkList, startWithExtension } from '../lib/extension.mjs';
import { activateTab, openPage, panelHelpers, prepareExtension, togglePanel, waitForPanelReady } from '../lib/panelPage.mjs';

const RUN_TIMEOUT_MS = 30000;
const PASSWORD = 'correct-horse-7741';

export async function run({ extPath, urls }) {
  const pageUrl = urls.guide;
  const homeUrl = urls.guideHome;
  const shotsDir = process.env.ABCHAT_TEST_SHOTS || '';
  const { checks, check, checkSoon } = checkList();
  const ext = await startWithExtension(extPath, { windowSize: '1440,900' });
  const { chrome } = ext;
  try {
    const worker = await prepareExtension(ext);
    const page = await openPage(ext, pageUrl);
    await activateTab(ext, pageUrl);
    await togglePanel(ext, pageUrl);
    await waitForPanelReady(ext, page);
    const { inPanel, setViewport, setMode, mouseClick } = panelHelpers(ext, page);
    await setViewport(1440, 900);
    await setMode('reduced');
    // Reduced mode opens on the chat list; a new chat puts the composer on screen.
    await inPanel(`root.querySelector('[data-action="new-chat"]').click(); return 1;`);
    await waitUntil(() => inPanel(`return vis('.chat-textarea') === true && vis('.send-btn') === true;`), (v) => v === true, { timeout: 5000 });

    // The extension's world is re-read on every call, since a navigation replaces it.
    const inTab = (expression) => chrome.evaluate(page, expression, ext.isolatedContextId(page));
    const inMain = (expression) => chrome.evaluate(page, expression);
    const guide = () => inTab(`(() => { const g = ABChatContent.pageGuide; return g ? g.inspect() : 'no module'; })()`);
    const panelOpen = () => inTab(`ABChatContent.ui.panel.isPanelOpen()`);
    const shoot = async (name) => {
      if (!shotsDir) return;
      const shot = await chrome.send('Page.captureScreenshot', { format: 'png' }, page);
      if (shot.result && shot.result.data) writeFileSync(join(shotsDir, name), Buffer.from(shot.result.data, 'base64'));
    };
    const clickAt = async (x, y) => {
      await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, page);
      await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }, page);
      await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }, page);
    };
    const clickBox = async (box) => {
      if (!box) throw new Error('No box to click; the step showed: ' + JSON.stringify(await guide()));
      return clickAt(box.left + box.width / 2, box.top + box.height / 2);
    };
    const rectOf = (selector) => inMain(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; })()`);
    const waitForNewWorld = async (previousContextId) => {
      await waitUntil(async () => {
        const contextId = ext.isolatedContextId(page);
        if (!contextId || contextId === previousContextId) return false;
        return chrome.evaluate(page, `typeof window.abchatMainInitNonce === 'string' && !!(window.ABChatContent && ABChatContent.pageGuide)`, contextId);
      }, (v) => v === true, { timeout: 15000 });
    };
    // The panel's open state as saved for every tab, which decides whether the next page builds it.
    const savedPanelOpen = () => chrome.evaluate(worker, `new Promise((r) => chrome.storage.local.get('abchat_panel_ui_state_field_isOpen', (all) => r(all.abchat_panel_ui_state_field_isOpen ? all.abchat_panel_ui_state_field_isOpen.value : null)))`);
    const sendFromComposer = async (text) => {
      await inPanel(`const ta = root.querySelector('.chat-textarea'); ta.value = ${JSON.stringify(text)}; ta.dispatchEvent(new Event('input', { bubbles: true })); return 1;`);
      await mouseClick('.send-btn');
    };

    // ---- The model, stubbed in the offscreen document ----
    const offscreenReady = await chrome.evaluate(worker, 'ensureOffscreenDocumentForServiceWorker()');
    const offscreenTarget = offscreenReady === true
      && (await chrome.send('Target.getTargets')).result.targetInfos.find((t) => t.url.indexOf(ext.extId) !== -1 && t.url.endsWith('/offscreen/offscreen.html'));
    check('the offscreen document is open', !!offscreenTarget, offscreenReady);
    const offscreen = await chrome.attach(offscreenTarget.targetId);
    // A request that starts from "sign me in" observes the password field and points at it; one from
    // "show me how to sign in" does the same for the Sign in button. Anything else gets a short reply.
    await chrome.evaluate(offscreen, `(() => {
      window.__guideRequests = [];
      const findRef = (messages, pattern) => {
        for (let i = messages.length - 1; i >= 0; i--) {
          if (messages[i].role !== 'tool') continue;
          try {
            const items = JSON.parse(messages[i].content).items || [];
            const hit = items.find((it) => pattern.test(String(it.name || '')));
            if (hit) return hit.ref;
          } catch (e) { /* not a page result */ }
        }
        return 0;
      };
      ABChatAgent.client.streamCompletion = async function (params) {
        const messages = params.messages;
        window.__guideRequests.push(messages);
        let lastUser = -1;
        for (let i = messages.length - 1; i >= 0; i--) { if (messages[i].role === 'user') { lastUser = i; break; } }
        const content = messages[lastUser].content;
        const userText = Array.isArray(content) ? content.map((part) => part.text || '').join(' ') : String(content || '');
        const toolsAfter = messages.slice(lastUser + 1).filter((m) => m.role === 'tool').length;
        const call = (id, name, args) => ({ message: { role: 'assistant', content: '', tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, usage: null });
        const want = userText.indexOf('sign me in') !== -1 ? { filter: 'Password', pattern: /^Password$/, instruction: 'Type your password into Password.' }
          : userText.indexOf('show me how to sign in') !== -1 ? { filter: 'Sign in', pattern: /^Sign in$/, instruction: 'Click Sign in.' }
          : null;
        // "click and point" asks for a click on Sign in and a step on Password in one round. The step
        // must show and the click must not run, or the form submits under it.
        if (userText.indexOf('click and point') !== -1) {
          if (toolsAfter === 0) return call('obs' + messages.length, 'page_observe', { name_filter: 'Sign in|Password' });
          const both = [
            { id: 'act' + messages.length, type: 'function', function: { name: 'page_act', arguments: JSON.stringify({ action: 'click', ref: findRef(messages, /^Sign in$/) }) } },
            { id: 'guide' + messages.length, type: 'function', function: { name: 'page_guide', arguments: JSON.stringify({ ref: findRef(messages, /^Password$/), instruction: 'Type your password into Password.' }) } }
          ];
          if (toolsAfter === 1) return { message: { role: 'assistant', content: '', tool_calls: both }, usage: null };
        }
        if (want && toolsAfter === 0) return call('obs' + messages.length, 'page_observe', { name_filter: want.filter });
        if (want && toolsAfter === 1) return call('guide' + messages.length, 'page_guide', { ref: findRef(messages, want.pattern), instruction: want.instruction });
        return { message: { role: 'assistant', content: 'Thanks, carrying on.' }, usage: null };
      };
      return true;
    })()`);
    const requestCount = () => chrome.evaluate(offscreen, 'window.__guideRequests.length');
    const lastUserOfRequest = (index) => chrome.evaluate(offscreen, `(() => {
      const messages = window.__guideRequests[${index}] || [];
      for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i].role !== 'user') continue;
        const content = messages[i].content;
        return Array.isArray(content) ? content.map((part) => part.text || '').join(' ') : String(content || '');
      }
      return '';
    })()`);
    const requestText = (index) => chrome.evaluate(offscreen, `JSON.stringify(window.__guideRequests[${index}] || [])`);
    const chatMessages = async () => chrome.evaluate(worker, `(async () => {
      const chats = await ABChatShared.panelDataRepo.listChats();
      const mine = chats.find((c) => c.title === 'sign me in');
      if (!mine) return [];
      const chat = await ABChatShared.panelDataRepo.getChat(mine.id);
      return (chat.messages || []).map((m) => ({ role: m.role, content: m.content, md: m.content ? undefined : String(m.md || '').slice(0, 300), notice: m.systemNotice || undefined, guideStep: m.guideStep || null, tool: m.tool_calls && m.tool_calls[0] ? m.tool_calls[0].function.name : '' }));
    })()`);

    // ---- 1. Handoff: the password field ----
    await sendFromComposer('sign me in');
    const shown = await checkSoon('the step is shown on the page', guide, (v) => !!v && typeof v === 'object' && v.instruction === 'Type your password into Password.', { timeout: RUN_TIMEOUT_MS });
    await checkSoon('the run ends after two requests, observe and point, with no third', async () => {
      await wait(300);
      const messagesNow = await chatMessages();
      return { requests: await requestCount(), last: messagesNow[messagesNow.length - 1], roles: messagesNow.map((m) => m.role + (m.tool ? ':' + m.tool : '')) };
    }, (v) => v.requests === 2 && v.last && v.last.role === 'assistant' && v.last.content.startsWith('Type your password into Password.\n\n'), { timeout: 8000 });
    const fieldRect = await rectOf('#password');
    check('the ring surrounds the password field', shown?.ring && shown.ring.left <= fieldRect.left - 2 && shown.ring.top <= fieldRect.top - 2
      && shown.ring.left + shown.ring.width >= fieldRect.right + 2 && shown.ring.top + shown.ring.height >= fieldRect.bottom + 2, { ring: shown?.ring, fieldRect });
    check('the card sits beside the field, inside the window, without covering it', shown?.card && (shown.placement === 'below' || shown.placement === 'above')
      && shown.card.left >= 0 && shown.card.left + shown.card.width <= 1440 && shown.card.top >= 0 && shown.card.top + shown.card.height <= 900
      && (shown.card.top >= fieldRect.bottom || shown.card.top + shown.card.height <= fieldRect.top), { card: shown?.card, placement: shown?.placement, fieldRect });
    check('the card is in the top layer', shown?.topLayer === true, shown);
    check('the panel, which covered the field, is closed for the step', shown?.hidPanel === true && (await panelOpen()) === false, shown);
    check('the password field is not marked destructive', shown?.destructive === false);
    await shoot('guide-1440-handoff.png');

    await clickAt((fieldRect.left + fieldRect.right) / 2, (fieldRect.top + fieldRect.bottom) / 2);
    await chrome.send('Input.insertText', { text: PASSWORD }, page);
    const clicksBeforeDone = await inMain('window.pageClickCount');
    const beforeDone = await requestCount();
    const doneBox = (await guide())?.buttons?.done;
    await clickBox(doneBox);
    await checkSoon('Done takes the step off the page', guide, (v) => v === null, { timeout: 5000 });
    check('the click on Done never reached the page\'s own click listener', (await inMain('window.pageClickCount')) === clicksBeforeDone, { before: clicksBeforeDone, after: await inMain('window.pageClickCount') });
    await checkSoon('the panel comes back', panelOpen, (v) => v === true, { timeout: 5000 });
    const doneNote = await checkSoon('the next request carries the comparison on "Done"', () => lastUserOfRequest(beforeDone),
      (v) => typeof v === 'string' && v.indexOf('<user_message>\nDone\n</user_message>') !== -1 && v.indexOf('<guide_step_result how="done">') !== -1, { timeout: RUN_TIMEOUT_MS });
    check('the note says the field is now filled in', typeof doneNote === 'string' && doneNote.indexOf('(textbox "Password"): still there and changed, now filled in.') !== -1, doneNote);
    check('the password itself is in no request', (await requestText(beforeDone)).indexOf(PASSWORD) === -1);
    const savedDone = (await chatMessages()).filter((m) => m.role === 'user' && m.content === 'Done')[0];
    check('the saved "Done" keeps the step record, with no field value in it', savedDone?.guideStep?.how === 'done' && savedDone.guideStep.fieldNow === 'filled'
      && JSON.stringify(savedDone.guideStep).indexOf(PASSWORD) === -1, savedDone);
    await checkSoon('the chat marks the reply as a finished step', () => inPanel(`const chip = root.querySelector('.msg-chips .m-chip-guide'); return chip ? chip.textContent.trim() : null;`),
      (v) => v === 'Step done', { timeout: 5000 });
    await waitUntil(chatMessages, (v) => Array.isArray(v) && v.length && v[v.length - 1].content === 'Thanks, carrying on.', { timeout: RUN_TIMEOUT_MS });
    await inPanel(`const chip = root.querySelector('.msg-chips .m-chip-guide'); if (chip) chip.scrollIntoView({ block: 'center' }); return 1;`);
    await wait(200);
    await shoot('guide-1440-chat-after-done.png');

    // ---- 2. A click that loads a new page answers the chat by itself ----
    await sendFromComposer('show me how to sign in');
    await checkSoon('the step on Sign in is shown', guide, (v) => !!v && typeof v === 'object' && v.instruction === 'Click Sign in.', { timeout: RUN_TIMEOUT_MS });
    const beforeNav = await requestCount();
    const previousWorld = ext.isolatedContextId(page);
    const buttonRect = await rectOf('#sign-in-button');
    await clickAt((buttonRect.left + buttonRect.right) / 2, (buttonRect.top + buttonRect.bottom) / 2);
    await waitForNewWorld(previousWorld);
    check('the click loaded the landing page', String(await inMain('location.pathname')).endsWith('/guide-home.html'));
    const navNote = await checkSoon('the new page answers the chat with "Continue" and the comparison', () => lastUserOfRequest(beforeNav),
      (v) => typeof v === 'string' && v.indexOf('<user_message>\nContinue\n</user_message>') !== -1 && v.indexOf('<guide_step_result how="navigated">') !== -1, { timeout: RUN_TIMEOUT_MS });
    const origin = new URL(pageUrl).origin;
    // The form sends the email in the address. The page note before the message shows the whole
    // address, as it does for every message; the step's own note leaves the query out.
    const navStepNote = typeof navNote === 'string' ? navNote.slice(navNote.indexOf('<guide_step_result')) : '';
    check('the note names the address change without the query', navStepNote.indexOf('Address: changed from ' + origin + '/guide.html to ' + origin + '/guide-home.html.') !== -1
      && navStepNote.indexOf('email=') === -1, navStepNote);
    check('the password is in no request', (await requestText(beforeNav)).indexOf(PASSWORD) === -1);
    await waitUntil(chatMessages, (v) => Array.isArray(v) && v.length && v[v.length - 1].content === 'Thanks, carrying on.', { timeout: RUN_TIMEOUT_MS });

    // ---- 3. A load the user did not cause asks first ----
    let worldNow = ext.isolatedContextId(page);
    await chrome.send('Page.navigate', { url: pageUrl }, page);
    await waitForNewWorld(worldNow);
    await waitForPanelReady(ext, page);
    await sendFromComposer('show me how to sign in');
    await checkSoon('a step is shown again', guide, (v) => !!v && typeof v === 'object' && v.instruction === 'Click Sign in.', { timeout: RUN_TIMEOUT_MS });
    // The step closes the panel, and the closed state is saved for every tab a moment later. A user
    // takes longer than that to reach the address bar, so the load waits for the save too; loading
    // at once raced it, and the next page opened the panel or not depending on which won.
    await checkSoon('the step closed the panel, and the closed state is saved', async () => ({ hid: (await guide())?.hidPanel, saved: await savedPanelOpen() }),
      (v) => v.hid === true && v.saved === false, { timeout: 5000 });
    // Let any touch from the composer's click age out of the window the worker checks.
    worldNow = ext.isolatedContextId(page);
    const beforeTyped = await requestCount();
    await chrome.send('Page.navigate', { url: homeUrl }, page);
    await waitForNewWorld(worldNow);
    const resumed = await checkSoon('the new page shows the "page changed" card instead of answering', guide,
      (v) => !!v && typeof v === 'object' && v.resumed === true && v.doneLabel === 'Continue' && v.text.indexOf('The page changed while this step was showing: Click Sign in.') === 0, { timeout: 15000 });
    check('the card has no ring, since its control went with the old page', resumed && resumed.ring === null, resumed);
    await shoot('guide-1440-page-changed.png');
    // This page never built the panel, so Stop builds it and opens it. The panel's first read of the
    // saved state then races the open's own write, which waits 50 ms. One run in about twelve the read
    // won with the old "closed" and shut the panel again. Storage reads in this world answer 150 ms
    // late until the check is done, so the read always comes back after the write, with the old value.
    await inTab(`(() => { const area = chrome.storage.local; const get = area.get; window.__abchatSlowGet = get; area.get = function (keys, done) { if (typeof done !== 'function') return get.call(area, keys); return get.call(area, keys, (res) => setTimeout(() => done(res), 150)); }; return 1; })()`);
    await clickBox(resumed.buttons.stop);
    await checkSoon('Stop takes it away', guide, (v) => v === null, { timeout: 5000 });
    await checkSoon('and brings back the panel the step closed on the page before, and it stays open', async () => {
      if ((await panelOpen()) !== true) return false;
      await wait(600);
      return panelOpen();
    }, (v) => v === true, { timeout: 8000 });
    await inTab(`(() => { if (window.__abchatSlowGet) { chrome.storage.local.get = window.__abchatSlowGet; delete window.__abchatSlowGet; } return 1; })()`);
    await wait(1500);
    check('and sends nothing', (await requestCount()) === beforeTyped, { before: beforeTyped, after: await requestCount() });

    // ---- 4. I'm stuck, then a message from the composer ----
    worldNow = ext.isolatedContextId(page);
    await chrome.send('Page.navigate', { url: pageUrl }, page);
    await waitForNewWorld(worldNow);
    await waitForPanelReady(ext, page);
    await sendFromComposer('sign me in');
    const stuckStep = await checkSoon('the password step is shown', guide, (v) => !!v && typeof v === 'object' && v.instruction.indexOf('Password') !== -1, { timeout: RUN_TIMEOUT_MS });
    await clickBox(stuckStep.buttons.stuck);
    await checkSoon('I\'m stuck opens the chat and keeps the step', async () => ({ open: await panelOpen(), step: await guide() }),
      (v) => v.open === true && !!v.step && typeof v.step === 'object' && v.step.hint.indexOf('Write to the assistant in the chat') === 0, { timeout: 5000 });
    await wait(300);
    const beforeStuck = await requestCount();
    await sendFromComposer('where is the password box?');
    await checkSoon('the message ends the step', guide, (v) => v === null, { timeout: 5000 });
    await checkSoon('and carries the comparison', () => lastUserOfRequest(beforeStuck),
      (v) => typeof v === 'string' && v.indexOf('<user_message>\nwhere is the password box?\n</user_message>') !== -1 && v.indexOf('<guide_step_result how="message">') !== -1, { timeout: RUN_TIMEOUT_MS });
    await waitUntil(chatMessages, (v) => Array.isArray(v) && v.length && v[v.length - 1].content === 'Thanks, carrying on.', { timeout: RUN_TIMEOUT_MS });

    // ---- 4b. A click asked for in the same round as a step is not run ----
    const clicksBeforeBoth = await inMain('window.pageClickCount');
    const worldBeforeBoth = ext.isolatedContextId(page);
    await sendFromComposer('click and point');
    const bothStep = await checkSoon('the step from a round that also clicks is shown', guide,
      (v) => !!v && typeof v === 'object' && v.instruction === 'Type your password into Password.', { timeout: RUN_TIMEOUT_MS });
    const skippedClick = await checkSoon('the click in that round is saved as not run', chatMessages,
      (v) => Array.isArray(v) && v.some((m) => m.role === 'tool' && String(m.content || '').indexOf('page_guide is in this same turn') !== -1), { timeout: 8000 });
    await wait(1000);
    check('the page stayed where it was, with no click on Sign in', String(await inMain('location.pathname')).endsWith('/guide.html')
      && ext.isolatedContextId(page) === worldBeforeBoth && (await inMain('window.pageClickCount')) === clicksBeforeBoth,
      { path: await inMain('location.pathname'), clicks: await inMain('window.pageClickCount'), before: clicksBeforeBoth, saved: Array.isArray(skippedClick) ? skippedClick.slice(-4) : skippedClick });
    if (bothStep && bothStep.buttons) await clickBox(bothStep.buttons.stop);
    await checkSoon('Stop takes that step away', guide, (v) => v === null, { timeout: 5000 });
    await wait(400);
    await shoot('guide-1440-click-and-point.png');

    // ---- 5. Scrolled away, destructive, and every width (steps staged through the real tool) ----
    const chatId = (await chrome.evaluate(worker, `(async () => (await ABChatShared.panelDataRepo.listChats()).find((c) => c.title === 'sign me in').id)()`));
    const pointAt = async (nameFilter, namePattern, instruction) => {
      const observed = await ext.callTool(pageUrl, 'page_observe', { name_filter: nameFilter }, { chatId });
      const items = (observed && (observed.items || (observed.result && observed.result.items))) || [];
      const item = items.find((it) => namePattern.test(String(it.name || '')));
      return ext.callTool(pageUrl, 'page_guide', { ref: item ? item.ref : 0, instruction }, { chatId });
    };
    const clearStep = () => inTab(`ABChatContent.pageGuide.clear('stop')`);

    const acceptShown = await pointAt('I accept the terms', /accept the terms/, 'Tick I accept the terms.');
    check('a step on a control far down the page is shown', acceptShown?.ok === true && acceptShown.target === 'checkbox "I accept the terms"', acceptShown);
    await inMain('window.scrollTo(0, 0)');
    const away = await checkSoon('scrolled away, the card says where the control went and offers Show me', guide,
      (v) => !!v && typeof v === 'object' && v.hint === 'The control is further down the page.' && !!v.buttons.show && v.ring === null && v.placement === 'dock', { timeout: 3000 });
    await shoot('guide-1440-scrolled-away.png');
    await clickBox(away.buttons.show);
    await checkSoon('Show me brings it back under the ring', guide, (v) => !!v && typeof v === 'object' && !!v.ring && v.hint === '', { timeout: 3000 });
    await clearStep();
    await inMain('window.scrollTo(0, 0)');

    const deleteShown = await pointAt('Delete account', /^Delete account$/, 'If you really want to close the account, click Delete account.');
    const deleteStep = await guide();
    check('a destructive control gets the warning', deleteShown?.destructive_warning === true && deleteStep?.destructive === true, { deleteShown, deleteStep });
    await shoot('guide-1440-destructive.png');
    await clearStep();

    const sizes = [
      { name: '390', width: 390, height: 844, scale: 1 },
      { name: '820', width: 820, height: 1180, scale: 1 },
      { name: '1440', width: 1440, height: 900, scale: 1 },
      { name: '1920', width: 1920, height: 1080, scale: 1 },
      { name: '1728x925@2x', width: 1728, height: 925, scale: 2 }
    ];
    for (const size of sizes) {
      await setViewport(size.width, size.height, size.scale);
      await inMain('window.scrollTo(0, 0)');
      await pointAt('Password', /^Password$/, 'Type your password into Password.');
      const step = await checkSoon('at ' + size.name + ' the card is placed', guide, (v) => !!v && typeof v === 'object' && !!v.card, { timeout: 3000 });
      const fieldAtSize = await rectOf('#password');
      const buttonsInside = step && Object.values(step.buttons).filter(Boolean).every((b) => b.left >= step.card.left && b.left + b.width <= step.card.left + step.card.width + 1);
      check('at ' + size.name + ' the card fits the window, holds its buttons, and leaves the field clear', !!step && step.card.left >= 0
        && step.card.left + step.card.width <= size.width && step.card.top >= 0 && step.card.top + step.card.height <= size.height && buttonsInside
        && !!step.ring && (step.card.top >= fieldAtSize.bottom || step.card.top + step.card.height <= fieldAtSize.top), { step, fieldAtSize });
      await shoot('guide-' + size.name + '.png');
      await clearStep();
    }
    // Dark, staged: the panel's theme is set on its host just for this picture.
    await setViewport(1440, 900, 1);
    await inPanel(`host.dataset.theme = 'dark'; return 1;`);
    await pointAt('Password', /^Password$/, 'Type your password into Password.');
    const darkStep = await checkSoon('in dark mode the card follows the panel\'s theme', guide, (v) => !!v && typeof v === 'object' && v.theme === 'dark', { timeout: 3000 });
    await shoot('guide-1440-dark-staged.png');
    await clearStep();
    await inPanel(`host.dataset.theme = 'light'; return 1;`);
    check('no step is left behind', (await guide()) === null, darkStep);
  } catch (errForSuite) {
    // A step that never showed leaves nothing to click; the checks before it say why.
    check('the suite ran to the end', false, errForSuite.stack || errForSuite.message);
  } finally {
    await chrome.close();
  }
  return checks;
}
