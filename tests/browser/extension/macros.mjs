// Macros in the real extension: saved page steps that run without the model, each waiting for
// proof that it worked. The suite seeds three macros on tests/browser/site/macros.html and runs
// them from the panel's Macros tab and from the chat box, through the worker and the offscreen
// runner, and reads the page, the run card and the database after each.
//
// What it covers:
// - A run that types a value asked for at the start, then stops for a yes before a step that saves.
// - Run, Save and Yes ignore a click a page script made (isTrusted false), since the panel's
//   shadow root is open.
// - A message sent to the agent while a macro runs in the tab waits, with a toast.
// - A step that names one of two "Remove" buttons fails without clicking either, and Fix this step
//   offers the sections they sit in. With "in Work address" the run removes that one only.
// - A run that loads a new page carries on in it, and the reloaded panel shows its card.
// - A /command on another site fails with "Open start page and run", which opens the start page in
//   a new tab and finishes the run there, the yes included, leaving the first tab as it was.
// - A failed run's "Let the agent finish" puts a hand-off in a new chat's box and sends nothing.
// - "Save as macro" under a reply builds the steps from the saved chat and saves them.
// - The list and the editor fit a phone-width panel.
// - The editor's steps are a chain of cards, each collapsed to the line the run card shows, with a +
//   before, between and after them. The middle + adds an open Click step there; opening another
//   card closes it and keeps what was typed; Move down takes the open card along; Remove and the
//   chevron work; Back saves nothing.
// - A chat that read a page and saved a note becomes a "Copy text" step for its section and a "Save
//   note" step (tests/browser/site/macros-transcript.html). The run waits for rows that load late,
//   leaves out screen-reader labels and a hidden copy, and saves the section as Markdown. A second
//   run on the same page skips the "...more" that is gone.
// - A copy scrolls its section to load every row (tests/browser/site/macros-scroll.html): a chat
//   log in its own box that loads in pages and draws only the rows near the screen, and comments
//   below the fold that load as the page scrolls. Both scrolls are put back.
// - Lists slow to load more (the same page): a spinner is waited for past the usual 2 seconds, and a
//   copy step set to wait 4 seconds gets a list that shows no sign while it loads.
// - An Ask AI step sends the copied transcript to the helper model (faked in the offscreen
//   document) with no tools and saves the answer as {ai}; the call is in the API log. A model
//   error fails the step, a 503 is tried again, and Stop ends a request still out, each logged once.
// - "Let the agent finish" shows which macro the message finishes above the box, and a freshly
//   loaded panel keeps it. Sending saves the link on the message, and the agent's reply then offers
//   Update macro, whose review screen marks the agent's step and lists the step taken out. For a
//   page that was only slow (macros.html's "Claim offer" shows after 3 seconds), it makes the step
//   wait longer, and the macro then runs.
// - Save as macro on a reply after "yes" starts at the request before it, and "Steps from" changes it.
// - The agent's draft_macro (model faked in the offscreen document): a first draft finds nothing and
//   says to do the task, the task is done with one mistaken click, and the draft that leaves it out
//   opens the review screen by itself when the run ends. The reply offers Review macro, which opens
//   the same draft, and Save stores it.
// - A macro run twice on one page without a reload (tests/browser/site/macros-toggles.html) leaves
//   a box it ticks ticked, one it unticks unticked, a radio it picks picked and a toggle button on,
//   and the second run clicks none of them. The editor shows and saves each click's state.
//
// Set ABCHAT_TEST_SHOTS to a folder to keep screenshots.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { wait, waitUntil } from '../lib/cdp.mjs';
import { checkList, startWithExtension } from '../lib/extension.mjs';
import { openPage, panelHelpers, prepareExtension, reloadPage, togglePanel, waitForPanelReady } from '../lib/panelPage.mjs';

export async function run({ extPath, urls }) {
  const pageUrl = urls.macros;
  const doneUrl = urls.macrosDone;
  const otherOriginUrl = urls.macrosOtherOrigin;
  const origin = new URL(pageUrl).origin;
  const shotsDir = process.env.ABCHAT_TEST_SHOTS || '';
  const { checks, check, checkSoon } = checkList();
  const ext = await startWithExtension(extPath, { windowSize: '1400,1000' });
  const { chrome } = ext;
  try {
    const worker = await prepareExtension(ext);
    const seeded = await chrome.evaluate(worker, `(async () => {
      const repo = ABChatShared.panelDataRepo;
      const origin = ${JSON.stringify(origin)};
      const startUrl = ${JSON.stringify(pageUrl)};
      const phone = await repo.createMacro({
        format: 1, title: 'Update my phone number', slug: 'update-phone', origin, startUrl, askBeforeCommit: true,
        inputs: [{ key: 'phone', label: 'Phone number', default: '0803 555 0100' }],
        steps: [
          { action: 'type', target: { name: 'Phone number', role: 'textbox' }, value: { input: 'phone' } },
          { action: 'click', target: { name: 'Save phone', role: 'button' }, expect: { textAppears: 'Phone number saved' }, commit: true }
        ]
      });
      const address = await repo.createMacro({
        format: 1, title: 'Remove an address', slug: 'remove-address', origin, startUrl, askBeforeCommit: true, inputs: [],
        steps: [{ action: 'click', target: { name: 'Remove', role: 'button' }, expect: { textAppears: 'address removed' } }]
      });
      const review = await repo.createMacro({
        format: 1, title: 'Finish the review', slug: 'finish-review', origin, startUrl, askBeforeCommit: true, inputs: [],
        steps: [
          { action: 'click', target: { name: 'Continue to review', role: 'link' }, expect: { urlIncludes: 'macros-done' } },
          { action: 'click', target: { name: 'Finish review', role: 'button' }, expect: { textAppears: 'Review complete' } }
        ]
      });
      const chat = await repo.createChat({ title: 'Phone update', type: 'chat' });
      const add = (m) => repo.createMessage(chat.id, m, { touchChat: false });
      const call = (id, name, args) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
      const items = [{ ref: 3, role: 'textbox', name: 'Phone number' }, { ref: 4, role: 'button', name: 'Save phone' }];
      await add({ role: 'user', content: 'Update my phone to 0803 555 0177', md: 'Update my phone to 0803 555 0177' });
      await add({ role: 'assistant', content: '', md: '', tool_calls: [call('o1', 'page_observe', {})] });
      await add({ role: 'tool', tool_call_id: 'o1', content: JSON.stringify({ ok: true, page: { url: startUrl }, items }) });
      await add({ role: 'assistant', content: '', md: '', tool_calls: [call('a1', 'page_act', { action: 'type', ref: 3, text: '0803 555 0177' })] });
      await add({ role: 'tool', tool_call_id: 'a1', content: JSON.stringify({ ok: true, effect: 'typed into field', items }) });
      await add({ role: 'assistant', content: '', md: '', tool_calls: [call('a2', 'page_act', { action: 'click', ref: 4 })] });
      await add({ role: 'tool', tool_call_id: 'a2', content: JSON.stringify({ ok: true, effect: 'clicked (synthetic); page reacted', messages: [{ text: 'Phone number saved as 0803 555 0177' }] }) });
      const reply = await add({ role: 'assistant', content: 'Your phone number is saved.', md: 'Your phone number is saved.' });
      return { phone: phone.id, address: address.id, review: review.id, chatId: chat.id, replyId: reply.id };
    })()`);
    check('three macros and a chat are seeded', seeded && seeded.phone && seeded.address && seeded.review && seeded.chatId, seeded);

    // The panel's open state follows the user from tab to tab, so a new page or a reload may
    // already show it, and a toggle there would close it.
    const panelOpenIn = (pageForOpen) => chrome.evaluate(pageForOpen, `!!(ABChatContent.ui.panel && ABChatContent.ui.panel.isPanelOpen())`, ext.isolatedContextId(pageForOpen));
    const ensurePanelOpen = async (pageForOpen, url) => {
      await waitForPanelReady(ext, pageForOpen).catch(() => {});
      if ((await panelOpenIn(pageForOpen)) !== true) await togglePanel(ext, url);
      await waitUntil(() => panelOpenIn(pageForOpen), (x) => x === true, { timeout: 8000 });
      await waitForPanelReady(ext, pageForOpen);
    };
    let page = await openPage(ext, pageUrl);
    await ensurePanelOpen(page, pageUrl);
    let helpers = panelHelpers(ext, page);
    const shoot = async (name) => {
      if (!shotsDir) return;
      // After a reload the panel's "Initialising..." cover fades out, and a shot taken before it
      // has faded shows it faintly over the panel.
      for (let tries = 0; tries < 30; tries++) {
        const coverOpacity = await helpers.inPanel(`const o = root.getElementById('abchat-libs-overlay'); return o ? getComputedStyle(o).opacity : '0';`).catch(() => '0');
        if (coverOpacity === '0') break;
        await wait(100);
      }
      const shot = await chrome.send('Page.captureScreenshot', { format: 'png' }, page);
      if (shot.result && shot.result.data) writeFileSync(join(shotsDir, name), Buffer.from(shot.result.data, 'base64'));
    };
    const inPanel = (body) => helpers.inPanel(body);
    const mouseClick = (selector) => helpers.mouseClick(selector);
    // The editor's cards are collapsed to one line, and only the open one shows its fields, so a
    // check that measures a step's fields opens that step first.
    const openStep = (index) => inPanel(`
      const s = root.querySelector('.macro-step[data-step-index="${index}"]');
      if (!s) return false;
      if (!s.classList.contains('is-open')) s.querySelector('.macro-step-toggle').click();
      const opened = root.querySelector('.macro-step[data-step-index="${index}"]');
      return Boolean(opened && opened.classList.contains('is-open'));`);
    // Scrolls the editor's own box, not the page, so a trusted click lands on the element. An
    // element taller than the box goes to its top instead of its middle: an open card centred at
    // phone width put its own buttons above the box, and the click hit the top bar.
    const scrollEditorTo = (selector, where) => inPanel(`
      const body = root.getElementById('macro-editor-body');
      const el = root.querySelector(${JSON.stringify(selector)});
      if (!body || !el) return false;
      const box = el.getBoundingClientRect();
      const offset = box.top - body.getBoundingClientRect().top;
      const centre = ${JSON.stringify(where)} === 'center' && box.height < body.clientHeight - 24;
      body.scrollTop += centre ? offset - (body.clientHeight - box.height) / 2 : offset - 12;
      return true;`);
    const pageText = (id) => chrome.evaluate(page, `(document.getElementById(${JSON.stringify(id)}) || {}).textContent || ''`);
    const card = () => inPanel(`
      const c = root.getElementById('macro-run-card');
      if (!c) return { missing: true };
      const q = (sel) => c.querySelector(sel);
      return {
        hidden: c.classList.contains('hidden'),
        cls: c.className,
        badge: q('.macro-run-badge') ? q('.macro-run-badge').textContent : '',
        title: q('.macro-run-title') ? q('.macro-run-title').textContent : '',
        question: q('.macro-run-question-text') ? q('.macro-run-question-text').textContent : '',
        steps: Array.from(c.querySelectorAll('.macro-run-step')).map((s) => (s.className.match(/is-(ok|failed|running|waiting|skipped|stopped)/) || [])[1] || ''),
        reason: q('.macro-run-reason') ? q('.macro-run-reason').textContent : '',
        actions: Array.from(c.querySelectorAll('.macro-run-actions [data-action]')).map((b) => b.dataset.action),
        inputs: Array.from(c.querySelectorAll('.macro-run-input')).map((i) => i.value),
        // What shows, since a finished card is drawn whole and hidden or cut to a strip by class.
        visible: getComputedStyle(c).display !== 'none' && c.getBoundingClientRect().height > 0,
        away: c.classList.contains('is-away'),
        stepsVisible: Boolean(q('.macro-run-steps')) && getComputedStyle(q('.macro-run-steps')).display !== 'none',
        summary: q('.macro-run-summary-text') ? q('.macro-run-summary-text').textContent : '',
        when: q('.macro-run-when') ? q('.macro-run-when').textContent : '',
        took: q('.macro-run-took') ? q('.macro-run-took').textContent : '',
        toggle: q('.macro-run-steps-toggle') ? q('.macro-run-steps-toggle').textContent : ''
      };`);
    // The page's toasts from here on, for a page where agentStubs would block the faked agent run.
    const toastCapture = () => inPanel(`
      const toast = ABChatContent.ui.toast;
      if (!toast.__capturedForTest) {
        const showForTest = toast.show.bind(toast);
        toast.show = function (text, opts) { (window.__toastsForTest = window.__toastsForTest || []).push(String(text)); return showForTest(text, opts); };
        toast.__capturedForTest = true;
      }
      window.__toastsForTest = [];
      return 1;`);
    const macroRecord = (id) => chrome.evaluate(worker, `ABChatShared.panelDataRepo.getMacro(${Number(id)})`);
    // Ends the suite when what follows cannot run, naming the checks that failed on the way, which
    // a thrown error would otherwise hide.
    const stopWith = (message) => {
      const failed = checks.filter((c) => !c.ok).map((c) => c.name + ' ' + JSON.stringify(c.detail).slice(0, 300));
      throw new Error(message + (failed.length ? ' Failed before it: ' + failed.join(' | ') : ''));
    };
    const agentStubs = () => inPanel(`
      const sendForTest = chrome.runtime.sendMessage.bind(chrome.runtime);
      chrome.runtime.sendMessage = function (m, cb) { if (m && m.action === 'agentRunStart') { (window.__runStartsForTest = window.__runStartsForTest || []).push(1); if (typeof cb === 'function') cb({ ok: true }); return undefined; } return sendForTest(m, cb); };
      const toast = ABChatContent.ui.toast; const showForTest = toast.show.bind(toast);
      toast.show = function (text, opts) { (window.__toastsForTest = window.__toastsForTest || []).push(String(text)); return showForTest(text, opts); };
      return 1;`);
    await agentStubs();
    await helpers.setViewport(1728, 925, 2);

    // ---- The list ----
    await helpers.showTab('macros');
    const list = await checkSoon('the Macros tab lists the three macros under this site, each with Run',
      () => inPanel(`const rows = Array.from(root.querySelectorAll('#macros-list .macro-row')); return { titles: rows.map((r) => r.querySelector('.macro-row-title').textContent), runs: root.querySelectorAll('#macros-list [data-action="macro-run"]:not([data-open-start])').length, head: (root.querySelector('#macros-list .macro-section-head') || {}).textContent || '' };`),
      (x) => x.titles.length === 3 && x.runs === 3 && x.head.indexOf('On this site') === 0 && x.titles.indexOf('Update my phone number') !== -1);
    await wait(300);
    await shoot('01-list.png');

    // ---- Run asks for its value, then waits for a yes before saving ----
    await inPanel(`root.querySelector('[data-action="macro-run"][data-macro-id="${seeded.phone}"]').click(); return 1;`);
    await wait(600);
    const untrusted = await card();
    check('a Run click a page script made starts nothing', untrusted.hidden === true, untrusted);

    await mouseClick(`[data-action="macro-run"][data-macro-id="${seeded.phone}"]`);
    await checkSoon('Run on a macro with a value shows its form, filled with the default', card,
      (x) => !x.hidden && x.inputs.length === 1 && x.inputs[0] === '0803 555 0100');
    await inPanel(`const i = root.querySelector('#macro-run-card .macro-run-input'); i.value = '0803 555 0199'; return 1;`);
    await shoot('02-run-inputs.png');
    await mouseClick('[data-action="macro-run-start"]');
    const asked = await checkSoon('the run types the value, then stops at the save step and asks', card,
      (x) => x.question.indexOf('Step 2 sends, saves, pays or deletes') === 0 && x.steps[0] === 'ok' && x.badge === 'Waiting for you',
      { timeout: 15000 });
    const typed = await chrome.evaluate(page, `document.getElementById('phone').value`);
    check('the field holds the value from the form, and nothing is saved yet', typed === '0803 555 0199' && (await pageText('phone-status')) === '', { typed, status: await pageText('phone-status') });
    await shoot('03-run-question.png');

    await inPanel(`root.querySelector('[data-action="macro-run-yes"]').click(); return 1;`);
    await wait(800);
    check('a Yes click a page script made does not answer', (await card()).question !== '' && (await pageText('phone-status')) === '', await card());

    // The agent waits while the macro acts in this tab.
    await helpers.showTab('chats');
    await inPanel(`const ta = root.querySelector('.chat-textarea'); ta.value = 'what is on this page?'; ta.dispatchEvent(new Event('input', { bubbles: true })); return 1;`);
    await mouseClick('.send-btn');
    await checkSoon('a message sent while the macro runs waits, with a toast, and starts no agent run',
      () => inPanel(`return { toasts: window.__toastsForTest || [], runs: (window.__runStartsForTest || []).length, text: root.querySelector('.chat-textarea').value };`),
      (x) => x.toasts.some((t) => t.indexOf('A macro is running in this tab') === 0) && x.runs === 0 && x.text === 'what is on this page?');
    await inPanel(`const ta = root.querySelector('.chat-textarea'); ta.value = ''; ta.dispatchEvent(new Event('input', { bubbles: true })); return 1;`);
    await helpers.showTab('macros');

    await mouseClick('[data-action="macro-run-yes"]');
    await checkSoon('after Yes the save step runs and its proof appears', card,
      (x) => x.badge === 'Done' && x.steps.join(',') === 'ok,ok', { timeout: 15000 });
    check('the page saved the typed value', (await pageText('phone-status')) === 'Phone number saved as 0803 555 0199', await pageText('phone-status'));
    const phoneAfter = await macroRecord(seeded.phone);
    check('the run is recorded on the macro', phoneAfter.lastRunStatus === 'ok' && phoneAfter.runCount === 1, { status: phoneAfter.lastRunStatus, count: phoneAfter.runCount });
    // A finished card says what passed, when and how long it took, with its steps folded, since a
    // list cut at its height hid the last steps of a long run, often the one that sent.
    await checkSoon('the finished card folds its steps and says what passed, when, and how long it took', card,
      (x) => x.visible && !x.stepsVisible && x.summary === 'All 2 steps passed' && /^Today \d{1,2}[:.]\d{2}/.test(x.when) && /^took /.test(x.took) && x.toggle === 'Show steps');
    await shoot('04-run-done.png');
    await mouseClick('[data-action="macro-run-toggle-steps"]');
    await checkSoon('Show steps unfolds them', card, (x) => x.stepsVisible && x.steps.join(',') === 'ok,ok' && x.toggle === 'Hide steps');
    await shoot('04b-run-done-steps.png');
    await checkSoon('the list row says when the macro last ran',
      () => inPanel(`const t = root.querySelector('[data-action="macro-edit"][data-macro-id="${seeded.phone}"] .macro-last-when'); return t ? t.textContent : '';`),
      (x) => /^Today \d{1,2}[:.]\d{2}/.test(x));
    // On other tabs a finished run leaves nothing; it was showing over a note being read.
    for (const tabName of ['chats', 'notes']) {
      await helpers.showTab(tabName);
      await checkSoon('a finished run\'s card is not shown on the ' + tabName + ' tab', card, (x) => !x.visible && x.away && !x.hidden);
    }
    await shoot('04c-run-done-notes-tab.png');
    await helpers.showTab('macros');
    await checkSoon('back on Macros the card shows again, still unfolded', card, (x) => x.visible && !x.away && x.stepsVisible);
    await mouseClick('[data-action="macro-run-close"]');
    await checkSoon('Close hides the finished card', card, (x) => x.hidden === true);
    // The tab keeps the run's snapshot for a page that loads mid-run. A closed card came back from
    // it on the next page load for 15 minutes.
    await reloadPage(ext, page);
    await ensurePanelOpen(page, pageUrl);
    helpers = panelHelpers(ext, page);
    await agentStubs();
    await helpers.showTab('macros');
    await wait(1500);
    check('a closed card stays closed when the page loads again', (await card()).hidden === true, await card());

    // ---- Two "Remove" buttons: refused, then fixed with "in" ----
    await mouseClick(`[data-action="macro-run"][data-macro-id="${seeded.address}"]`);
    const ambiguous = await checkSoon('a step that names one of two Remove buttons fails without clicking either', card,
      (x) => x.badge === 'Failed at step 1' && x.reason.indexOf('Found 2 controls named "Remove"') === 0 && x.actions.indexOf('macro-run-fix') !== -1 && x.actions.indexOf('macro-run-handoff') !== -1,
      { timeout: 15000 });
    const bothThere = await chrome.evaluate(page, `document.querySelectorAll('.remove').length`);
    check('both addresses are still on the page', bothThere === 2, bothThere);
    await shoot('05-ambiguous.png');

    await mouseClick('[data-action="macro-run-fix"]');
    const fixing = await checkSoon('Fix this step opens the editor with that step\'s card open and offers the two sections',
      () => inPanel(`const o = root.getElementById('macro-editor-overlay'); return { open: !o.classList.contains('hidden'), focus: !!root.querySelector('.macro-step.is-open[data-step-index="0"]'), chips: Array.from(root.querySelectorAll('[data-action="macro-use-within"]')).map((b) => b.dataset.within) };`),
      (x) => x.open && x.focus && x.chips.indexOf('Home address') !== -1 && x.chips.indexOf('Work address') !== -1);
    await shoot('06-fix-step.png');
    await inPanel(`root.querySelector('[data-action="macro-use-within"][data-within="Work address"]').click(); return 1;`);
    await checkSoon('picking a section fills "In"', () => inPanel(`return root.querySelector('.macro-step[data-step-index="0"] [data-field="within"]').value;`), (x) => x === 'Work address');
    await inPanel(`root.querySelector('[data-action="macro-editor-save"]').click(); return 1;`);
    await wait(600);
    check('a Save click a page script made saves nothing', !((await macroRecord(seeded.address)).steps[0].target.within), (await macroRecord(seeded.address)).steps[0]);
    await mouseClick('[data-action="macro-editor-save"]');
    await checkSoon('Save stores the step with "in Work address" and closes the editor',
      async () => ({ step: (await macroRecord(seeded.address)).steps[0], open: await inPanel(`return !root.getElementById('macro-editor-overlay').classList.contains('hidden');`) }),
      (x) => x.step.target.within === 'Work address' && x.open === false);

    await mouseClick(`[data-action="macro-run"][data-macro-id="${seeded.address}"]`);
    await checkSoon('the fixed step asks first, since Remove deletes', card, (x) => x.question.indexOf('Step 1') === 0, { timeout: 15000 });
    await mouseClick('[data-action="macro-run-yes"]');
    await checkSoon('the run removes the work address only', async () => ({ card: await card(), status: await pageText('address-status'), left: await chrome.evaluate(page, `Array.from(document.querySelectorAll('.remove')).map((b) => b.dataset.which)`) }),
      (x) => x.card.badge === 'Done' && x.status === 'Work address removed' && x.left.join() === 'Home address', { timeout: 15000 });

    // ---- A failed run handed to the agent ----
    // The work address is gone now, so the same step finds nothing once its wait runs out.
    await mouseClick(`[data-action="macro-run"][data-macro-id="${seeded.address}"]`);
    const missing = await checkSoon('a step whose control is gone fails after its wait, naming what it looked for', card,
      (x) => x.badge === 'Failed at step 1' && x.reason === 'Could not find "Remove" on the page in "Work address". One with that name is elsewhere on the page.',
      { timeout: 20000 });
    await shoot('07-not-found.png');
    await mouseClick('[data-action="macro-run-handoff"]');
    const handed = await checkSoon('Let the agent finish opens a new chat with the hand-off in the box, and sends nothing',
      () => inPanel(`return { tab: !root.getElementById('view-chats').classList.contains('hidden'), text: root.querySelector('.chat-textarea').value, runs: (window.__runStartsForTest || []).length };`),
      (x) => x.tab && x.text.indexOf('Remove an address') !== -1 && x.text.indexOf('Could not find "Remove"') !== -1 && x.runs === 0);
    await shoot('08-handoff.png');
    const macroChip = () => inPanel(`const s = root.getElementById('composer-macro-chip'); return s && !s.classList.contains('hidden') ? s.textContent.trim() : '';`);
    await checkSoon('the box shows which macro the message finishes', macroChip, (x) => x === 'Finishing: Remove an address');
    await checkSoon('the new-chat draft in storage holds the hand-off and its link', () => chrome.evaluate(worker, `new Promise((resolve) => chrome.storage.local.get('abchat_input_draft_sync:new', (got) => {
      const d = got['abchat_input_draft_sync:new'] || {};
      resolve({ text: String(d.text || '').slice(0, 40), link: d.macroRepair ? d.macroRepair.link.macroId : null, title: d.macroRepair ? d.macroRepair.title : '' });
    }))`), (x) => x.text.indexOf('I ran my macro "Remove an address"') === 0 && x.link === seeded.address && x.title === 'Remove an address');
    // A reload loads the panel afresh: the hand-off and its link come back from the saved draft, and
    // the message is sent from there. The same tab is reloaded rather than a second one opened,
    // since togglePanel brings the first tab with this address to the front, and a tab left behind
    // it draws nothing and a click there never settles.
    await reloadPage(ext, page);
    await ensurePanelOpen(page, pageUrl);
    helpers = panelHelpers(ext, page);
    await helpers.setViewport(1728, 925, 2);
    await agentStubs();
    await helpers.showTab('chats');
    await checkSoon('a freshly loaded panel has the hand-off in the box and the link to the macro',
      async () => ({ text: await inPanel(`return root.querySelector('.chat-textarea').value;`), chip: await macroChip() }),
      (x) => x.text.indexOf('Remove an address') !== -1 && x.chip === 'Finishing: Remove an address', { timeout: 15000 });
    await checkSoon('the loading cover has faded out after the reload', () => inPanel(`const o = root.getElementById('abchat-libs-overlay'); return o ? getComputedStyle(o).opacity : 'missing';`), (x) => x === '0' || x === 'missing');
    await shoot('08a-handoff-chip.png');
    for (const [width, height, scale, name] of [[390, 844, 3, '08a2-handoff-chip-phone.png'], [820, 1180, 2, '08a3-handoff-chip-tablet.png'], [1440, 900, 1, '08a4-handoff-chip-laptop.png'], [1920, 1080, 1, '08a5-handoff-chip-wide.png']]) {
      await helpers.setViewport(width, height, scale);
      if (width === 390) {
        // One pane at a time: after the reload the Chats tab may open on the chat list, which it
        // did in every run without screenshots. The user then taps New chat, which must still
        // hold the hand-off and its link.
        await helpers.clickWhenPresent('.new-chat-btn[data-action="new-chat"]', 'New chat button');
        await checkSoon('at phone width, New chat after the reload still holds the hand-off and its link',
          async () => ({ text: await inPanel(`return root.querySelector('.chat-textarea').value;`), chip: await macroChip(), pane: await inPanel(`return root.getElementById('view-chats').classList.contains('in-chat');`) }),
          (x) => x.pane && x.text.indexOf('Remove an address') !== -1 && x.chip === 'Finishing: Remove an address');
      }
      await checkSoon('the link label and its x fit the box at ' + width + 'px', () => inPanel(`
        const chip = root.querySelector('#composer-macro-chip .composer-macro-chip'); const bar = root.querySelector('.input-chips-bar');
        if (!chip || !bar) return null; const c = chip.getBoundingClientRect(); const b = bar.getBoundingClientRect();
        return { inside: c.width > 0 && c.right <= b.right + 1 && c.left >= b.left - 1, x: !!chip.querySelector('[data-action="clear-composer-macro-link"]'),
          chip: [Math.round(c.left), Math.round(c.right)], bar: [Math.round(b.left), Math.round(b.right)] };`),
        (x) => !!x && x.inside && x.x);
      await shoot(name);
    }
    await helpers.setViewport(1728, 925, 2);

    // ---- Sending the hand-off links the chat to the macro, and Update macro rewrites it ----
    await mouseClick('.send-btn');
    const handoffSaved = await checkSoon('sending the hand-off saves which macro it finishes on the message, and marks the message', async () => ({
      found: await chrome.evaluate(worker, `(async () => {
        const repo = ABChatShared.panelDataRepo;
        for (const chat of await repo.listChatsMeta()) {
          const found = (await repo.listMessagesByChatId(chat.id)).find((m) => m.role === 'user' && m.macroRepair);
          if (found) return { chatId: chat.id, messageId: found.id, link: found.macroRepair };
        }
        return null;
      })()`),
      chips: await inPanel(`return Array.from(root.querySelectorAll('.m-chip-macro')).map((c) => c.textContent.trim());`),
      runs: await inPanel(`return (window.__runStartsForTest || []).length;`)
    }), (x) => !!x.found && x.found.link.macroId === seeded.address && x.found.link.failedIndex === 0 && x.found.link.failedKind === 'not_found'
      && /^[0-9a-f]{8}-/.test(x.found.link.macroFingerprint) && x.chips.indexOf('Finishing a macro') !== -1 && x.runs === 1);
    if (!handoffSaved || !handoffSaved.found) stopWith('The hand-off message was saved without its macro link, so Update macro cannot be checked.');
    // The agent's work, as a run would have saved it: the button is now called "Clear work address".
    await chrome.evaluate(worker, `(async () => {
      const repo = ABChatShared.panelDataRepo;
      const add = (m) => repo.createMessage(${Number(handoffSaved.found.chatId)}, m, { touchChat: false });
      const call = (id, name, args) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
      await add({ role: 'assistant', content: '', md: '', tool_calls: [call('o9', 'page_observe', { name_filter: 'work address' })] });
      await add({ role: 'tool', tool_call_id: 'o9', content: JSON.stringify({ ok: true, page: { url: ${JSON.stringify(pageUrl)} }, items: [{ ref: 21, role: 'button', name: 'Clear work address' }] }) });
      await add({ role: 'assistant', content: '', md: '', tool_calls: [call('a9', 'page_act', { action: 'click', ref: 21 })] });
      await add({ role: 'tool', tool_call_id: 'a9', content: JSON.stringify({ ok: true, effect: 'clicked (synthetic); page reacted', messages: [{ text: 'Work address cleared' }] }) });
      await add({ role: 'assistant', content: 'The work address is cleared.', md: 'The work address is cleared.' });
      return 1;
    })()`);
    // A fresh page loads the chat from the database, with the agent's messages in it.
    await reloadPage(ext, page);
    await ensurePanelOpen(page, pageUrl);
    helpers = panelHelpers(ext, page);
    await helpers.setViewport(1728, 925, 2);
    await helpers.showTab('chats');
    await helpers.clickWhenPresent(`[data-action="select-chat"][data-chat-id="${handoffSaved.found.chatId}"]`, 'the hand-off chat');
    await checkSoon('the agent\'s reply in that chat offers Update macro in place of Save as macro',
      () => inPanel(`return { update: root.querySelectorAll('[data-action="update-macro"]').length, save: root.querySelectorAll('[data-action="save-as-macro"]').length };`),
      (x) => x.update === 1 && x.save === 0);
    await inPanel(`root.querySelector('[data-action="update-macro"]').click(); return 1;`);
    const updateEditor = () => inPanel(`return {
      heading: root.getElementById('macro-editor-heading').textContent,
      banner: (root.querySelector('.macro-repair-title') || {}).textContent || '',
      removed: Array.from(root.querySelectorAll('.macro-repair-removed li')).map((li) => li.textContent),
      names: Array.from(root.querySelectorAll('.macro-step [data-field="name"]')).map((el) => el.value),
      marks: Array.from(root.querySelectorAll('.macro-step .macro-change-mark')).map((el) => el.textContent),
      overflow: root.getElementById('macro-editor-body').scrollWidth > root.getElementById('macro-editor-body').clientWidth + 1
    };`);
    await checkSoon('Update macro opens the review screen: the agent\'s step marked New, the failed step listed as taken out',
      updateEditor,
      (x) => x.heading === 'Update macro' && x.banner.indexOf('after step 1 failed') !== -1 && x.banner.indexOf('Nothing is saved until you click Save') !== -1
        && x.names.join() === 'Clear work address' && x.marks.join() === 'New'
        && x.removed.length === 1 && x.removed[0].indexOf('Click "Remove" (button) in "Work address"') === 0);
    await shoot('08b-update-macro.png');
    await helpers.setViewport(390, 844, 3);
    await checkSoon('the update banner and marks fit at phone width', updateEditor, (x) => x.marks.join() === 'New' && !x.overflow);
    await shoot('08c-update-macro-phone.png');
    for (const [width, height, scale, name] of [[820, 1180, 2, '08d-update-macro-tablet.png'], [1440, 900, 1, '08e-update-macro-laptop.png'], [1920, 1080, 1, '08f-update-macro-wide.png']]) {
      await helpers.setViewport(width, height, scale);
      await checkSoon('the update banner and marks fit at ' + width + 'px', updateEditor, (x) => x.marks.join() === 'New' && !x.overflow);
      await shoot(name);
    }
    await helpers.setViewport(1728, 925, 2);
    await mouseClick('[data-action="macro-editor-save"]');
    await checkSoon('Save puts the agent\'s step in the macro in place of the failed one',
      () => macroRecord(seeded.address),
      (x) => x.steps.length === 1 && x.steps[0].target.name === 'Clear work address' && x.steps[0].expect && x.steps[0].expect.textAppears === 'Work address cleared');

    // ---- A page that was only slow: Update macro makes the step wait longer ----
    // "Claim offer" shows 3 seconds after "Load offers", and the step waits 1 second for it.
    const offersId = await chrome.evaluate(worker, `ABChatShared.panelDataRepo.createMacro({
      format: 3, title: 'Claim the offer', slug: 'claim-offer', origin: ${JSON.stringify(origin)}, startUrl: ${JSON.stringify(pageUrl)}, askBeforeCommit: true, inputs: [],
      steps: [
        { action: 'click', target: { name: 'Load offers', role: 'button' } },
        { action: 'click', target: { name: 'Claim offer', role: 'button' }, findTimeoutMs: 1000, expect: { textAppears: 'Offer claimed' } }
      ]
    }).then((m) => m.id)`);
    await reloadPage(ext, page);
    await ensurePanelOpen(page, pageUrl);
    helpers = panelHelpers(ext, page);
    await helpers.setViewport(1728, 925, 2);
    await agentStubs();
    await helpers.showTab('macros');
    await checkSoon('the offer macro is listed', () => inPanel(`return !!root.querySelector('#macros-list [data-action="macro-run"][data-macro-id="${offersId}"]');`), (x) => x === true);
    await mouseClick(`[data-action="macro-run"][data-macro-id="${offersId}"]`);
    await checkSoon('the step that waits 1 second fails before the offer shows', card,
      (x) => x.badge === 'Failed at step 2' && x.reason.indexOf('Could not find "Claim offer"') === 0, { timeout: 15000 });
    await mouseClick('[data-action="macro-run-handoff"]');
    await checkSoon('the hand-off for the offer macro is in the box', () => inPanel(`return root.querySelector('.chat-textarea').value;`), (x) => x.indexOf('Claim the offer') !== -1);
    await mouseClick('.send-btn');
    const offerHandoff = await checkSoon('sending it links the chat to the offer macro, failed at step 2 for a control not found', () => chrome.evaluate(worker, `(async () => {
      const repo = ABChatShared.panelDataRepo;
      for (const chat of await repo.listChatsMeta()) {
        const found = (await repo.listMessagesByChatId(chat.id)).find((m) => m.role === 'user' && m.macroRepair && m.macroRepair.macroId === ${Number(offersId)});
        if (found) return { chatId: chat.id, link: found.macroRepair };
      }
      return null;
    })()`), (x) => !!x && x.link.failedIndex === 1 && x.link.failedKind === 'not_found');
    if (!offerHandoff) stopWith('The offer hand-off was saved without its macro link.');
    // The agent did what the macro does: it found "Claim offer", now shown, and clicked it.
    await chrome.evaluate(worker, `(async () => {
      const repo = ABChatShared.panelDataRepo;
      const add = (m) => repo.createMessage(${Number(offerHandoff.chatId)}, m, { touchChat: false });
      const call = (id, name, args) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
      await add({ role: 'assistant', content: '', md: '', tool_calls: [call('o8', 'page_observe', { name_filter: 'offer' })] });
      await add({ role: 'tool', tool_call_id: 'o8', content: JSON.stringify({ ok: true, page: { url: ${JSON.stringify(pageUrl)} }, items: [{ ref: 41, role: 'button', name: 'Claim offer' }] }) });
      await add({ role: 'assistant', content: '', md: '', tool_calls: [call('a8', 'page_act', { action: 'click', ref: 41 })] });
      await add({ role: 'tool', tool_call_id: 'a8', content: JSON.stringify({ ok: true, effect: 'clicked (synthetic); page reacted', messages: [{ text: 'Offer claimed' }] }) });
      await add({ role: 'assistant', content: 'The offer is claimed.', md: 'The offer is claimed.' });
      return 1;
    })()`);
    await reloadPage(ext, page);
    await ensurePanelOpen(page, pageUrl);
    helpers = panelHelpers(ext, page);
    await helpers.setViewport(1728, 925, 2);
    await helpers.showTab('chats');
    await helpers.clickWhenPresent(`[data-action="select-chat"][data-chat-id="${offerHandoff.chatId}"]`, 'the offer hand-off chat');
    await checkSoon('the agent\'s reply offers Update macro', () => inPanel(`return root.querySelectorAll('[data-action="update-macro"]').length;`), (x) => x === 1);
    await inPanel(`root.querySelector('[data-action="update-macro"]').click(); return 1;`);
    await checkSoon('Update macro says the page was slow and step 2 now waits 30 seconds, and marks only that step',
      updateEditor,
      (x) => x.heading === 'Update macro' && x.banner.indexOf('the page was probably slow. Step 2 now waits up to 30 seconds.') !== -1
        && x.names.join() === 'Load offers,Claim offer' && x.marks.join() === 'Changed' && x.removed.length === 0);
    await shoot('08g-update-macro-slow.png');
    await mouseClick('[data-action="macro-editor-save"]');
    await checkSoon('Save stores the longer wait', () => macroRecord(offersId), (x) => !!x && x.steps[1].findTimeoutMs === 30000 && x.steps.length === 2);
    await mouseClick(`[data-action="macro-run"][data-macro-id="${offersId}"]`);
    await checkSoon('the updated macro waits for the offer and claims it', async () => ({ card: await card(), status: await pageText('offer-status') }),
      (x) => x.card.badge === 'Done' && x.status === 'Offer claimed', { timeout: 20000 });

    // ---- A click the page shows nothing for at first ----
    // page_act takes a click that shows nothing within 300 ms as ignored and clicks again with
    // trusted input, which with advanced automation off first waits up to a minute for the
    // permission window. A macro step with proof waits for its proof instead, and sends the trusted
    // click only when the page's text never changed through that wait. Each button on the page logs
    // its clicks with isTrusted.
    const setAutomation = (on) => chrome.evaluate(worker, `new Promise((r) => chrome.storage.local.set({ abchatAutomationEnabled: ${on ? 'true' : 'false'}, abchatAutomationEnabledTs: Date.now() }, () => r(true)))`);
    const clickLog = async () => JSON.parse(await chrome.evaluate(page, 'JSON.stringify(window.__clickLog || [])'));
    const heldIds = await chrome.evaluate(worker, `(async () => {
      const repo = ABChatShared.panelDataRepo;
      const make = (title, slug, steps) => repo.createMacro({ format: 4, title, slug, origin: ${JSON.stringify(origin)}, startUrl: '', askBeforeCommit: true, inputs: [], steps }).then((m) => m.id);
      return {
        deals: await make('Load the deals', 'load-deals', [
          { action: 'click', target: { name: 'Load deals', role: 'button' }, expect: { textAppears: 'Deal ready' } }]),
        codes: await make('Show the code and tip', 'show-code-and-tip', [
          { action: 'click', target: { name: 'Show code', role: 'button' }, expect: { textAppears: 'Code 4417', timeoutMs: 1500 } },
          { action: 'click', target: { name: 'Show tip', role: 'button' }, expect: { textAppears: 'Tip: codes last a day' } }]),
        check: await make('Check the status', 'check-the-status', [
          { action: 'click', target: { name: 'Check status', role: 'button' }, expect: { textAppears: 'Status OK', timeoutMs: 1500 } }])
      };
    })()`);
    await reloadPage(ext, page);
    await ensurePanelOpen(page, pageUrl);
    helpers = panelHelpers(ext, page);
    await helpers.setViewport(1728, 925, 2);
    await agentStubs();
    await helpers.showTab('macros');
    await checkSoon('the three macros for clicks that show nothing at first are listed',
      () => inPanel(`return [${[heldIds.deals, heldIds.codes, heldIds.check].join()}].every((id) => !!root.querySelector('#macros-list [data-action="macro-run"][data-macro-id="' + id + '"]'));`), (x) => x === true);

    // The list keeps its rows while it reloads, and a reload that reads the same rows leaves it
    // alone. It used to show "Loading..." for a database round trip on every reload, which every
    // finished run and every macro saved in any tab causes, and a Run click landing then was lost.
    // Coming back to the tab reloads it too. The watch counts the Run buttons at every change to the
    // list, and the repo's reads tell when the reload is over. Against the old reload this read
    // fewest 0 with "Loading..." shown.
    await inPanel(`const listForWatch = root.getElementById('macros-list');
      const repoForWatch = ABChatShared.panelDataRepo;
      const countForWatch = () => listForWatch.querySelectorAll('[data-action="macro-run"]').length;
      const watch = { fewest: countForWatch(), changes: 0, loading: false, reads: 0, realList: repoForWatch.listMacros };
      watch.observer = new MutationObserver(() => {
        watch.changes++;
        watch.fewest = Math.min(watch.fewest, countForWatch());
        if (/Loading\\.\\.\\./.test(listForWatch.textContent)) watch.loading = true;
      });
      watch.observer.observe(listForWatch, { childList: true, subtree: true });
      repoForWatch.listMacros = function () { return watch.realList.apply(this, arguments).then((rows) => { watch.reads++; return rows; }); };
      window.__macroListWatch = watch;
      return 1;`);
    await helpers.showTab('notes');
    await helpers.showTab('macros');
    // One read for this site's section and one for the others.
    const listWatch = await waitUntil(() => inPanel(`const w = window.__macroListWatch; return { fewest: w.fewest, changes: w.changes, loading: w.loading, reads: w.reads };`), (w) => w.reads >= 2);
    await inPanel(`const w = window.__macroListWatch; w.observer.disconnect(); ABChatShared.panelDataRepo.listMacros = w.realList; return 1;`);
    check('the list keeps its Run buttons on screen while it reloads, with no "Loading..." between',
      listWatch.reads >= 2 && listWatch.fewest >= 3 && !listWatch.loading, listWatch);

    await setAutomation(false);
    const dealsStarted = Date.now();
    await mouseClick(`[data-action="macro-run"][data-macro-id="${heldIds.deals}"]`);
    await checkSoon('with automation off, a click the page answers 2.5 seconds later, showing nothing before, waits for its proof and is sent once',
      async () => ({ card: await card(), status: await pageText('deal-status'), clicks: await clickLog(), ms: Date.now() - dealsStarted }),
      (x) => x.card.badge === 'Done' && x.status === 'Deal ready' && x.clicks.join() === 'load-deals script' && x.ms < 15000, { timeout: 20000 });

    await setAutomation(true);
    const codesStarted = Date.now();
    await mouseClick(`[data-action="macro-run"][data-macro-id="${heldIds.codes}"]`);
    await checkSoon('a page that ignores script clicks gets one trusted click per step once the proof wait saw no change, and the second step waits 2 seconds, not 10',
      async () => ({ card: await card(), status: await pageText('code-status'), clicks: await clickLog(), ms: Date.now() - codesStarted }),
      (x) => x.card.badge === 'Done' && x.status === 'Tip: codes last a day'
        && x.clicks.join() === 'load-deals script,show-code script,show-code trusted,show-tip script,show-tip trusted' && x.ms < 9000, { timeout: 25000 });
    await shoot('08h-trusted-after-wait.png');

    await mouseClick(`[data-action="macro-run"][data-macro-id="${heldIds.check}"]`);
    await checkSoon('a click the page answered late, with no proof, fails without a second click',
      async () => ({ card: await card(), status: await pageText('code-status'), clicks: await clickLog() }),
      (x) => x.card.badge === 'Failed at step 1' && x.card.reason.indexOf('"Status OK"') !== -1 && x.status === 'Checking...'
        && x.clicks.slice(5).join() === 'check-status script', { timeout: 15000 });
    await shoot('08i-no-second-click.png');
    await setAutomation(false);
    // The rest of the suite counts the macros in the list, so these three go.
    await chrome.evaluate(worker, `Promise.all([${[heldIds.deals, heldIds.codes, heldIds.check].join()}].map((id) => ABChatShared.panelDataRepo.deleteMacro(id))).then(() => 1)`);
    await reloadPage(ext, page);
    await ensurePanelOpen(page, pageUrl);
    helpers = panelHelpers(ext, page);
    await helpers.setViewport(1728, 925, 2);
    await agentStubs();
    await helpers.showTab('macros');

    // ---- Save as macro from a reply ----
    await helpers.clickWhenPresent(`[data-action="select-chat"][data-chat-id="${seeded.chatId}"]`, 'the seeded chat');
    await checkSoon('a reply after page steps offers Save as macro',
      () => inPanel(`return root.querySelectorAll('[data-action="save-as-macro"]').length;`), (x) => x === 1);
    await inPanel(`root.querySelector('[data-action="save-as-macro"]').click(); return 1;`);
    const fromReply = await checkSoon('Save as macro opens the editor with the steps, the typed value as a question, and a name and command without the value',
      () => inPanel(`return {
        open: !root.getElementById('macro-editor-overlay').classList.contains('hidden'),
        title: (root.getElementById('macro-ed-title') || {}).value,
        slug: (root.getElementById('macro-ed-slug') || {}).value,
        steps: Array.from(root.querySelectorAll('.macro-step [data-field="action"]')).map((s) => s.value),
        names: Array.from(root.querySelectorAll('.macro-step [data-field="name"]')).map((s) => s.value),
        inputs: Array.from(root.querySelectorAll('.macro-input-row [data-field="default"]')).map((s) => s.value)
      };`),
      (x) => x.open && x.title === 'Update my phone' && x.slug === 'update-my-phone' && x.steps.join() === 'type,click' && x.names.join() === 'Phone number,Save phone' && x.inputs.join() === '0803 555 0177');
    await shoot('09-save-from-reply.png');
    await inPanel(`root.getElementById('macro-ed-slug').value = 'phone-from-chat'; return 1;`);
    await mouseClick('[data-action="macro-editor-save"]');
    await checkSoon('Save stores it, and the list shows five macros (the offer macro is the fifth)',
      async () => ({ saved: await chrome.evaluate(worker, `ABChatShared.panelDataRepo.getMacroBySlug('phone-from-chat').then((s) => s ? { origin: s.origin, steps: s.steps.length, commit: s.steps[1].commit === true } : null)`), rows: await inPanel(`return root.querySelectorAll('#macros-list .macro-row').length;`) }),
      (x) => !!x.saved && x.saved.origin === origin && x.saved.steps === 2 && x.saved.commit && x.rows === 5);

    // ---- Save as macro after the agent asked first ----
    // The agent typed the number, asked "Shall I save it?", and after "yes" looked again and saved.
    const askedChat = await chrome.evaluate(worker, `(async () => {
      const repo = ABChatShared.panelDataRepo;
      const chat = await repo.createChat({ title: 'Phone, asked first', type: 'chat' });
      const add = (m) => repo.createMessage(chat.id, m, { touchChat: false });
      const call = (id, name, args) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
      const items = [{ ref: 3, role: 'textbox', name: 'Phone number' }, { ref: 4, role: 'button', name: 'Save phone' }];
      const request = await add({ role: 'user', content: 'Update my phone to 0803 555 0188', md: 'Update my phone to 0803 555 0188' });
      await add({ role: 'assistant', content: '', md: '', tool_calls: [call('o1', 'page_observe', {})] });
      await add({ role: 'tool', tool_call_id: 'o1', content: JSON.stringify({ ok: true, page: { url: ${JSON.stringify(pageUrl)} }, items }) });
      await add({ role: 'assistant', content: '', md: '', tool_calls: [call('a1', 'page_act', { action: 'type', ref: 3, text: '0803 555 0188' })] });
      await add({ role: 'tool', tool_call_id: 'a1', content: JSON.stringify({ ok: true, effect: 'typed into field', items }) });
      await add({ role: 'assistant', content: 'The number is in. Shall I save it?', md: 'The number is in. Shall I save it?' });
      const yes = await add({ role: 'user', content: 'yes', md: 'yes' });
      await add({ role: 'assistant', content: '', md: '', tool_calls: [call('o2', 'page_observe', {})] });
      await add({ role: 'tool', tool_call_id: 'o2', content: JSON.stringify({ ok: true, page: { url: ${JSON.stringify(pageUrl)} }, items }) });
      await add({ role: 'assistant', content: '', md: '', tool_calls: [call('a2', 'page_act', { action: 'click', ref: 4, confirm: true })] });
      await add({ role: 'tool', tool_call_id: 'a2', content: JSON.stringify({ ok: true, effect: 'clicked (synthetic); page reacted', messages: [{ text: 'Phone number saved as 0803 555 0188' }] }) });
      const reply = await add({ role: 'assistant', content: 'Saved.', md: 'Saved.' });
      return { chatId: chat.id, requestId: request.id, yesId: yes.id, replyId: reply.id };
    })()`);
    // The chat list loads with the panel, so the page is loaded again to list the new chat.
    await reloadPage(ext, page);
    await ensurePanelOpen(page, pageUrl);
    await helpers.setViewport(1728, 925, 2);
    await helpers.showTab('chats');
    await helpers.clickWhenPresent(`[data-action="select-chat"][data-chat-id="${askedChat.chatId}"]`, 'the asked-first chat');
    await checkSoon('the last reply offers Save as macro', () => inPanel(`return !!root.querySelector('[data-action="save-as-macro"][data-message-id="${askedChat.replyId}"]');`), (x) => x === true);
    await inPanel(`root.querySelector('[data-action="save-as-macro"][data-message-id="${askedChat.replyId}"]').click(); return 1;`);
    const fromEditor = () => inPanel(`
      const sel = root.getElementById('macro-ed-from');
      const hint = sel ? sel.parentElement.querySelector('.agent-editor-hint') : null;
      return {
        from: sel ? sel.value : null,
        options: sel ? Array.from(sel.options).map((o) => o.textContent) : [],
        hint: hint ? hint.textContent : '',
        title: (root.getElementById('macro-ed-title') || {}).value,
        steps: Array.from(root.querySelectorAll('.macro-step [data-field="action"]')).map((s) => s.value),
        overflow: root.getElementById('macro-editor-body').scrollWidth > root.getElementById('macro-editor-body').clientWidth + 1
      };`);
    await checkSoon('Save as macro starts at the request, since "yes" answered the agent\'s question, and says so',
      fromEditor,
      (x) => x.from === String(askedChat.requestId) && x.steps.join() === 'type,click' && x.title === 'Update my phone'
        && x.options.join('|') === 'This turn: "yes"|Last 2 turns: "Update my phone to 0803 555 0188"'
        && x.hint.indexOf('answered a question the agent asked') !== -1);
    await shoot('09b-steps-from.png');
    const pickStart = (id) => inPanel(`const sel = root.getElementById('macro-ed-from'); sel.value = ${JSON.stringify(String(id))}; sel.dispatchEvent(new Event('change', { bubbles: true })); return 1;`);
    await pickStart(askedChat.yesId);
    await checkSoon('picking "This turn" builds the steps again from "yes": only the save click, named after "yes"',
      fromEditor, (x) => x.from === String(askedChat.yesId) && x.steps.join() === 'click' && x.title === 'yes');
    await pickStart(askedChat.requestId);
    await checkSoon('picking the request again brings the typing step back', fromEditor,
      (x) => x.from === String(askedChat.requestId) && x.steps.join() === 'type,click' && x.title === 'Update my phone');
    for (const [width, height, scale, name] of [[390, 844, 3, '09c-steps-from-phone.png'], [820, 1180, 2, '09d-steps-from-tablet.png'], [1440, 900, 1, '09e-steps-from-laptop.png'], [1920, 1080, 1, '09f-steps-from-wide.png']]) {
      await helpers.setViewport(width, height, scale);
      await checkSoon('Steps from fits at ' + width + 'px', fromEditor, (x) => x.from === String(askedChat.requestId) && !x.overflow);
      await shoot(name);
    }
    await helpers.setViewport(1728, 925, 2);
    await inPanel(`root.querySelector('[data-action="macro-editor-cancel"]').click(); return 1;`);

    // ---- Phone width ----
    await helpers.setViewport(390, 844, 3);
    const phoneList = await checkSoon('at phone width the rows and their Run buttons fit inside the panel', () => inPanel(`
      const listEl = root.getElementById('macros-list');
      const box = listEl.getBoundingClientRect();
      const rows = Array.from(listEl.querySelectorAll('.macro-row'));
      return {
        rows: rows.length,
        inside: rows.every((r) => { const b = r.querySelector('.macro-run-btn').getBoundingClientRect(); return b.right <= box.right + 1 && b.left >= box.left - 1; }),
        overflow: listEl.scrollWidth > listEl.clientWidth + 1
      };`), (x) => x.rows === 5 && x.inside && !x.overflow);
    // A dot shows only between two items on one line. Checked against the dot drawn inside its item,
    // where a wrapped line started "· Not run yet".
    await checkSoon('at phone width no meta line starts with a dot, and every other dot shows', () => inPanel(`
      const out = { lineStarts: 0, leadingDots: 0, missingDots: 0 };
      root.querySelectorAll('#macros-list .macro-row-meta').forEach((meta) => {
        const m = meta.getBoundingClientRect();
        meta.querySelectorAll('.macro-meta-item').forEach((item) => {
          const i = item.getBoundingClientRect();
          const d = item.querySelector('.macro-dot').getBoundingClientRect();
          const dotShows = d.right > m.left + 0.5 && d.left < m.right - 0.5;
          if (i.left - m.left < 1) { out.lineStarts++; if (dotShows) out.leadingDots++; }
          else if (!dotShows) out.missingDots++;
        });
      });
      return out;`), (x) => x.lineStarts >= 1 && x.leadingDots === 0 && x.missingDots === 0);
    // Macros is already the open tab, so this is the resize path, with no tab click.
    await checkSoon('at phone width the active Macros tab is scrolled into view in the tab row', () => inPanel(`
      const row = root.querySelector('.panel-tabs');
      const tab = row.querySelector('[data-tab="macros"]');
      const r = row.getBoundingClientRect(); const t = tab.getBoundingClientRect();
      return { overflows: row.scrollWidth > row.clientWidth, inside: t.left >= r.left - 1 && t.right <= r.right + 1 };`),
      (x) => x.overflows && x.inside);
    await wait(300);
    await shoot('10-phone-list.png');
    await helpers.clickWhenPresent(`[data-action="macro-edit"][data-macro-id="${seeded.phone}"]`, 'the phone macro');
    // Chrome gives a hidden element back its old scroll offset when it is shown again, so without a
    // reset this editor opened where the last one was left. The first version of this check read
    // the offset before the editor had loaded its macro and passed against that bug.
    await checkSoon('an editor opened from the list starts at the top', () => inPanel(`
      const body = root.getElementById('macro-editor-body');
      return { open: !root.getElementById('macro-editor-overlay').classList.contains('hidden'), title: (root.getElementById('macro-ed-title') || {}).value || '', top: body.scrollTop };`),
      (x) => x.open && x.title === 'Update my phone number' && x.top === 0);
    // The steps as a chain of cards, each collapsed to the line the run card shows for it.
    const flow = () => inPanel(`
      const body = root.getElementById('macro-editor-body');
      const box = body.getBoundingClientRect();
      const steps = Array.from(body.querySelectorAll('.macro-step'));
      const openEl = body.querySelector('.macro-step.is-open');
      return {
        open: steps.map((s) => s.classList.contains('is-open')).join(),
        summaries: steps.map((s) => { const t = s.querySelector('.macro-step-summary-text'); return t && t.getBoundingClientRect().height > 0 ? t.textContent : null; }),
        names: steps.map((s) => s.querySelector('[data-field="name"]').value).join(),
        actions: steps.map((s) => s.querySelector('[data-field="action"]').value).join(),
        adds: Array.from(body.querySelectorAll('.macro-flow-add')).map((b) => b.dataset.insertAt).join(),
        shownFields: steps.map((s) => Array.from(s.querySelectorAll('.stg-input')).filter((f) => f.getBoundingClientRect().width > 0).length),
        openTop: openEl ? Math.round(openEl.getBoundingClientRect().top - box.top) : null,
        height: Math.round(box.height),
        overflow: body.scrollWidth > body.clientWidth + 1
      };`);
    await checkSoon('the editor shows each step as a collapsed card in the run card\'s words, with a + before, between and after them', flow,
      (x) => x.open === 'false,false' && x.summaries[0] === 'Type the Phone number you give into "Phone number" (textbox)'
        && x.summaries[1] === 'Click "Save phone" (button), then wait for "Phone number saved" to appear'
        && x.adds === '0,1,2' && x.shownFields.join() === '0,0' && !x.overflow);
    await scrollEditorTo('.macro-flow', 'start');
    await wait(200);
    await shoot('11a-phone-editor-chain.png');
    await scrollEditorTo('#macro-editor-body [data-action="macro-add-step"][data-insert-at="1"]', 'center');
    await mouseClick('#macro-editor-body [data-action="macro-add-step"][data-insert-at="1"]');
    await checkSoon('the + between the two cards adds an open Click step there, in view, and leaves the others collapsed', flow,
      (x) => x.actions === 'type,click,click' && x.names === 'Phone number,,Save phone' && x.open === 'false,true,false'
        && x.adds === '0,1,2,3' && x.shownFields[1] > 3 && x.openTop >= 0 && x.openTop < x.height - 40 && !x.overflow);
    await shoot('11b-phone-editor-added.png');
    await inPanel(`root.querySelector('.macro-step[data-step-index="1"] [data-field="name"]').value = 'Order history'; return 1;`);
    await scrollEditorTo('.macro-step[data-step-index="0"] .macro-step-summary', 'center');
    await mouseClick('.macro-step[data-step-index="0"] .macro-step-summary');
    await checkSoon('opening another card closes the new one, which keeps its name and sums it up in one line', flow,
      (x) => x.open === 'true,false,false' && x.summaries[1] === 'Click "Order history"' && x.names === 'Phone number,Order history,Save phone' && x.shownFields[0] > 3);
    await checkSoon('at phone width the open card, the + buttons and the editor\'s fields fit inside the panel', () => inPanel(`
      const body = root.getElementById('macro-editor-body');
      const box = body.getBoundingClientRect();
      const parts = Array.from(body.querySelectorAll('.stg-input, .btn-icon, .macro-flow-add, .macro-step-summary'));
      const shown = parts.filter((f) => f.getBoundingClientRect().width > 0);
      return { open: body.querySelectorAll('.macro-step.is-open .stg-input').length, count: shown.length, inside: shown.every((f) => { const r = f.getBoundingClientRect(); return r.right <= box.right + 1 && r.left >= box.left - 1; }), overflow: body.scrollWidth > body.clientWidth + 1 };`),
      (x) => x.open > 3 && x.count > 10 && x.inside && !x.overflow);
    await scrollEditorTo('.macro-step.is-open', 'start');
    await wait(200);
    await shoot('11-phone-editor.png');
    for (const [width, height, scale, name] of [[820, 1180, 2, '11c-editor-tablet.png'], [1440, 900, 1, '11d-editor-laptop.png'], [1920, 1080, 1, '11e-editor-wide.png'], [1728, 925, 2, '11f-editor-macbook.png']]) {
      await helpers.setViewport(width, height, scale);
      await wait(300);
      await scrollEditorTo('.macro-flow', 'start');
      await checkSoon('the chain and the open card fit at ' + width + 'px', flow, (x) => x.open === 'true,false,false' && x.shownFields[0] > 3 && !x.overflow);
      await shoot(name);
    }
    if (shotsDir) {
      // Staged: the theme is switched on the panel's element for this picture only, not in settings.
      await inPanel(`const h = root.getElementById('panel-host'); h.dataset.themeBeforeTest = h.getAttribute('data-theme') || ''; h.setAttribute('data-theme', 'dark'); return 1;`);
      await wait(200);
      await shoot('11g-editor-macbook-dark.png');
      await inPanel(`const h = root.getElementById('panel-host'); if (h.dataset.themeBeforeTest) h.setAttribute('data-theme', h.dataset.themeBeforeTest); else h.removeAttribute('data-theme'); delete h.dataset.themeBeforeTest; return 1;`);
    }
    await helpers.setViewport(390, 844, 3);
    await wait(300);
    await scrollEditorTo('.macro-step.is-open', 'center');
    await mouseClick('.macro-step.is-open [data-action="macro-step-down"]');
    await checkSoon('Move down takes the open card along', flow, (x) => x.actions === 'click,type,click' && x.open === 'false,true,false');
    await mouseClick('.macro-step.is-open [data-action="macro-step-remove"]');
    await checkSoon('Remove takes the open card out and leaves the rest collapsed', flow,
      (x) => x.actions === 'click,click' && x.names === 'Order history,Save phone' && x.open === 'false,false' && x.adds === '0,1,2');
    await scrollEditorTo('.macro-step[data-step-index="1"]', 'center');
    await mouseClick('.macro-step[data-step-index="1"] .macro-step-toggle');
    await checkSoon('the chevron on a collapsed card opens it', flow, (x) => x.open === 'false,true');
    await mouseClick('.macro-step.is-open .macro-step-toggle');
    await checkSoon('the open card\'s chevron closes it', flow, (x) => x.open === 'false,false' && x.shownFields.join() === '0,0');
    await inPanel(`root.querySelector('[data-action="macro-editor-cancel"]').click(); return 1;`);
    check('Back leaves the macro as it was', (await macroRecord(seeded.phone)).steps.length === 2, (await macroRecord(seeded.phone)).steps.length);
    for (const [width, height, scale, name] of [[820, 1180, 2, '12-tablet.png'], [1440, 900, 1, '13-laptop.png'], [1920, 1080, 1, '14-wide.png'], [1728, 925, 2, '15-macbook.png']]) {
      await helpers.setViewport(width, height, scale);
      await wait(300);
      await shoot(name);
    }

    // ---- A run that loads a new page ----
    await mouseClick(`[data-action="macro-run"][data-macro-id="${seeded.review}"]`);
    await waitUntil(() => chrome.evaluate(page, 'location.href'), (x) => typeof x === 'string' && x.indexOf('macros-done') !== -1, { timeout: 15000 });
    await waitUntil(() => chrome.evaluate(page, `typeof window.abchatMainInitNonce === 'string'`, ext.isolatedContextId(page)), (x) => x === true, { timeout: 15000 });
    await ensurePanelOpen(page, doneUrl);
    helpers = panelHelpers(ext, page);
    await checkSoon('the run carries on in the new page, and the reloaded panel shows it finished', async () => ({ card: await card(), done: await pageText('done') }),
      (x) => x.card.badge === 'Done' && x.card.steps.join() === 'ok,ok' && x.done === 'Review complete', { timeout: 20000 });
    await checkSoon('the reloaded panel\'s list shows the run worked',
      () => inPanel(`const btn = root.querySelector('[data-action="macro-edit"][data-macro-id="${seeded.review}"]'); return btn ? btn.textContent : '';`),
      (x) => x.indexOf('Last run worked') !== -1);
    await shoot('16-two-pages.png');

    // ---- A /command on another site ----
    page = await openPage(ext, otherOriginUrl);
    await ensurePanelOpen(page, otherOriginUrl);
    helpers = panelHelpers(ext, page);
    await agentStubs();
    await helpers.showTab('chats');
    await inPanel(`const ta = root.querySelector('.chat-textarea'); ta.value = '/update-phone 0803 555 0123'; ta.dispatchEvent(new Event('input', { bubbles: true })); return 1;`);
    await mouseClick('.send-btn');
    await checkSoon('a /command on another site sends nothing to the agent, empties the box, and offers the start page', async () => ({
      card: await card(),
      text: await inPanel(`return root.querySelector('.chat-textarea').value;`),
      runs: await inPanel(`return (window.__runStartsForTest || []).length;`)
    }), (x) => x.card.reason.indexOf('This macro runs on 127.0.0.1') === 0 && x.card.actions.indexOf('macro-run-open-start') !== -1 && x.text === '' && x.runs === 0, { timeout: 15000 });
    // Typed in Chats, the failure stays there as one line, since it needs the user.
    const strip = () => inPanel(`
      const c = root.getElementById('macro-run-card');
      const isShown = (el) => Boolean(el) && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().width > 0;
      const box = c.getBoundingClientRect();
      const inside = Array.from(c.querySelectorAll('.macro-run-head > *')).every((el) => { const r = el.getBoundingClientRect(); return r.left >= box.left - 1 && r.right <= box.right + 1; });
      return { visible: isShown(c), height: Math.round(box.height), badge: (c.querySelector('.macro-run-badge') || {}).textContent || '',
        details: isShown(c.querySelector('.macro-run-details')), close: isShown(c.querySelector('.macro-run-close')),
        reason: isShown(c.querySelector('.macro-run-reason')), actions: isShown(c.querySelector('.macro-run-actions')), summary: isShown(c.querySelector('.macro-run-summary')),
        inside };`);
    await checkSoon('on Chats, the failed run is one line with Details and Close', strip,
      (x) => x.visible && x.height <= 52 && x.badge === 'Could not run' && x.details && x.close && !x.reason && !x.actions && !x.summary && x.inside);
    await shoot('17-wrong-site-strip.png');
    await helpers.setViewport(390, 844, 3);
    await wait(300);
    await checkSoon('at phone width the strip stays one line inside the panel', strip, (x) => x.visible && x.height <= 52 && x.details && x.close && x.inside);
    await shoot('17a-wrong-site-strip-phone.png');
    await helpers.setViewport(1728, 925, 2);
    await wait(300);
    await mouseClick('.macro-run-details');
    await checkSoon('Details opens Macros with the whole card and its actions', async () => ({ card: await card(), tab: await inPanel(`return !root.getElementById('view-macros').classList.contains('hidden');`) }),
      (x) => x.tab && x.card.visible && !x.card.away && x.card.reason.indexOf('This macro runs on 127.0.0.1') === 0 && x.card.actions.indexOf('macro-run-open-start') !== -1);
    await shoot('17-wrong-site.png');
    // The start page opens in a new tab beside this one, and the run moves there. The yes must come
    // from the new tab, which the worker accepts only when the run moved with the page.
    const wrongSitePage = page;
    const wrongSiteHelpers = helpers;
    const pageTargets = async () => (await chrome.send('Target.getTargets')).result.targetInfos.filter((t) => t.type === 'page');
    const targetsBeforeOpen = new Set((await pageTargets()).map((t) => t.targetId));
    await mouseClick('[data-action="macro-run-open-start"]');
    const openedTarget = await waitUntil(async () => (await pageTargets()).find((t) => !targetsBeforeOpen.has(t.targetId) && t.url.indexOf(origin) === 0) || null,
      (x) => Boolean(x), { timeout: 15000 });
    page = await chrome.attach(openedTarget.targetId);
    await chrome.send('Runtime.enable', {}, page);
    await waitUntil(() => chrome.evaluate(page, `typeof window.abchatMainInitNonce === 'string'`, ext.isolatedContextId(page)), (x) => x === true, { timeout: 15000 });
    await checkSoon('Open start page and run opens a new tab, and the tab it was clicked in stays on its page with no card', async () => ({
      at: await chrome.evaluate(wrongSitePage, 'location.href'),
      oldCard: await wrongSiteHelpers.inPanel(`return root.getElementById('macro-run-card').className;`),
      active: await chrome.evaluate(worker, `chrome.tabs.query({ active: true, lastFocusedWindow: true }).then((tabs) => (tabs[0] && tabs[0].url) || '')`)
    }), (x) => x.at === otherOriginUrl && /\bhidden\b/.test(x.oldCard) && x.active.indexOf(origin) === 0, { timeout: 10000 });
    await ensurePanelOpen(page, pageUrl);
    helpers = panelHelpers(ext, page);
    await checkSoon('the start page loads in the new tab and the run asks before saving there', card,
      (x) => x.question.indexOf('Step 2') === 0, { timeout: 20000 });
    await mouseClick('[data-action="macro-run-yes"]');
    await checkSoon('the run finishes on the start page with the value typed after the command', async () => ({ card: await card(), status: await pageText('phone-status') }),
      (x) => x.card.badge === 'Done' && x.status === 'Phone number saved as 0803 555 0123', { timeout: 15000 });
    await shoot('18-open-start-done.png');

    // ---- Copy a section as Markdown and save it as a note ----
    // The chat below has the shape of a real one that saved a YouTube transcript as a note: two
    // clicks, a page read, and a note the AI wrote from what it read.
    const transcriptUrl = urls.macrosTranscript;
    const transcriptSeed = await chrome.evaluate(worker, `(async () => {
      const repo = ABChatShared.panelDataRepo;
      const page = ${JSON.stringify(transcriptUrl)};
      const call = (id, name, args) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
      const row = (time, words) => '<div><span>' + time + '</span><span>' + time + ' seconds</span><span>' + words + '</span></div>';
      const readText = 'Page Title: (3) Pasta night basics\\nPage URL: ' + page + '\\n\\n<body><main><h1>Pasta night basics</h1><p>A short lesson on cooking dried pasta well.</p></main><aside><div><div><h2>Transcript</h2></div><div>' +
        '<h3>Chapter 1: Water</h3>' + row('0:00', 'Fill a big pot with water. [music]') + row('0:07', 'Bring it to a rolling boil.') +
        '<h3>Chapter 2: Salt</h3>' + row('0:15', 'Add salt, about 2 tbsp *per* pot.') + row('0:24', 'Taste the water before the pasta goes in.') +
        '</div></div><div><h2>Comments <span>12</span></h2><p>Great lesson, thanks.</p></div></aside></body>';
      const note = 'Source: ' + page + '\\n\\n## Chapter 1: Water\\n[0:00] Fill a big pot with water.\\n[0:07] Bring it to a rolling boil.\\n\\n## Chapter 2: Salt\\n[0:15] Add salt, about 2 tbsp per pot.\\n[0:24] Taste the water before the pasta goes in.\\n';
      const chat = await repo.createChat({ title: 'Save transcript', type: 'chat' });
      const add = (m) => repo.createMessage(chat.id, m, { touchChat: false });
      await add({ role: 'user', content: 'save the transcript as a note', md: 'save the transcript as a note' });
      await add({ role: 'assistant', content: '', md: '', tool_calls: [call('o1', 'page_observe', { name_filter: 'Show transcript|more' })] });
      await add({ role: 'tool', tool_call_id: 'o1', content: JSON.stringify({ ok: true, page: { url: page }, items: [{ ref: 4, role: 'button', name: '...more' }] }) });
      await add({ role: 'assistant', content: '', md: '', tool_calls: [call('a1', 'page_act', { action: 'click', ref: 4 })] });
      await add({ role: 'tool', tool_call_id: 'a1', content: JSON.stringify({ ok: true, effect: 'clicked (synthetic); page reacted', page: { url: page }, items: [{ ref: 9, role: 'button', name: 'Show transcript', new: true }] }) });
      await add({ role: 'assistant', content: '', md: '', tool_calls: [call('a2', 'page_act', { action: 'click', ref: 9 })] });
      await add({ role: 'tool', tool_call_id: 'a2', content: JSON.stringify({ ok: true, effect: 'clicked (synthetic); page reacted', page: { url: page } }) });
      await add({ role: 'assistant', content: '', md: '', tool_calls: [call('p1', 'page_read', { mode: 'content' })] });
      await add({ role: 'tool', tool_call_id: 'p1', content: JSON.stringify({ ok: true, mode: 'content', text: readText }) });
      await add({ role: 'assistant', content: '', md: '', tool_calls: [call('w1', 'write', { type: 'note', title: 'Transcript: Pasta night basics (Chef Ada)', content: note })] });
      await add({ role: 'tool', tool_call_id: 'w1', content: JSON.stringify({ ok: true, id: 900, type: 'note' }) });
      await add({ role: 'assistant', content: 'I saved the transcript as a note.', md: 'I saved the transcript as a note.' });
      // A turn that only read the page and saved a note, with no click, offers Save as macro too.
      const readOnly = await repo.createChat({ title: 'Read and save', type: 'chat' });
      const addReadOnly = (m) => repo.createMessage(readOnly.id, m, { touchChat: false });
      await addReadOnly({ role: 'user', content: 'save this page as a note', md: 'save this page as a note' });
      await addReadOnly({ role: 'assistant', content: '', md: '', tool_calls: [call('p2', 'page_read', { mode: 'content' })] });
      await addReadOnly({ role: 'tool', tool_call_id: 'p2', content: JSON.stringify({ ok: true, mode: 'content', text: readText }) });
      await addReadOnly({ role: 'assistant', content: '', md: '', tool_calls: [call('w2', 'write', { type: 'note', title: 'Pasta night basics', content: note })] });
      await addReadOnly({ role: 'tool', tool_call_id: 'w2', content: JSON.stringify({ ok: true, id: 901, type: 'note' }) });
      await addReadOnly({ role: 'assistant', content: 'Saved.', md: 'Saved.' });
      return { chatId: chat.id, readOnlyChatId: readOnly.id };
    })()`);
    check('a transcript chat and a read-only chat are seeded', transcriptSeed && transcriptSeed.chatId && transcriptSeed.readOnlyChatId, transcriptSeed);
    page = await openPage(ext, transcriptUrl);
    await ensurePanelOpen(page, transcriptUrl);
    helpers = panelHelpers(ext, page);
    await helpers.showTab('chats');
    await helpers.clickWhenPresent(`[data-action="select-chat"][data-chat-id="${transcriptSeed.readOnlyChatId}"]`, 'the read-only chat');
    await checkSoon('a reply that read the page and saved a note, with no click, offers Save as macro',
      () => inPanel(`return root.querySelectorAll('[data-action="save-as-macro"]').length;`), (x) => x === 1);
    await helpers.clickWhenPresent(`[data-action="select-chat"][data-chat-id="${transcriptSeed.chatId}"]`, 'the transcript chat');
    await checkSoon('the transcript reply offers Save as macro', () => inPanel(`return root.querySelectorAll('[data-action="save-as-macro"]').length;`), (x) => x === 1);
    await inPanel(`root.querySelector('[data-action="save-as-macro"]').click(); return 1;`);
    await checkSoon('Save as macro turns the page read and the note into a copy of "Transcript" and a note step, skips "...more" when absent, and leaves the start page empty',
      () => inPanel(`
        const steps = Array.from(root.querySelectorAll('.macro-step'));
        const field = (step, name) => { const el = step.querySelector('[data-field="' + name + '"]'); return el ? (el.type === 'checkbox' ? el.checked : el.value) : null; };
        return {
          open: !root.getElementById('macro-editor-overlay').classList.contains('hidden'),
          start: (root.getElementById('macro-ed-start') || {}).value,
          problems: !!root.querySelector('.macro-problems'),
          actions: steps.map((s) => field(s, 'action')),
          names: steps.map((s) => field(s, 'name')),
          optional: steps.map((s) => field(s, 'optional')),
          from: field(steps[2], 'from'),
          noteTitle: field(steps[3], 'noteTitle'),
          noteBody: field(steps[3], 'noteBody')
        };`),
      (x) => x.open && x.start === '' && !x.problems && x.actions.join() === 'click,click,copy,note' && x.names[0] === '...more' && x.names[1] === 'Show transcript'
        && x.optional[0] === true && x.optional[1] === false && x.from === 'Transcript' && x.noteTitle === 'Transcript: {page title} (Chef Ada)' && x.noteBody === 'Source: {page url}\n\n{copied}');
    await openStep(3);
    await inPanel(`const s = root.querySelector('.macro-step[data-step-index="2"]'); if (s) root.getElementById('macro-editor-body').scrollTop = s.offsetTop - 12; return 1;`);
    await wait(300);
    await shoot('19-copy-note-editor.png');
    await helpers.setViewport(390, 844, 3);
    await checkSoon('at phone width the note step\'s fields fit inside the panel', () => inPanel(`
      const body = root.getElementById('macro-editor-body');
      const box = body.getBoundingClientRect();
      const fields = Array.from(body.querySelectorAll('.macro-step[data-step-index="3"] .stg-input'));
      return { count: fields.length, inside: fields.every((f) => { const r = f.getBoundingClientRect(); return r.right <= box.right + 1 && r.left >= box.left - 1; }), overflow: body.scrollWidth > body.clientWidth + 1 };`),
      (x) => x.count === 3 && x.inside && !x.overflow);
    await inPanel(`const s = root.querySelector('.macro-step[data-step-index="2"]'); if (s) root.getElementById('macro-editor-body').scrollTop = s.offsetTop - 12; return 1;`);
    await wait(300);
    await shoot('20-copy-note-editor-phone.png');
    for (const [width, height, scale, name] of [[820, 1180, 2, '20b-copy-note-tablet.png'], [1440, 900, 1, '20c-copy-note-laptop.png'], [1920, 1080, 1, '20d-copy-note-wide.png'], [1728, 925, 2, '20e-copy-note-macbook.png']]) {
      await helpers.setViewport(width, height, scale);
      await wait(300);
      await inPanel(`const s = root.querySelector('.macro-step[data-step-index="2"]'); if (s) root.getElementById('macro-editor-body').scrollTop = s.offsetTop - 12; return 1;`);
      await wait(200);
      await shoot(name);
    }
    await mouseClick('[data-action="macro-editor-save"]');
    const savedCopy = await checkSoon('Save stores the copy and note steps with no start page',
      () => chrome.evaluate(worker, `ABChatShared.panelDataRepo.getMacroBySlug('save-the-transcript-as-a-note').then((m) => m ? { id: m.id, format: m.format, startUrl: m.startUrl, steps: m.steps } : null)`),
      (x) => !!x && x.format === 9 && x.startUrl === '' && x.steps.map((s) => s.action).join() === 'click,click,copy,note' && x.steps[2].from === 'Transcript' && x.steps[0].optional === true);

    const noteBodyWanted = 'Source: ' + transcriptUrl + '\n\n## Transcript\n\n### Chapter 1: Water\n\n0:00 Fill a big pot with water. [music]\n\n0:07 Bring it to a rolling boil.\n\n### Chapter 2: Salt\n\n0:15 Add salt, about 2 tbsp \\*per\\* pot.\n\n0:24 Taste the water before the pasta goes in.';
    const transcriptNotes = () => chrome.evaluate(worker, `ABChatShared.panelDataRepo.listNotes().then((notes) => notes.filter((n) => n.title === 'Transcript: Pasta night basics (Chef Ada)').map((n) => ({ body: n.body, noteType: n.noteType })))`);
    await helpers.showTab('macros');
    // Save closes the editor and loads the list again, so the row is waited for before the click.
    await checkSoon('the list shows the saved macro with Run, since it runs on any page of this site',
      () => inPanel(`const b = root.querySelector('#macros-list [data-action="macro-run"][data-macro-id="${savedCopy.id}"]'); return b ? { open: b.dataset.openStart || '', label: b.textContent.trim(), editorOpen: !root.getElementById('macro-editor-overlay').classList.contains('hidden') } : null;`),
      (x) => !!x && x.open === '' && x.label === 'Run' && !x.editorOpen);
    await mouseClick(`[data-action="macro-run"][data-macro-id="${savedCopy.id}"]`);
    const copyRun = await checkSoon('the run opens the transcript, waits for both batches of rows, and saves them as a note', async () => ({ card: await card(), notes: await transcriptNotes() }),
      (x) => x.card.badge === 'Done' && x.card.steps.join() === 'ok,ok,ok,ok' && x.notes.length === 1, { timeout: 30000 });
    check('the note holds the section as Markdown: headings, each time beside its words, no screen-reader labels, no stale copy, no comments',
      copyRun.notes.length === 1 && copyRun.notes[0].body === noteBodyWanted && copyRun.notes[0].noteType === 'user', copyRun.notes[0]);
    await checkSoon('the run card says how much it copied and which note it saved',
      () => inPanel(`return Array.from(root.querySelectorAll('#macro-run-card .macro-run-detail')).map((d) => d.textContent);`),
      (x) => x.some((d) => /^Copied \d+ characters\.$/.test(d)) && x.indexOf('Saved the note "Transcript: Pasta night basics (Chef Ada)".') !== -1);
    await shoot('21-copy-note-run.png');
    await mouseClick(`[data-action="macro-run"][data-macro-id="${savedCopy.id}"]`);
    await checkSoon('a second run on the same page skips "...more", which is gone, and saves a second note', async () => ({ card: await card(), notes: await transcriptNotes() }),
      (x) => x.card.badge === 'Done' && x.card.steps.join() === 'skipped,ok,ok,ok' && x.notes.length === 2 && x.notes.every((n) => n.body === noteBodyWanted), { timeout: 30000 });
    await shoot('22-copy-note-second-run.png');

    // ---- An Ask AI step sends the copied section to the helper model ----
    // The model is faked in the offscreen document, where the runner makes the call.
    const AI_SUMMARY = 'Boil plenty of water, salt it well, and taste it before the pasta goes in.';
    await chrome.evaluate(worker, 'ensureOffscreenDocumentForServiceWorker()');
    const offscreenTarget = (await chrome.send('Target.getTargets')).result.targetInfos.find((t) => t.url.indexOf(ext.extId) !== -1 && t.url.endsWith('/offscreen/offscreen.html'));
    const offscreen = await chrome.attach(offscreenTarget.targetId);
    await chrome.evaluate(offscreen, `(() => {
      window.__aiCallsForTest = [];
      const realFetch = window.fetch.bind(window);
      window.fetch = async function (url, init) {
        if (String(url).indexOf('openrouter.ai/api/v1/chat/completions') === -1) return realFetch(url, init);
        window.__aiCallsForTest.push(JSON.parse(init.body));
        const mode = window.__aiModeForTest || 'ok';
        if (mode === 'fail400') return new Response(JSON.stringify({ error: { message: 'The model is not available.' } }), { status: 400, headers: { 'Content-Type': 'application/json' } });
        if (mode === 'retry503') { window.__aiModeForTest = 'ok'; return new Response('{}', { status: 503, headers: { 'Content-Type': 'application/json' } }); }
        if (mode === 'hang') {
          return new Promise((resolve, reject) => {
            const signal = init && init.signal;
            if (signal) signal.addEventListener('abort', () => reject(new DOMException('The operation was aborted.', 'AbortError')), { once: true });
          });
        }
        return new Response(JSON.stringify({ model: 'stub/helper', choices: [{ message: { content: ${JSON.stringify(AI_SUMMARY)} } }], usage: { cost: 0.0004 } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      };
      return 1;
    })()`);
    const aiMacroId = await chrome.evaluate(worker, `ABChatShared.panelDataRepo.createMacro({
      format: 3, title: 'Summarize the transcript', slug: 'summarize-transcript', origin: ${JSON.stringify(new URL(transcriptUrl).origin)}, startUrl: '', askBeforeCommit: true, inputs: [],
      steps: [{ action: 'copy', from: 'Transcript' }, { action: 'ai', prompt: 'Summarize {page title} in one line' }, { action: 'note', title: 'Summary: {page title}', body: '{ai}\\n\\nSource: {page url}' }]
    }).then((m) => m.id)`);
    const expectedAiModel = await chrome.evaluate(worker, `new Promise((resolve) => chrome.storage.local.get(ABChatShared.secondaryModels.STORAGE_KEYS.cheap, (got) => {
      const model = ABChatShared.secondaryModels.cheapModel(got[ABChatShared.secondaryModels.STORAGE_KEYS.cheap]);
      resolve({ model, reasoning: ABChatShared.secondaryModels.applyDefaultReasoning({ model }).reasoning || null });
    }))`);
    await helpers.showTab('macros');
    await checkSoon('the list marks the macro that uses AI',
      () => inPanel(`const b = root.querySelector('#macros-list [data-action="macro-run"][data-macro-id="${aiMacroId}"]'); const row = b && b.closest('.macro-row'); return row ? (row.querySelector('.macro-ai-mark') || {}).textContent || '' : null;`),
      (x) => x === 'Uses AI');
    await mouseClick(`[data-action="macro-run"][data-macro-id="${aiMacroId}"]`);
    const aiRun = await checkSoon('the run copies the transcript, sends it to the helper model, and saves the answer as the note', async () => ({
      card: await card(),
      notes: await chrome.evaluate(worker, `ABChatShared.panelDataRepo.listNotes().then((notes) => notes.filter((n) => n.title === 'Summary: Pasta night basics').map((n) => n.body))`),
      calls: await chrome.evaluate(offscreen, `window.__aiCallsForTest`),
      details: await inPanel(`return Array.from(root.querySelectorAll('#macro-run-card .macro-run-detail')).map((d) => d.textContent);`)
    }), (x) => x.card.badge === 'Done' && x.notes.length === 1, { timeout: 30000 });
    const aiCall = aiRun.calls[0] || {};
    const aiUser = String(((aiCall.messages || [])[1] || {}).content || '');
    check('the note holds the model\'s answer and the page address', aiRun.notes[0] === AI_SUMMARY + '\n\nSource: ' + transcriptUrl, aiRun.notes);
    check('one request went to the helper model, with no tools, reasoning as the helper settings say, the instruction filled in and the copied Markdown inside it',
      aiRun.calls.length === 1 && aiCall.model === expectedAiModel.model && !('tools' in aiCall) && JSON.stringify(aiCall.reasoning || null) === JSON.stringify(expectedAiModel.reasoning)
        && aiUser.indexOf('Instruction: Summarize Pasta night basics in one line') === 0 && aiUser.indexOf('<copied_text>\n## Transcript') !== -1 && aiUser.indexOf('0:00 Fill a big pot with water.') !== -1,
      { model: aiCall.model, expected: expectedAiModel, start: aiUser.slice(0, 160) });
    check('the card says what the AI wrote, with which model and for how much', aiRun.details.indexOf('Wrote ' + AI_SUMMARY.length + ' characters with stub/helper for $0.0004.') !== -1, aiRun.details);
    await checkSoon('the call is in the API log as a macro AI request',
      () => chrome.evaluate(worker, `ABChatContent.apiLogger.getLogs(5, 0).then((logs) => logs.filter((l) => l.requestType === 'macro-ai').map((l) => ({ status: l.status, model: l.model })))`),
      (x) => Array.isArray(x) && x.length === 1 && x[0].status === 'success' && x[0].model === 'stub/helper');
    await shoot('22b-ai-run.png');
    await inPanel(`root.querySelector('[data-action="macro-edit"][data-macro-id="${aiMacroId}"]').click(); return 1;`);
    await checkSoon('the editor shows the Ask AI step with its instruction and the helper model',
      () => inPanel(`const s = root.querySelector('.macro-step[data-step-index="1"]'); return s ? { action: s.querySelector('[data-field="action"]').value, prompt: s.querySelector('[data-field="aiPrompt"]').value, model: s.querySelector('[data-field="aiModel"]').value } : null;`),
      (x) => !!x && x.action === 'ai' && x.prompt === 'Summarize {page title} in one line' && x.model === '');
    await openStep(1);
    await shoot('22c-ai-editor.png');
    await helpers.setViewport(390, 844, 3);
    await inPanel(`const s = root.querySelector('.macro-step[data-step-index="1"]'); if (s) root.getElementById('macro-editor-body').scrollTop = s.offsetTop - 12; return 1;`);
    await checkSoon('the Ask AI fields fit at phone width, with the whole Model label showing', () => inPanel(`
      const body = root.getElementById('macro-editor-body'); const box = body.getBoundingClientRect();
      const fields = Array.from(body.querySelectorAll('.macro-step[data-step-index="1"] .stg-input'));
      const select = body.querySelector('.macro-step[data-step-index="1"] [data-field="aiModel"]');
      const probe = document.createElement('span'); probe.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap;font:' + getComputedStyle(select).font;
      probe.textContent = select.options[select.selectedIndex].text; root.appendChild(probe); const label = probe.getBoundingClientRect().width; probe.remove();
      return { count: fields.length, inside: fields.every((f) => { const r = f.getBoundingClientRect(); return r.right <= box.right + 1 && r.left >= box.left - 1; }), overflow: body.scrollWidth > body.clientWidth + 1, labelFits: label + 36 <= select.clientWidth };`),
      (x) => x.count === 3 && x.inside && !x.overflow && x.labelFits);
    await shoot('22d-ai-editor-phone.png');
    const aiNotes = () => chrome.evaluate(worker, `ABChatShared.panelDataRepo.listNotes().then((notes) => notes.filter((n) => n.title === 'Summary: Pasta night basics').length)`);
    const aiLogs = () => chrome.evaluate(worker, `ABChatContent.apiLogger.getLogs(20, 0).then((logs) => logs.filter((l) => l.requestType === 'macro-ai').map((l) => ({ status: l.status, error: l.errorMessage || '', at: l.timestamp })))`);
    const aiCalls = () => chrome.evaluate(offscreen, `window.__aiCallsForTest.length`);
    const setAiMode = (mode) => chrome.evaluate(offscreen, `window.__aiModeForTest = ${JSON.stringify(mode)}; 1`);
    for (const [width, height, scale, name] of [[820, 1180, 2, '22e-ai-editor-tablet.png'], [1440, 900, 1, '22f-ai-editor-laptop.png'], [1920, 1080, 1, '22g-ai-editor-wide.png']]) {
      await helpers.setViewport(width, height, scale);
      await wait(300);
      await inPanel(`const s = root.querySelector('.macro-step[data-step-index="1"]'); if (s) root.getElementById('macro-editor-body').scrollTop = s.offsetTop - 12; return 1;`);
      await checkSoon('the Model choice shows its whole label at ' + width + 'px', () => inPanel(`
        const select = root.querySelector('.macro-step[data-step-index="1"] [data-field="aiModel"]');
        const probe = document.createElement('span'); probe.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap;font:' + getComputedStyle(select).font;
        probe.textContent = select.options[select.selectedIndex].text; root.appendChild(probe); const label = probe.getBoundingClientRect().width; probe.remove();
        return { label, width: select.clientWidth };`), (x) => x.label + 36 <= x.width);
      await shoot(name);
    }
    await helpers.setViewport(1728, 925, 2);
    await inPanel(`root.querySelector('[data-action="macro-editor-cancel"]').click(); return 1;`);

    // ---- An Ask AI step that fails, is tried again, or is stopped ----
    const aiRow = () => inPanel(`const b = root.querySelector('#macros-list [data-action="macro-run"][data-macro-id="${aiMacroId}"]'); return b ? b.closest('.macro-row').textContent : '';`);
    const runAiMacro = async (lastRunText) => {
      await checkSoon('the list shows the AI macro\'s last run before it runs again', aiRow, (x) => x.indexOf(lastRunText) !== -1);
      await wait(300);
      await mouseClick(`[data-action="macro-run"][data-macro-id="${aiMacroId}"]`);
    };
    await setAiMode('fail400');
    await runAiMacro('Last run worked');
    await checkSoon('a model error fails the Ask AI step with the reason, and saves no note', async () => ({ card: await card(), notes: await aiNotes(), logs: await aiLogs() }),
      (x) => x.card.badge === 'Failed at step 2' && x.card.reason.indexOf('The AI refused the request: The model is not available.') === 0 && x.notes === 1, { timeout: 20000 });
    await checkSoon('the failed call is in the API log as an error', aiLogs, (x) => x.length === 2 && x[0].status === 'error' && x[0].error === 'The model is not available.');
    await shoot('22h-ai-failed.png');
    await setAiMode('retry503');
    const callsBeforeRetry = await aiCalls();
    await runAiMacro('Last run failed');
    const retried = await checkSoon('a busy model (503) is tried again, and the second answer is saved', async () => ({ card: await card(), notes: await aiNotes(), calls: await aiCalls(), logs: await aiLogs() }),
      (x) => x.card.badge === 'Done' && x.notes === 2, { timeout: 20000 });
    check('the retry sent two requests', retried.calls - callsBeforeRetry === 2, { calls: retried.calls - callsBeforeRetry });
    await checkSoon('the retried call is logged once, as a success', aiLogs, (x) => x.length === 3 && x[0].status === 'success');
    await setAiMode('hang');
    await runAiMacro('Last run worked');
    await checkSoon('the Ask AI step waits on a model that has not answered', card, (x) => x.steps[1] === 'running', { timeout: 15000 });
    await mouseClick('[data-action="macro-run-stop"]');
    const stoppedAi = await checkSoon('Stop ends the run while the request is out, and saves no note', async () => ({ card: await card(), notes: await aiNotes(), logs: await aiLogs() }),
      (x) => x.card.badge === 'Stopped' && x.notes === 2, { timeout: 15000 });
    await checkSoon('the stopped call is in the API log as cancelled', aiLogs, (x) => x.length === 4 && x[0].status === 'cancelled');
    check('the card marks the Ask AI step stopped', stoppedAi.card.steps[1] === 'stopped', stoppedAi.card);
    await setAiMode('ok');

    // ---- Save a clip: a macro's Save clip step, and the agent's page_save ----
    // The transcript is open on the page from the runs above. A copy and a Save clip step keep the
    // section as a clip, through the repo's createClip: the blob holds the Markdown exactly and the
    // row an excerpt. Run again on the unchanged page, it finds that clip and adds nothing.
    const transcriptMarkdown = noteBodyWanted.slice(('Source: ' + transcriptUrl + '\n\n').length);
    const clipMacroId = await chrome.evaluate(worker, `ABChatShared.panelDataRepo.createMacro({
      format: 5, title: 'Clip the transcript', slug: 'clip-transcript', origin: ${JSON.stringify(new URL(transcriptUrl).origin)}, startUrl: '', askBeforeCommit: true, inputs: [],
      steps: [{ action: 'copy', from: 'Transcript' }, { action: 'clip', title: 'Transcript: {page title}' }]
    }).then((m) => m.id)`);
    const clipsTitled = (title) => chrome.evaluate(worker, `(async () => {
      const repo = ABChatShared.panelDataRepo;
      const clips = (await repo.listNotes('clip')).filter((n) => n.title === ${JSON.stringify(title)});
      return Promise.all(clips.map(async (c) => {
        const blob = c.attachments && c.attachments[0] ? await repo.getAttachmentBlob(c.attachments[0].refId) : null;
        return { id: c.id, body: c.body, size: c.clipPayloadSize, selector: c.sourceSelector, url: c.sourceUrl, kind: c.clipKind, payload: blob ? blob.textContent : null, mime: blob ? blob.mimeType : '' };
      }));
    })()`);
    const runDetails = () => inPanel(`return Array.from(root.querySelectorAll('#macro-run-card .macro-run-detail')).map((d) => d.textContent);`);
    await helpers.showTab('macros');
    await checkSoon('the list shows the clip macro', () => inPanel(`return !!root.querySelector('#macros-list [data-action="macro-run"][data-macro-id="${clipMacroId}"]');`), (x) => x === true);
    await wait(300);
    await mouseClick(`[data-action="macro-run"][data-macro-id="${clipMacroId}"]`);
    const clipRun = await checkSoon('the run copies the transcript and saves it as a clip', async () => ({ card: await card(), clips: await clipsTitled('Transcript: Pasta night basics') }),
      (x) => x.card.badge === 'Done' && x.card.steps.join() === 'ok,ok' && x.clips.length === 1, { timeout: 30000 });
    const savedClip = clipRun.clips[0] || {};
    check('the clip\'s blob holds the section as Markdown exactly, and its row an excerpt, the section and the page',
      savedClip.payload === transcriptMarkdown && savedClip.mime === 'text/markdown' && savedClip.size === transcriptMarkdown.length
        && savedClip.selector === 'Transcript' && savedClip.kind === 'page' && savedClip.url === transcriptUrl && savedClip.body.length <= 500 && savedClip.body.indexOf('Fill a big pot') !== -1,
      Object.assign({}, savedClip, { payload: String(savedClip.payload || '').slice(0, 120) }));
    await checkSoon('the run card names the clip it saved', runDetails, (x) => x.indexOf('Saved the clip "Transcript: Pasta night basics".') !== -1);
    await shoot('22i-clip-run.png');
    await checkSoon('the list shows the clip run before it runs again',
      () => inPanel(`const b = root.querySelector('#macros-list [data-action="macro-run"][data-macro-id="${clipMacroId}"]'); const row = b && b.closest('.macro-row'); return row ? row.textContent : '';`),
      (x) => x.indexOf('Last run worked') !== -1);
    await wait(300);
    await mouseClick(`[data-action="macro-run"][data-macro-id="${clipMacroId}"]`);
    await checkSoon('a second run on the unchanged page finds the clip and adds nothing', async () => ({ card: await card(), clips: await clipsTitled('Transcript: Pasta night basics'), details: await runDetails() }),
      (x) => x.card.badge === 'Done' && x.clips.length === 1 && x.details.indexOf('Already in clips as "Transcript: Pasta night basics", so nothing new was saved.') !== -1, { timeout: 30000 });
    await shoot('22j-clip-second-run.png');
    await inPanel(`root.querySelector('[data-action="macro-edit"][data-macro-id="${clipMacroId}"]').click(); return 1;`);
    await checkSoon('the editor shows the Save clip step with its title and no text field',
      () => inPanel(`const s = root.querySelector('.macro-step[data-step-index="1"]'); return s ? { action: s.querySelector('[data-field="action"]').value, title: (s.querySelector('[data-field="noteTitle"]') || {}).value, body: !!s.querySelector('[data-field="noteBody"]'), label: (s.querySelector('.macro-field span') || {}).textContent } : null;`),
      (x) => !!x && x.action === 'clip' && x.title === 'Transcript: {page title}' && x.body === false && x.label === 'Clip title');
    await openStep(1);
    for (const [width, height, scale, name] of [[1728, 925, 2, '22k-clip-editor-macbook.png'], [390, 844, 3, '22l-clip-editor-phone.png'], [820, 1180, 2, '22m-clip-editor-tablet.png'], [1440, 900, 1, '22n-clip-editor-laptop.png'], [1920, 1080, 1, '22o-clip-editor-wide.png']]) {
      await helpers.setViewport(width, height, scale);
      await wait(300);
      await inPanel(`const s = root.querySelector('.macro-step[data-step-index="0"]'); if (s) root.getElementById('macro-editor-body').scrollTop = s.offsetTop - 12; return 1;`);
      await checkSoon('the Save clip step\'s field and hint fit at ' + width + 'px', () => inPanel(`
        const body = root.getElementById('macro-editor-body'); const box = body.getBoundingClientRect();
        const step = body.querySelector('.macro-step[data-step-index="1"]');
        const parts = Array.from(step.querySelectorAll('.stg-input, .macro-step-hint'));
        return { count: step.querySelectorAll('.stg-input').length, inside: parts.every((f) => { const r = f.getBoundingClientRect(); return r.right <= box.right + 1 && r.left >= box.left - 1; }), overflow: body.scrollWidth > body.clientWidth + 1 };`),
        (x) => x.count === 2 && x.inside && !x.overflow);
      await shoot(name);
    }
    await helpers.setViewport(1728, 925, 2);
    await inPanel(`root.querySelector('[data-action="macro-editor-cancel"]').click(); return 1;`);

    // The agent's page_save, with only the model stubbed in the offscreen document: the tab copies
    // the section and the loop saves it, so the reply's tab hears of the new clip like every other.
    // A second call saves the whole page, which the Clips list labels "whole page", not "page element".
    await chrome.evaluate(offscreen, `(() => {
      window.__saveRequestsForTest = [];
      ABChatAgent.client.streamCompletion = async function (params) {
        const messages = params.messages;
        window.__saveRequestsForTest.push({ messages: JSON.stringify(messages), tools: (params.tools || []).map((t) => t.function && t.function.name) });
        let lastUser = -1;
        for (let i = messages.length - 1; i >= 0; i--) { if (messages[i].role === 'user') { lastUser = i; break; } }
        const toolsAfter = messages.slice(lastUser + 1).filter((m) => m.role === 'tool').length;
        if (toolsAfter === 0) {
          return { message: { role: 'assistant', content: '', tool_calls: [{ id: 'save1', type: 'function', function: { name: 'page_save', arguments: JSON.stringify({ save_as: 'clip', section: 'Comments', title: 'Comments: Pasta night basics' }) } }] }, usage: null };
        }
        if (toolsAfter === 1) {
          return { message: { role: 'assistant', content: '', tool_calls: [{ id: 'save2', type: 'function', function: { name: 'page_save', arguments: JSON.stringify({ save_as: 'clip', title: 'Page: Pasta night basics' }) } }] }, usage: null };
        }
        return { message: { role: 'assistant', content: 'I saved the comments and the whole page as clips.' }, usage: null };
      };
      return 1;
    })()`);
    await helpers.showTab('chats');
    await mouseClick('[data-action="new-chat"]');
    await inPanel(`const ta = root.querySelector('.chat-textarea'); ta.value = 'clip the comments'; ta.dispatchEvent(new Event('input', { bubbles: true })); return 1;`);
    await mouseClick('.send-btn');
    const agentClip = await checkSoon('the agent\'s page_save saves the Comments section and then the whole page as clips, copied from the page', async () => ({
      clips: await clipsTitled('Comments: Pasta night basics'),
      pages: await clipsTitled('Page: Pasta night basics'),
      requests: await chrome.evaluate(offscreen, 'window.__saveRequestsForTest')
    }), (x) => x.clips.length === 1 && x.pages.length === 1 && x.requests.length === 3, { timeout: 30000 });
    const commentsClip = agentClip.clips[0] || {};
    const wholePageClip = agentClip.pages[0] || {};
    check('the clip holds the page\'s Comments section, named by its heading, as a page element',
      String(commentsClip.payload || '').indexOf('## Comments') === 0 && String(commentsClip.payload || '').indexOf('Great lesson, thanks.') !== -1
        && commentsClip.selector === 'Comments' && commentsClip.kind === 'page' && commentsClip.url === transcriptUrl && commentsClip.mime === 'text/markdown', commentsClip);
    check('the whole-page clip holds the page\'s heading and its comments, with the whole-page kind and no section',
      String(wholePageClip.payload || '').indexOf('Pasta night basics') !== -1 && String(wholePageClip.payload || '').indexOf('Great lesson, thanks.') !== -1
        && wholePageClip.selector === '' && wholePageClip.kind === 'whole-page',
      Object.assign({}, wholePageClip, { payload: String(wholePageClip.payload || '').slice(0, 160) }));
    const toolResultSent = (() => { try { return JSON.parse(agentClip.requests[2].messages).filter((m) => m.role === 'tool').map((m) => String(m.content || '')).join('\n'); } catch (e) { return ''; } })();
    check('the request offered page_save, and both results went back to the model with no page text in them',
      (agentClip.requests[0].tools || []).indexOf('page_save') !== -1 && toolResultSent.split('"saved_as":"clip"').length === 3 && toolResultSent.indexOf('Great lesson') === -1 && toolResultSent.indexOf('pot with water') === -1,
      { tools: agentClip.requests[0].tools, result: toolResultSent.slice(0, 600) });
    await helpers.showTab('notes');
    await inPanel(`root.querySelector('[data-action="set-note-type"][data-note-type="clips"]').click(); return 1;`);
    await checkSoon('this tab\'s Clips list shows both clips the agent saved, with no reload, labelled "page element" and "whole page"',
      () => inPanel(`
        const rowFor = (id) => { const row = root.querySelector('.note-item[data-note-id="' + id + '"]'); return row ? { shown: row.offsetParent !== null, text: row.textContent, kind: (row.querySelector('.ni-clip-kind') || {}).textContent, preview: (row.querySelector('.ni-excerpt') || {}).textContent } : null; };
        return { section: rowFor(${commentsClip.id}), page: rowFor(${wholePageClip.id}) };`),
      (x) => !!x.section && !!x.page && x.section.shown && x.page.shown && x.section.text.indexOf('Comments: Pasta night basics') !== -1
        && x.section.kind === 'page element' && x.page.kind === 'whole page');
    check('the clips\' previews show their text with no Markdown heading marks',
      await inPanel(`return Array.from(root.querySelectorAll('#view-notes .note-item.is-clip .ni-excerpt')).map((el) => el.textContent);`)
        .then((previews) => previews.length >= 3 && previews.every((p) => p.indexOf('#') === -1)
          && previews.indexOf('Comments 12 Great lesson, thanks.') !== -1 && previews.some((p) => p.indexOf('Video player Pasta night basics') === 0)
          && previews.some((p) => p.indexOf('Transcript Chapter 1: Water 0:00') === 0)),
      await inPanel(`return Array.from(root.querySelectorAll('#view-notes .note-item.is-clip .ni-excerpt')).map((el) => el.textContent);`));
    await shoot('22p-agent-clip-in-list.png');
    // The stored excerpt keeps its line breaks, so the opened clip shows the section line by line.
    await inPanel(`root.querySelector('.note-item[data-note-id="${savedClip.id}"]').click(); return 1;`);
    await checkSoon('the opened Transcript clip shows its excerpt line by line',
      () => inPanel(`const pre = root.querySelector('pre.ne-clip-excerpt'); return pre && pre.offsetParent !== null ? pre.textContent : '';`),
      (x) => x.indexOf('## Transcript\n\n### Chapter 1: Water') === 0);
    await shoot('22p2-clip-opened.png');
    await inPanel(`root.querySelector('[data-action="set-note-type"][data-note-type="notes"]').click(); return 1;`);
    await helpers.showTab('chats');
    await checkSoon('the agent\'s reply offers Save as macro', () => inPanel(`return root.querySelectorAll('[data-action="save-as-macro"]').length;`), (x) => x === 1, { timeout: 10000 });
    await inPanel(`root.querySelector('[data-action="save-as-macro"]').click(); return 1;`);
    await checkSoon('Save as macro turns the two page_save calls into a copy and Save clip step each, the second copying the whole page',
      () => inPanel(`
        const steps = Array.from(root.querySelectorAll('.macro-step'));
        const field = (step, name) => { const el = step && step.querySelector('[data-field="' + name + '"]'); return el ? el.value : null; };
        return { open: !root.getElementById('macro-editor-overlay').classList.contains('hidden'), actions: steps.map((s) => field(s, 'action')), from: [field(steps[0], 'from'), field(steps[2], 'from')], title: [field(steps[1], 'noteTitle'), field(steps[3], 'noteTitle')], start: (root.getElementById('macro-ed-start') || {}).value };`),
      (x) => x.open && x.actions.join() === 'copy,clip,copy,clip' && x.from.join('|') === 'Comments|' && x.title.join('|') === 'Comments: {page title}|Page: {page title}' && x.start === '');
    await shoot('22q-agent-clip-save-as-macro.png');
    await inPanel(`root.querySelector('[data-action="macro-editor-cancel"]').click(); return 1;`);

    // ---- A copy scrolls its section to load every row ----
    // macros-scroll.html: "Chat log" scrolls in its own box, loads 40 rows at a time and draws only
    // the rows near the screen; "Comments" sits below the fold and loads 10 more as its end comes
    // into view. Both macros are seeded, since no chat is needed to make them.
    const scrollUrl = urls.macrosScroll;
    const scrollSeed = await chrome.evaluate(worker, `(async () => {
      const repo = ABChatShared.panelDataRepo;
      const origin = ${JSON.stringify(new URL(scrollUrl).origin)};
      const make = (title, slug, from, noteTitle) => repo.createMacro({
        format: 2, title, slug, origin, startUrl: '', askBeforeCommit: true, inputs: [],
        steps: [{ action: 'copy', from }, { action: 'note', title: noteTitle, body: '{copied}' }]
      });
      const chat = await make('Copy the chat log', 'copy-chat-log', 'Chat log', 'Copied chat log');
      const comments = await make('Copy the comments', 'copy-comments', 'Comments', 'Copied comments');
      const replies = await make('Copy the replies', 'copy-replies', 'Replies', 'Copied replies');
      // Reviews shows no sign while it loads, so this copy waits 4 seconds at the end of the list.
      const reviews = await repo.createMacro({
        format: 4, title: 'Copy the reviews', slug: 'copy-reviews', origin, startUrl: '', askBeforeCommit: true, inputs: [],
        steps: [{ action: 'copy', from: 'Reviews', growMs: 4000 }, { action: 'note', title: 'Copied reviews', body: '{copied}' }]
      });
      return { chat: chat.id, comments: comments.id, replies: replies.id, reviews: reviews.id };
    })()`);
    check('four copy macros are seeded', scrollSeed && scrollSeed.chat && scrollSeed.comments && scrollSeed.replies && scrollSeed.reviews, scrollSeed);
    const chatNames = ['Ada', 'Ben', 'Cy'];
    const chatWanted = ['## Chat log'].concat(Array.from({ length: 120 }, (_, n) => Math.floor(n * 7 / 60) + ':' + String(n * 7 % 60).padStart(2, '0') + ' ' + chatNames[n % 3] + ' message ' + (n + 1)), ['Live chat replay']).join('\n\n');
    const commentsWanted = ['## Comments'].concat(Array.from({ length: 30 }, (_, n) => ['@ada', '@ben', '@cy'][n % 3] + ' Comment ' + (n + 1) + ' on the stream')).join('\n\n');
    const notesTitled = (title) => chrome.evaluate(worker, `ABChatShared.panelDataRepo.listNotes().then((notes) => notes.filter((n) => n.title === ${JSON.stringify(title)}).map((n) => n.body))`);
    const scrollState = () => chrome.evaluate(page, `({ log: document.getElementById('log').scrollTop, page: Math.round(window.scrollY), chatLoaded, commentsShown, replies: replies.shown, reviews: reviews.shown, drawn: document.querySelectorAll('#log-rows .row').length })`);
    page = await openPage(ext, scrollUrl);
    await ensurePanelOpen(page, scrollUrl);
    helpers = panelHelpers(ext, page);
    await chrome.evaluate(page, `document.getElementById('log').scrollTo({ top: 56, behavior: 'instant' }); window.scrollTo({ top: 0, behavior: 'instant' }); 1`);
    const scrollBefore = await scrollState();
    check('before the run the chat log holds 40 rows and draws only those near its view, and 10 comments are shown',
      scrollBefore.chatLoaded === 40 && scrollBefore.drawn < 20 && scrollBefore.commentsShown === 10 && scrollBefore.log === 56, scrollBefore);
    await helpers.showTab('macros');
    await checkSoon('the list shows both copy macros', () => inPanel(`return root.querySelectorAll('#macros-list [data-action="macro-run"]').length;`), (x) => x >= 2);
    await mouseClick(`[data-action="macro-run"][data-macro-id="${scrollSeed.chat}"]`);
    const chatRun = await checkSoon('the chat log copy loads all 120 rows and saves them as a note', async () => ({ card: await card(), notes: await notesTitled('Copied chat log') }),
      (x) => x.card.badge === 'Done' && x.notes.length === 1, { timeout: 60000 });
    check('the note holds every chat row once and in order, the heading first and the footer last, though no moment drew more than about 15 rows',
      chatRun.notes[0] === chatWanted, { got: String(chatRun.notes[0] || '').slice(0, 300), length: String(chatRun.notes[0] || '').length, wantedLength: chatWanted.length });
    const afterChat = await scrollState();
    check('the chat log box and the page are scrolled back where they were', afterChat.log === 56 && afterChat.page === 0 && afterChat.chatLoaded === 120, afterChat);
    await checkSoon('the run card says the section was scrolled to load its rows',
      () => inPanel(`return Array.from(root.querySelectorAll('#macro-run-card .macro-run-detail')).map((d) => d.textContent);`),
      (x) => x.some((d) => /^Copied [\d,]+ characters\. The section was scrolled to load all its rows\.$/.test(d)));
    await shoot('23-scroll-chat-run.png');
    // The list loads again once the run is recorded; a click before that lands on a row being redrawn.
    await checkSoon('the list shows the chat log run before the next one starts',
      () => inPanel(`const b = root.querySelector('#macros-list [data-action="macro-run"][data-macro-id="${scrollSeed.chat}"]'); const row = b && b.closest('.macro-row'); return row ? row.textContent : '';`),
      (x) => x.indexOf('Last run worked') !== -1);
    await wait(300);
    await mouseClick(`[data-action="macro-run"][data-macro-id="${scrollSeed.comments}"]`);
    const commentsRun = await checkSoon('the comments copy scrolls the page until all 30 comments load and saves them', async () => ({ card: await card(), notes: await notesTitled('Copied comments') }),
      (x) => x.card.badge === 'Done' && x.notes.length === 1, { timeout: 60000 });
    check('the comments note holds all 30 comments in order', commentsRun.notes[0] === commentsWanted,
      { got: String(commentsRun.notes[0] || '').slice(0, 300), length: String(commentsRun.notes[0] || '').length, wantedLength: commentsWanted.length });
    const afterComments = await scrollState();
    check('the page is scrolled back to the top after the comments copy', afterComments.page === 0 && afterComments.commentsShown === 30, afterComments);
    await shoot('24-scroll-comments-run.png');

    // ---- Lists slow to load more: a spinner is waited for, and a step can wait longer ----
    // Each takes 3 seconds to load its second 10 rows, past the 2 seconds a copy waits by default.
    const runCopy = async (id, previousId) => {
      await checkSoon('the list shows the last copy run before the next one starts',
        () => inPanel(`const b = root.querySelector('#macros-list [data-action="macro-run"][data-macro-id="${previousId}"]'); const row = b && b.closest('.macro-row'); return row ? row.textContent : '';`),
        (x) => x.indexOf('Last run worked') !== -1);
      await wait(300);
      await mouseClick(`[data-action="macro-run"][data-macro-id="${id}"]`);
    };
    const slowWanted = (heading, text) => ['## ' + heading].concat(Array.from({ length: 20 }, (_, n) => text(n + 1))).join('\n\n');
    await runCopy(scrollSeed.replies, scrollSeed.comments);
    const repliesRun = await checkSoon('the replies copy waits while the list shows its spinner, and gets all 20', async () => ({ card: await card(), notes: await notesTitled('Copied replies') }),
      (x) => x.card.badge === 'Done' && x.notes.length === 1, { timeout: 60000 });
    check('the replies note holds all 20 replies in order', repliesRun.notes[0] === slowWanted('Replies', (n) => 'Reply ' + n + ' to the stream'),
      { got: String(repliesRun.notes[0] || '').slice(-200), length: String(repliesRun.notes[0] || '').length });
    await runCopy(scrollSeed.reviews, scrollSeed.replies);
    const reviewsRun = await checkSoon('the reviews copy, set to wait 4 seconds for more rows, gets all 20 with no sign of loading', async () => ({ card: await card(), notes: await notesTitled('Copied reviews') }),
      (x) => x.card.badge === 'Done' && x.notes.length === 1, { timeout: 60000 });
    check('the reviews note holds all 20 reviews in order', reviewsRun.notes[0] === slowWanted('Reviews', (n) => 'Review ' + n + ' of the stream'),
      { got: String(reviewsRun.notes[0] || '').slice(-200), length: String(reviewsRun.notes[0] || '').length });
    const afterSlow = await scrollState();
    check('the page is back at the top, with both slow lists loaded', afterSlow.page === 0 && afterSlow.replies === 20 && afterSlow.reviews === 20, afterSlow);
    await shoot('25-scroll-slow-lists.png');
    await inPanel(`root.querySelector('[data-action="macro-edit"][data-macro-id="${scrollSeed.reviews}"]').click(); return 1;`);
    await checkSoon('the editor shows the copy step\'s wait for more rows', () => inPanel(`const f = root.querySelector('.macro-step[data-step-index="0"] [data-field="growSeconds"]'); return f ? f.value : null;`), (x) => x === '4');
    await openStep(0);
    for (const [width, height, scale, name] of [[1728, 925, 2, '25b-copy-wait-editor.png'], [390, 844, 3, '25c-copy-wait-editor-phone.png'], [820, 1180, 2, '25d-copy-wait-editor-tablet.png'], [1440, 900, 1, '25e-copy-wait-editor-laptop.png'], [1920, 1080, 1, '25f-copy-wait-editor-wide.png']]) {
      await helpers.setViewport(width, height, scale);
      await wait(300);
      await inPanel(`const s = root.querySelector('.macro-step[data-step-index="0"]'); if (s) root.getElementById('macro-editor-body').scrollTop = s.offsetTop - 12; return 1;`);
      await checkSoon('the copy step\'s fields fit, with the whole "Wait for more rows" label, at ' + width + 'px', () => inPanel(`
        const body = root.getElementById('macro-editor-body'); const box = body.getBoundingClientRect();
        const fields = Array.from(body.querySelectorAll('.macro-step[data-step-index="0"] .stg-input'));
        const label = body.querySelector('.macro-step[data-step-index="0"] [data-field="growSeconds"]').closest('.macro-field').querySelector('span');
        return { count: fields.length, inside: fields.every((f) => { const r = f.getBoundingClientRect(); return r.right <= box.right + 1 && r.left >= box.left - 1; }), overflow: body.scrollWidth > body.clientWidth + 1, label: label.scrollWidth <= label.clientWidth + 1 };`),
        (x) => x.count === 3 && x.inside && !x.overflow && x.label);
      await shoot(name);
    }
    await helpers.setViewport(1728, 925, 2);
    await inPanel(`root.querySelector('[data-action="macro-editor-cancel"]').click(); return 1;`);

    // ---- The agent drafts a macro from its own steps (draft_macro) ----
    // Only the model is stubbed, in the offscreen document. Asked to save a phone number and make it
    // a macro, it drafts first and finds nothing, does the task on macros.html with a click on "Load
    // offers" by mistake, and clicks Save phone, which the tab refuses: the request named a macro, so
    // a click that saves waits for the user. It asks, and the user's yes starts a turn where the
    // click goes through. The tab reloads during that turn, as a form submit loads a new page, and
    // the agent drafts, drafts again leaving the mistaken click out, and replies. The reloaded tab
    // opens the review screen by itself when the run ends, and the reply offers Review macro, which
    // opens the same draft.
    page = await openPage(ext, pageUrl);
    await ensurePanelOpen(page, pageUrl);
    helpers = panelHelpers(ext, page);
    await chrome.evaluate(offscreen, `(() => {
      window.__draftRequestsForTest = [];
      const tool = (id, name, args) => ({ message: { role: 'assistant', content: '', tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, usage: null });
      ABChatAgent.client.streamCompletion = async function (params) {
        const messages = params.messages;
        // Counted from the request, not the latest user message: a page action's look at the
        // screen goes to the model as a user message of its own.
        let request = -1;
        for (let i = messages.length - 1; i >= 0; i--) {
          if (messages[i].role === 'user' && JSON.stringify(messages[i].content).indexOf('and make it a macro') !== -1) { request = i; break; }
        }
        const results = messages.slice(request + 1).filter((m) => m.role === 'tool');
        window.__draftRequestsForTest.push({ tools: (params.tools || []).map((t) => t.function && t.function.name), results: results.map((m) => String(m.content || '')) });
        // Each page action returns a new snapshot, and a ref from an older one has expired, so the
        // fake observes the whole page before every action and takes the ref from the newest result.
        const refOf = (name) => {
          for (const m of results.slice().reverse()) {
            let parsed = null;
            try { parsed = JSON.parse(m.content); } catch (e) { continue; }
            const item = (parsed && Array.isArray(parsed.items) ? parsed.items : []).find((it) => it && it.name === name);
            if (item) return item.ref;
          }
          return 0;
        };
        // The user's answer to the agent's question starts the second turn.
        let answer = -1;
        for (let i = messages.length - 1; i > request; i--) {
          if (messages[i].role === 'user' && JSON.stringify(messages[i].content).indexOf('save it for real') !== -1) { answer = i; break; }
        }
        if (answer === -1) {
          switch (results.length) {
            case 0: return tool('dm1', 'draft_macro', {});
            case 1: return tool('ob1', 'page_observe', { include_offscreen: true });
            case 2: return tool('ac1', 'page_act', { action: 'click', ref: refOf('Load offers') });
            case 3: return tool('ob2', 'page_observe', { include_offscreen: true });
            case 4: return tool('ac2', 'page_act', { action: 'type', ref: refOf('Phone number'), text: '0803 555 0199' });
            case 5: return tool('ob3', 'page_observe', { include_offscreen: true });
            case 6: return tool('ac3', 'page_act', { action: 'click', ref: refOf('Save phone'), confirm: true });
            default: return { message: { role: 'assistant', content: 'The number is typed in. You asked for a macro, so shall I save it for real?' }, usage: null };
          }
        }
        const answered = messages.slice(answer + 1).filter((m) => m.role === 'tool');
        switch (answered.length) {
          case 0: return tool('ob4', 'page_observe', { include_offscreen: true });
          case 1: return tool('ac4', 'page_act', { action: 'click', ref: refOf('Save phone') });
          case 2:
            // Held until the test has reloaded the tab, as a submit that loads a new page would.
            window.__draftHeldForTest = true;
            await new Promise((resolve) => { window.__releaseDraftForTest = resolve; });
            return tool('dm2', 'draft_macro', { starts_at: 'Save my phone', title: 'Save my phone number' });
          case 3: return tool('dm3', 'draft_macro', { starts_at: 'Save my phone', title: 'Save my phone number', leave_out: [1] });
          default: return { message: { role: 'assistant', content: 'Your phone number is saved, and I drafted a macro that types a number and clicks Save phone. Check it on the review screen.' }, usage: null };
        }
      };
      return 1;
    })()`);
    await helpers.showTab('chats');
    await mouseClick('[data-action="new-chat"]');
    await inPanel(`const ta = root.querySelector('.chat-textarea'); ta.value = 'Save my phone as 0803 555 0199 and make it a macro'; ta.dispatchEvent(new Event('input', { bubbles: true })); return 1;`);
    await mouseClick('.send-btn');
    const lastReply = () => inPanel(`const b = Array.from(root.querySelectorAll('.msg-wrap .msg-bubble')).pop(); return b ? b.textContent : '';`);
    await checkSoon('asked for a macro, the agent asks before saving for real', lastReply,
      (x) => x.indexOf('shall I save it for real?') !== -1, { timeout: 60000 });
    const askedRequests = await chrome.evaluate(offscreen, 'window.__draftRequestsForTest');
    const refusal = (askedRequests[7] && askedRequests[7].results[6]) || '';
    check('its click on Save phone was refused, confirm or not, and nothing was saved',
      /"macro_ask_first":true/.test(refusal) && /Save phone\\?" sends, saves, pays or deletes/.test(refusal) && (await pageText('phone-status')) === '',
      { refusal: refusal.slice(0, 300), status: await pageText('phone-status') });
    check('the review screen waits for a draft', !(await inPanel(`const o = root.getElementById('macro-editor-overlay'); return Boolean(o) && !o.classList.contains('hidden');`)));
    await inPanel(`const ta = root.querySelector('.chat-textarea'); ta.value = 'yes, save it for real'; ta.dispatchEvent(new Event('input', { bubbles: true })); return 1;`);
    await mouseClick('.send-btn');
    await waitUntil(() => chrome.evaluate(offscreen, 'window.__draftHeldForTest === true'), (x) => x === true, { timeout: 60000 });
    check('after the yes, the click went through', (await pageText('phone-status')) === 'Phone number saved as 0803 555 0199', await pageText('phone-status'));
    // A form submit loads a new page while the run goes on, and the new page's panel never sent the
    // request. The review screen must still open there.
    await reloadPage(ext, page);
    // The run is still going, so the composer stays locked: wait for the panel, not for that.
    const openNow = () => panelOpenIn(page).catch(() => false);
    await waitUntil(openNow, (x) => x === true, { timeout: 10000 }).catch(() => {});
    if ((await openNow()) !== true) await togglePanel(ext, pageUrl);
    await waitUntil(openNow, (x) => x === true, { timeout: 8000 });
    helpers = panelHelpers(ext, page);
    await waitUntil(() => inPanel(`const o = root.getElementById('abchat-libs-overlay'); return !o || o.classList.contains('libs-ready');`).catch(() => false), (x) => x === true, { timeout: 20000 });
    await helpers.setViewport(1728, 925, 2);
    check('the reloaded panel shows the chat the run is in, with the composer locked while it runs',
      await inPanel(`const ta = root.querySelector('.chat-textarea'); return Boolean(ta && ta.disabled) && Array.from(root.querySelectorAll('.msg-wrap .msg-bubble')).some((b) => b.textContent.indexOf('yes, save it for real') !== -1);`));
    await shoot('26a-draft-run-after-reload.png');
    await chrome.evaluate(offscreen, 'window.__releaseDraftForTest(); 1');
    const draftEditor = () => inPanel(`
      const overlay = root.getElementById('macro-editor-overlay');
      const steps = Array.from(root.querySelectorAll('.macro-step'));
      const field = (step, name) => { const el = step && step.querySelector('[data-field="' + name + '"]'); return el ? el.value : null; };
      return {
        open: Boolean(overlay) && !overlay.classList.contains('hidden'),
        heading: (root.getElementById('macro-editor-heading') || {}).textContent || '',
        actions: steps.map((s) => field(s, 'action')),
        names: steps.map((s) => field(s, 'name')),
        title: (root.getElementById('macro-ed-title') || {}).value,
        slug: (root.getElementById('macro-ed-slug') || {}).value,
        inputs: Array.from(root.querySelectorAll('.macro-input-row [data-field="default"]')).map((i) => i.value),
        problems: Array.from(root.querySelectorAll('.macro-problems li')).map((li) => li.textContent)
      };`);
    const autoDraft = await checkSoon('the review screen opens by itself when the run that drafted ends, in the tab that sent the request, though its page loaded again',
      draftEditor, (x) => x.open && x.actions.join() === 'type,click', { timeout: 60000 });
    check('it holds the typing and the save, with the mistaken click left out and named, the number asked each run, and the agent\'s name',
      autoDraft.heading === 'New macro' && autoDraft.names.join('|') === 'Phone number|Save phone' && autoDraft.title === 'Save my phone number'
        && autoDraft.slug === 'save-my-phone-number' && autoDraft.inputs.join() === '0803 555 0199'
        && autoDraft.problems.some((p) => p.indexOf('The agent left out a step it took by mistake: Click "Load offers" (button)') === 0),
      autoDraft);
    const draftRequests = await chrome.evaluate(offscreen, 'window.__draftRequestsForTest');
    check('the request offered draft_macro, and the first draft told the model nothing was done yet',
      (draftRequests[0].tools || []).indexOf('draft_macro') !== -1 && /"drafted":false/.test(draftRequests[1].results[0] || '') && /do the task now/.test(draftRequests[1].results[0] || ''),
      { tools: draftRequests[0] && draftRequests[0].tools, first: draftRequests[1] && draftRequests[1].results[0] });
    check('the later drafts went back to the model as numbered steps, the second without the mistaken click',
      draftRequests.length === 13 && /"1\. Click \\"Load offers\\"/.test(draftRequests[11].results[9] || '') && /"3\. Click \\"Save phone\\"/.test(draftRequests[11].results[9] || '')
        && /"left_out":\["Click \\"Load offers\\" \(button\)/.test(draftRequests[12].results[10] || '') && /"1\. Type the Phone number you give/.test(draftRequests[12].results[10] || ''),
      { count: draftRequests.length, second: (draftRequests[11] && draftRequests[11].results[9] || '').slice(0, 400), third: (draftRequests[12] && draftRequests[12].results[10] || '').slice(0, 400) });
    for (const [width, height, scale, name] of [[1728, 925, 2, '26-draft-review-auto.png'], [390, 844, 3, '26b-draft-review-phone.png'], [820, 1180, 2, '26c-draft-review-tablet.png'], [1440, 900, 1, '26d-draft-review-laptop.png'], [1920, 1080, 1, '26e-draft-review-wide.png']]) {
      await helpers.setViewport(width, height, scale);
      await wait(300);
      await inPanel(`root.getElementById('macro-editor-body').scrollTop = 0; return 1;`);
      await checkSoon('the drafted review screen, its problem list included, fits at ' + width + 'px', () => inPanel(`
        const body = root.getElementById('macro-editor-body'); const box = body.getBoundingClientRect();
        const parts = Array.from(body.querySelectorAll('.macro-problems, .macro-step, #macro-ed-title'));
        return { count: parts.length, inside: parts.every((p) => { const r = p.getBoundingClientRect(); return r.right <= box.right + 1 && r.left >= box.left - 1; }), overflow: body.scrollWidth > body.clientWidth + 1 };`),
        (x) => x.count === 4 && x.inside && !x.overflow);
      await shoot(name);
    }
    await helpers.setViewport(1728, 925, 2);
    await inPanel(`root.querySelector('[data-action="macro-editor-cancel"]').click(); return 1;`);
    await helpers.showTab('chats');
    // The question before it called page_act too, so it keeps Save as macro for its own turn.
    await checkSoon('the reply that drafted offers Review macro in place of Save as macro',
      () => inPanel(`const wraps = Array.from(root.querySelectorAll('.msg-wrap')).filter((w) => w.querySelector('[data-action="review-macro"], [data-action="save-as-macro"]'));
        const last = wraps[wraps.length - 1];
        return { review: root.querySelectorAll('[data-action="review-macro"]').length, lastReview: last ? last.querySelectorAll('[data-action="review-macro"]').length : 0, lastSave: last ? last.querySelectorAll('[data-action="save-as-macro"]').length : 0 };`),
      (x) => x.review === 1 && x.lastReview === 1 && x.lastSave === 0, { timeout: 10000 });
    // A real pointer over the reply shows its hover actions for the screenshot.
    const replyBox = await inPanel(`const b = root.querySelector('[data-action="review-macro"]').closest('.msg-wrap').querySelector('.msg-bubble'); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 };`);
    await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: replyBox.x, y: replyBox.y }, page);
    await wait(300);
    await shoot('26f-draft-reply-review-button.png');
    await mouseClick('[data-action="review-macro"]');
    const reopened = await checkSoon('Review macro opens the same draft again', draftEditor, (x) => x.open && x.actions.join() === 'type,click');
    check('the reopened draft matches the one that opened by itself', JSON.stringify(reopened) === JSON.stringify(autoDraft), { reopened, autoDraft });
    // The page said "Phone number saved as 0803 555 0199". A proof holding that number passed only
    // on a run given the same number, so the number is shown by the name of the value asked for.
    await openStep(1);
    const proofField = () => inPanel(`
      const s = root.querySelector('.macro-step[data-step-index="1"]');
      const f = s && s.querySelector('[data-field="proofText"]');
      const hint = f && f.parentElement.querySelector('.macro-step-hint');
      const body = root.getElementById('macro-editor-body');
      const box = body.getBoundingClientRect();
      const inside = [f, hint].every((el) => { if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.left >= box.left - 1 && r.right <= box.right + 1; });
      return { proof: f ? f.value : null, hint: hint ? hint.textContent : '', inside, overflow: body.scrollWidth > body.clientWidth + 1 };`);
    await checkSoon('the save step\'s proof names the value asked each run, not the number the agent typed', proofField,
      (x) => x.proof === 'Phone number saved as {Phone number}' && x.hint === '{Phone number} stands for the value typed on that run.' && x.inside && !x.overflow);
    await scrollEditorTo('.macro-step[data-step-index="1"] [data-field="proofText"]', 'center');
    await wait(200);
    await shoot('27-draft-proof-value-name.png');
    await helpers.setViewport(390, 844, 3);
    await wait(300);
    await scrollEditorTo('.macro-step[data-step-index="1"] [data-field="proofText"]', 'center');
    await checkSoon('at phone width the proof field and its hint fit inside the editor', proofField, (x) => x.inside && !x.overflow);
    await shoot('27b-draft-proof-value-name-phone.png');
    await helpers.setViewport(1728, 925, 2);
    await wait(300);
    await mouseClick('[data-action="macro-editor-save"]');
    const draftedSaved = await checkSoon('Save stores the drafted macro with its two steps, the number as a value asked each run, and the proof naming that value by key',
      () => chrome.evaluate(worker, `ABChatShared.panelDataRepo.getMacroBySlug('save-my-phone-number')`),
      (m) => !!m && m.steps.length === 2 && m.steps[0].action === 'type' && m.steps[1].action === 'click' && m.steps[1].commit === true
        && m.inputs.length === 1 && m.inputs[0].default === '0803 555 0199' && m.origin === origin
        && m.steps[1].expect && m.steps[1].expect.textAppears === 'Phone number saved as {' + m.inputs[0].key + '}');

    // The page still says "... 0199" from the agent's run. A run given another number, typed with no
    // spaces, waits for that number, and passes once the page shows it in its own spacing.
    await helpers.showTab('chats');
    await toastCapture();
    await inPanel(`const ta = root.querySelector('.chat-textarea'); ta.value = '/save-my-phone-number 08035550142'; ta.dispatchEvent(new Event('input', { bubbles: true })); return 1;`);
    await mouseClick('.send-btn');
    await checkSoon('run with another number, the save question names the proof with that number as typed', card,
      (x) => x.question.indexOf('Step 2') === 0 && x.question.indexOf('"Phone number saved as 08035550142" to appear') !== -1, { timeout: 20000 });
    await mouseClick('[data-action="macro-run-yes"]');
    await checkSoon('the run finishes when the page shows that number spaced its own way', async () => ({ card: await card(), status: await pageText('phone-status') }),
      (x) => x.card.badge === 'Done' && x.card.steps.join() === 'ok,ok' && x.status === 'Phone number saved as 0803 555 0142', { timeout: 20000 });
    await checkSoon('finished while on Chats, the card goes and a toast says so', async () => ({ card: await card(), toasts: await inPanel(`return window.__toastsForTest || [];`) }),
      (x) => !x.card.visible && x.card.away && x.toasts.indexOf('Macro "Save my phone number" finished. Its steps are in Macros.') !== -1);
    await shoot('28-drafted-macro-run-another-number.png');
    check('the drafted macro records the run as working', (await macroRecord(draftedSaved.id)).lastRunStatus === 'ok', await macroRecord(draftedSaved.id));

    // ---- A submit the tab held back is still the macro's last step ----
    // Asked for a macro that orders for Ada, the faked model fills macros-order.html's form and
    // clicks Place order. The tab holds the click back, sends nothing, and says where the form sends
    // to. The draft keeps the click as its last step, asking first, with that address as its proof,
    // so it saves with no order placed. A run of the saved macro asks, submits, and passes when the
    // page reaches that address. Before this, the held-back click was dropped as a failure and the
    // macro stopped at the filled form.
    const orderUrl = urls.macrosOrder;
    page = await openPage(ext, orderUrl);
    await ensurePanelOpen(page, orderUrl);
    helpers = panelHelpers(ext, page);
    await helpers.setViewport(1728, 925, 2);
    await chrome.evaluate(offscreen, `(() => {
      window.__orderRequestsForTest = [];
      const tool = (id, name, args) => ({ message: { role: 'assistant', content: '', tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, usage: null });
      ABChatAgent.client.streamCompletion = async function (params) {
        const messages = params.messages;
        let request = -1;
        for (let i = messages.length - 1; i >= 0; i--) {
          if (messages[i].role === 'user' && JSON.stringify(messages[i].content).indexOf('macro that orders for Ada') !== -1) { request = i; break; }
        }
        const results = messages.slice(request + 1).filter((m) => m.role === 'tool');
        window.__orderRequestsForTest.push(results.map((m) => String(m.content || '')));
        const refOf = (name) => {
          for (const m of results.slice().reverse()) {
            let parsed = null;
            try { parsed = JSON.parse(m.content); } catch (e) { continue; }
            const item = (parsed && Array.isArray(parsed.items) ? parsed.items : []).find((it) => it && it.name === name);
            if (item) return item.ref;
          }
          return 0;
        };
        switch (results.length) {
          case 0: return tool('oo1', 'page_observe', {});
          case 1: return tool('of1', 'page_act', { action: 'fill', fields: [{ ref: refOf('Customer name:'), text: 'Ada Lovelace' }] });
          case 2: return tool('os1', 'page_act', { action: 'click', ref: refOf('Place order'), confirm: true });
          case 3: return tool('od1', 'draft_macro', { starts_at: 'Make me a macro that orders', title: 'Place an order for Ada Lovelace' });
          default: return { message: { role: 'assistant', content: 'The form is filled, and the macro ends with Place order. Shall I place this order for real?' }, usage: null };
        }
      };
      return 1;
    })()`);
    await helpers.showTab('chats');
    await mouseClick('[data-action="new-chat"]');
    await inPanel(`const ta = root.querySelector('.chat-textarea'); ta.value = 'Make me a macro that orders for Ada Lovelace on this form'; ta.dispatchEvent(new Event('input', { bubbles: true })); return 1;`);
    await mouseClick('.send-btn');
    const orderLabels = () => inPanel(`return Array.from(root.querySelectorAll('.macro-input-row [data-field="label"]')).map((i) => i.value);`);
    const orderDraft = await checkSoon('the review screen opens with the held-back Place order as the last step', draftEditor,
      (x) => x.open && x.actions.join() === 'type,click' && x.names.join('|') === 'Customer name:|Place order', { timeout: 60000 });
    const orderRequests = await chrome.evaluate(offscreen, 'window.__orderRequestsForTest');
    const heldBackClick = (orderRequests[3] && orderRequests[3][2]) || '';
    check('the tab held the submit back, sent nothing, and named where the form sends to',
      /"macro_ask_first":true/.test(heldBackClick) && /"form_goes_to":"http[^"]*\/macros-done\.html"/.test(heldBackClick)
        && (await chrome.evaluate(page, 'location.pathname')) === '/macros-order.html',
      { result: heldBackClick.slice(0, 400), at: await chrome.evaluate(page, 'location.href') });
    check('the draft asks for the name each run, labelled without the form\'s colon, and says the last step was not done',
      orderDraft.inputs.join() === 'Ada Lovelace' && (await orderLabels()).join() === 'Customer name'
        && orderDraft.problems.some((p) => p.indexOf('Not done while the macro was made, since "Place order" sends, saves, pays or deletes. Its proof is the page going to the address the form sends to.') !== -1),
      { draft: orderDraft, labels: await orderLabels() });
    await openStep(1);
    const orderProof = () => inPanel(`
      const s = root.querySelector('.macro-step[data-step-index="1"]');
      const kind = s && s.querySelector('[data-field="proofKind"]');
      const text = s && s.querySelector('[data-field="proofText"]');
      const commit = s && s.querySelector('[data-field="commit"]');
      const body = root.getElementById('macro-editor-body');
      return { kind: kind ? kind.value : null, text: text ? text.value : null, commit: commit ? commit.checked : null,
        overflow: body.scrollWidth > body.clientWidth + 1 };`);
    await checkSoon('its proof is the address the form sends to, and it asks first', orderProof,
      (x) => x.kind === 'urlIncludes' && x.text === '/macros-done.html' && x.commit === true && !x.overflow);
    await scrollEditorTo('.macro-step[data-step-index="1"]', 'center');
    await wait(200);
    await shoot('29-held-back-submit-draft.png');
    await helpers.setViewport(390, 844, 3);
    await wait(300);
    await inPanel(`const body = root.getElementById('macro-editor-body'); if (body) body.scrollTop = 0; return 1;`);
    await checkSoon('at phone width the problem naming the held-back step fits', () => inPanel(`
      const body = root.getElementById('macro-editor-body');
      const li = Array.from(root.querySelectorAll('.macro-problems li')).find((el) => el.textContent.indexOf('Not done while') !== -1);
      const box = body.getBoundingClientRect();
      const r = li ? li.getBoundingClientRect() : null;
      return { found: Boolean(li), inside: Boolean(r) && r.width > 0 && r.left >= box.left - 1 && r.right <= box.right + 1, overflow: body.scrollWidth > body.clientWidth + 1 };`),
      (x) => x.found && x.inside && !x.overflow);
    await shoot('29b-held-back-submit-draft-phone.png');
    await helpers.setViewport(1728, 925, 2);
    await wait(300);
    await mouseClick('[data-action="macro-editor-save"]');
    const orderSaved = await checkSoon('Save stores it with no order placed: the typing, then Place order asking first with the address as its proof',
      () => chrome.evaluate(worker, `ABChatShared.panelDataRepo.getMacroBySlug(${JSON.stringify(orderDraft.slug)})`),
      (m) => !!m && m.steps.length === 2 && m.steps[1].action === 'click' && m.steps[1].commit === true
        && m.steps[1].expect && m.steps[1].expect.urlIncludes === '/macros-done.html');

    // The saved macro, run with another name, asks before Place order, and passes once the page
    // reaches the address the form sends to.
    await helpers.showTab('chats');
    await inPanel(`const ta = root.querySelector('.chat-textarea'); ta.value = ${JSON.stringify('/' + orderDraft.slug + ' Grace Hopper')}; ta.dispatchEvent(new Event('input', { bubbles: true })); return 1;`);
    await mouseClick('.send-btn');
    await checkSoon('a run of it asks before Place order', card,
      (x) => x.question.indexOf('Step 2') === 0 && x.question.indexOf('Place order') !== -1, { timeout: 20000 });
    // Marks the order form's page, so a Back that restores it from the back/forward cache can be
    // told apart from a fresh load, and records its toasts.
    await chrome.evaluate(page, 'window.__orderFormBeforeSubmitForTest = 1, 1');
    await toastCapture();
    await mouseClick('[data-action="macro-run-yes"]');
    await waitUntil(() => chrome.evaluate(page, 'location.href'), (x) => typeof x === 'string' && x.indexOf('macros-done.html?customer=') !== -1, { timeout: 15000 });
    await waitUntil(() => chrome.evaluate(page, `typeof window.abchatMainInitNonce === 'string'`, ext.isolatedContextId(page)), (x) => x === true, { timeout: 15000 });
    await ensurePanelOpen(page, doneUrl + '?customer=');
    helpers = panelHelpers(ext, page);
    await checkSoon('it submits the name given and finishes when the page reaches that address', async () => ({ card: await card(), at: await chrome.evaluate(page, 'location.search') }),
      (x) => x.card.badge === 'Done' && x.card.steps.join() === 'ok,ok' && x.at === '?customer=Grace+Hopper', { timeout: 20000 });
    await helpers.showTab('macros');
    await checkSoon('on Macros the run shows as passed, with its time', card, (x) => x.visible && x.summary === 'All 2 steps passed' && /^Today /.test(x.when));
    await shoot('30-held-back-submit-run-done.png');
    check('the macro records the run as working', (await macroRecord(orderSaved.id)).lastRunStatus === 'ok', await macroRecord(orderSaved.id));

    // Back to the order form. Chrome restores it from its back/forward cache as the submit left
    // it, with the card at Place order, running, since the run's end went to the next page. That
    // card stayed: Stop did nothing, it had no close, and the chat refused to send while it showed.
    // The panel now asks the worker again when a page comes back from the cache.
    await chrome.evaluate(page, 'window.__orderDonePageForTest = 1, 1');
    await chrome.evaluate(page, 'history.back(), 1');
    const backAt = await waitUntil(() => chrome.evaluate(page, `location.pathname + '|' + (window.__orderFormBeforeSubmitForTest === 1)`),
      (x) => x === '/macros-order.html|true', { timeout: 15000 });
    check('Back restores the order form from the back/forward cache', backAt === '/macros-order.html|true', { at: backAt });
    helpers = panelHelpers(ext, page);
    await checkSoon('the restored page shows the run as it ended, not Place order running, and on Chats hides it', card,
      (x) => /\bis-final\b/.test(x.cls || '') && x.badge === 'Done' && x.steps.join() === 'ok,ok' && !x.visible, { timeout: 10000 });
    await helpers.showTab('macros');
    await checkSoon('on Macros the restored page shows the finished card with its time', card,
      (x) => x.visible && x.badge === 'Done' && x.summary === 'All 2 steps passed' && /^Today /.test(x.when));
    await shoot('31-back-to-the-form-run-done.png');
    const toastsAfterBack = await inPanel('return window.__toastsForTest || [];');
    check('no "finished" toast for a run that ended on another page', Array.isArray(toastsAfterBack) && !toastsAfterBack.some((t) => /finished|stopped/.test(t)), toastsAfterBack);

    // A card for a run the worker does not know, as a page that missed the run's end would show.
    // Stop hears from the worker that no such run is going, and the card is put right.
    await inPanel(`
      const reply = await chrome.runtime.sendMessage({ action: 'macroRunSnapshot' });
      const done = reply && reply.update;
      if (!done) return 0;
      ABChatContent.ui.panelRuntime.handleMacroRunUpdate(Object.assign({}, done, { runId: 'ghost-run-for-test', state: 'running', final: false, finishedAt: '',
        steps: done.steps.map((st, i) => i === done.steps.length - 1 ? Object.assign({}, st, { status: 'running' }) : st) }));
      return 1;`);
    await checkSoon('a card for a run nobody is running shows it running', card, (x) => x.badge.indexOf('Step') === 0 && x.steps.join() === 'ok,running');
    await shoot('32-stale-running-card.png');
    await mouseClick('[data-action="macro-run-stop"]');
    await checkSoon('Stop on it shows the run the worker knows, finished, with a close', card,
      (x) => /\bis-final\b/.test(x.cls || '') && x.badge === 'Done' && x.visible, { timeout: 10000 });

    // A run the worker lost track of, as after the worker restarts, still stops from the card.
    await helpers.showTab('chats');
    await inPanel(`const ta = root.querySelector('.chat-textarea'); ta.value = ${JSON.stringify('/' + orderDraft.slug + ' Ada Byron')}; ta.dispatchEvent(new Event('input', { bubbles: true })); return 1;`);
    await mouseClick('.send-btn');
    await checkSoon('a run from the restored page asks before Place order', card,
      (x) => x.question.indexOf('Step 2') === 0 && x.question.indexOf('Place order') !== -1, { timeout: 20000 });
    await chrome.evaluate(worker, 'macroRunTabsForServiceWorker.clear(), macroRunSnapshotsForServiceWorker.clear(), 1');
    await mouseClick('[data-action="macro-run-stop"]');
    await checkSoon('Stop still stops a run the worker lost track of, and nothing is sent', async () => ({ card: await card(), at: await chrome.evaluate(page, 'location.pathname') }),
      (x) => x.card.badge === 'Stopped' && /\bis-final\b/.test(x.card.cls || '') && x.at === '/macros-order.html', { timeout: 15000 });

    // Forward to the page Grace Hopper's run finished on. Chrome gives it back with the Done card it
    // showed then, but the tab's last run is Ada Byron's, stopped, and the card shows that one, as a
    // fresh load of the page would.
    await chrome.evaluate(page, 'history.forward(), 1');
    const forwardAt = await waitUntil(() => chrome.evaluate(page, `location.pathname + '|' + (window.__orderDonePageForTest === 1)`),
      (x) => x === '/macros-done.html|true', { timeout: 15000 });
    check('Forward restores the page the first run finished on from the back/forward cache', forwardAt === '/macros-done.html|true', { at: forwardAt });
    helpers = panelHelpers(ext, page);
    await checkSoon('it shows the tab\'s last run, stopped, not the Done card it kept', card,
      (x) => x.badge === 'Stopped' && /\bis-final\b/.test(x.cls || '') && x.visible, { timeout: 10000 });
    await shoot('33-forward-shows-the-last-run.png');

    // ---- A click that turns a control on or off, run twice on one page ----
    // A click turns a checkbox or a toggle button over, so a second run on a page the first one
    // left ticked used to untick it, and a radio already picked showed no change and failed the
    // step. Each step here says how it leaves its control, except the radio's, written as a record
    // from before format 8 would be. The page logs every click.
    const togglesUrl = urls.macrosToggles;
    const toggleMacroId = await chrome.evaluate(worker, `(async () => {
      const made = await ABChatShared.panelDataRepo.createMacro({
        format: 8, title: 'Set my toppings', slug: 'set-toppings', origin: ${JSON.stringify(origin)}, startUrl: '', askBeforeCommit: true, inputs: [],
        steps: [
          { action: 'click', target: { name: 'Bacon', role: 'checkbox' }, state: 'on' },
          { action: 'click', target: { name: 'Onion', role: 'checkbox' }, state: 'off' },
          { action: 'click', target: { name: 'Medium', role: 'radio' } },
          { action: 'click', target: { name: 'Star', role: 'button' }, state: 'on' }
        ]
      });
      return made.id;
    })()`);
    page = await openPage(ext, togglesUrl);
    await ensurePanelOpen(page, togglesUrl);
    helpers = panelHelpers(ext, page);
    await helpers.setViewport(1728, 925, 2);
    await helpers.showTab('macros');
    const toggleState = async () => JSON.parse(await chrome.evaluate(page, `JSON.stringify({
      bacon: document.getElementById('bacon').checked, onion: document.getElementById('onion').checked,
      medium: document.getElementById('medium').checked, star: document.getElementById('star').getAttribute('aria-pressed'),
      clicks: window.__toggleClicks.slice() })`));
    const toggleDetails = () => inPanel(`return Array.from(root.querySelectorAll('#macro-run-card .macro-run-step')).map((s) => (s.querySelector('.macro-run-detail') || {}).textContent || '');`);
    await mouseClick(`#macros-list [data-action="macro-run"][data-macro-id="${toggleMacroId}"]`);
    await checkSoon('the first run ticks Bacon, unticks Onion, picks Medium and turns Star on, one click each',
      async () => ({ card: await card(), page: await toggleState() }),
      (x) => x.card.badge === 'Done' && x.card.steps.join() === 'ok,ok,ok,ok'
        && x.page.bacon === true && x.page.onion === false && x.page.medium === true && x.page.star === 'true'
        && x.page.clicks.join() === 'bacon,onion,medium,star', { timeout: 20000 });
    await mouseClick(`#macros-list [data-action="macro-run"][data-macro-id="${toggleMacroId}"]`);
    await checkSoon('run again without a reload, every step passes with nothing clicked, and each control stays as the first run left it',
      async () => ({ card: await card(), details: await toggleDetails(), page: await toggleState() }),
      (x) => x.card.badge === 'Done' && x.card.steps.join() === 'ok,ok,ok,ok'
        && x.details.join('|') === 'Already on, so it was not clicked.|Already off, so it was not clicked.|Already picked, so it was not clicked.|Already on, so it was not clicked.'
        && x.page.bacon === true && x.page.onion === false && x.page.medium === true && x.page.star === 'true'
        && x.page.clicks.join() === 'bacon,onion,medium,star', { timeout: 20000 });
    await inPanel(`const t = root.querySelector('#macro-run-card [data-action="macro-run-toggle-steps"]'); if (t && t.getAttribute('aria-expanded') !== 'true') t.click(); return 1;`);
    await wait(200);
    await shoot('34-toggles-second-run.png');

    // The editor names the state, offers it on a checkbox or radio step, and Save keeps it.
    await mouseClick(`[data-action="macro-edit"][data-macro-id="${toggleMacroId}"]`);
    const toggleEditor = () => inPanel(`
      const steps = Array.from(root.querySelectorAll('#macro-editor-body .macro-step'));
      return steps.map((s) => ({ summary: s.querySelector('.macro-step-summary-text').textContent, state: (s.querySelector('[data-field="toggleState"]') || { value: null }).value }));`);
    await checkSoon('the editor says Turn on, Turn off and Click, and shows the state on each toggle step', toggleEditor,
      (x) => x.length === 4 && x.map((s) => s.summary).join('|') === 'Turn on "Bacon" (checkbox)|Turn off "Onion" (checkbox)|Click "Medium" (radio)|Turn on "Star" (button)'
        && x.map((s) => s.state).join() === 'on,off,,on');
    await openStep(0);
    await scrollEditorTo('.macro-step[data-step-index="0"]', 'center');
    await wait(200);
    await shoot('35-toggle-step-editor.png');
    await helpers.setViewport(390, 844, 3);
    await wait(300);
    await checkSoon('at phone width the open step\'s fields fit the editor', () => inPanel(`
      const body = root.getElementById('macro-editor-body');
      const field = root.querySelector('.macro-step.is-open [data-field="toggleState"]');
      const box = field ? field.getBoundingClientRect() : null;
      const bodyBox = body.getBoundingClientRect();
      return { overflow: body.scrollWidth > body.clientWidth + 1, inside: Boolean(box) && box.left >= bodyBox.left - 1 && box.right <= bodyBox.right + 1 };`),
      (x) => !x.overflow && x.inside);
    await scrollEditorTo('.macro-step[data-step-index="0"]', 'center');
    await wait(200);
    await shoot('35a-toggle-step-editor-phone.png');
    await helpers.setViewport(1728, 925, 2);
    await wait(300);
    await mouseClick('[data-action="macro-editor-save"]');
    await checkSoon('Save keeps each click step\'s state', () => chrome.evaluate(worker, `ABChatShared.panelDataRepo.getMacro(${toggleMacroId}).then((m) => m.format + ':' + m.steps.map((s) => s.state || '').join())`),
      (x) => x === '9:on,off,,on', { timeout: 10000 });

    // ---- A step that clicks every row with some words (click_each) ----
    // tests/browser/site/macros-bulk.html: an inbox whose rows each hold a checkbox, a star and an
    // Important button. One Reddit row starts ticked. Four macros: tick every Reddit row and archive
    // them; tick every Hacker News row (there are none) and carry on to Refresh; click every button
    // in a Reddit row, which is a guess between two; and tick 51 digest rows, past the limit.
    const bulkUrl = urls.macrosBulk;
    const bulkIds = await chrome.evaluate(worker, `(async () => {
      const repo = ABChatShared.panelDataRepo;
      const origin = ${JSON.stringify(origin)};
      const make = (title, slug, steps) => repo.createMacro({ format: 9, title, slug, origin, startUrl: '', askBeforeCommit: true, inputs: [], steps }).then((m) => m.id);
      return {
        archive: await make('Archive Reddit mail', 'archive-reddit', [
          { action: 'click_each', target: { role: 'checkbox' }, rowHas: 'Reddit', state: 'on' },
          { action: 'click', target: { name: 'Archive', role: 'button' }, expect: { textAppears: 'archived' } }
        ]),
        none: await make('Tick Hacker News, then refresh', 'tick-hn', [
          { action: 'click_each', target: { role: 'checkbox' }, rowHas: 'Hacker News', state: 'on', whenNone: 'continue' },
          { action: 'click', target: { name: 'Refresh', role: 'button' } }
        ]),
        guess: await make('Click Reddit buttons', 'reddit-buttons', [
          { action: 'click_each', target: { role: 'button' }, rowHas: 'Reddit' }
        ]),
        many: await make('Tick old digests', 'tick-digests', [
          { action: 'click', target: { name: 'Show older', role: 'button' } },
          { action: 'click_each', target: { role: 'checkbox' }, rowHas: 'digest', state: 'on' }
        ])
      };
    })()`);
    check('four bulk macros are saved', bulkIds && bulkIds.archive && bulkIds.none && bulkIds.guess && bulkIds.many, bulkIds);
    // A chat that ticked the Netflix rows as the agent does it: a search, two single clicks, a bulk
    // click for the rest, then Archive. Seeded before the page opens, so the panel lists it.
    const bulkChatId = await chrome.evaluate(worker, `(async () => {
      const repo = ABChatShared.panelDataRepo;
      const page = ${JSON.stringify(bulkUrl)};
      const call = (id, name, args) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
      const box = (ref) => ({ ref, role: 'checkbox', name: 'Select conversation', state: { checked: false } });
      const match = (ref, subject) => ({ snippet: 'Netflix', ref: ref, role: 'row', name: 'Netflix ' + subject, controls: [box(ref + 1), { ref: ref + 2, role: 'button', name: 'Star' }] });
      const ticked = 'clicked (synthetic); page reacted. Its checked state went from false to true, so it is now on.';
      const chat = await repo.createChat({ title: 'Archive Netflix', type: 'chat' });
      const add = (m) => repo.createMessage(chat.id, m, { touchChat: false });
      await add({ role: 'user', content: 'tick the netflix emails and archive them', md: 'tick the netflix emails and archive them' });
      await add({ role: 'assistant', content: '', md: '', tool_calls: [call('f1', 'page_read', { mode: 'find_text', query: 'Netflix' })] });
      await add({ role: 'tool', tool_call_id: 'f1', content: JSON.stringify({ ok: true, mode: 'find_text', query: 'Netflix', count: 3, matches: [match(10, 'New this week'), match(20, 'Top picks'), match(30, 'Continue watching')] }) });
      await add({ role: 'assistant', content: '', md: '', tool_calls: [call('c1', 'page_act', { action: 'click', ref: 11 })] });
      await add({ role: 'tool', tool_call_id: 'c1', content: JSON.stringify({ ok: true, action: 'click', effect: ticked, page: { url: page }, items: [{ ref: 40, role: 'button', name: 'Archive' }] }) });
      await add({ role: 'assistant', content: '', md: '', tool_calls: [call('c2', 'page_act', { action: 'click', ref: 21 })] });
      await add({ role: 'tool', tool_call_id: 'c2', content: JSON.stringify({ ok: true, action: 'click', effect: ticked, click_each_ready: true, page: { url: page } }) });
      await add({ role: 'assistant', content: '', md: '', tool_calls: [call('e1', 'page_act', { action: 'click_each', refs: [31] })] });
      await add({ role: 'tool', tool_call_id: 'e1', content: JSON.stringify({ ok: true, action: 'click_each', effect: 'clicked 1', clicked: [31], page: { url: page } }) });
      await add({ role: 'assistant', content: '', md: '', tool_calls: [call('a1', 'page_act', { action: 'click', ref: 40 })] });
      await add({ role: 'tool', tool_call_id: 'a1', content: JSON.stringify({ ok: true, action: 'click', effect: 'clicked (synthetic); page reacted', page: { url: page }, messages: [{ text: '3 conversations archived.' }] }) });
      await add({ role: 'assistant', content: 'I ticked the three Netflix emails and archived them.', md: 'I ticked the three Netflix emails and archived them.' });
      return chat.id;
    })()`);
    page = await openPage(ext, bulkUrl);
    await ensurePanelOpen(page, bulkUrl);
    helpers = panelHelpers(ext, page);
    await helpers.setViewport(1728, 925, 2);
    await helpers.showTab('macros');
    const bulkInbox = async () => JSON.parse(await chrome.evaluate(page, `JSON.stringify({
      boxes: window.__boxClicks.slice(), stars: window.__starClicks.slice(), archived: window.__archived.slice(),
      archiveClicks: window.__archiveClicks, refreshClicks: window.__refreshClicks,
      ticked: Array.from(document.querySelectorAll('tbody input:checked')).map((b) => b.closest('tr').dataset.label),
      status: document.getElementById('inbox-status').textContent })`));
    const bulkDetails = () => inPanel(`return Array.from(root.querySelectorAll('#macro-run-card .macro-run-step')).map((s) => (s.querySelector('.macro-run-detail') || {}).textContent || '');`);
    const openBulkSteps = () => inPanel(`const t = root.querySelector('#macro-run-card [data-action="macro-run-toggle-steps"]'); if (t && t.getAttribute('aria-expanded') !== 'true') t.click(); return 1;`);

    await mouseClick(`#macros-list [data-action="macro-run"][data-macro-id="${bulkIds.guess}"]`);
    await checkSoon('a step whose rows each hold two such buttons fails, names the row, and clicks neither',
      async () => ({ card: await card(), details: await bulkDetails(), page: await bulkInbox() }),
      (x) => x.card.badge === 'Failed at step 1' && x.card.steps.join() === 'failed' && /^A row holds two controls this step could click \("Reddit Anthropic caught a model"\), so none was clicked\./.test(x.card.reason)
        && x.page.stars.length === 0 && x.page.boxes.length === 0, { timeout: 25000 });

    await mouseClick(`#macros-list [data-action="macro-run"][data-macro-id="${bulkIds.archive}"]`);
    const archiveRun = await checkSoon('the archive macro ticks the three unticked Reddit rows, one click each, leaves the ticked one alone, and archives all four',
      async () => ({ card: await card(), details: await bulkDetails(), page: await bulkInbox() }),
      (x) => x.card.badge === 'Done' && x.card.steps.join() === 'ok,ok'
        && x.page.boxes.join('|') === 'Reddit Anthropic caught a model|Reddit Why Opus talks German|Reddit Opus Max'
        && x.page.archived.slice().sort().join('|') === 'Reddit Anthropic caught a model|Reddit Claude Profiles|Reddit Opus Max|Reddit Why Opus talks German'
        && x.page.ticked.length === 0 && x.page.status === '4 conversations archived.', { timeout: 30000 });
    check('the run card lists the rows it ticked and the one already on',
      archiveRun.details[0] === 'Turned on 3: "Reddit Anthropic caught a model", "Reddit Why Opus talks German", "Reddit Opus Max". 1 was already on, so it was not clicked.', archiveRun.details);
    await openBulkSteps();
    await wait(200);
    await shoot('36-bulk-run-ticks-and-archives.png');

    await mouseClick(`#macros-list [data-action="macro-run"][data-macro-id="${bulkIds.archive}"]`);
    const noneRun = await checkSoon('run again with no Reddit row left, the macro ends as done at the bulk step and never clicks Archive',
      async () => ({ card: await card(), details: await bulkDetails(), page: await bulkInbox() }),
      (x) => x.card.badge === 'Done' && /\bis-final\b/.test(x.card.cls || '') && x.card.steps.join() === 'ok,skipped'
        && x.page.archiveClicks === 1 && x.page.boxes.length === 3, { timeout: 30000 });
    check('the card says nothing matched and why the rest did not run',
      noneRun.details[0] === 'No row has "Reddit", so nothing was clicked.' && noneRun.details[1] === 'Not run, since step 1 had nothing to click.'
        && noneRun.card.reason === 'Step 1 had nothing to click, so the macro stopped there.', { details: noneRun.details, reason: noneRun.card.reason });
    await openBulkSteps();
    await wait(200);
    await shoot('37-bulk-run-nothing-to-click.png');

    await mouseClick(`#macros-list [data-action="macro-run"][data-macro-id="${bulkIds.none}"]`);
    await checkSoon('a step set to carry on when no row matches is skipped, and the next step runs',
      async () => ({ card: await card(), details: await bulkDetails(), page: await bulkInbox() }),
      (x) => x.card.badge === 'Done' && x.card.steps.join() === 'skipped,ok' && x.details[0] === 'No row has "Hacker News", so nothing was clicked.'
        && x.page.refreshClicks === 1 && x.page.boxes.length === 3, { timeout: 30000 });

    await mouseClick(`#macros-list [data-action="macro-run"][data-macro-id="${bulkIds.many}"]`);
    await checkSoon('a step that would tick 51 rows fails before ticking any, and says how many it found',
      async () => ({ card: await card(), details: await bulkDetails(), page: await bulkInbox() }),
      (x) => x.card.badge === 'Failed at step 2' && x.card.steps.join() === 'ok,failed'
        && x.card.reason === '51 rows have "digest", more than the 50 a step clicks, so none was clicked. Use words fewer rows have.'
        && x.page.boxes.length === 3 && x.page.ticked.length === 0, { timeout: 30000 });

    // The editor shows the step in the run card's words, with its own fields, and Save keeps them.
    await mouseClick(`[data-action="macro-edit"][data-macro-id="${bulkIds.archive}"]`);
    await checkSoon('the editor sums up the bulk step in the run card\'s words', () => inPanel(`
      return Array.from(root.querySelectorAll('#macro-editor-body .macro-step-summary-text')).map((s) => s.textContent);`),
      (x) => Array.isArray(x) && x[0] === 'Turn on every checkbox whose row has "Reddit"' && x.length === 2);
    await openStep(0);
    const bulkFields = await inPanel(`
      const s = root.querySelector('.macro-step[data-step-index="0"]');
      const v = (n) => { const el = s.querySelector('[data-field="' + n + '"]'); return el ? el.value : null; };
      return { action: v('action'), role: v('role'), rowHas: v('rowHas'), name: v('name'), state: v('toggleState'), whenNone: v('whenNone'), proof: v('proofKind'), nth: v('nth') };`);
    check('the open bulk step shows its kind, words, state and what to do when none matches, and no proof or "which match"',
      bulkFields.action === 'click_each' && bulkFields.role === 'checkbox' && bulkFields.rowHas === 'Reddit' && bulkFields.name === '' && bulkFields.state === 'on'
        && bulkFields.whenNone === '' && bulkFields.proof === null && bulkFields.nth === null, bulkFields);
    await scrollEditorTo('.macro-step[data-step-index="0"]', 'center');
    await wait(200);
    await shoot('38-bulk-step-editor.png');
    for (const [width, height, scale, name] of [[1728, 925, 2, '38e-bulk-step-editor-macbook.png'], [390, 844, 3, '38a-bulk-step-editor-phone.png'], [820, 1180, 2, '38b-bulk-step-editor-tablet.png'], [1440, 900, 1, '38c-bulk-step-editor-laptop.png'], [1920, 1080, 1, '38d-bulk-step-editor-wide.png']]) {
      await helpers.setViewport(width, height, scale);
      await wait(300);
      const fit = await inPanel(`
        const body = root.getElementById('macro-editor-body');
        const bodyBox = body.getBoundingClientRect();
        const fields = Array.from(root.querySelectorAll('.macro-step.is-open .stg-input'));
        // A select cuts its chosen option short with no overflow, so its text is measured: the
        // option's width plus the box's padding and arrow must fit inside the box.
        const ruler = document.createElement('canvas').getContext('2d');
        const clipped = Array.from(root.querySelectorAll('.macro-step.is-open select')).filter((sel) => {
          const style = getComputedStyle(sel);
          ruler.font = style.font;
          const text = sel.selectedOptions[0] ? sel.selectedOptions[0].textContent : '';
          return ruler.measureText(text).width + parseFloat(style.paddingLeft) + 24 > sel.clientWidth;
        }).map((sel) => sel.dataset.field);
        return { count: fields.length, clipped, overflow: body.scrollWidth > body.clientWidth + 1, inside: fields.every((f) => { const r = f.getBoundingClientRect(); return r.left >= bodyBox.left - 1 && r.right <= bodyBox.right + 1; }) };`);
      check('at ' + width + 'px the open bulk step\'s fields fit the editor, and every choice shows whole', fit.count >= 6 && !fit.overflow && fit.inside && fit.clipped.length === 0, fit);
      await scrollEditorTo('.macro-step[data-step-index="0"]', 'center');
      await wait(200);
      await shoot(name);
    }
    await helpers.setViewport(1728, 925, 2);
    await wait(300);
    await inPanel(`const sel = root.querySelector('.macro-step[data-step-index="0"] [data-field="whenNone"]'); sel.value = 'continue'; sel.dispatchEvent(new Event('change', { bubbles: true })); return 1;`);
    await mouseClick('[data-action="macro-editor-save"]');
    await checkSoon('Save keeps the bulk step, with carry on set', () => chrome.evaluate(worker, `ABChatShared.panelDataRepo.getMacro(${bulkIds.archive}).then((m) => m.format + ':' + JSON.stringify(m.steps[0]))`),
      (x) => x === '9:{"action":"click_each","target":{"role":"checkbox"},"rowHas":"Reddit","state":"on","whenNone":"continue"}', { timeout: 10000 });

    // Save as macro on that chat: one bulk step that picks rows by the search's words, then the
    // Archive click, and the macro then runs on the page.
    await helpers.showTab('chats');
    await helpers.clickWhenPresent(`[data-action="select-chat"][data-chat-id="${bulkChatId}"]`, 'the Netflix chat');
    await checkSoon('the Netflix reply offers Save as macro', () => inPanel(`return root.querySelectorAll('[data-action="save-as-macro"]').length;`), (x) => x === 1);
    await inPanel(`root.querySelector('[data-action="save-as-macro"]').click(); return 1;`);
    // Every row's box has the same name here, so the step keeps it. The page's "3 conversations
    // archived." counts what the bulk step ticked, so it is not taken as Archive's proof.
    await checkSoon('Save as macro makes one bulk step from the search and the clicks, then the Archive click with no counted proof',
      () => inPanel(`
        const steps = Array.from(root.querySelectorAll('.macro-step'));
        const field = (step, name) => { const el = step.querySelector('[data-field="' + name + '"]'); return el ? el.value : null; };
        const box = root.querySelector('.macro-problems');
        return {
          open: !root.getElementById('macro-editor-overlay').classList.contains('hidden'),
          problems: box ? box.textContent.replace(/\\s+/g, ' ').trim() : '',
          summaries: steps.map((s) => s.querySelector('.macro-step-summary-text').textContent),
          rowHas: steps[0] ? field(steps[0], 'rowHas') : null
        };`),
      (x) => x.open && x.summaries.length === 2 && x.summaries[0] === 'Turn on every "Select conversation" checkbox whose row has "Netflix"'
        && x.summaries[1] === 'Click "Archive" (button)' && x.rowHas === 'Netflix'
        && /The page said "3 conversations archived\." after this step, which counts what the step that clicks many did/.test(x.problems));
    await shoot('39-bulk-save-as-macro.png');
    await mouseClick('[data-action="macro-editor-save"]');
    const bulkSaved = await checkSoon('Save stores the bulk step and the Archive click', () => chrome.evaluate(worker, `ABChatShared.panelDataRepo.listMacros().then((rows) => {
        const m = rows.find((r) => r.steps && r.steps[0] && r.steps[0].action === 'click_each' && r.steps[0].rowHas === 'Netflix');
        return m ? { id: m.id, format: m.format, steps: m.steps.map((s) => s.action).join() } : null; })`),
      (x) => !!x && x.format === 9 && x.steps === 'click_each,click', { timeout: 10000 });
    await helpers.showTab('macros');
    await checkSoon('the saved Netflix macro is listed with Run', () => inPanel(`return !!root.querySelector('#macros-list [data-action="macro-run"][data-macro-id="${bulkSaved.id}"]');`), (x) => x === true);
    await mouseClick(`#macros-list [data-action="macro-run"][data-macro-id="${bulkSaved.id}"]`);
    await checkSoon('the saved macro ticks the three Netflix rows and archives them',
      async () => ({ card: await card(), page: await bulkInbox() }),
      (x) => x.card.badge === 'Done' && x.card.steps.join() === 'ok,ok'
        && x.page.boxes.slice(3).join('|') === 'Netflix New this week|Netflix Top picks|Netflix Continue watching'
        && x.page.archived.slice(4).sort().join('|') === 'Netflix Continue watching|Netflix New this week|Netflix Top picks', { timeout: 30000 });
    await openBulkSteps();
    await wait(200);
    await shoot('40-bulk-saved-macro-run.png');
  } finally {
    await chrome.close();
  }
  return checks;
}
