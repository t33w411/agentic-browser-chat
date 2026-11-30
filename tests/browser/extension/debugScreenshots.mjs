// Kept screenshots ("Keep screenshots for debugging") with the real extension. The store in the
// worker: an add refused while the setting is off and from a tab, the trim to the newest 50, rows
// listed without their pictures, a picture read back with its download name, and deleting by run.
// Then a real agent run on site/feedback.html with only the model stubbed in the offscreen
// document: it calls take_screenshot and page_observe with look, so the tab captures the screen
// twice and the offscreen document draws the refs; both pictures land in the store under the run id
// of the run's API log record, and neither the saved chat nor the log record holds a picture. The
// API log viewer lists them under that record, shows one on Show and downloads one on Download, and
// the rows fit from 390px to 1920px and at 1728x925 at 2x. The settings row counts them, saves the
// toggle, repaints it from another tab and deletes them all; deleting a log or clearing the logs
// takes its screenshots with it.
//
// Checked against the extension before this change, by running this suite on a copy of the working
// tree with every file this change edited put back as it was and the new files left in place but
// unlisted: 38 of the 49 checks fail. The store checks fail at the first call, since the worker never
// loads the store, and every check on the kept pictures, the viewer and the settings row fails. The
// 11 that pass there do so on purpose: the offscreen document opens, the stubbed run logs its record,
// the two leak checks hold when nothing is kept, and the settings view opens at each width.
//
// Set ABCHAT_TEST_SHOTS to a folder to save screenshots of the log viewer and the settings row.
import { copyFileSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { wait, waitUntil } from '../lib/cdp.mjs';
import { checkList, startWithExtension } from '../lib/extension.mjs';
import { activateTab, openPage, panelHelpers, prepareExtension, togglePanel, waitForPanelReady } from '../lib/panelPage.mjs';

const RUN_TIMEOUT_MS = 30000;

export async function run({ extPath, urls }) {
  const pageUrl = urls.feedback;
  const shotsDir = process.env.ABCHAT_TEST_SHOTS || '';
  const { checks, check, checkSoon } = checkList();
  const ext = await startWithExtension(extPath, { windowSize: '1400,1000' });
  const { chrome } = ext;
  const downloadDir = mkdtempSync(join(tmpdir(), 'abchat-shot-downloads-'));
  try {
    const worker = await prepareExtension(ext);
    await chrome.send('Browser.setDownloadBehavior', { behavior: 'allowAndName', downloadPath: downloadDir, eventsEnabled: true });
    const inStore = (body) => chrome.evaluate(worker, `(async () => { const s = ABChatBackground.debugScreenshotsStore; ${body} })()`);
    const setKeep = (on) => chrome.evaluate(worker, `new Promise((r) => chrome.storage.sync.get('abchatSettings', (v) => chrome.storage.sync.set({ abchatSettings: Object.assign({}, v.abchatSettings, { keepDebugScreenshots: ${on ? 'true' : 'false'} }) }, () => r(true))))`);
    const keepSetting = () => chrome.evaluate(worker, `new Promise((r) => chrome.storage.sync.get('abchatSettings', (v) => r(v.abchatSettings ? v.abchatSettings.keepDebugScreenshots : undefined)))`);

    // ---- The store ----
    // A small real JPEG, drawn in the worker, so the trim and the reads work on true sizes.
    const store = await inStore(`
      const canvas = new OffscreenCanvas(40, 30);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#2563eb';
      ctx.fillRect(0, 0, 40, 30);
      const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.8 });
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let binary = '';
      for (const b of bytes) binary += String.fromCharCode(b);
      const dataUrl = 'data:image/jpeg;base64,' + btoa(binary);
      const handle = (fn, args, sender) => new Promise((resolve) => s.handleOp({ fn, args }, sender || {}, resolve));
      await s.clearAll();
      const out = { fileBytes: bytes.length };
      out.whileOff = await handle('add', [{ runId: 'trim-run', origin: 'screen', dataUrl }]);
      return { out, dataUrl };`);
    check('an add while the setting is off keeps nothing', store?.out?.whileOff?.ok === true && store.out.whileOff.result.kept === false, store);
    await setKeep(true);
    const trimmed = await inStore(`
      const dataUrl = ${JSON.stringify(store?.dataUrl || '')};
      const handle = (fn, args, sender) => new Promise((resolve) => s.handleOp({ fn, args }, sender || {}, resolve));
      const out = {};
      out.fromTab = await handle('add', [{ runId: 'trim-run', origin: 'screen', dataUrl }], { tab: { id: 9 } });
      out.first = await handle('add', [{ runId: 'trim-run', origin: 'screen', toolName: 'take_screenshot', step: 4, dataUrl }]);
      for (let i = 0; i < 51; i++) await s.add({ runId: 'trim-run', origin: i % 2 ? 'look' : 'screen', toolName: 'take_screenshot', step: 4, dataUrl });
      out.stats = await s.stats();
      out.listed = await s.listForRun('trim-run');
      out.firstKept = out.listed.some((r) => r.id === out.first.result.id);
      out.got = await s.get(out.listed[0].id);
      out.got = out.got && { fileName: out.got.fileName, same: out.got.dataUrl === dataUrl, bytes: out.got.bytes };
      out.listedHasPicture = out.listed.some((r) => 'dataUrl' in r);
      out.deleted = await s.deleteRuns(['trim-run']);
      out.after = await s.stats();
      return out;`);
    check('an add from a tab is refused', trimmed?.fromTab?.ok === false, trimmed);
    check('with the setting on an add is kept', trimmed?.first?.ok === true && trimmed.first.result.kept === true, trimmed && trimmed.first);
    check('52 pictures are trimmed to the newest 50, the oldest going first', trimmed?.stats?.count === 50 && trimmed.listed.length === 50 && !trimmed.firstKept,
      { stats: trimmed?.stats, listed: trimmed?.listed?.length, firstKept: trimmed?.firstKept, error: trimmed?.error });
    check('the total is the decoded file sizes', !!store?.out?.fileBytes && trimmed?.stats?.bytes === 50 * store.out.fileBytes, { bytes: trimmed?.stats?.bytes, each: store?.out?.fileBytes });
    check('listed rows carry no picture', trimmed?.listedHasPicture === false);
    check('a picture reads back whole, with its download name', trimmed?.got?.same === true && /^abchat-screenshot-\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d-turn4-take-screenshot(-look)?\.jpg$/.test(trimmed.got.fileName),
      trimmed && trimmed.got);
    check('deleting a run removes its pictures', trimmed?.deleted?.deleted === 50 && trimmed.after.count === 0, trimmed && { deleted: trimmed.deleted, after: trimmed.after });

    // ---- A real run: take_screenshot and a look, with the model stubbed ----
    const page = await openPage(ext, pageUrl);
    await activateTab(ext, pageUrl);
    await togglePanel(ext, pageUrl);
    await waitForPanelReady(ext, page);
    const { inPanel, setMode, setViewport, mouseClick } = panelHelpers(ext, page);
    // Brings what the shot is about into view inside the panel first.
    const shoot = async (name, selector) => {
      if (!shotsDir) return;
      if (selector) await inPanel(`const el = root.querySelector(${JSON.stringify(selector)}); if (el) el.scrollIntoView({ block: 'start' }); await sleep(100); return 1;`);
      const shot = await chrome.send('Page.captureScreenshot', { format: 'png' }, page);
      if (shot.result && shot.result.data) writeFileSync(join(shotsDir, name), Buffer.from(shot.result.data, 'base64'));
    };

    const offscreenReady = await chrome.evaluate(worker, 'ensureOffscreenDocumentForServiceWorker()');
    const offscreenTarget = offscreenReady === true
      && (await chrome.send('Target.getTargets')).result.targetInfos.find((t) => t.url.indexOf(ext.extId) !== -1 && t.url.endsWith('/offscreen/offscreen.html'));
    check('the offscreen document is open', !!offscreenTarget, offscreenReady);
    const offscreen = await chrome.attach(offscreenTarget.targetId);
    await chrome.evaluate(offscreen, `(() => {
      const client = ABChatAgent.client;
      window.__keptShotCalls = 0;
      client.streamCompletion = async function () {
        const n = window.__keptShotCalls++;
        const call = (id, name, args) => ({ message: { role: 'assistant', content: '', tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, usage: null });
        if (n === 0) return call('call_kept_shot', 'take_screenshot', {});
        if (n === 1) return call('call_kept_look', 'page_observe', { look: true });
        return { message: { role: 'assistant', content: 'Checked the page.' }, usage: null };
      };
      return true;
    })()`);

    await inPanel(`const ta = root.querySelector('.chat-textarea'); ta.value = 'kept screenshot check'; ta.dispatchEvent(new Event('input', { bubbles: true })); return 1;`);
    await mouseClick('.send-btn');
    const runRecord = await checkSoon('the run ends and writes its API log record', () => chrome.evaluate(worker, `(async () => {
      const rows = await ABChatContent.apiLogger.getLogSummaries(10, 0);
      const row = rows.find((r) => r.requestType === 'chat' && r.runId);
      return row ? { id: row.id, runId: row.runId, chatId: row.chatId, status: row.status, iterations: row.iterationCount } : null;
    })()`), (v) => !!v && v.iterations === 3, { timeout: RUN_TIMEOUT_MS });
    const runId = runRecord?.runId;
    const kept = await checkSoon('both pictures are kept under the run id of the log record', () => chrome.evaluate(worker, `(async () => {
      const rows = await ABChatBackground.debugScreenshotsStore.listForRun(${JSON.stringify(runId || '')});
      const out = [];
      for (const row of rows) {
        const full = await ABChatBackground.debugScreenshotsStore.get(row.id);
        const bitmap = await createImageBitmap(await (await fetch(full.dataUrl)).blob());
        out.push({ id: row.id, toolName: row.toolName, toolCallId: row.toolCallId, step: row.step, origin: row.origin, mimeType: row.mimeType,
          width: row.width, height: row.height, decodedWidth: bitmap.width, decodedHeight: bitmap.height, bytes: row.bytes, fileName: full.fileName, head: full.dataUrl.slice(23, 223) });
      }
      return out;
    })()`), (v) => Array.isArray(v) && v.length === 2, { timeout: 5000 });
    const [shotRow, lookRow] = Array.isArray(kept) ? kept : [];
    check('the screenshot is kept as take_screenshot\'s call in turn 1', shotRow && shotRow.toolName === 'take_screenshot' && shotRow.toolCallId === 'call_kept_shot' && shotRow.step === 1 && shotRow.origin === 'screen', shotRow);
    check('the look is kept as page_observe\'s call in turn 2', lookRow && lookRow.toolName === 'page_observe' && lookRow.toolCallId === 'call_kept_look' && lookRow.step === 2 && lookRow.origin === 'look', lookRow);
    // A capture that already fits is kept as it came, as take_screenshot shows it, so a PNG is fine.
    check('each kept picture is within 1536 pixels and its stated size is its real size',
      Array.isArray(kept) && kept.length === 2 && kept.every((r) => (r.mimeType === 'image/jpeg' || r.mimeType === 'image/png') && r.fileName.endsWith(r.mimeType === 'image/png' ? '.png' : '.jpg') && r.decodedWidth === r.width && r.decodedHeight === r.height && Math.max(r.width, r.height) <= 1536 && r.width > 0 && r.bytes > 0), kept);
    const leaks = await chrome.evaluate(worker, `(async () => {
      const heads = ${JSON.stringify((Array.isArray(kept) ? kept : []).map((r) => r.head))};
      const log = await ABChatContent.apiLogger.getLog(${JSON.stringify(runRecord ? runRecord.id : 0)});
      const logText = JSON.stringify(log || {});
      const chat = await ABChatShared.panelDataRepo.getChat(${JSON.stringify(runRecord ? runRecord.chatId : 0)});
      const savedText = JSON.stringify((chat && chat.messages) || []);
      return { inLog: heads.some((h) => h && logText.indexOf(h) !== -1), inSaved: heads.some((h) => h && savedText.indexOf(h) !== -1), placeholder: logText.indexOf('[image data omitted from log]') !== -1, savedLength: savedText.length };
    })()`);
    check('neither picture is in the API log record, which still shows where they were sent', leaks && leaks.inLog === false && leaks.placeholder === true, leaks);
    check('neither picture is in a saved message', leaks && leaks.inSaved === false && leaks.savedLength > 0, leaks);

    // ---- The API log viewer ----
    // Closes any open record first and waits for the new render's section, so a check never reads
    // the previous render while the new one is on its way. An earlier version skipped the close,
    // and its waits passed on the old rows.
    const openRecord = async () => {
      if (!runRecord?.id) return;
      await inPanel(`const back = root.querySelector('[data-action="close-log-detail"]'); const overlay = root.getElementById('logs-detail-overlay');
        if (overlay && !overlay.classList.contains('hidden') && back) back.click();
        root.getElementById('logs-detail-body').innerHTML = '';
        root.querySelector('[data-action="set-tab"][data-tab="logs"]').click(); return 1;`);
      await waitUntil(() => inPanel(`return !!root.querySelector('#logs-list-container .log-row[data-log-id="${runRecord.id}"]');`), (v) => v === true);
      await inPanel(`root.querySelector('#logs-list-container .log-row[data-log-id="${runRecord.id}"]').click(); return 1;`);
      await waitUntil(() => inPanel(`const wrap = root.getElementById('log-detail-shots'); return !!wrap && !wrap.classList.contains('hidden') && wrap.querySelectorAll('.log-shot').length === 2;`), (v) => v === true);
    };
    const shotRows = () => inPanel(`
      const wrap = root.getElementById('log-detail-shots');
      if (!wrap) return { noWrap: true };
      const body = root.getElementById('logs-detail-body');
      const rows = Array.from(wrap.querySelectorAll('.log-shot')).map((li) => {
        const r = li.getBoundingClientRect();
        const buttons = Array.from(li.querySelectorAll('.log-shot-actions button')).map((b) => b.getBoundingClientRect());
        const title = li.querySelector('.log-shot-title');
        const img = li.querySelector('.log-shot-img');
        return { title: title.textContent, meta: li.querySelector('.log-shot-meta').textContent, rowLeft: Math.round(r.left), rowRight: Math.round(r.right),
          buttonsRight: Math.round(Math.max(...buttons.map((b) => b.right))), buttonsLeft: Math.round(Math.min(...buttons.map((b) => b.left))),
          titleRight: Math.round(title.getBoundingClientRect().right), onScreen: buttons.every((b) => b.right <= innerWidth && b.left >= 0),
          img: img ? { natural: img.naturalWidth, width: Math.round(img.getBoundingClientRect().width), complete: img.complete } : null,
          toggleText: li.querySelector('[data-action="log-shot-toggle"]').textContent };
      });
      return { hidden: wrap.classList.contains('hidden'), heading: (wrap.querySelector('.log-detail-section-title') || {}).textContent || '', rows, bodyScroll: body.scrollWidth, bodyClient: body.clientWidth };`);
    const rowsFit = (v) => !!v && Array.isArray(v.rows) && !v.hidden && v.rows.length === 2 && v.bodyScroll <= v.bodyClient + 1
      && v.rows.every((r) => r.buttonsRight <= r.rowRight && r.titleRight <= r.buttonsLeft && r.onScreen);
    await setMode('expanded');
    await openRecord();
    const listed = await checkSoon('the log record lists its two screenshots', shotRows, (v) => Array.isArray(v?.rows) && !v.hidden && v.rows.length === 2);
    check('the rows name the turn, the tool and the kind', listed?.heading === 'Screenshots (2)'
      && listed.rows[0].title === 'Turn 1 \u00b7 take_screenshot' && listed.rows[1].title === 'Turn 2 \u00b7 page_observe, numbered boxes', listed);
    const firstMeta = listed?.rows?.[0]?.meta || '';
    check('a row says when it was taken, its size in pixels and on disk', !!shotRow && /\d\d:\d\d:\d\d/.test(firstMeta) && firstMeta.indexOf(shotRow.width + ' \u00d7 ' + shotRow.height) !== -1 && /KB|MB| B/.test(firstMeta), listed);
    await inPanel(`root.querySelector('#log-detail-shots .log-shot [data-action="log-shot-toggle"]').click(); return 1;`);
    const shown = await checkSoon('Show puts the picture under its row, inside the row', shotRows, (v) => !!shotRow && v?.rows?.[0]?.img?.complete === true && v.rows[0].img.natural === shotRow.width);
    const shownRow = shown?.rows?.[0];
    check('the shown picture fits the row and its button says Hide', !!shownRow?.img && shownRow.img.width <= shownRow.rowRight - shownRow.rowLeft && shownRow.toggleText === 'Hide', shown);
    await shoot('kept-shots-log-expanded.png', '#log-detail-shots');
    await inPanel(`root.getElementById('log-view-toggle-btn').click(); await sleep(100); root.getElementById('log-view-toggle-btn').click(); return 1;`);
    await checkSoon('switching to JSON and back lists the screenshots again', shotRows, (v) => Array.isArray(v?.rows) && !v.hidden && v.rows.length === 2);

    const beganBefore = chrome.events.filter((e) => e.method === 'Browser.downloadWillBegin').length;
    await inPanel(`root.querySelectorAll('#log-detail-shots .log-shot [data-action="log-shot-download"]')[1].click(); return 1;`);
    const downloaded = await checkSoon('Download saves the look under its file name', () => {
      const begun = chrome.events.filter((e) => e.method === 'Browser.downloadWillBegin').slice(beganBefore);
      const done = begun.find((e) => chrome.events.some((p) => p.method === 'Browser.downloadProgress' && p.params.guid === e.params.guid && p.params.state === 'completed'));
      return done ? { name: done.params.suggestedFilename, guid: done.params.guid } : { begun: begun.map((e) => e.params.suggestedFilename) };
    }, (v) => !!lookRow && !!v && v.name === lookRow.fileName, { timeout: 8000 });
    const onDisk = downloaded && downloaded.guid ? await waitUntil(() => { try { return statSync(join(downloadDir, downloaded.guid)).size; } catch (errStat) { return 0; } }, (n) => n === (lookRow && lookRow.bytes)) : 0;
    check('the downloaded file is the kept picture, byte for byte in size', lookRow && onDisk === lookRow.bytes, { onDisk, bytes: lookRow && lookRow.bytes });
    if (shotsDir && downloaded && downloaded.guid && onDisk) copyFileSync(join(downloadDir, downloaded.guid), join(shotsDir, 'kept-look-as-downloaded-' + downloaded.name));

    // The rows at each width the user checks, in the mode a user would be in there.
    await setMode('reduced');
    await openRecord();
    await checkSoon('in reduced mode the rows fit the panel', shotRows, rowsFit);
    await shoot('kept-shots-log-reduced.png', '#log-detail-shots');
    for (const [width, height, scale, mode] of [[390, 844, 1, 'reduced'], [820, 1180, 1, 'reduced'], [1440, 900, 1, 'expanded'], [1920, 1080, 1, 'expanded'], [1728, 925, 2, 'expanded']]) {
      await setViewport(width, height, scale);
      await setMode(mode);
      await openRecord();
      await checkSoon('at ' + width + 'x' + height + (scale > 1 ? ' at 2x' : '') + ' in ' + mode + ' mode, the screenshot rows fit', shotRows, rowsFit);
      await shoot('kept-shots-log-' + width + (scale > 1 ? '-2x' : '') + '.png', '#log-detail-shots');
    }

    // ---- The settings row ----
    const openSettings = () => checkSoon('the settings view opens', () => inPanel(`
      const view = root.getElementById('view-settings');
      if (view && view.classList.contains('hidden')) root.querySelector('.ctrl-btn[data-action="set-tab"][data-tab="settings"]').click();
      await sleep(50);
      return !!view && !view.classList.contains('hidden') && view.getBoundingClientRect().width > 0;`), (v) => v === true);
    const settingsRow = () => inPanel(`
      const row = root.getElementById('settings-kept-shots-row');
      if (!row) return null;
      row.scrollIntoView({ block: 'center' });
      const clear = root.getElementById('settings-kept-shots-clear-btn');
      const box = row.querySelector('.stg-kept-shots').getBoundingClientRect();
      const toggle = row.querySelector('.ts').getBoundingClientRect();
      const c = clear.getBoundingClientRect();
      return { summary: root.getElementById('settings-kept-shots-summary').textContent, toggle: root.getElementById('settings-kept-shots-toggle').checked,
        clearShown: !clear.classList.contains('hidden'), clearInBox: clear.classList.contains('hidden') || (c.right <= box.right && c.left >= box.left),
        toggleOnScreen: toggle.right <= innerWidth };`);
    const settingsFit = (v) => !!v && v.clearInBox && v.toggleOnScreen;
    await setViewport(1400, 1000);
    await setMode('expanded');
    await openSettings();
    const summary = await checkSoon('the settings row counts the kept screenshots, with the toggle on and Delete all shown', settingsRow,
      (v) => !!v && /^2 screenshots kept, [\d.]+ (KB|MB)$/.test(v.summary) && v.toggle === true && v.clearShown);
    check('the settings row fits in expanded mode', settingsFit(summary), summary);
    await shoot('kept-shots-settings-expanded.png', '#settings-kept-shots-row');
    for (const [width, height, scale, mode] of [[390, 844, 1, 'reduced'], [820, 1180, 1, 'reduced'], [1440, 900, 1, 'expanded'], [1920, 1080, 1, 'expanded'], [1728, 925, 2, 'expanded']]) {
      await setViewport(width, height, scale);
      await setMode(mode);
      await openSettings();
      await checkSoon('at ' + width + 'x' + height + (scale > 1 ? ' at 2x' : '') + ' in ' + mode + ' mode, the settings row fits', settingsRow, settingsFit);
      await shoot('kept-shots-settings-' + width + (scale > 1 ? '-2x' : '') + '.png', '#settings-kept-shots-row');
    }
    await setViewport(1400, 1000);
    await setMode('expanded');
    await openSettings();

    await chrome.evaluate(page, `(() => {
      const toggle = document.getElementById('abchat-panel-shadow-host').shadowRoot.getElementById('settings-kept-shots-toggle');
      toggle.checked = false;
      toggle.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`, ext.isolatedContextId(page));
    await checkSoon('turning the toggle off saves keepDebugScreenshots: false', keepSetting, (v) => v === false);
    await setKeep(true);
    await checkSoon('turning it on in another tab repaints the toggle here', settingsRow, (v) => !!v && v.toggle === true);

    await inPanel(`root.getElementById('settings-kept-shots-clear-btn').click(); await sleep(50); root.querySelector('#settings-kept-shots-row .confirm-prompt-yes').click(); return 1;`);
    await checkSoon('Delete all empties the store and the summary says so', async () => {
      const row = await settingsRow();
      const stats = await inStore('return s.stats();');
      return { summary: row && row.summary, clearShown: row && row.clearShown, count: stats && stats.count };
    }, (v) => v.summary === 'No screenshots kept' && v.clearShown === false && v.count === 0);

    // ---- Deleting a log, or clearing the logs, takes its screenshots ----
    const seeded = await chrome.evaluate(worker, `(async () => {
      const dataUrl = ${JSON.stringify(store?.dataUrl || '')};
      const logger = ABChatContent.apiLogger;
      for (const runId of ['del-run', 'keep-run']) {
        await logger.writeLog({ requestType: 'chat', timestamp: new Date().toISOString(), chatId: 1, runId, model: 'test/' + runId, status: 'success', iterationCount: 1, turns: [] });
        await ABChatBackground.debugScreenshotsStore.add({ runId, origin: 'screen', toolName: 'take_screenshot', step: 1, dataUrl });
      }
      const rows = await logger.getLogSummaries(10, 0);
      return { delId: (rows.find((r) => r.runId === 'del-run') || {}).id };
    })()`);
    await inPanel(`root.querySelector('[data-action="set-tab"][data-tab="logs"]').click(); return 1;`);
    await waitUntil(() => inPanel(`return !!root.querySelector('#logs-list-container .log-select-cb[data-log-id="${seeded.delId}"]');`), (v) => v === true);
    await inPanel(`const cb = root.querySelector('#logs-list-container .log-select-cb[data-log-id="${seeded.delId}"]'); cb.click(); await sleep(50);
      root.getElementById('api-logs-delete-selected-btn').click(); await sleep(50); root.querySelector('#logs-list-container .confirm-prompt-yes').click(); return 1;`);
    await checkSoon('deleting a log deletes its screenshots and no other run\'s', () => inStore(`return { del: (await s.listForRun('del-run')).length, keep: (await s.listForRun('keep-run')).length };`),
      (v) => !!v && v.del === 0 && v.keep === 1);
    await inPanel(`root.querySelector('[data-action="clear-api-logs"]').click(); await sleep(50); root.querySelector('#logs-list-container .confirm-prompt-yes').click(); return 1;`);
    await checkSoon('clearing the logs clears the screenshots', () => inStore('return s.stats();'), (v) => !!v && v.count === 0);
    return checks;
  } finally {
    await chrome.close();
    rmSync(downloadDir, { recursive: true, force: true });
  }
}
