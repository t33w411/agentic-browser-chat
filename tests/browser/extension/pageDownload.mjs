// page_download and a macro's Save images step in the real extension: the collector in the page's
// content script, the downloads and the hand-over to Chrome in the offscreen document, and the
// worker's permission check, consent window and chrome.downloads. The rules and the run's
// decisions are covered in Node by tests/pageDownload.test.js; this suite covers what Node cannot:
// that Chrome saves the files, where, and under what names.
//
// It runs the extension twice. As shipped, the downloads permission is optional and not held, so
// the suite answers the consent window, then saves through the offscreen document's link: one
// image as a file, several as one zip in Downloads. A second Chrome loads a copy whose manifest
// holds the permission from the start, since nothing can click Chrome's own permission dialog, and
// saves through chrome.downloads into Downloads/ABChat/<site>/. Each Chrome's profile sends its
// downloads to a folder the suite owns and removes.
//
// Checked against a copy whose worker accepted any file to download: the check that it refuses
// another site's address and a name climbing out of the folder fails there, and the other 48 pass.
// The offscreen document saves the fallback because a page's content script cannot: run in the tab,
// Chrome held back the second of two downloads it started on its own, so the check that the single
// file arrives after the zip is the one that would catch a move back to the tab.
//
// Set ABCHAT_TEST_SHOTS to a folder to keep screenshots of the consent window, the Settings row,
// the editor's Save images step and the run card.
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkList, startWithExtension } from '../lib/extension.mjs';
import { activateTab, openPage, panelHelpers, prepareExtension, togglePanel, waitForPanelReady } from '../lib/panelPage.mjs';
import { wait, waitUntil } from '../lib/cdp.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const JSZip = require('../../../lib/jszip.min.js');
const FIXTURES = join(HERE, '..', 'site', 'downloads');

function localDay() {
  const now = new Date();
  const pad = (n) => (n < 10 ? '0' + n : String(n));
  return now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate());
}

function listFiles(dir) {
  return existsSync(dir) ? readdirSync(dir, { recursive: true }).map(String).filter((name) => !/\.crdownload$/.test(name)).sort() : [];
}

async function zipEntries(path) {
  const zip = await JSZip.loadAsync(readFileSync(path));
  const out = {};
  for (const name of Object.keys(zip.files)) out[name] = Buffer.from(await zip.files[name].async('uint8array'));
  return out;
}

// A copy of the extension whose manifest holds the downloads permission from install.
function copyWithPermission(extPath) {
  const dir = mkdtempSync(join(tmpdir(), 'abchat-ext-downloads-'));
  cpSync(extPath, dir, { recursive: true, filter: (p) => !/[\\/](\.git|node_modules|tests|dist)([\\/]|$)/.test(p.slice(extPath.length)) });
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  manifest.permissions.push('downloads');
  delete manifest.optional_permissions;
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  return dir;
}

export async function run({ extPath, urls }) {
  const shotsDir = process.env.ABCHAT_TEST_SHOTS || '';
  const { checks, check, checkSoon } = checkList();
  const pageUrl = urls.downloads;
  const host = new URL(pageUrl).hostname;
  const zipName = host + '-images-' + localDay() + '.zip';
  const fixture = (name) => readFileSync(join(FIXTURES, name));

  // Starts a Chrome with the extension at `path`, its downloads going to a new folder, and the
  // fixture page open in front. Returns what the checks need.
  async function start(path) {
    const downloadDir = mkdtempSync(join(tmpdir(), 'abchat-downloads-'));
    const ext = await startWithExtension(path, {
      windowSize: '1400,1000',
      preferences: { download: { default_directory: downloadDir, prompt_for_download: false, directory_upgrade: true } }
    });
    const { chrome } = ext;
    const worker = await prepareExtension(ext);
    const page = await openPage(ext, pageUrl);
    await activateTab(ext, pageUrl);
    await wait(500);
    const tabId = await chrome.evaluate(worker, `(async () => { const tabs = await chrome.tabs.query({}); const tab = tabs.find((t) => (t.url || '').startsWith(${JSON.stringify(pageUrl)})); return tab ? tab.id : null; })()`);
    await chrome.evaluate(worker, 'ensureOffscreenDocumentForServiceWorker()');
    const offscreenTarget = (await chrome.send('Target.getTargets')).result.targetInfos.find((t) => t.url.indexOf(ext.extId) !== -1 && t.url.endsWith('/offscreen/offscreen.html'));
    const offscreen = offscreenTarget ? await chrome.attach(offscreenTarget.targetId) : null;
    // page_download as the agent loop calls it, delegating the collector to the tab. The chat id is
    // not a number, so the worker uses targetTabId and records no agent run on the tab, which
    // would refuse the macro run later on.
    const callTool = (args) => chrome.evaluate(offscreen, `(async () => {
      const collect = (argsForCollect) => new Promise((resolve) => chrome.runtime.sendMessage({
        action: 'delegatePageTool', tool: '__page_download_collect__', args: argsForCollect, chatId: 'page-download-suite', targetTabId: ${JSON.stringify(tabId)}
      }, (resp) => resolve(resp && resp.ok ? resp.result : ((resp && resp.result) || { ok: false, error: (resp && resp.error) || 'no answer' }))));
      return ABChatAgent.executeTool('page_download', ${JSON.stringify(args)}, { iteration: 1, collectPageImages: collect });
    })()`);
    const consentTargets = async () => (await chrome.send('Target.getTargets')).result.targetInfos.filter((t) => t.url.endsWith('/downloadsConsent.html'));
    const storage = (keys) => chrome.evaluate(worker, `new Promise((r) => chrome.storage.local.get(${JSON.stringify(keys)}, r))`);
    // A popup that has just opened lists its address as pendingUrl, with url still empty.
    const closeConsentWindow = () => chrome.evaluate(worker, `(async () => {
      const wins = await chrome.windows.getAll({ populate: true });
      const w = wins.find((x) => (x.tabs || []).some((t) => (t.url || t.pendingUrl || '').endsWith('/downloadsConsent.html')));
      if (w) await chrome.windows.remove(w.id);
      return !!w;
    })()`);
    return { ext, chrome, worker, page, tabId, offscreen, callTool, consentTargets, storage, closeConsentWindow, downloadDir };
  }

  async function shootTarget(chrome, session, name, clip) {
    if (!shotsDir) return;
    const shot = await chrome.send('Page.captureScreenshot', Object.assign({ format: 'png' }, clip ? { clip: Object.assign({ scale: 1 }, clip) } : {}), session);
    if (shot.result && shot.result.data) writeFileSync(join(shotsDir, name), Buffer.from(shot.result.data, 'base64'));
  }

  // ---- As shipped: the permission is optional and not held ----
  let first = null;
  try {
    first = await start(extPath);
    const { ext, chrome, worker, page, offscreen, callTool, consentTargets, storage, closeConsentWindow, downloadDir } = first;
    check('the offscreen document is open and loads the page_download rules', !!offscreen
      && (await chrome.evaluate(offscreen, 'typeof ABChatAgent.pageDownloadRules === "object" && typeof ABChatAgent.pageDownload.run === "function"')) === true);
    const manifest = await chrome.evaluate(worker, 'chrome.runtime.getManifest()');
    check('downloads is an optional permission, not one asked for at install',
      (manifest.optional_permissions || []).indexOf('downloads') !== -1 && manifest.permissions.indexOf('downloads') === -1, manifest.optional_permissions);
    check('the permission is not held, and chrome.downloads does not exist yet',
      (await chrome.evaluate(worker, `chrome.permissions.contains({ permissions: ['downloads'] }).then((held) => held === false && typeof chrome.downloads === 'undefined')`)) === true);
    // The mirror is written only when it changes, and the panel reads a missing key as off.
    check('the Settings mirror does not say allowed', (await storage(['abchatDownloadsAllowed'])).abchatDownloadsAllowed !== true);

    // The first save asks in a window. "Don't allow" is remembered, and the call goes on.
    await chrome.evaluate(offscreen, `(globalThis.__permissionAnswer = null, chrome.runtime.sendMessage({ action: 'downloadsPermission', ask: true }, (r) => { globalThis.__permissionAnswer = r; }), 1)`);
    const opened = await checkSoon('an unanswered permission opens the consent window', consentTargets, (x) => x.length === 1, { timeout: 8000 });
    if (opened.length === 1) {
      const consent = await chrome.attach(opened[0].targetId);
      await waitUntil(() => chrome.evaluate(consent, `!!document.getElementById('downloads-allow-btn') && document.readyState === 'complete'`), (x) => x === true);
      await shootTarget(chrome, consent, '01-consent-window.png');
      const texts = await chrome.evaluate(consent, `({ title: document.querySelector('h1').textContent, buttons: Array.from(document.querySelectorAll('button')).map((b) => b.textContent) })`);
      check('the window asks plainly and offers Allow and Don\'t allow', /Save images straight to Downloads/.test(texts.title) && texts.buttons.join('|') === 'Don\'t allow|Allow', texts);
      await chrome.evaluate(consent, `document.getElementById('downloads-decline-btn').click(), 1`);
    }
    await checkSoon('Don\'t allow answers the waiting call and is remembered', async () => ({ answer: await chrome.evaluate(offscreen, 'globalThis.__permissionAnswer'), stored: await storage(['abchatDownloadsDeclined']) }),
      (x) => x.answer && x.answer.state === 'declined' && x.stored.abchatDownloadsDeclined === true);
    await checkSoon('the window closes', consentTargets, (x) => x.length === 0);

    // Closing the window answers for that save only.
    await chrome.evaluate(worker, `new Promise((r) => chrome.storage.local.set({ abchatDownloadsDeclined: false }, r))`);
    await chrome.evaluate(offscreen, `(globalThis.__permissionAnswer = null, chrome.runtime.sendMessage({ action: 'downloadsPermission', ask: true }, (r) => { globalThis.__permissionAnswer = r; }), 1)`);
    await checkSoon('the window opens again while there is no answer', consentTargets, (x) => x.length === 1, { timeout: 8000 });
    check('the consent window is found and closed', (await closeConsentWindow()) === true);
    await checkSoon('closing the window answers "closed" and remembers nothing', async () => ({ answer: await chrome.evaluate(offscreen, 'globalThis.__permissionAnswer'), stored: await storage(['abchatDownloadsDeclined']) }),
      (x) => x.answer && x.answer.state === 'closed' && x.stored.abchatDownloadsDeclined === false);
    await chrome.evaluate(worker, `new Promise((r) => chrome.storage.local.set({ abchatDownloadsDeclined: true }, r))`);

    // Without the permission, three images are one zip, saved through the offscreen document.
    const zipped = await callTool({ section: 'Gallery' });
    check('the Gallery\'s three images are handed to Chrome as one zip, without claiming it saved',
      zipped && zipped.ok === true && zipped.saved === 3 && zipped.as === 'zip' && zipped.file === zipName && zipped.confirmed === false && zipped.where === 'the Downloads folder', zipped);
    check('the thumbnail is saved from the larger file its link points to',
      zipped && zipped.items && zipped.items[0] && zipped.items[0].file === 'full-1.png' && zipped.items[0].size === '1200 x 800' && /larger image/.test(zipped.items[0].from || ''), zipped && zipped.items);
    check('a declined permission is not asked again', (await consentTargets()).length === 0);
    const zipPath = join(downloadDir, zipName);
    await checkSoon('the zip arrives in the Downloads folder', () => listFiles(downloadDir), (x) => x.indexOf(zipName) !== -1, { timeout: 10000 });
    const entries = existsSync(zipPath) ? await zipEntries(zipPath) : {};
    check('the zip holds the full-size image and the two photos, byte for byte',
      Object.keys(entries).sort().join() === 'full-1.png,photo-2.png,photo-3.png'
        && entries['full-1.png'].equals(fixture('full-1.png')) && entries['photo-3.png'].equals(fixture('photo-3.png')), Object.keys(entries));

    const extras = await callTool({ section: 'Extras', min_size: 100 });
    check('an icon under min_size and an SVG are left out, and saving none is an error',
      extras && extras.ok === false && Array.isArray(extras.skipped)
        && extras.skipped.some((s) => /32 x 32, smaller than min_size \(100\)/.test(s.reason)) && extras.skipped.some((s) => /SVG drawing/.test(s.reason)), extras);
    // Close names are headings the asked name contains, or that contain it.
    const missing = await callTool({ section: 'Gallery photos' });
    check('a heading the page does not have names the close one', missing && missing.ok === false && /"Gallery"/.test(missing.error || ''), missing);

    // page_view numbers the page's images, and page_download saves one of them by number: a single
    // file, the second download from the offscreen document in a row.
    const numbered = await chrome.evaluate(page, `ABChatContent.pageView.collect({ scope: 'page', kind: 'images', max: 9 }).then((r) => r.ok ? (r.items || []).concat(r.notShown || []).map((i) => ({ n: i.n, alt: (i.meta && i.meta.alt) || '' })) : r)`, ext.isolatedContextId(page));
    const lake = Array.isArray(numbered) ? numbered.find((i) => i.alt === 'Lake') : null;
    check('page_view numbers the images, the lake among them', !!lake, numbered);
    const single = lake ? await callTool({ items: [lake.n] }) : null;
    check('one image by its number is one file', single && single.ok === true && single.saved === 1 && single.as === 'files' && single.items[0].file === 'photo-3.png', single);
    await checkSoon('the single file arrives too: Chrome did not hold back a second download', () => listFiles(downloadDir), (x) => x.indexOf('photo-3.png') !== -1 && x.indexOf(zipName) !== -1, { timeout: 10000 });
    check('it is the image itself', existsSync(join(downloadDir, 'photo-3.png')) && readFileSync(join(downloadDir, 'photo-3.png')).equals(fixture('photo-3.png')));

    // Video cards: page_view lists each one's title, from the second link to the same video, and
    // page_download names the files by it. The two cards with no title keep their address's name,
    // which they share, so the folder before it tells them apart.
    const cards = await chrome.evaluate(page, `ABChatContent.pageView.collect({ scope: 'page', kind: 'images', max: 20 }).then((r) => r.ok ? (r.items || []).concat(r.notShown || []).filter((i) => /^Video /.test((i.meta && i.meta.alt) || '')).map((i) => ({ alt: i.meta.alt, title: i.meta.title || '', caption: i.meta.caption || '' })) : r)`, ext.isolatedContextId(page));
    check('page_view finds each video card\'s title in the link beside it, across a different tracking parameter',
      Array.isArray(cards) && cards.map((c) => c.alt + '=' + c.title).join('|') === 'Video A=He Can\u2019t Be Stopped|Video B=Caf\u00e9 tour, part 2|Video C=|Video D=' && cards[0].caption === '5:04', cards);
    const beforeVideos = listFiles(downloadDir);
    const videos = await callTool({ section: 'Videos' });
    check('the files are named by the video titles as slugs, and by folder where there is no title',
      videos && videos.ok === true && videos.as === 'zip' && videos.items.map((item) => item.file).join() === 'he-cant-be-stopped.png,cafe-tour-part-2.png,ghi-hq.png,jkl-hq.png', videos);
    const videosZip = (await waitUntil(() => listFiles(downloadDir).filter((name) => beforeVideos.indexOf(name) === -1 && /\.zip$/.test(name)), (x) => x.length === 1, { timeout: 10000 }))[0];
    const videoEntries = videosZip ? await zipEntries(join(downloadDir, videosZip)) : {};
    check('the zip holds those names, each the image itself, and sizes read in KB or bytes',
      Object.keys(videoEntries).sort().join() === 'cafe-tour-part-2.png,ghi-hq.png,he-cant-be-stopped.png,jkl-hq.png'
        && videoEntries['ghi-hq.png'].equals(fixture('thumb-1.png')) && videos.items.every((item) => / (KB|bytes?)$/.test(item.bytes)), { zip: videosZip, entries: Object.keys(videoEntries), sizes: videos && videos.items && videos.items.map((item) => item.bytes) });

    // The Settings switch shows the permission, and its click opens the consent window.
    const panelOpen = () => chrome.evaluate(page, `!!(ABChatContent.ui.panel && ABChatContent.ui.panel.isPanelOpen())`, ext.isolatedContextId(page));
    await waitForPanelReady(ext, page).catch(() => {});
    if ((await panelOpen()) !== true) await togglePanel(ext, pageUrl);
    await waitUntil(panelOpen, (x) => x === true, { timeout: 8000 });
    await waitForPanelReady(ext, page);
    const helpers = panelHelpers(ext, page);
    // Settings opens from the header's button, which is not one of the tabs showTab clicks.
    await helpers.inPanel(`root.querySelector('.ctrl-btn[data-action="set-tab"][data-tab="settings"]').click(); return 1;`);
    await checkSoon('the Settings view opens', () => helpers.inPanel(`const v = root.getElementById('view-settings'); return !!v && !v.classList.contains('hidden');`), (x) => x === true);
    const switchState = () => helpers.inPanel(`const t = root.getElementById('settings-downloads-toggle'); return t ? t.checked : null;`);
    await checkSoon('the Settings switch is off while Chrome does not hold the permission', switchState, (x) => x === false);
    await chrome.evaluate(worker, `new Promise((r) => chrome.storage.local.set({ abchatDownloadsAllowed: true }, r))`);
    await checkSoon('a change to the mirror repaints the switch in an open Settings view', switchState, (x) => x === true);
    await chrome.evaluate(worker, `new Promise((r) => chrome.storage.local.set({ abchatDownloadsAllowed: false }, r))`);
    await checkSoon('and back off', switchState, (x) => x === false);
    await helpers.inPanel(`const row = root.getElementById('settings-downloads-toggle').closest('.stg-section'); row.scrollIntoView({ block: 'center' }); return 1;`);
    await wait(300);
    if (shotsDir) {
      for (const [width, height, scale, name] of [[1728, 925, 2, '02-settings-macbook.png'], [390, 844, 3, '03-settings-phone.png']]) {
        await helpers.setViewport(width, height, scale);
        await wait(400);
        await helpers.inPanel(`root.getElementById('settings-downloads-toggle').closest('.stg-section').scrollIntoView({ block: 'center' }); return 1;`);
        await wait(300);
        const shot = await chrome.send('Page.captureScreenshot', { format: 'png' }, page);
        if (shot.result && shot.result.data) writeFileSync(join(shotsDir, name), Buffer.from(shot.result.data, 'base64'));
      }
      await helpers.setViewport(1400, 1000, 1);
      await wait(300);
    }
    const rowFits = await helpers.inPanel(`
      const row = root.getElementById('settings-downloads-toggle').closest('.stg-row');
      const box = row.getBoundingClientRect(); const toggle = row.querySelector('.ts').getBoundingClientRect();
      return { inside: toggle.right <= box.right + 1 && toggle.left >= box.left, text: row.querySelector('strong').textContent };`);
    check('the Settings row names the switch and keeps it inside the row', rowFits && rowFits.inside && rowFits.text === 'Save images straight to Downloads', rowFits);
    await helpers.mouseClick('label.ts:has(#settings-downloads-toggle)');
    await checkSoon('turning the switch on opens the consent window and leaves the switch off until Chrome holds the permission',
      async () => ({ windows: (await consentTargets()).length, checked: await switchState() }), (x) => x.windows === 1 && x.checked === false, { timeout: 8000 });
    check('the consent window is found and closed', (await closeConsentWindow()) === true);

    // A macro with a Save images step, run from the Macros tab.
    const origin = new URL(pageUrl).origin;
    const macroId = await chrome.evaluate(worker, `ABChatShared.panelDataRepo.createMacro({
      format: 7, title: 'Save the gallery', slug: 'save-gallery', origin: ${JSON.stringify(origin)}, startUrl: '', askBeforeCommit: true, inputs: [],
      steps: [{ action: 'images', from: 'Gallery', minSize: 100 }]
    }).then((m) => m.id)`);
    await helpers.showTab('macros');
    await checkSoon('the list shows the macro', () => helpers.inPanel(`return !!root.querySelector('#macros-list [data-action="macro-run"][data-macro-id="${macroId}"]');`), (x) => x === true);
    await wait(300);
    const before = listFiles(downloadDir).length;
    await helpers.mouseClick(`[data-action="macro-run"][data-macro-id="${macroId}"]`);
    const card = () => helpers.inPanel(`
      const c = root.getElementById('macro-run-card');
      if (!c) return null;
      return {
        badge: (c.querySelector('.macro-run-badge') || {}).textContent || '',
        steps: Array.from(c.querySelectorAll('.macro-run-step')).map((s) => (s.className.match(/is-(ok|failed|running|waiting|skipped|stopped)/) || [])[1] || ''),
        lines: Array.from(c.querySelectorAll('.macro-run-step')).map((s) => s.textContent.replace(/\\s+/g, ' ').trim()),
        details: Array.from(c.querySelectorAll('.macro-run-detail')).map((d) => d.textContent),
        reason: (c.querySelector('.macro-run-reason') || {}).textContent || ''
      };`);
    const ran = await checkSoon('the macro\'s Save images step saves the gallery', card, (x) => !!x && x.badge === 'Done' && x.steps.join() === 'ok', { timeout: 30000 });
    check('the run card names the step and what it saved, without claiming Chrome saved it',
      ran && /Save the images in "Gallery" to Downloads, skipping any under 100 px/.test(ran.lines[0] || '')
        && ran.details.some((d) => d.indexOf('Saved 3 images as ' + zipName + ' in the Downloads folder.') === 0 && /cannot see that it saved/.test(d)), ran);
    await checkSoon('the run\'s zip arrives beside the first one', () => listFiles(downloadDir), (x) => x.length === before + 1, { timeout: 10000 });
    if (shotsDir) {
      // A finished card shows its head row; the shot opens its steps to show the step's result.
      await helpers.inPanel(`const t = root.querySelector('#macro-run-card .macro-run-steps-toggle'); if (t && /show/i.test(t.textContent)) t.click(); return 1;`);
      await wait(300);
      const shot = await chrome.send('Page.captureScreenshot', { format: 'png' }, page);
      if (shot.result && shot.result.data) writeFileSync(join(shotsDir, '04-macro-run-card.png'), Buffer.from(shot.result.data, 'base64'));
    }
    await checkSoon('the run asked nothing: no consent window opened', consentTargets, (x) => x.length === 0);

    // The editor shows the step with its section and smallest size.
    await helpers.inPanel(`root.querySelector('[data-action="macro-edit"][data-macro-id="${macroId}"]').click(); return 1;`);
    await checkSoon('the editor opens the macro', () => helpers.inPanel(`return !!root.querySelector('.macro-step[data-step-index="0"]');`), (x) => x === true);
    await helpers.inPanel(`const s = root.querySelector('.macro-step[data-step-index="0"]'); if (!s.classList.contains('is-open')) s.querySelector('.macro-step-toggle').click(); return 1;`);
    const step = await checkSoon('the step shows Save images with its section and smallest size',
      () => helpers.inPanel(`const s = root.querySelector('.macro-step[data-step-index="0"]'); return s ? { action: s.querySelector('[data-field="action"]').value, from: (s.querySelector('[data-field="from"]') || {}).value, min: (s.querySelector('[data-field="minSize"]') || {}).value, open: s.classList.contains('is-open') } : null;`),
      (x) => !!x && x.action === 'images' && x.from === 'Gallery' && x.min === '100' && x.open);
    for (const [width, height, scale, name] of [[1728, 925, 2, '05-editor-macbook.png'], [390, 844, 3, '06-editor-phone.png'], [820, 1180, 2, '07-editor-tablet.png'], [1440, 900, 1, '08-editor-laptop.png'], [1920, 1080, 1, '09-editor-wide.png']]) {
      await helpers.setViewport(width, height, scale);
      await wait(350);
      await helpers.inPanel(`const s = root.querySelector('.macro-step[data-step-index="0"]'); if (s) root.getElementById('macro-editor-body').scrollTop = s.offsetTop - 12; return 1;`);
      await checkSoon('the Save images step\'s fields and hint fit at ' + width + 'px', () => helpers.inPanel(`
        const body = root.getElementById('macro-editor-body'); const box = body.getBoundingClientRect();
        const s = body.querySelector('.macro-step[data-step-index="0"]');
        const parts = Array.from(s.querySelectorAll('.stg-input, .macro-step-hint, .macro-check'));
        return { count: s.querySelectorAll('.macro-step-body .stg-input').length, inside: parts.every((f) => { const r = f.getBoundingClientRect(); return r.right <= box.right + 1 && r.left >= box.left - 1; }), overflow: body.scrollWidth > body.clientWidth + 1 };`),
        (x) => x.count === 2 && x.inside && !x.overflow);
      if (shotsDir) {
        const shot = await chrome.send('Page.captureScreenshot', { format: 'png' }, page);
        if (shot.result && shot.result.data) writeFileSync(join(shotsDir, name), Buffer.from(shot.result.data, 'base64'));
      }
    }
    void step;
  } catch (err) {
    check('the as-shipped run finished', false, err.stack || err.message);
  } finally {
    if (first) {
      await first.chrome.close();
      rmSync(first.downloadDir, { recursive: true, force: true });
    }
  }

  // ---- With the permission held: chrome.downloads saves into Downloads/ABChat/<site>/ ----
  let second = null;
  const copyDir = copyWithPermission(extPath);
  try {
    second = await start(copyDir);
    const { ext, chrome, page, offscreen, callTool, consentTargets, storage, downloadDir } = second;
    await checkSoon('with the permission held, the mirror says so', () => storage(['abchatDownloadsAllowed']), (x) => x.abchatDownloadsAllowed === true);
    const folder = join(downloadDir, 'ABChat', host);
    // Three images are one zip here too: with Chrome's "Ask where to save each file" on, separate
    // files would cost a Save dialog each.
    const saved = await callTool({ section: 'Gallery' });
    check('three images are one zip that Chrome reports saved, in the site\'s folder',
      saved && saved.ok === true && saved.saved === 3 && saved.as === 'zip' && saved.file === zipName && saved.confirmed === true && saved.where === 'Downloads/ABChat/' + host && !saved.note, saved);
    check('no consent window opens when the permission is held', (await consentTargets()).length === 0);
    const folderZip = join(folder, zipName);
    const folderEntries = existsSync(folderZip) ? await zipEntries(folderZip) : {};
    check('the zip is in Downloads/ABChat/<site>/ and holds the full-size image and the photos, byte for byte',
      listFiles(folder).join() === zipName && Object.keys(folderEntries).sort().join() === 'full-1.png,photo-2.png,photo-3.png'
        && folderEntries['full-1.png'].equals(fixture('full-1.png')), { files: listFiles(downloadDir), entries: Object.keys(folderEntries) });
    const again = await callTool({ section: 'Gallery' });
    const zipAgain = zipName.replace(/\.zip$/, ' (1).zip');
    check('a second save keeps the first zip and numbers the new one', again && again.ok === true && listFiles(folder).indexOf(zipAgain) !== -1, listFiles(folder));
    const numberedHere = await chrome.evaluate(page, `ABChatContent.pageView.collect({ scope: 'page', kind: 'images', max: 9 }).then((r) => r.ok ? (r.items || []).concat(r.notShown || []).map((i) => ({ n: i.n, alt: (i.meta && i.meta.alt) || '' })) : r)`, ext.isolatedContextId(page));
    const lakeHere = Array.isArray(numberedHere) ? numberedHere.find((i) => i.alt === 'Lake') : null;
    const one = lakeHere ? await callTool({ items: [lakeHere.n] }) : null;
    check('one image is a file in the site\'s folder, byte for byte',
      one && one.ok === true && one.as === 'files' && one.confirmed === true && listFiles(folder).indexOf('photo-3.png') !== -1
        && readFileSync(join(folder, 'photo-3.png')).equals(fixture('photo-3.png')), { one, files: listFiles(folder) });

    // The save message is refused from a tab, and for an address that is not this extension's file.
    const fromTab = await chrome.evaluate(page, `new Promise((r) => chrome.runtime.sendMessage({ action: 'downloadsSave', files: [{ url: 'https://evil.test/x.exe', filename: 'ABChat/x.exe' }] }, r))`, ext.isolatedContextId(page));
    check('a content script cannot start a download through the worker', fromTab && fromTab.ok === false, fromTab);
    const outside = await chrome.evaluate(offscreen, `new Promise((r) => chrome.runtime.sendMessage({ action: 'downloadsSave', files: [{ url: 'https://evil.test/x.exe', filename: 'ABChat/x.exe' }] }, r))`);
    const escape = await chrome.evaluate(offscreen, `(async () => { const u = URL.createObjectURL(new Blob(['x'])); return new Promise((r) => chrome.runtime.sendMessage({ action: 'downloadsSave', files: [{ url: u, filename: 'ABChat/../../evil.txt' }] }, r)); })()`);
    check('the worker refuses another site\'s address and a name that climbs out of the folder', outside && outside.ok === false && escape && escape.ok === false, { outside, escape });
    check('nothing was saved outside the ABChat folder', listFiles(downloadDir).every((name) => name === 'ABChat' || name.indexOf('ABChat') === 0), listFiles(downloadDir));
  } catch (err) {
    check('the run with the permission finished', false, err.stack || err.message);
  } finally {
    if (second) {
      await second.chrome.close();
      rmSync(second.downloadDir, { recursive: true, force: true });
    }
    rmSync(copyDir, { recursive: true, force: true });
  }
  return checks;
}
