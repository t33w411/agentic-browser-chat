// page_view in the real extension: the collector in the page's content script, the screen capture
// through the service worker, and the cutting, downloading and grid drawing in the offscreen
// document. The agent loop's handling of the pictures (sent once, never saved) and the tool's
// decisions are covered in Node by tests/pageView.test.js; this suite covers what Node cannot do.
//
// The fixture page (site/media.html) has four image tiles with captions, an icon too small to
// count, a bar chart on a canvas, a blank canvas, a playing video fed from a canvas, and below the
// screen a copy of one tile, an image on another origin that has not loaded, and a lazy-loader
// image whose src is a placeholder. The suite checks the grid of what is on screen, that items cut
// from the screen show the right pixels (the tile's colour, the video's frame), that scope "page"
// downloads the off-screen images without scrolling and counts the copy once, that a tab behind
// another one is not captured, and that a PDF open in a tab is shown as pages.
//
// Checked against the extension before this change: the offscreen document has no page_view
// rules and the tool is unknown, so the suite stops at its second check. With only the service
// worker's capture handler put back as it was, the background-tab check fails: the capture comes
// from the tab in front, and the chart and video are cut from the wrong page instead of refused.
//
// Set ABCHAT_TEST_SHOTS to a folder to save every picture the model would see.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkList, startWithExtension } from '../lib/extension.mjs';
import { activateTab, openPage, prepareExtension } from '../lib/panelPage.mjs';
import { wait, waitUntil } from '../lib/cdp.mjs';

export async function run({ extPath, urls }) {
  const shotsDir = process.env.ABCHAT_TEST_SHOTS || '';
  const { checks, check } = checkList();
  const ext = await startWithExtension(extPath, { windowSize: '1400,1000' });
  const { chrome } = ext;
  const save = (name, dataUrl) => {
    if (!shotsDir || typeof dataUrl !== 'string' || dataUrl.indexOf('base64,') === -1) return;
    writeFileSync(join(shotsDir, name), Buffer.from(dataUrl.split('base64,')[1], 'base64'));
  };
  const mediaUrl = urls.feed.replace('/feed.html', '/media.html');
  const pdfUrl = urls.feed.replace('/feed.html', '/media/sample.pdf');
  try {
    const worker = await prepareExtension(ext);
    const page = await openPage(ext, mediaUrl);
    await activateTab(ext, mediaUrl);
    await wait(600);
    const tabIdFor = (prefix) => chrome.evaluate(worker, `(async () => { const tabs = await chrome.tabs.query({}); const tab = tabs.find((t) => (t.url || '').startsWith(${JSON.stringify(prefix)})); return tab ? tab.id : null; })()`);
    const mediaTabId = await tabIdFor(mediaUrl);

    const offscreenReady = await chrome.evaluate(worker, 'ensureOffscreenDocumentForServiceWorker()');
    const offscreenTarget = offscreenReady === true
      && (await chrome.send('Target.getTargets')).result.targetInfos.find((t) => t.url.indexOf(ext.extId) !== -1 && t.url.endsWith('/offscreen/offscreen.html'));
    check('the offscreen document is open', !!offscreenTarget, offscreenReady);
    const offscreen = await chrome.attach(offscreenTarget.targetId);
    check('the offscreen document loads the page_view rules and grid drawing',
      (await chrome.evaluate(offscreen, 'typeof ABChatAgent.pageViewRules === "object" && typeof ABChatOffscreen.fileViewRender.composeGrid === "function"')) === true);

    // Calls page_view in the offscreen document as the agent loop does, delegating the collector to
    // the tab through the service worker. Returns the result without its pictures, the pictures'
    // sizes, and the colour at points of each picture (fractions of its width and height).
    const view = (args, tabId, samplePoints) => chrome.evaluate(offscreen, `(async () => {
      const collect = (argsForCollect) => new Promise((resolve) => chrome.runtime.sendMessage({
        // One chat id per tab: the worker keeps the first tab it was given for a chat id, as it
        // should for a run, and would send a later call for another tab to that first one.
        action: 'delegatePageTool', tool: '__page_view_collect__', args: argsForCollect, chatId: ${JSON.stringify(tabId)}, targetTabId: ${JSON.stringify(tabId)}
      }, (response) => {
        if (chrome.runtime.lastError) return resolve({ ok: false, error: chrome.runtime.lastError.message });
        resolve(response && response.ok === true ? response.result : ((response && response.result) || { ok: false, error: (response && response.error) || 'no answer' }));
      }));
      const budget = ABChatAgent.fileViewRules.createBudget();
      const started = performance.now();
      const result = await ABChatAgent.executeTool('page_view', ${JSON.stringify(args)}, { iteration: 1, viewBudget: budget, collectPageMedia: collect });
      const ms = Math.round(performance.now() - started);
      const pictures = [];
      for (const picture of (result && result._viewImages) || []) {
        const bitmap = await createImageBitmap(await (await fetch(picture.dataUrl)).blob());
        const canvas = document.createElement('canvas');
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const context = canvas.getContext('2d');
        context.drawImage(bitmap, 0, 0);
        const samples = ${JSON.stringify(samplePoints || [])}.map(([fx, fy]) => Array.from(context.getImageData(Math.floor(fx * bitmap.width), Math.floor(fy * bitmap.height), 1, 1).data.slice(0, 3)));
        pictures.push({ label: picture.label, origin: picture.origin, width: bitmap.width, height: bitmap.height, samples, url: picture.dataUrl });
      }
      const copy = Object.assign({}, result || {});
      delete copy._viewImages;
      return { ms, result: copy, pictures, budgetImages: budget.images };
    })()`);
    const scrollTop = () => chrome.evaluate(page, 'window.scrollY');

    // ---- What is on screen ----
    const grid = await view({}, mediaTabId);
    (grid.pictures || []).forEach((p, i) => save('page-view-screen-' + (i + 1) + '.jpg', p.url));
    const gridResult = grid.result || {};
    const items = gridResult.items || [];
    check('a call with no arguments gives one grid picture of what is on screen, within 1500 pixels',
      gridResult.ok === true && grid.pictures.length === 1 && grid.pictures[0].width <= 1500 && grid.pictures[0].height <= 1500 && grid.pictures[0].origin === 'page',
      { error: gridResult.error, pictures: (grid.pictures || []).map((p) => [p.width, p.height]) });
    check('the four tiles, the chart and the video are numbered in reading order, and the icon is left out',
      JSON.stringify(items.map((i) => i.kind)) === JSON.stringify(['image', 'image', 'image', 'image', 'canvas', 'video'])
        && items[0].alt === 'Red tile' && items[3].alt === 'Amber tile',
      items);
    check('an item carries its caption and link', items[0] && items[0].caption === 'Red running shoe' && /\/products\/red$/.test(items[0].link || ''), items[0]);
    const video = items.find((i) => i.kind === 'video') || {};
    check('the video is listed as playing, with its time', video.state === 'playing' && /^\d+:\d\d/.test(video.time || ''), video);
    // The clip is a canvas stream, whose duration is Infinity, which JSON messaging turns into null.
    check('a live stream is listed as live', /\(live\)$/.test(video.time || ''), video);
    const blank = (gridResult.not_shown || []).find((e) => e.kind === 'canvas');
    check('the blank canvas is left out as blank rather than shown as a white cell', !!blank && /blank/.test(blank.reason), gridResult.not_shown);
    check('the images below the screen are counted, the copy of an on-screen tile once', /^2 more are on the page but off the screen/.test(gridResult.more || ''), gridResult.more);
    check('one picture is counted against the reply', grid.budgetImages === 1, grid.budgetImages);

    // ---- take_screenshot shows a model that can see the screen itself ----
    // Called as the agent loop calls it, with the capture delegated to the tab through the worker.
    // No API key is given, so a call that fell back to the vision model would fail.
    const shot = await chrome.evaluate(offscreen, `(async () => {
      const capture = () => new Promise((resolve) => chrome.runtime.sendMessage({
        action: 'delegatePageTool', tool: '__capture_screenshot__', args: {}, chatId: ${JSON.stringify(mediaTabId)}, targetTabId: ${JSON.stringify(mediaTabId)}
      }, (response) => {
        if (chrome.runtime.lastError) return resolve({ ok: false, error: chrome.runtime.lastError.message });
        resolve(response && response.ok === true ? response.result : ((response && response.result) || { ok: false, error: (response && response.error) || 'no answer' }));
      }));
      const budget = ABChatAgent.fileViewRules.createBudget();
      const result = await ABChatAgent.executeTool('take_screenshot', {}, { iteration: 1, vision: true, viewBudget: budget, captureScreenshot: capture });
      const pictures = [];
      for (const picture of (result && result._viewImages) || []) {
        const bitmap = await createImageBitmap(await (await fetch(picture.dataUrl)).blob());
        pictures.push({ label: picture.label, origin: picture.origin, width: bitmap.width, height: bitmap.height, url: picture.dataUrl });
      }
      const copy = Object.assign({}, result || {});
      delete copy._viewImages;
      return { result: copy, pictures, budgetImages: budget.images };
    })()`);
    (shot.pictures || []).forEach((p) => save('take-screenshot.jpg', p.url));
    check('take_screenshot gives a model that can see one picture of the screen, within 1536 pixels, with no vision model',
      shot.result.ok === true && shot.result.is_image === true && (shot.pictures || []).length === 1 && shot.pictures[0].origin === 'screen'
        && shot.pictures[0].width > 0 && shot.pictures[0].width <= 1536 && shot.pictures[0].height <= 1536 && !shot.result.content,
      { result: shot.result, pictures: (shot.pictures || []).map((p) => [p.width, p.height]) });
    check('the screenshot counts one picture against the reply', shot.budgetImages === 1, shot.budgetImages);

    // ---- Full size, cut from the screen ----
    const videoNumber = video.n;
    const close = await view({ items: [1, videoNumber] }, mediaTabId, [[0.5, 0.75], [0.1, 0.9]]);
    (close.pictures || []).forEach((p, i) => save('page-view-item-' + (i + 1) + '.jpg', p.url));
    const [redTile, frame] = close.pictures || [];
    check('items shows each number as its own picture', close.result.ok === true && (close.pictures || []).length === 2 && /Item 1 on .*\(image\), full size/.test(redTile && redTile.label), close.result);
    const red = redTile && redTile.samples[0];
    check('the tile cut from the screen is the red tile, so the cut lands on the element at the page\'s pixel ratio',
      !!red && red[0] > 170 && red[1] < 90 && red[2] < 90, { red, size: redTile && [redTile.width, redTile.height] });
    const teal = frame && frame.samples[1];
    check('the video\'s picture is its current frame', !!teal && teal[1] > 80 && teal[2] > 70 && teal[0] < 60, { teal });
    check('a video shown smaller than it is comes full size from its own frame, not the 320 x 180 player',
      !!frame && frame.width === 1280 && frame.height === 720, frame && [frame.width, frame.height]);

    // ---- The whole page, without scrolling ----
    const before = await scrollTop();
    const whole = await view({ scope: 'page', max: 12 }, mediaTabId);
    (whole.pictures || []).forEach((p, i) => save('page-view-page-' + (i + 1) + '.jpg', p.url));
    const wholeItems = (whole.result && whole.result.items) || [];
    const far = wholeItems.find((i) => i.alt === 'Purple tile on another origin');
    const lazy = wholeItems.find((i) => i.alt === 'Pink tile, lazy loaded');
    check('scope "page" downloads the image on another origin that had not loaded', !!far && far.shows === 'the image downloaded from its address' && far.on_screen === false, { far, notShown: whole.result && whole.result.not_shown });
    check('a lazy-loader image is downloaded from its real address, not its placeholder', !!lazy && /tile-lazy\.svg$/.test(lazy.src || ''), lazy);
    check('a picture shown twice is one item', wholeItems.filter((i) => /^Blue tile/.test(i.alt || '')).length === 1, wholeItems.map((i) => i.alt));
    check('the page was not scrolled', before === 0 && (await scrollTop()) === 0, await scrollTop());

    const farClose = await view({ items: [far ? far.n : 0] }, mediaTabId, [[0.5, 0.85]]);
    (farClose.pictures || []).forEach((p) => save('page-view-far.jpg', p.url));
    const purple = farClose.pictures && farClose.pictures[0] && farClose.pictures[0].samples[0];
    check('the downloaded image is the purple tile', !!purple && purple[2] > 150 && purple[0] > 80 && purple[1] < 80, { purple, result: farClose.result });

    // ---- A tab behind another one ----
    await openPage(ext, urls.qa);
    await activateTab(ext, urls.qa);
    await wait(400);
    const behind = await view({}, mediaTabId);
    const behindNotShown = (behind.result && behind.result.not_shown) || [];
    const refusedVideo = behindNotShown.find((e) => e.kind === 'video');
    check('a tab behind another one is not captured: its video, which only the screen can show, is refused with the reason',
      !!refusedVideo && /not the one showing in its window/.test(refusedVideo.reason || ''), behindNotShown);
    const behindItems = (behind.result && behind.result.items) || [];
    const behindImages = behindItems.filter((i) => i.kind === 'image');
    check('its images are downloaded instead', behindImages.length === 4 && behindImages.every((i) => i.shows === 'the image downloaded from its address'), behind.result);
    check('its chart is read from the canvas\'s own pixels instead', behindItems.some((i) => i.kind === 'canvas'), behindItems);

    // ---- A PDF open in a tab ----
    // Chrome's PDF viewer is not a page openPage can wait on, so the tab is opened directly and
    // looked up once its address is set.
    await chrome.send('Target.createTarget', { url: pdfUrl });
    const pdfTabId = await waitUntil(() => tabIdFor(pdfUrl), (id) => typeof id === 'number', { timeout: 10000 });
    await activateTab(ext, pdfUrl);
    await chrome.evaluate(worker, `tabMessagingForServiceWorker.ensureContentInjected(${JSON.stringify(pdfTabId)})`);
    const pdf = await view({}, pdfTabId);
    (pdf.pictures || []).forEach((p, i) => save('page-view-pdf-' + (i + 1) + '.jpg', p.url));
    check('a PDF open in a tab is shown as its pages', pdf.result.ok === true && pdf.result.kind === 'pdf' && pdf.result.pages === 2 && (pdf.pictures || []).length === 2,
      { result: pdf.result, pictures: (pdf.pictures || []).map((p) => p.label) });

    check('a grid of what is on screen takes under 3 seconds', grid.ms < 3000, grid.ms);
  } finally {
    await chrome.close();
  }
  return checks;
}
