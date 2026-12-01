// The /compact command in the real panel. A message that is exactly "/compact" never reaches the
// model: the composer empties at once and stays usable, the compacting bubble shows while the
// offscreen document writes the summary, and the reply then says what happened. The chat is
// re-read first, so the divider moves above the last two user turns and the chat-row broadcast that
// follows does not repaint over the reply. The suite also checks the answers for a chat with nothing
// new to fold and for a new chat, and that the skills editor refuses the command's name.
//
// It also reads the token counter's hover title, which says that the counter's size is the last
// request's and its cost is the chat's running total. Without it a total that rises after a
// compaction shrank the request reads as a fault. Against the code before those lines, that check
// fails: the title held only the system + tools estimate.
//
// OpenRouter is stubbed in the offscreen document, and the stub holds the summary until the suite
// releases it, so the bubble and a usable composer can be checked while the compaction runs. The
// panel's run hand-off is swallowed and counted, so a /compact that reached the loop would show.
//
// Checked against the code before the command, where 11 of the 12 checks fail; the one that passes
// checks the offscreen document opened. There "/compact" was saved as a message and started a run,
// the composer stayed disabled, and the skills editor saved a skill called compact.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { waitUntil } from '../lib/cdp.mjs';
import { checkList, startWithExtension } from '../lib/extension.mjs';
import { openPage, panelHelpers, prepareExtension, togglePanel, waitForPanelReady } from '../lib/panelPage.mjs';

const SUMMARY_TEXT = 'The user asked for a weekly report, which the assistant drafted with the weekly-report skill.\n\nSTATUS:\nDone:\n- Drafted the weekly report\nPending:\n- none\nIn progress:\n- none';

export async function run({ extPath, urls }) {
  const pageUrl = urls.qa;
  const shotsDir = process.env.ABCHAT_TEST_SHOTS || '';
  const { checks, check, checkSoon } = checkList();
  const ext = await startWithExtension(extPath, { windowSize: '1400,1000' });
  const { chrome } = ext;
  try {
    const worker = await prepareExtension(ext);
    const seeded = await chrome.evaluate(worker, `(async () => {
      const repo = ABChatShared.panelDataRepo;
      const chat = await repo.createChat({ title: 'Weekly and monthly reports', type: 'chat' });
      const add = (m) => repo.createMessage(chat.id, m, { touchChat: false });
      await add({ role: 'user', content: '/weekly-report', md: '/weekly-report' });
      await add({ role: 'assistant', content: '', md: '', tool_calls: [{ id: 'k1', type: 'function', function: { name: 'skill', arguments: JSON.stringify({ operation: 'read', slug: 'weekly-report' }) } }] });
      await add({ role: 'tool', tool_call_id: 'k1', content: JSON.stringify({ ok: true, operation: 'read', id: 41, title: 'Weekly report', body: 'Step 1. Gather the numbers.' }) });
      const drafted = await add({ role: 'assistant', content: 'Here is the weekly report: revenue rose 4% and two deals closed.', md: 'Here is the weekly report: revenue rose 4% and two deals closed.', usageTotalTokens: 151200, usagePromptTokens: 150000, usageCompletionTokens: 1200, usageCost: 0.021 });
      await add({ role: 'user', content: 'now the monthly one', md: 'now the monthly one' });
      await add({ role: 'assistant', content: 'Here is the monthly report: revenue rose 11% over the month.', md: 'Here is the monthly report: revenue rose 11% over the month.', usageTotalTokens: 153100, usagePromptTokens: 152000, usageCompletionTokens: 1100, usageCost: 0.006 });
      await add({ role: 'user', content: 'and a one-line summary', md: 'and a one-line summary' });
      await add({ role: 'assistant', content: 'Revenue is up 11% this month, led by two new deals.', md: 'Revenue is up 11% this month, led by two new deals.', usageTotalTokens: 62300, usagePromptTokens: 61900, usageCompletionTokens: 400, usageCost: 0.027 });
      const chats = await repo.listChatsMeta();
      return { chatId: chat.id, draftedId: drafted.id, chatCount: Array.isArray(chats) ? chats.length : -1 };
    })()`);

    const offscreenReady = await chrome.evaluate(worker, 'ensureOffscreenDocumentForServiceWorker()');
    const offscreenTarget = offscreenReady === true
      && (await chrome.send('Target.getTargets')).result.targetInfos.find((t) => t.url.indexOf(ext.extId) !== -1 && t.url.endsWith('/offscreen/offscreen.html'));
    check('the offscreen document is open', !!offscreenTarget, offscreenReady);
    const offscreen = await chrome.attach(offscreenTarget.targetId);
    await waitUntil(() => chrome.evaluate(offscreen, `!!(self.ABChatOffscreen && ABChatOffscreen.ready)`), (x) => x === true);
    await chrome.evaluate(offscreen, `(() => {
      window.__summaryCallsForTest = [];
      window.__summaryGatesForTest = [];
      const realFetch = window.fetch.bind(window);
      window.fetch = async function (url, init) {
        if (String(url).indexOf('openrouter.ai/api/v1/chat/completions') === -1) return realFetch(url, init);
        window.__summaryCallsForTest.push(JSON.parse(init.body));
        await new Promise((resolve) => { window.__summaryGatesForTest.push(resolve); });
        return new Response(JSON.stringify({ model: 'stub/small', choices: [{ message: { content: ${JSON.stringify(SUMMARY_TEXT)} } }], usage: { cost: 0.0004 } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      };
      return 1;
    })()`);
    const summaryCalls = () => chrome.evaluate(offscreen, `window.__summaryCallsForTest.length`);
    const releaseSummary = () => chrome.evaluate(offscreen, `(() => { const gates = window.__summaryGatesForTest.splice(0); gates.forEach((g) => g()); return gates.length; })()`);

    const page = await openPage(ext, pageUrl);
    await togglePanel(ext, pageUrl);
    await waitForPanelReady(ext, page);
    const { inPanel, setViewport, clickWhenPresent, mouseClick } = panelHelpers(ext, page);
    const shoot = async (name) => {
      if (!shotsDir) return;
      const shot = await chrome.send('Page.captureScreenshot', { format: 'png' }, page);
      if (shot.result && shot.result.data) writeFileSync(join(shotsDir, name), Buffer.from(shot.result.data, 'base64'));
    };
    await setViewport(1728, 925, 2);

    await inPanel(`const sendForTest = chrome.runtime.sendMessage.bind(chrome.runtime);
      chrome.runtime.sendMessage = function (m, cb) { if (m && m.action === 'agentRunStart') { (window.__runStartsForTest = window.__runStartsForTest || []).push(m.params || {}); if (typeof cb === 'function') cb({ ok: true }); return undefined; } return sendForTest(m, cb); };
      return 1;`);
    const runStarts = () => inPanel(`return (window.__runStartsForTest || []).length;`);

    await clickWhenPresent(`[data-action="select-chat"][data-chat-id="${seeded.chatId}"]`, 'the seeded chat');
    await waitUntil(() => inPanel(`const c = root.getElementById('chat-messages-content'); return !!c && c.textContent.indexOf('led by two new deals') !== -1;`), (x) => x === true);

    // ---- The token counter says what its numbers are ----
    // The system + tools line comes from an estimate worked out after the counter is drawn, so the
    // check waits for all three lines; the first version read the title before it arrived.
    const counterTitle = await checkSoon('the counter\'s title names the last request\'s size and the chat\'s running total, before the system + tools estimate',
      () => inPanel(`const c = root.getElementById('abchat-token-counter'); return c ? { text: c.textContent, title: c.getAttribute('title') || '' } : null;`),
      (x) => !!x && x.title.split('\n')[0] === '62.3k tok is the size of the last request.'
        && x.title.split('\n')[1] === '~$0.05400 is the total spent in this chat so far.'
        && x.title.split('\n').length === 3 && x.title.split('\n')[2].indexOf('System + tools') === 0
        && x.text.indexOf('62.3k') === 0 && x.text.indexOf('~$0.05400') !== -1,
      { timeout: 8000 });
    if (shotsDir && counterTitle) {
      writeFileSync(join(shotsDir, '0-counter-title.txt'), counterTitle.title + '\n');
      const rowBox = await inPanel(`const r = root.querySelector('.input-bottom').getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height };`);
      const crop = await chrome.send('Page.captureScreenshot', { format: 'png', clip: { x: Math.max(0, rowBox.x - 12), y: Math.max(0, rowBox.y - 12), width: rowBox.width + 24, height: rowBox.height + 24, scale: 1 } }, page);
      if (crop.result && crop.result.data) writeFileSync(join(shotsDir, '0-counter-row.png'), Buffer.from(crop.result.data, 'base64'));
    }

    const panelState = () => inPanel(`
      const content = root.getElementById('chat-messages-content');
      const ta = root.querySelector('.chat-textarea');
      const notices = Array.from(root.querySelectorAll('.msg-system-notice')).map((n) => n.textContent.trim());
      const marker = root.querySelector('.compaction-marker');
      let markerBefore = '';
      if (marker) {
        let next = marker.nextElementSibling;
        while (next && !next.textContent.trim()) next = next.nextElementSibling;
        markerBefore = next ? next.textContent.trim().slice(0, 60) : '';
      }
      return {
        text: ta ? ta.value : null,
        disabled: ta ? ta.disabled : null,
        bubble: !!root.getElementById('abchat-compacting-bubble'),
        notices,
        marker: !!marker,
        markerBefore,
        userTexts: Array.from(content.querySelectorAll('.msg-bubble.user')).map((b) => b.textContent.trim())
      };`);

    // ---- /compact folds the chat ----
    await inPanel(`const ta = root.querySelector('.chat-textarea'); ta.value = '/compact'; ta.dispatchEvent(new Event('input', { bubbles: true })); return 1;`);
    await mouseClick('.send-btn');
    const during = await checkSoon('while the summary is written the composer is empty and usable, and the compacting bubble shows',
      panelState, (x) => x.text === '' && x.disabled === false && x.bubble === true);
    check('nothing was sent to the model as a message', (await runStarts()) === 0 && !during.userTexts.some((t) => t === '/compact'), { runStarts: await runStarts(), userTexts: during.userTexts });
    await shoot('1-compacting.png');
    const summaryBody = await waitUntil(() => chrome.evaluate(offscreen, `window.__summaryCallsForTest[0] ? window.__summaryCallsForTest[0].messages[1].content : ''`), (x) => typeof x === 'string' && x.length > 0);
    check('the summarizer is given the first turn and not the last two', summaryBody.indexOf('USER: /weekly-report') !== -1 && summaryBody.indexOf('now the monthly one') === -1 && summaryBody.indexOf('and a one-line summary') === -1, summaryBody.slice(0, 400));

    await releaseSummary();
    const after = await checkSoon('the reply says the chat was condensed, and the divider sits above the last two user turns', panelState,
      (x) => x.bubble === false && x.notices.some((n) => n.indexOf('Condensed the earlier part of this chat') === 0) && x.marker && x.markerBefore.indexOf('now the monthly one') !== -1);
    await shoot('2-condensed.png');
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const later = await panelState();
    check('the reply is still there after the chat-row broadcast settles', later.notices.some((n) => n.indexOf('Condensed the earlier part of this chat') === 0), later.notices);
    const saved = await chrome.evaluate(worker, `(async () => {
      const chat = await ABChatShared.panelDataRepo.getChat(${seeded.chatId});
      return {
        summary: chat.compactionSummary,
        through: chat.compactedThroughMessageId,
        skills: chat.compactionSkillsRead,
        commandSaved: chat.messages.some((m) => m.role === 'user' && String(m.content).trim() === '/compact')
      };
    })()`);
    check('the summary, the divider and the skill read are saved on the chat, and the command is not',
      saved.summary === SUMMARY_TEXT && saved.through === seeded.draftedId && Array.isArray(saved.skills) && saved.skills.length === 1 && saved.skills[0].slug === 'weekly-report' && saved.skills[0].id === 41 && !saved.commandSaved,
      saved);
    check('one summary request, and no run', (await summaryCalls()) === 1 && (await runStarts()) === 0, { summaryCalls: await summaryCalls(), runStarts: await runStarts() });

    // ---- Again, with nothing new to fold ----
    await inPanel(`const ta = root.querySelector('.chat-textarea'); ta.value = '/compact'; ta.dispatchEvent(new Event('input', { bubbles: true })); return 1;`);
    await mouseClick('.send-btn');
    await checkSoon('a second /compact says there is nothing new, with no summary request', async () => {
      const x = await panelState();
      x.summaryCalls = await summaryCalls();
      return x;
    }, (x) => x.notices.some((n) => n.indexOf('Nothing new to condense.') === 0) && x.summaryCalls === 1 && x.text === '');
    await shoot('3-nothing-new.png');

    // ---- Phone width ----
    await setViewport(390, 844, 3);
    const phone = await checkSoon('at phone width the replies wrap inside the panel', () => inPanel(`
      const notices = Array.from(root.querySelectorAll('.msg-system-notice'));
      const content = root.getElementById('chat-messages-content');
      const box = content.getBoundingClientRect();
      return {
        count: notices.length,
        inside: notices.every((n) => { const r = n.getBoundingClientRect(); return r.left >= box.left - 1 && r.right <= box.right + 1; }),
        overflow: document.documentElement.scrollWidth > innerWidth
      };`), (x) => x.count >= 2 && x.inside === true && x.overflow === false);
    if (!phone.inside) check('phone layout detail', false, phone);
    await shoot('4-phone.png');
    await inPanel(`const scroller = root.querySelector('.messages-area'); scroller.scrollTop = scroller.scrollHeight; await sleep(300); return 1;`);
    await shoot('4b-phone-scrolled.png');
    await setViewport(1728, 925, 2);

    // ---- A new chat ----
    // A new chat shows its start screen, which hides the message list, so the answer is a toast.
    // A first version put it in the hidden list, where this check found the text and the user saw
    // nothing; the toast is recorded as it is shown, since its shadow root is closed.
    await clickWhenPresent('[data-action="new-chat"]', 'the new chat button');
    await waitUntil(() => inPanel(`return root.querySelectorAll('.msg-system-notice').length;`), (x) => x === 0);
    await inPanel(`const toast = ABChatContent.ui.toast; const showForTest = toast.show.bind(toast);
      toast.show = function (text, opts) { (window.__toastsForTest = window.__toastsForTest || []).push(String(text)); return showForTest(text, opts); };
      return 1;`);
    await inPanel(`const ta = root.querySelector('.chat-textarea'); ta.value = '/compact'; ta.dispatchEvent(new Event('input', { bubbles: true })); return 1;`);
    await mouseClick('.send-btn');
    await checkSoon('in a new chat /compact says there is nothing yet in a toast, and makes no chat', async () => {
      const x = await panelState();
      x.toasts = await inPanel(`return window.__toastsForTest || [];`);
      x.chatCount = await chrome.evaluate(worker, `(async () => { const chats = await ABChatShared.panelDataRepo.listChatsMeta(); return Array.isArray(chats) ? chats.length : -1; })()`);
      return x;
    }, (x) => x.toasts.some((t) => t.indexOf('Nothing to condense yet.') === 0) && x.chatCount === seeded.chatCount && x.text === '');
    await shoot('5b-new-chat-toast.png');

    // ---- The skills editor refuses the command's name ----
    await clickWhenPresent('[data-action="set-tab"][data-tab="skills"]', 'Manage Skills');
    await clickWhenPresent('[data-action="skill-new"]', 'Add skill');
    await inPanel(`
      root.getElementById('skill-editor-slug').value = 'compact';
      root.getElementById('skill-editor-title-input').value = 'Compact';
      root.getElementById('skill-editor-body').value = '1. Do it.';
      return 1;`);
    await clickWhenPresent('[data-action="skill-editor-save"]', 'Save');
    await checkSoon('the skills editor refuses /compact as a command', async () => {
      const x = await inPanel(`return root.getElementById('skill-editor-error').textContent;`);
      const stored = await chrome.evaluate(worker, `(async () => { const notes = await ABChatShared.panelDataRepo.listNotes('agent'); return notes.filter((n) => (n.tags || []).indexOf('compact') !== -1).length; })()`);
      return { error: x, stored };
    }, (x) => x.error.indexOf('/compact is a built-in command') === 0 && x.stored === 0);
    await shoot('6-skill-editor.png');
  } finally {
    await chrome.close();
  }
  return checks;
}
