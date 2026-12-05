// Guide me with the real extension, on site/guide-menu.html: a Menu button at the top right (under
// where the panel opens in reduced mode) whose Settings item shows a Display name field, and a Help
// link that opens in a new tab. A real agent run with only the model stubbed in the offscreen
// document walks the user through Menu, Settings and the field. Checked here:
//
// - the "+" menu turns Guide me on, the chip shows, the new-chat draft holds it, and Deep research
//   and Guide me turn each other off;
// - the first send creates the chat with Guide me on, saves it on the message, sends the Guide me
//   note, refuses the agent's own click (the page counts none), and saves the step's instruction as
//   the whole reply;
// - a real click on Menu ends the step without Done: the waiting card shows, the panel stays closed,
//   the next request says how="clicked", and the next step replaces the card;
// - a click into the field does not end its step, Done does, and when the run ends without a step the
//   waiting card goes and the panel comes back on the reply;
// - a step on the Help link moves to the tab the click opens, which answers "Continue" saying so,
//   and the run's next message is from that tab;
// - the chip shows in that second tab, turning it off there turns it off in the first, and with it
//   off the agent's click runs;
// - a step with no ref shows no ring, keeps the controls the user clicks (a field named by its label,
//   never its value), and its answer names them, by Done and across a page load in the same tab.
//
// Checked against two copies of the extension. Without guideMeGate.js in offscreen.html, the stub's
// click runs and 6 checks fail before the suite stops. Without the scroll in followRun, the panel
// comes back 496px above the reply and that check fails alone. With the chip keyed on `how` alone, the
// new tab's answer reads "Page changed" and the chip check fails alone. With the card not recording
// clicks, the three checks of section 9 that name them fail; with the worker not keeping them, only the
// page-load one does.
//
// Set ABCHAT_TEST_SHOTS to a folder to save screenshots.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { wait, waitUntil } from '../lib/cdp.mjs';
import { checkList, startWithExtension } from '../lib/extension.mjs';
import { activateTab, openPage, panelHelpers, prepareExtension, togglePanel, waitForPanelReady } from '../lib/panelPage.mjs';

const RUN_TIMEOUT_MS = 30000;

export async function run({ extPath, urls }) {
  const pageUrl = urls.guideMenu;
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
    await inPanel(`root.querySelector('[data-action="new-chat"]').click(); return 1;`);
    await waitUntil(() => inPanel(`return vis('.chat-textarea') === true && vis('.send-btn') === true;`), (v) => v === true, { timeout: 5000 });

    const inTabOf = (pageSession) => (expression) => chrome.evaluate(pageSession, expression, ext.isolatedContextId(pageSession));
    const inTab = inTabOf(page);
    const inMain = (expression) => chrome.evaluate(page, expression);
    const guideOf = (pageSession) => () => inTabOf(pageSession)(`(() => { const g = ABChatContent.pageGuide; return g ? g.inspect() : 'no module'; })()`);
    const waitingOf = (pageSession) => () => inTabOf(pageSession)(`(() => { const g = ABChatContent.pageGuide; return g ? g.inspectWaiting() : 'no module'; })()`);
    const guide = guideOf(page);
    const waiting = waitingOf(page);
    const panelOpen = () => inTab(`ABChatContent.ui.panel.isPanelOpen()`);
    const chipShown = (helpers) => (helpers || { inPanel }).inPanel(`const c = root.getElementById('composer-guide-chip'); return !!c && !c.classList.contains('hidden') && vis('#composer-guide-chip .composer-guide-chip') === true;`);
    const shoot = async (name, pageSession) => {
      if (!shotsDir) return;
      const shot = await chrome.send('Page.captureScreenshot', { format: 'png' }, pageSession || page);
      if (shot.result && shot.result.data) writeFileSync(join(shotsDir, name), Buffer.from(shot.result.data, 'base64'));
    };
    const clickAt = async (x, y, pageSession) => {
      await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, pageSession || page);
      await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }, pageSession || page);
      await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }, pageSession || page);
    };
    const clickBox = async (box, pageSession) => {
      if (!box) throw new Error('No box to click');
      return clickAt(box.left + box.width / 2, box.top + box.height / 2, pageSession);
    };
    const clickElement = async (selector) => {
      const r = await inMain(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height }; })()`);
      return clickBox(r);
    };
    const sendFromComposer = async (helpers, text) => {
      await helpers.inPanel(`const ta = root.querySelector('.chat-textarea'); ta.value = ${JSON.stringify(text)}; ta.dispatchEvent(new Event('input', { bubbles: true })); return 1;`);
      await helpers.mouseClick('.send-btn');
    };

    // ---- The model, stubbed in the offscreen document ----
    const offscreenReady = await chrome.evaluate(worker, 'ensureOffscreenDocumentForServiceWorker()');
    const offscreenTarget = offscreenReady === true
      && (await chrome.send('Target.getTargets')).result.targetInfos.find((t) => t.url.indexOf(ext.extId) !== -1 && t.url.endsWith('/offscreen/offscreen.html'));
    check('the offscreen document is open', !!offscreenTarget, offscreenReady);
    const offscreen = await chrome.attach(offscreenTarget.targetId);
    await chrome.evaluate(offscreen, `(() => {
      window.__guideMeRequests = [];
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
      const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      ABChatAgent.client.streamCompletion = async function (params) {
        const messages = params.messages;
        window.__guideMeRequests.push(messages);
        let lastUser = -1;
        for (let i = messages.length - 1; i >= 0; i--) { if (messages[i].role === 'user') { lastUser = i; break; } }
        const content = messages[lastUser].content;
        const last = Array.isArray(content) ? content.map((part) => part.text || '').join(' ') : String(content || '');
        const toolsAfter = messages.slice(lastUser + 1).filter((m) => m.role === 'tool').length;
        const n = messages.length;
        const call = (name, args) => ({ message: { role: 'assistant', content: '', tool_calls: [{ id: name + n, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, usage: null });
        const say = (text) => ({ message: { role: 'assistant', content: text }, usage: null });
        if (last.indexOf('<guide_step_result') !== -1) {
          if (last.indexOf('You asked the user to: Click Menu.') !== -1) {
            // Slow enough for the waiting card to be seen and photographed.
            if (toolsAfter === 0) { await pause(1500); return call('page_observe', { name_filter: 'Settings' }); }
            if (toolsAfter === 1) return call('page_guide', { ref: findRef(messages, /^Settings$/), instruction: 'Click Settings. It holds your profile details.' });
          }
          if (last.indexOf('You asked the user to: Click Settings.') !== -1) {
            if (toolsAfter === 0) return call('page_observe', { name_filter: 'Display name' });
            if (toolsAfter === 1) return call('page_guide', { ref: findRef(messages, /^Display name$/), instruction: 'Type your name into Display name. It is the name others see.' });
          }
          if (last.indexOf('You asked the user to: Type your name') !== -1) {
            await pause(1500);
            return say('That is it. You opened Menu, then Settings, and typed your display name.');
          }
          if (last.indexOf('You asked the user to: Open Help.') !== -1) return say('Help is open in the new tab.');
          // Steps with no control to point at: the stub cannot tell which control it is.
          if (last.indexOf('You asked the user to: Look for your profile settings') !== -1) return call('page_guide', { instruction: 'Open your statements from the top bar.' });
          if (last.indexOf('You asked the user to: Open your statements') !== -1) return say('Those are your statements.');
        }
        if (last.indexOf('teach me settings') !== -1) {
          if (toolsAfter === 0) return call('page_observe', { name_filter: 'Menu' });
          // The stub tries to click for the user first, which Guide me refuses.
          if (toolsAfter === 1) return call('page_act', { action: 'click', ref: findRef(messages, /^Menu$/) });
          if (toolsAfter === 2) return call('page_guide', { ref: findRef(messages, /^Menu$/), instruction: 'Click Menu. It holds your account pages.' });
        }
        if (last.indexOf('show me help') !== -1) {
          if (toolsAfter === 0) return call('page_observe', { name_filter: 'Help' });
          if (toolsAfter === 1) return call('page_guide', { ref: findRef(messages, /^Help$/), instruction: 'Open Help.' });
        }
        if (last.indexOf('where can I change my name') !== -1 && toolsAfter === 0) {
          return call('page_guide', { instruction: 'Look for your profile settings, usually under Menu.' });
        }
        if (last.indexOf('click it for me') !== -1) {
          if (toolsAfter === 0) return call('page_observe', { name_filter: 'Menu' });
          if (toolsAfter === 1) return call('page_act', { action: 'click', ref: findRef(messages, /^Menu$/) });
        }
        return say('Thanks, carrying on.');
      };
      return true;
    })()`);
    const requestCount = () => chrome.evaluate(offscreen, 'window.__guideMeRequests.length');
    const lastUserOfRequest = (index) => chrome.evaluate(offscreen, `(() => {
      const messages = window.__guideMeRequests[${index}] || [];
      for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i].role !== 'user') continue;
        const content = messages[i].content;
        return Array.isArray(content) ? content.map((part) => part.text || '').join(' ') : String(content || '');
      }
      return '';
    })()`);
    const chatState = async () => chrome.evaluate(worker, `(async () => {
      const chats = await ABChatShared.panelDataRepo.listChats();
      const mine = chats.find((c) => c.title === 'teach me settings');
      if (!mine) return null;
      const chat = await ABChatShared.panelDataRepo.getChat(mine.id);
      return {
        id: mine.id,
        guideMe: chat.guideMe === true,
        messages: (chat.messages || []).map((m) => ({ role: m.role, content: m.content, guideMe: m.guideMe === true, how: m.guideStep ? m.guideStep.how : '', newTab: !!(m.guideStep && m.guideStep.newTab), tab: m.sentFromTabId || 0, tool: m.tool_calls && m.tool_calls[0] ? m.tool_calls[0].function.name : '' }))
      };
    })()`);
    const lastMessage = async () => { const state = await chatState(); return state && state.messages.length ? state.messages[state.messages.length - 1] : null; };

    // ---- 1. The switch ----
    // Any click in the panel closes the "+" menu first, an item's own included, so it is opened for each.
    const pickerOpen = () => inPanel(`return root.getElementById('attach-picker').classList.contains('open') && vis('#ap-guide-item') === true;`);
    const openPicker = async () => {
      if (!(await pickerOpen())) await mouseClick('#attach-btn');
      await waitUntil(pickerOpen, (v) => v === true, { timeout: 3000 });
    };
    const closePicker = async () => {
      if (await pickerOpen()) await mouseClick('#attach-btn');
      await waitUntil(pickerOpen, (v) => v === false, { timeout: 3000 });
    };
    await openPicker();
    await mouseClick('#ap-guide-item');
    await checkSoon('the "+" menu turns Guide me on and the chip shows', () => chipShown(), (v) => v === true, { timeout: 3000 });
    check('the menu item reads as on', (await inPanel(`return root.getElementById('ap-guide-item').getAttribute('aria-pressed');`)) === 'true');
    await openPicker();
    await wait(150);
    await shoot('guide-me-menu-1440.png');
    await checkSoon('the new-chat draft holds it', () => chrome.evaluate(worker, `new Promise((r) => chrome.storage.local.get('abchat_input_draft_sync:new', (v) => r(v['abchat_input_draft_sync:new'] || null)))`),
      (v) => !!v && v.guideMe === true, { timeout: 3000 });
    await openPicker();
    await mouseClick('#ap-research-item');
    await checkSoon('Deep research turns Guide me off', () => inPanel(`return { guide: !root.getElementById('composer-guide-chip').classList.contains('hidden'), research: !root.getElementById('composer-research-chip').classList.contains('hidden') };`),
      (v) => v.guide === false && v.research === true, { timeout: 3000 });
    await openPicker();
    await mouseClick('#ap-guide-item');
    await checkSoon('and Guide me turns Deep research off', () => inPanel(`return { guide: !root.getElementById('composer-guide-chip').classList.contains('hidden'), research: !root.getElementById('composer-research-chip').classList.contains('hidden') };`),
      (v) => v.guide === true && v.research === false, { timeout: 3000 });
    await closePicker();
    await shoot('guide-me-chip-1440.png');

    // ---- 2. The first step, and the agent's own click refused ----
    await sendFromComposer({ inPanel, mouseClick }, 'teach me settings');
    const menuStep = await checkSoon('the step on Menu is shown, in Guide me mode', guide, (v) => !!v && typeof v === 'object' && v.instruction === 'Click Menu. It holds your account pages.' && v.guideMe === true, { timeout: RUN_TIMEOUT_MS });
    const afterFirst = await checkSoon('the chat and its first message carry Guide me', chatState,
      (v) => !!v && v.guideMe === true && v.messages[0] && v.messages[0].guideMe === true && v.messages.length >= 7, { timeout: 8000 });
    check('the request carries the Guide me note', (await lastUserOfRequest(0)).indexOf('<guide_me>') !== -1);
    check('the agent\'s click is refused and the page counts no click', !!afterFirst && afterFirst.messages.some((m) => m.role === 'tool' && String(m.content).indexOf('Guide me is on') !== -1)
      && (await inMain('window.pageClickCount')) === 0 && (await inMain(`document.getElementById('menu-button').getAttribute('aria-expanded')`)) === 'false', afterFirst && afterFirst.messages.map((m) => m.role + ':' + String(m.content).slice(0, 60)));
    check('the reply is the instruction alone', !!afterFirst && afterFirst.messages[afterFirst.messages.length - 1].content === 'Click Menu. It holds your account pages.', afterFirst && afterFirst.messages.slice(-1));
    check('the panel, which covered Menu, is closed for the step', menuStep && menuStep.hidPanel === true && (await panelOpen()) === false, menuStep);
    await shoot('guide-me-step-1440.png');

    // ---- 3. A real click on Menu ends the step ----
    const beforeMenuClick = await requestCount();
    await clickElement('#menu-button');
    const waitingCard = await checkSoon('the click ends the step and the waiting card shows', async () => ({ step: await guide(), waiting: await waiting() }),
      (v) => v.step === null && !!v.waiting && typeof v.waiting === 'object' && v.waiting.text === 'Finding the next step…', { timeout: 5000 });
    check('the panel stays closed between steps', (await panelOpen()) === false);
    check('the waiting card sits at the bottom centre, inside the window', !!waitingCard && waitingCard.waiting && waitingCard.waiting.card
      && waitingCard.waiting.card.left >= 0 && waitingCard.waiting.card.left + waitingCard.waiting.card.width <= 1440 && waitingCard.waiting.card.top + waitingCard.waiting.card.height <= 900
      && waitingCard.waiting.card.top > 600, waitingCard && waitingCard.waiting);
    await shoot('guide-me-waiting-1440.png');
    await checkSoon('the answer says the control was clicked', () => lastUserOfRequest(beforeMenuClick),
      (v) => typeof v === 'string' && v.indexOf('<user_message>\nDone\n</user_message>') !== -1 && v.indexOf('<guide_step_result how="clicked">') !== -1 && v.indexOf('<guide_me>') !== -1, { timeout: RUN_TIMEOUT_MS });
    await checkSoon('the next step replaces the waiting card', async () => ({ step: await guide(), waiting: await waiting() }),
      (v) => !!v.step && typeof v.step === 'object' && v.step.instruction === 'Click Settings. It holds your profile details.' && v.waiting === null, { timeout: RUN_TIMEOUT_MS });
    check('the menu opened from the user\'s own click', (await inMain(`document.getElementById('menu-button').getAttribute('aria-expanded')`)) === 'true');

    // ---- 4. Settings, then the field and Done ----
    await clickElement('#settings-item');
    const fieldStep = await checkSoon('the step on Display name is shown', guide, (v) => !!v && typeof v === 'object' && v.instruction.indexOf('Type your name into Display name') === 0, { timeout: RUN_TIMEOUT_MS });
    await clickElement('#display-name');
    await chrome.send('Input.insertText', { text: 'Ada' }, page);
    await wait(900);
    check('a click into the field does not end its step', !!(await guide()), await guide());
    await setViewport(390, 844);
    await wait(300);
    const fieldNow = await guide();
    const beforeDone = await requestCount();
    // Staged: the panel's theme set to dark by hand, so the waiting card is seen in dark mode.
    await inPanel(`host.dataset.theme = 'dark'; return 1;`);
    await clickBox(fieldNow && fieldNow.buttons ? fieldNow.buttons.done : (fieldStep && fieldStep.buttons && fieldStep.buttons.done));
    await checkSoon('Done shows the waiting card at phone width, in the panel\'s dark theme', waiting,
      (v) => !!v && typeof v === 'object' && v.card && v.card.left >= 0 && v.card.left + v.card.width <= 390 && v.theme === 'dark', { timeout: 5000 });
    await shoot('guide-me-waiting-390-dark-staged.png');
    await inPanel(`host.dataset.theme = 'light'; return 1;`);
    await checkSoon('the answer says Done, with the field filled in', () => lastUserOfRequest(beforeDone),
      (v) => typeof v === 'string' && v.indexOf('<guide_step_result how="done">') !== -1 && v.indexOf('now filled in') !== -1 && v.indexOf('Ada') === -1, { timeout: RUN_TIMEOUT_MS });
    await checkSoon('the run ends without a step: the waiting card goes and the panel comes back', async () => ({ waiting: await waiting(), open: await panelOpen(), last: await lastMessage() }),
      (v) => v.waiting === null && v.open === true && !!v.last && v.last.content.indexOf('That is it.') === 0, { timeout: RUN_TIMEOUT_MS });
    await checkSoon('the panel comes back on the reply, not the top of the chat', () => inPanel(`const area = root.querySelector('.messages-area'); return area ? Math.round(area.scrollHeight - area.scrollTop - area.clientHeight) : -1;`),
      (v) => v >= 0 && v <= 4, { timeout: 3000 });
    await setViewport(1440, 900);
    await wait(300);
    await shoot('guide-me-chat-1440.png');
    const afterWalk = await chatState();
    check('every reply that showed a step is the instruction alone', !!afterWalk && afterWalk.messages.filter((m) => m.role === 'assistant' && /^(Click|Type)/.test(String(m.content))).every((m) => String(m.content).indexOf('**Done**') === -1)
      && afterWalk.messages.filter((m) => m.role === 'assistant' && /^(Click|Type)/.test(String(m.content))).length === 3, afterWalk && afterWalk.messages.filter((m) => m.role === 'assistant').map((m) => m.content));
    check('every message of the walkthrough carries Guide me', !!afterWalk && afterWalk.messages.filter((m) => m.role === 'user').every((m) => m.guideMe === true));

    // ---- 5. A step on a link that opens a new tab moves to it ----
    const pageTabId = await chrome.evaluate(worker, `(async () => (await chrome.tabs.query({})).find((t) => t.url === ${JSON.stringify(pageUrl)}).id)()`);
    const targetsBefore = (await chrome.send('Target.getTargets')).result.targetInfos.map((t) => t.targetId);
    await sendFromComposer({ inPanel, mouseClick }, 'show me help');
    await checkSoon('the step on Help is shown', guide, (v) => !!v && typeof v === 'object' && v.instruction === 'Open Help.', { timeout: RUN_TIMEOUT_MS });
    await wait(300);
    const beforeHelp = await requestCount();
    await clickElement('#help-link');
    const helpTarget = await checkSoon('the click opens Help in a new tab', async () => (await chrome.send('Target.getTargets')).result.targetInfos
      .find((t) => t.type === 'page' && t.url.endsWith('/guide-home.html') && targetsBefore.indexOf(t.targetId) === -1) || null, (v) => !!v, { timeout: 8000 });
    const helpPage = helpTarget ? await chrome.attach(helpTarget.targetId) : null;
    if (helpPage) await chrome.send('Runtime.enable', {}, helpPage);
    await checkSoon('the new tab answers "Continue", saying the page opened in a new tab', () => lastUserOfRequest(beforeHelp),
      (v) => typeof v === 'string' && v.indexOf('<user_message>\nContinue\n</user_message>') !== -1 && v.indexOf('<guide_step_result how="navigated">') !== -1
        && v.indexOf('opened a page in a new tab') !== -1, { timeout: RUN_TIMEOUT_MS });
    await checkSoon('the old tab shows neither the step nor the waiting card', async () => ({ step: await guide(), waiting: await waiting() }),
      (v) => v.step === null && v.waiting === null, { timeout: 8000 });
    const helpTabId = await chrome.evaluate(worker, `(async () => { const t = (await chrome.tabs.query({})).find((x) => (x.url || '').endsWith('/guide-home.html')); return t ? t.id : 0; })()`);
    await checkSoon('the answer was sent from the new tab, so the run acts there', lastMessage,
      (v) => !!v && v.content === 'Help is open in the new tab.', { timeout: RUN_TIMEOUT_MS });
    const afterHelp = await chatState();
    const continueMessage = afterHelp && afterHelp.messages.filter((m) => m.role === 'user' && m.content === 'Continue').slice(-1)[0];
    check('the saved answer is from the new tab and records it', !!continueMessage && continueMessage.newTab === true && continueMessage.tab === helpTabId && helpTabId !== pageTabId,
      { continueMessage, helpTabId, pageTabId });
    check('the old tab answered nothing itself', !!afterHelp && afterHelp.messages.filter((m) => m.role === 'user' && (m.content === 'Done' || m.content === 'Continue')).length === 4,
      afterHelp && afterHelp.messages.filter((m) => m.role === 'user').map((m) => m.content));

    // ---- 6. The switch in a second tab, off there, off here ----
    if (helpPage) {
      await waitForPanelReady(ext, helpPage);
      const helpHelpers = panelHelpers(ext, helpPage);
      await checkSoon('the chip shows in the new tab, on the same chat', () => chipShown(helpHelpers), (v) => v === true, { timeout: 8000 });
      await checkSoon('the answer from the new tab is marked "New tab", the walkthrough\'s other answers "Step done"', () => helpHelpers.inPanel(`return Array.from(root.querySelectorAll('.m-chip-guide')).map((c) => c.textContent.trim());`),
        (v) => Array.isArray(v) && v[v.length - 1] === 'New tab' && v.filter((t) => t === 'Step done').length === 3, { timeout: 5000 });
      await shoot('guide-me-help-tab-1440.png', helpPage);
      await helpHelpers.inPanel(`root.querySelector('#composer-guide-chip [data-action="toggle-guide-me"]').click(); return 1;`);
      await checkSoon('turning it off there hides the chip there', () => chipShown(helpHelpers), (v) => v === false, { timeout: 3000 });
    }
    await checkSoon('the chat is saved with Guide me off', chatState, (v) => !!v && v.guideMe === false, { timeout: 5000 });
    await activateTab(ext, pageUrl);
    await checkSoon('and the first tab hides its chip too', () => chipShown(), (v) => v === false, { timeout: 10000 });

    // ---- 7. Off, the agent's click runs ----
    await waitForPanelReady(ext, page);
    const clicksBeforeOff = await inMain('window.pageClickCount');
    await sendFromComposer({ inPanel, mouseClick }, 'click it for me');
    await checkSoon('with Guide me off, the agent clicks Menu itself', () => inMain(`document.getElementById('menu-button').getAttribute('aria-expanded')`),
      (v) => v !== null, { timeout: RUN_TIMEOUT_MS });
    const afterOff = await checkSoon('and its message carries no Guide me', chatState,
      (v) => !!v && v.messages.some((m) => m.role === 'user' && m.content === 'click it for me' && m.guideMe === false) && v.messages.some((m) => m.role === 'tool' && String(m.content).indexOf('Guide me is on') === -1 && /"ok":true/.test(String(m.content)) && /click/i.test(String(m.content))), { timeout: RUN_TIMEOUT_MS });
    check('the page saw the agent\'s click', (await inMain('window.pageClickCount')) > clicksBeforeOff, { before: clicksBeforeOff, after: await inMain('window.pageClickCount'), afterOff: afterOff && afterOff.messages.slice(-4) });
    await checkSoon('and the run ends with its reply', lastMessage, (v) => !!v && v.content === 'Thanks, carrying on.', { timeout: RUN_TIMEOUT_MS });

    // ---- 8. The chip at every width (staged sizes, the same chat with the switch turned back on) ----
    await openPicker();
    await mouseClick('#ap-guide-item');
    await checkSoon('the switch turns back on', () => chipShown(), (v) => v === true, { timeout: 3000 });
    for (const [width, height, scale, name] of [[390, 844, 1, 'guide-me-chip-390.png'], [820, 1180, 1, 'guide-me-chip-820.png'], [1920, 1080, 1, 'guide-me-chip-1920.png'], [1728, 925, 2, 'guide-me-chip-1728x925@2x.png']]) {
      await setViewport(width, height, scale);
      await wait(250);
      const fits = await inPanel(`const chip = root.querySelector('#composer-guide-chip .composer-guide-chip').getBoundingClientRect(); const bar = root.querySelector('.input-chips-bar').getBoundingClientRect(); return { fits: chip.left >= bar.left - 0.5 && chip.right <= bar.right + 0.5 && chip.height >= 24, chip: { left: chip.left, right: chip.right, height: chip.height }, bar: { left: bar.left, right: bar.right } };`);
      check('the chip fits the composer at ' + width + 'px', !!fits && fits.fits === true, fits);
      await shoot(name);
    }
    await setViewport(1440, 900);
    // Staged: dark theme set by hand, with the menu open on the item.
    await inPanel(`host.dataset.theme = 'dark'; return 1;`);
    await openPicker();
    await wait(150);
    await shoot('guide-me-menu-1440-dark-staged.png');
    await closePicker();
    await inPanel(`host.dataset.theme = 'light'; return 1;`);

    // ---- 9. Steps with no control to point at: what the user clicked reaches the model ----
    // The off-mode run left the menu open; close it as the page would.
    await inMain(`(() => { document.getElementById('menu').setAttribute('hidden', ''); document.getElementById('menu-button').setAttribute('aria-expanded', 'false'); return 1; })()`);
    await sendFromComposer({ inPanel, mouseClick }, 'where can I change my name');
    const looseStep = await checkSoon('a step with no ref shows the card with no ring', guide,
      (v) => !!v && typeof v === 'object' && v.instruction.indexOf('Look for your profile settings') === 0 && !v.target && !v.ring, { timeout: RUN_TIMEOUT_MS });
    if (await panelOpen()) {
      await togglePanel(ext, pageUrl);
      await waitUntil(panelOpen, (v) => v === false, { timeout: 3000 });
    }
    await shoot('guide-me-noref-step-1440.png');
    const beforeLooseDone = await requestCount();
    await clickElement('#menu-button');
    await wait(200);
    await clickElement('#profile-item');
    await wait(200);
    await clickElement('#display-name');
    await wait(200);
    await checkSoon('the card keeps the controls clicked, a click on none of them ends the step', guide,
      (v) => !!v && typeof v === 'object' && Array.isArray(v.clicks) && v.clicks.length === 3, { timeout: 3000 });
    const looseNow = await guide();
    await clickBox(looseNow && looseNow.buttons ? looseNow.buttons.done : (looseStep && looseStep.buttons && looseStep.buttons.done));
    await checkSoon('the answer names what was clicked, the field by its label and not its value', () => lastUserOfRequest(beforeLooseDone),
      (v) => typeof v === 'string' && v.indexOf('<guide_step_result how="done">') !== -1
        && v.indexOf('oldest first): button "Menu", menuitem "Profile", textbox "Display name".') !== -1 && v.indexOf('Ada') === -1, { timeout: RUN_TIMEOUT_MS });
    await checkSoon('the next step with no ref replaces the waiting card', guide,
      (v) => !!v && typeof v === 'object' && v.instruction === 'Open your statements from the top bar.', { timeout: RUN_TIMEOUT_MS });
    const beforeStatements = await requestCount();
    const contextBeforeLoad = ext.isolatedContextId(page);
    await clickElement('#statements-link');
    await checkSoon('a click that loads a page answers "Continue" from it, naming the click the old page saw', () => lastUserOfRequest(beforeStatements),
      (v) => typeof v === 'string' && v.indexOf('<user_message>\nContinue\n</user_message>') !== -1 && v.indexOf('<guide_step_result how="navigated">') !== -1
        && v.indexOf('oldest first): link "Statements".') !== -1, { timeout: RUN_TIMEOUT_MS });
    await checkSoon('and the run ends with its reply', lastMessage, (v) => !!v && v.content === 'Those are your statements.', { timeout: RUN_TIMEOUT_MS });
    check('the page that answered is the statements page', ext.isolatedContextId(page) !== contextBeforeLoad && (await inMain('location.search')) === '?statements=1');
  } catch (err) {
    check('the suite ran to the end', false, String(err && err.stack || err));
  } finally {
    await ext.chrome.close();
  }
  return checks;
}
