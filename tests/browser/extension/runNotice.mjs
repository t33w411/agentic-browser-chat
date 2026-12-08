// Run-finish notifications with the real extension. Each run is started from a tab the way the
// panel starts one: the page's content script sends agentRunStart, the worker hands it to the
// offscreen loop, and the loop streams a stubbed reply, ends, and reports how it ended. The worker
// then decides on a notification from where the panel is looking. The suite records the worker's
// notifications.create calls and the reports it handled, and reads the toolbar badge.
//
// Covered: a run that ends while the panel shows another chat notifies and counts on the badge;
// opening that chat clears both; a run the user is watching, a run the user stopped, and a run with
// the setting off do not notify; a failed run says why; the click opens the chat in the panel; a
// reminder's click opens the panel on its task; a guide step counts as watched from its own tab,
// with the panel closed as Guide me leaves it; and the setting's switch saves and repaints.
//
// This is a new feature. Against the code before it the suite stops at its setup, since the worker
// has no run-finish handler to record. The "no notification" checks wait for the worker to finish
// handling the run's report, so they cannot pass by checking before it does. The guide step checks
// were run against a copy without the step's-tab rule in shared/runFinishNotice.js: three of them
// fail there, since a closed panel then counts as not watching and every step notifies.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { waitUntil } from '../lib/cdp.mjs';
import { checkList, startWithExtension } from '../lib/extension.mjs';
import { activateTab, openPage, panelHelpers, prepareExtension, togglePanel, waitForPanelReady } from '../lib/panelPage.mjs';

const REPLY_TEXT = 'Your flight is booked for Friday.';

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
      const make = async (title) => {
        const chat = await repo.createChat({ title, type: 'chat' });
        await repo.createMessage(chat.id, { role: 'user', content: 'Go ahead.', md: 'Go ahead.' }, { touchChat: false });
        return chat.id;
      };
      const task = await repo.createTask({ title: 'Renew the passport', body: 'Book the appointment first.' });
      return { flight: await make('Book a flight'), hotel: await make('Find a hotel'), quiet: await make('A run that is stopped'), taskId: task.id };
    })()`);

    // Records what the worker shows and which run reports it finished handling. Both are looked up
    // by name when called, so replacing the globals catches the real calls.
    await chrome.evaluate(worker, `(() => {
      self.__noticesForTest = [];
      self.__reportsForTest = [];
      const realCreate = chrome.notifications.create.bind(chrome.notifications);
      chrome.notifications.create = function (id, options, cb) { self.__noticesForTest.push({ id, options }); return realCreate(id, options, cb); };
      const realHandle = handleRunFinishedForServiceWorker;
      handleRunFinishedForServiceWorker = async function (report) {
        const entry = { report, done: false };
        self.__reportsForTest.push(entry);
        try { return await realHandle(report); } finally { entry.done = true; }
      };
      return 1;
    })()`);
    const notices = () => chrome.evaluate(worker, `self.__noticesForTest`);
    const reports = () => chrome.evaluate(worker, `self.__reportsForTest.map((e) => Object.assign({ done: e.done }, e.report))`);
    const badge = () => chrome.evaluate(worker, `new Promise((r) => chrome.action.getBadgeText({}, r))`);
    const listed = () => chrome.evaluate(worker, `new Promise((r) => chrome.notifications.getAll((all) => r(Object.keys(all || {}))))`);
    const focus = () => chrome.evaluate(worker, `new Promise((r) => chrome.windows.getLastFocused({}, (w) => r(!!(w && w.focused))))`);

    const offscreenReady = await chrome.evaluate(worker, 'ensureOffscreenDocumentForServiceWorker()');
    const offscreenTarget = offscreenReady === true
      && (await chrome.send('Target.getTargets')).result.targetInfos.find((t) => t.url.indexOf(ext.extId) !== -1 && t.url.endsWith('/offscreen/offscreen.html'));
    if (!offscreenTarget) throw new Error('The offscreen document did not open: ' + JSON.stringify(offscreenReady));
    const offscreen = await chrome.attach(offscreenTarget.targetId);
    await waitUntil(() => chrome.evaluate(offscreen, `!!(self.ABChatOffscreen && ABChatOffscreen.ready)`), (x) => x === true);
    // 'reply' streams one sentence, 'fail' answers 400, and 'hang' waits until the run is stopped.
    await chrome.evaluate(offscreen, `(() => {
      window.__replyModeForTest = 'reply';
      const realFetch = window.fetch.bind(window);
      window.fetch = async function (url, init) {
        if (String(url).indexOf('openrouter.ai/api/v1/chat/completions') === -1) return realFetch(url, init);
        const mode = window.__replyModeForTest;
        if (mode === 'fail') {
          return new Response(JSON.stringify({ error: { message: 'No endpoints found for this model.' } }), { status: 400, headers: { 'Content-Type': 'application/json' } });
        }
        if (mode === 'hang') {
          // Like the real fetch, a signal stopped before the call rejects at once. A stop that
          // lands between the run starting and its first request, which a busy machine widens,
          // otherwise leaves the run waiting for an abort event that already fired.
          return new Promise((resolve, reject) => {
            const signal = init && init.signal;
            const stopped = () => reject(new DOMException('The run was stopped.', 'AbortError'));
            if (signal && signal.aborted) { stopped(); return; }
            if (signal) signal.addEventListener('abort', stopped);
          });
        }
        const line = (delta, finish) => 'data: ' + JSON.stringify({ choices: [{ delta, finish_reason: finish || null }] }) + '\\n\\n';
        return new Response(line({ content: ${JSON.stringify(REPLY_TEXT)} }) + line({}, 'stop') + 'data: [DONE]\\n\\n', { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
      };
      return 1;
    })()`);
    const setReplyMode = (mode) => chrome.evaluate(offscreen, `(() => { window.__replyModeForTest = ${JSON.stringify(mode)}; return 1; })()`);

    const page = await openPage(ext, pageUrl);
    await togglePanel(ext, pageUrl);
    await waitForPanelReady(ext, page);
    const { inPanel, setViewport, showTab, clickWhenPresent } = panelHelpers(ext, page);
    const shoot = async (name) => {
      if (!shotsDir) return;
      const shot = await chrome.send('Page.captureScreenshot', { format: 'png' }, page);
      if (shot.result && shot.result.data) writeFileSync(join(shotsDir, name), Buffer.from(shot.result.data, 'base64'));
    };
    const pageTabId = await chrome.evaluate(worker, `(async () => { const tabs = await chrome.tabs.query({}); const t = tabs.find((x) => (x.url || '').startsWith(${JSON.stringify(pageUrl)})); return t ? t.id : null; })()`);

    // Starts a run as the panel does and waits for the worker to finish handling its report.
    const runAndWait = async (chatId) => {
      const before = (await reports()).length;
      await inPanel(`return await new Promise((r) => chrome.runtime.sendMessage({ action: 'agentRunStart', params: { chatId: ${chatId}, model: 'google/gemini-3.1-flash-lite', apiKey: 'sk-or-test-not-used', userText: 'Go ahead.', contextWindow: 1048576 } }, () => { void chrome.runtime.lastError; r(1); }));`);
      return waitUntil(async () => (await reports()).slice(before), (fresh) => fresh.length === 1 && fresh[0].done === true, { timeout: 30000 });
    };
    const noticeFor = (list, chatId) => list.filter((n) => n.id === 'abchat-run-' + chatId);

    check('Chrome reports its window as focused, which the watching checks need', await focus() === true, await focus());

    // ---- The panel shows a new chat, not the one the run is in ----
    const flightReport = await runAndWait(seeded.flight);
    check('the loop reports a finished run with the tab that started it',
      flightReport.length === 1 && flightReport[0].chatId === seeded.flight && flightReport[0].stopReason === '' && flightReport[0].failed === false && flightReport[0].awaitingUser === false && flightReport[0].initiatorTabId === pageTabId,
      { flightReport, pageTabId });
    const flightNotices = noticeFor(await notices(), seeded.flight);
    check('a run that ends while the panel shows another chat gets a notification with the chat title and no reply text',
      flightNotices.length === 1 && flightNotices[0].options.title === 'Book a flight' && flightNotices[0].options.message === 'Finished. Click to see the reply.'
        && flightNotices[0].options.message.indexOf(REPLY_TEXT) === -1 && flightNotices[0].options.silent === false,
      flightNotices);
    await checkSoon('the toolbar badge counts the chat', badge, (b) => b === '1');
    await checkSoon('Chrome lists the notification', listed, (ids) => ids.includes('abchat-run-' + seeded.flight));

    // ---- Opening that chat clears the notification and the badge ----
    await clickWhenPresent(`[data-action="select-chat"][data-chat-id="${seeded.flight}"]`, 'the flight chat');
    await checkSoon('opening the chat clears its badge count', badge, (b) => b === '', { timeout: 5000 });
    await checkSoon('opening the chat clears its notification', listed, (ids) => !ids.includes('abchat-run-' + seeded.flight), { timeout: 5000 });

    // ---- A run the user is watching ----
    const countBeforeWatched = (await notices()).length;
    await runAndWait(seeded.flight);
    check('a run in the chat the panel shows gets no notification', (await notices()).length === countBeforeWatched, (await notices()).slice(countBeforeWatched));
    check('and leaves the badge empty', await badge() === '', await badge());

    // ---- A failed run in another chat ----
    await setReplyMode('fail');
    await runAndWait(seeded.hotel);
    const hotelNotices = noticeFor(await notices(), seeded.hotel);
    check('a failed run says it failed and why', hotelNotices.length === 1 && hotelNotices[0].options.title === 'Find a hotel'
      && /^Failed: .*No endpoints found for this model\./.test(hotelNotices[0].options.message), hotelNotices);
    await checkSoon('the badge counts the failed run\'s chat', badge, (b) => b === '1');

    // ---- A run the user stopped ----
    await setReplyMode('hang');
    const countBeforeStop = (await notices()).length;
    const stopReportsBefore = (await reports()).length;
    await inPanel(`chrome.runtime.sendMessage({ action: 'agentRunStart', params: { chatId: ${seeded.quiet}, model: 'google/gemini-3.1-flash-lite', apiKey: 'sk-or-test-not-used', userText: 'Go ahead.', contextWindow: 1048576 } }, () => { void chrome.runtime.lastError; }); return 1;`);
    await waitUntil(() => chrome.evaluate(offscreen, `ABChatOffscreen.activeRunCount()`), (n) => n >= 1, { timeout: 10000 });
    await inPanel(`chrome.runtime.sendMessage({ action: 'offscreenCancelRequest', chatId: ${seeded.quiet} }, () => { void chrome.runtime.lastError; }); return 1;`);
    const stopReports = await waitUntil(async () => (await reports()).slice(stopReportsBefore), (fresh) => fresh.length === 1 && fresh[0].done === true, { timeout: 30000 });
    check('a run the user stopped reports the stop and gets no notification',
      stopReports.length === 1 && stopReports[0].stopReason === 'user' && (await notices()).length === countBeforeStop,
      { stopReports, newNotices: (await notices()).slice(countBeforeStop) });

    // ---- The setting turned off ----
    await setReplyMode('reply');
    await chrome.evaluate(worker, `ABChatShared.storageManager.saveSettings({ notifyRunFinished: false })`);
    const countBeforeOff = (await notices()).length;
    await runAndWait(seeded.quiet);
    check('with the setting off, a run in another chat gets no notification', (await notices()).length === countBeforeOff, (await notices()).slice(countBeforeOff));
    await chrome.evaluate(worker, `ABChatShared.storageManager.saveSettings({ notifyRunFinished: true })`);

    // ---- Clicking a run notification ----
    // CDP cannot click an OS notification, so the click handler's function is called directly.
    await chrome.evaluate(worker, `openRunNoticeChatForServiceWorker(${seeded.hotel}).then(() => 1)`);
    await checkSoon('the click opens the panel on the failed run\'s chat', () => inPanel(`return { title: (root.getElementById('chat-current-title') || {}).textContent || '' };`),
      (x) => x && x.title === 'Find a hotel', { timeout: 8000 });
    await checkSoon('and clears its badge count', badge, (b) => b === '', { timeout: 5000 });

    // ---- Clicking a reminder notification ----
    await showTab('chats');
    await chrome.evaluate(worker, `openReminderTaskForServiceWorker(${seeded.taskId}).then(() => 1)`);
    await checkSoon('a reminder click opens the panel on Tasks with the task in the editor',
      () => inPanel(`const view = root.getElementById('view-tasks'); const form = root.getElementById('task-editor-form'); return { tasks: !!view && !view.classList.contains('hidden'), form: !!form && !form.classList.contains('hidden'), title: (root.getElementById('tep-title-input') || {}).value || '' };`),
      (x) => x && x.tasks && x.form && x.title === 'Renew the passport', { timeout: 8000 });

    // ---- A run that ended on a guide step ----
    // These reports are sent from the offscreen document, as the loop sends them, but written here:
    // a real step needs the page_guide fixture, which the guideMe suite covers.
    const sendReport = async (report) => {
      const before = (await reports()).length;
      await chrome.evaluate(offscreen, `new Promise((r) => chrome.runtime.sendMessage({ action: 'agentRunFinished', report: ${JSON.stringify(report)} }, () => { void chrome.runtime.lastError; r(1); }))`);
      return waitUntil(async () => (await reports()).slice(before), (fresh) => fresh.length === 1 && fresh[0].done === true, { timeout: 10000 });
    };
    const guideReport = (stepTabId) => ({ chatId: seeded.quiet, initiatorTabId: pageTabId, stopReason: '', stopLimit: 0, timeoutMs: 0, failed: false, errorText: '', awaitingUser: true, guideStepTabId: stepTabId });
    // Guide me closes the panel while a step shows.
    await togglePanel(ext, pageUrl);
    await waitUntil(() => chrome.evaluate(worker, `new Promise((r) => readDesiredPanelOpenForServiceWorker(r))`), (open) => open === false);
    const countBeforeStep = (await notices()).length;
    await sendReport(guideReport(pageTabId));
    check('a guide step on the tab in front gets no notification, with the panel closed', (await notices()).length === countBeforeStep, (await notices()).slice(countBeforeStep));

    await openPage(ext, urls.feed);
    const otherTabId = await chrome.evaluate(worker, `(async () => { const tabs = await chrome.tabs.query({}); const t = tabs.find((x) => (x.url || '').startsWith(${JSON.stringify(urls.feed)})); return t ? t.id : null; })()`);
    await activateTab(ext, pageUrl);
    await sendReport(guideReport(otherTabId));
    const stepNotices = noticeFor(await notices(), seeded.quiet);
    check('a guide step on a tab behind gets a notification saying a step is waiting',
      stepNotices.length === 1 && stepNotices[0].options.message === 'A step is waiting for you on the page.', stepNotices);
    await checkSoon('and a badge count', badge, (b) => b === '1');
    await chrome.evaluate(worker, `openRunNoticeChatForServiceWorker(${seeded.quiet}).then(() => 1)`);
    await checkSoon('its click brings the step\'s tab to the front', () => chrome.evaluate(worker, `chrome.tabs.get(${otherTabId}).then((t) => t.active)`), (active) => active === true);
    await checkSoon('and being on that tab clears the badge, with the panel still closed',
      async () => ({ badge: await badge(), open: await chrome.evaluate(worker, `new Promise((r) => readDesiredPanelOpenForServiceWorker(r))`) }),
      (x) => x.badge === '' && x.open === false, { timeout: 5000 });
    await activateTab(ext, pageUrl);
    await togglePanel(ext, pageUrl);
    await waitForPanelReady(ext, page);

    // ---- The setting's switch ----
    // Settings opens from the gear in the header, not from the tab row.
    await inPanel(`root.querySelector('.ctrl-btn[data-action="set-tab"][data-tab="settings"]').click(); return 1;`);
    await waitUntil(() => inPanel(`const v = root.getElementById('view-settings'); return !!v && !v.classList.contains('hidden');`), (x) => x === true);
    const toggleState = () => inPanel(`const t = root.getElementById('settings-run-notice-toggle'); return t ? t.checked : 'missing';`);
    const storedSetting = () => chrome.evaluate(worker, `ABChatShared.storageManager.getSettings().then((s) => s.notifyRunFinished)`);
    await checkSoon('the switch shows the setting on', toggleState, (v) => v === true);
    await inPanel(`root.getElementById('settings-run-notice-toggle').click(); return 1;`);
    await checkSoon('turning the switch off saves the setting off', storedSetting, (v) => v === false);
    await inPanel(`root.getElementById('settings-run-notice-toggle').click(); return 1;`);
    await checkSoon('turning it back on saves it on', storedSetting, (v) => v === true);
    await chrome.evaluate(worker, `ABChatShared.storageManager.saveSettings({ notifyRunFinished: false })`);
    await checkSoon('a change saved elsewhere repaints the switch', toggleState, (v) => v === false);
    await chrome.evaluate(worker, `ABChatShared.storageManager.saveSettings({ notifyRunFinished: true })`);
    await checkSoon('and back', toggleState, (v) => v === true);

    // The new row at each width the panel is checked at: phone, tablet, laptop, a 1728x925 screen at
    // 2x, and wide. The switch must stay inside its row while the text wraps.
    const sizes = [[390, 844, 2], [820, 1180, 1], [1440, 900, 1], [1728, 925, 2], [1920, 1080, 1]];
    for (const [width, height, scale] of sizes) {
      await setViewport(width, height, scale);
      const rowFit = await inPanel(`const toggle = root.getElementById('settings-run-notice-toggle'); const row = toggle.closest('.stg-row'); row.scrollIntoView({ block: 'center' }); await sleep(200); const r = row.getBoundingClientRect(); const t = toggle.closest('.ts').getBoundingClientRect(); return { rowLeft: r.left, rowRight: r.right, toggleLeft: t.left, toggleRight: t.right, scrollW: row.scrollWidth, clientW: row.clientWidth };`);
      check('at ' + width + 'px the switch stays inside its row', rowFit && rowFit.toggleRight <= rowFit.rowRight + 0.5 && rowFit.toggleLeft >= rowFit.rowLeft && rowFit.scrollW <= rowFit.clientW + 1, rowFit);
      await shoot('settings-' + width + '.png');
    }
    return checks;
  } finally {
    await chrome.close();
  }
}
