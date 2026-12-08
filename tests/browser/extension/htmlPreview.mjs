// The Rendered view of an HTML chip's preview, with the real extension, on a page whose policy
// forbids frames and images from other sites. The chip's HTML tries every way it can to run code
// or load what it should not: an inline script, a script file, an onerror handler, a nested frame,
// a plugin and a refresh. The test server records every request, so a request that never arrives
// is the proof that the code never ran. What should load does: a relative image through the
// page's address, an image the flattener wrote as <img_jpg>, a stylesheet, and an image from
// another origin that the host page's own policy would block. A link opens a new tab. The switch
// shows only for HTML, Text is the default, the choice is kept when the preview closes, search is
// offered only in Text, the frame goes when the preview closes, and the modal stays inside the
// screen down to a phone.
//
// `shot`, when the caller passes one, is called at the screens worth looking at. The runner passes
// none; it exists so the same run can save screenshots.
import { wait } from '../lib/cdp.mjs';
import { checkList, startWithExtension } from '../lib/extension.mjs';
import { openPage, panelHelpers, prepareExtension, togglePanel, waitForPanelReady } from '../lib/panelPage.mjs';

export async function run({ extPath, urls, requests, shot }) {
  const pageUrl = urls.htmlPreview;
  const port = new URL(pageUrl).port;
  const { checks, check, checkSoon } = checkList();
  const ext = await startWithExtension(extPath, { windowSize: '1280,900' });
  const { chrome, extId } = ext;
  const requestLog = requests || [];
  const seen = (pathStart) => requestLog.filter((r) => r.url.indexOf(pathStart) === 0);
  try {
    await prepareExtension(ext);
    const page = await openPage(ext, pageUrl);
    await togglePanel(ext, pageUrl);
    await waitForPanelReady(ext, page);
    const { inPanel, setViewport } = panelHelpers(ext, page);
    const snap = (name, options) => (shot ? shot(name, { chrome, page }, options) : null);

    const chipHtml = [
      '<meta http-equiv="refresh" content="0;url=/hp-hit-refresh">',
      '<a href="/hp-link-target.html" target="_self" style="display:block;font-size:32px;line-height:56px;padding:0 8px;background:#dbeafe">Open the full report</a>',
      '<h2>Quarterly report</h2>',
      '<p>Revenue rose in every region. <a href="#totals">Jump to totals</a></p>',
      '<table><tr><th>Region</th><th>Revenue</th></tr><tr><td>North</td><td>$1.2M</td></tr><tr><td>South</td><td>$0.9M</td></tr></table>',
      '<p><img src="media/tile-1.svg?hp=relative" alt="Relative image" width="80" height="80">',
      '<img_jpg src="/media/tile-2.svg?hp=placeholder" alt="Placeholder image">',
      '<img src="http://localhost:' + port + '/media/tile-3.svg?hp=cross-origin" alt="Image from another origin" width="80" height="80"></p>',
      '<link rel="stylesheet" href="/hp-sheet.css?hp=stylesheet">',
      '<script>new Image().src = "/hp-hit-inline-script";</script>',
      '<script src="/hp-hit-script-src.js"></script>',
      '<img src="/hp-missing.png" alt="" onerror="new Image().src=\'/hp-hit-onerror\'">',
      '<iframe src="/hp-hit-nested-frame.html"></iframe>',
      '<object data="/hp-hit-object.bin" type="application/x-test"></object>',
      '<p id="totals">Total: $2.1M</p>'
    ].join('\n');

    const relayAdd = (chip) => inPanel(`return !!ABChatContent.ui.panelRuntime.addInputChip(${JSON.stringify(chip)});`);
    const added = [
      await relayAdd({ type: 'page', kind: 'page', label: 'section.report', content: chipHtml, mimeType: 'text/html', htmlFormat: 'raw', pageUrl, pageTitle: 'HTML preview host' }),
      await relayAdd({ type: 'paste', kind: 'paste', label: 'Pasted text', content: 'Plain pasted text, which is not HTML.' })
    ];
    check('an HTML chip and a text chip are added', added[0] === true && added[1] === true, added);

    const openChip = (type) => inPanel(`const chip = root.querySelector('.input-chips-row .ic[data-attach-type="${type}"]'); if (!chip) return false; chip.click(); return true;`);
    const clickView = (view) => inPanel(`root.querySelector('[data-action="set-attach-preview-view"][data-view="${view}"]').click(); return 1;`);
    const closePreview = () => inPanel(`root.querySelector('[data-action="close-attach-preview"]').click(); return 1;`);
    const state = () => inPanel(`
      const ov = root.getElementById('attach-preview-overlay');
      const sw = root.getElementById('ap-view-switch');
      const modal = ov.querySelector('.ap-modal');
      const frame = root.querySelector('#ap-content .ap-render-frame');
      const pre = root.querySelector('#ap-content .ap-code-preview');
      const cs = ov.querySelector('.cs-toggle');
      const note = root.querySelector('#ap-content .ap-render-note');
      const title = root.getElementById('ap-title');
      const close = ov.querySelector('.ap-close');
      const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { l: Math.round(r.left), r: Math.round(r.right), t: Math.round(r.top), b: Math.round(r.bottom), w: Math.round(r.width), h: Math.round(r.height) }; };
      return {
        open: !ov.classList.contains('hidden'),
        switchShown: !!sw && !sw.classList.contains('hidden') && sw.getClientRects().length > 0,
        active: sw ? Array.from(sw.querySelectorAll('.ap-view-btn.is-active')).map((b) => b.dataset.view) : [],
        pressed: sw ? Array.from(sw.querySelectorAll('.ap-view-btn[aria-pressed="true"]')).map((b) => b.dataset.view) : [],
        frame: !!frame, frameSrc: frame ? frame.src : '', frames: root.querySelectorAll('.ap-render-frame').length,
        pre: !!pre, search: !!cs && cs.getClientRects().length > 0,
        note: note ? note.textContent : '',
        modal: box(modal), frameBox: box(frame), switchBox: box(sw), titleBox: box(title), closeBox: box(close),
        titleCut: !!title && title.scrollWidth > title.clientWidth,
        vw: innerWidth, vh: innerHeight
      };
    `);
    const inside = (s) => s.modal && s.modal.l >= 0 && s.modal.r <= s.vw && s.modal.t >= 0 && s.modal.b <= s.vh;

    // A chip that is not HTML has no switch.
    await openChip('paste');
    let s = await checkSoon('a text chip opens the preview', state, (v) => v.open);
    check('a text chip shows no Text / Rendered switch', !s.switchShown && !s.frame, s);
    await closePreview();

    // An HTML chip opens in Text, as before.
    await openChip('page');
    s = await checkSoon('an HTML chip opens the preview', state, (v) => v.open && v.pre);
    check('the switch shows for an HTML chip, with Text chosen', s.switchShown && s.active.join() === 'text' && s.pressed.join() === 'text', s);
    check('Text shows the source, with search offered', s.pre && !s.frame && s.search, s);
    await snap('01-text-view');

    // Rendered.
    await clickView('rendered');
    s = await checkSoon('Rendered replaces the source with a frame', state, (v) => v.frame && !v.pre);
    check('the frame is the extension\'s sandboxed preview page', s.frameSrc === 'chrome-extension://' + extId + '/preview/htmlPreview.html', s.frameSrc);
    check('Rendered is marked as chosen', s.active.join() === 'rendered' && s.pressed.join() === 'rendered', s);
    check('search is not offered in Rendered', !s.search, s);
    check('the note says scripts are off and links open a tab', s.note === 'Scripts are off in this view. Links open in a new tab.', s.note);
    check('the modal takes a fixed size instead of shrinking to the frame', s.modal.w === Math.min(1040, s.vw - 32) && s.modal.h === Math.min(860, s.vh - 48), s.modal);
    check('the frame fills most of the modal', s.frameBox && s.frameBox.h > 500 && s.frameBox.w === s.modal.w - 2, s.frameBox);

    const wanted = ['/media/tile-1.svg?hp=relative', '/media/tile-2.svg?hp=placeholder', '/hp-sheet.css?hp=stylesheet'];
    await checkSoon('a relative image loads through the page\'s address, a placeholder image as an image, and a stylesheet',
      () => wanted.map((p) => seen(p).length), (v) => v.every((n) => n > 0), { timeout: 10000 });
    await checkSoon('an image from another origin loads although the host page\'s policy forbids it',
      () => seen('/media/tile-3.svg?hp=cross-origin').map((r) => r.host), (v) => v.length > 0 && v[0] === 'localhost:' + port, { timeout: 10000 });
    // Nothing below can be waited for, since it must never happen. The positive loads above came
    // from the same parse, so this is time for any script or refresh to have run.
    await wait(1500);
    const hits = requestLog.filter((r) => r.url.indexOf('/hp-hit-') === 0).map((r) => r.url);
    check('no script ran: no inline script, script file, onerror handler, nested frame, plugin or refresh reached the server', hits.length === 0, hits);
    check('the failed image that carried the onerror handler was requested', seen('/hp-missing.png').length > 0, seen('/hp-missing.png'));
    const previewLoads = requestLog.filter((r) => /hp=|\/hp-/.test(r.url));
    check('no preview request carries a referrer, so the extension id is not sent to image hosts', previewLoads.length > 0 && previewLoads.every((r) => !r.referer), previewLoads);
    const hostUrl = await inPanel(`return location.href;`);
    check('the host page did not navigate', hostUrl === pageUrl, hostUrl);
    await snap('02-rendered-view');

    // The link opens a new tab, and the preview stays where it was.
    const frameBox = s.frameBox;
    const clickX = frameBox.l + 120;
    const clickY = frameBox.t + 16 + 28;
    await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: clickX, y: clickY }, page);
    await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: clickX, y: clickY, button: 'left', clickCount: 1 }, page);
    await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: clickX, y: clickY, button: 'left', clickCount: 1 }, page);
    const linkTargetUrl = new URL('/hp-link-target.html', pageUrl).href;
    const opened = await checkSoon('a link in the Rendered view opens in a new tab',
      async () => (await chrome.send('Target.getTargets')).result.targetInfos.filter((t) => t.type === 'page' && t.url === linkTargetUrl),
      (v) => v.length === 1, { timeout: 8000 });
    check('the new tab was sent no referrer', seen('/hp-link-target.html').length > 0 && seen('/hp-link-target.html').every((r) => !r.referer), seen('/hp-link-target.html'));
    s = await state();
    check('the preview is still open on the rendered page after the link opened', s.open && s.frame && s.frames === 1, s);
    for (const t of opened || []) await chrome.send('Target.closeTarget', { targetId: t.targetId });

    // Back to Text.
    await clickView('text');
    s = await checkSoon('Text brings the source back and removes the frame', state, (v) => v.pre && !v.frame);
    // Closing the tab the link opened brings this one to the front, and the panel is drawn again
    // only once the page's visibilitychange listener runs: about 20 ms later here, when the tab
    // read "hidden" with no panel box just after the close, and longer on a busy machine. So this
    // waits for the toggle itself; the poll above passes without any layout.
    s = await checkSoon('search is offered again in Text', state, (v) => v.search && v.active.join() === 'text');

    // The choice is kept for the next HTML preview, and the frame goes when the preview closes.
    await clickView('rendered');
    await checkSoon('Rendered again', state, (v) => v.frame);
    await closePreview();
    s = await checkSoon('closing the preview removes the frame', state, (v) => !v.open && v.frames === 0);
    await openChip('page');
    s = await checkSoon('the next HTML preview opens in Rendered', state, (v) => v.open && v.frame);
    check('Rendered stays chosen after closing and reopening', s.active.join() === 'rendered', s);
    await closePreview();
    await openChip('paste');
    s = await checkSoon('a text chip after Rendered still shows its text', state, (v) => v.open);
    check('a text chip ignores the Rendered choice', !s.switchShown && !s.frame && s.search, s);
    await closePreview();

    // Sizes. Each must keep the modal and its header inside the screen, with the switch clear of
    // the close button and room left for the title.
    const sizes = [[390, 844, 1, 'phone'], [820, 1180, 1, 'tablet'], [1440, 900, 1, 'laptop'], [1920, 1080, 1, 'wide'], [1728, 925, 2, 'macbook']];
    for (const [w, h, scale, label] of sizes) {
      await setViewport(w, h, scale);
      await openChip('page');
      s = await checkSoon('Rendered opens at ' + w + 'px', state, (v) => v.open && v.frame && v.frameBox && v.frameBox.h > 100);
      check('at ' + w + 'px the modal stays inside the screen', inside(s), s.modal);
      check('at ' + w + 'px the switch sits inside the modal, clear of the close button',
        s.switchBox.l >= s.modal.l && s.switchBox.r <= s.closeBox.l && s.closeBox.r <= s.modal.r, { switchBox: s.switchBox, closeBox: s.closeBox, modal: s.modal });
      check('at ' + w + 'px the title keeps some room', s.titleBox.w >= 40, s.titleBox);
      await wait(600);
      await snap('03-rendered-' + label, { width: w, height: h, scale });
      await clickView('text');
      s = await checkSoon('Text at ' + w + 'px', state, (v) => v.pre);
      check('at ' + w + 'px the Text view stays inside the screen', inside(s) && s.switchBox.r <= s.closeBox.l, { modal: s.modal, switchBox: s.switchBox, closeBox: s.closeBox });
      check('at ' + w + 'px the Text view shows the whole title "section.report"', !s.titleCut, { titleBox: s.titleBox, modal: s.modal });
      if (label === 'phone') await snap('04-text-phone', { width: w, height: h, scale });
      await clickView('rendered');
      await closePreview();
    }

    // Dark theme, staged by setting the panel's theme attribute before the preview opens.
    if (shot) {
      await setViewport(1440, 900, 1);
      await inPanel(`host.dataset.theme = 'dark'; return 1;`);
      await openChip('page');
      await checkSoon('Rendered opens in the dark theme', state, (v) => v.open && v.frame);
      await wait(600);
      await snap('05-rendered-dark-staged', { width: 1440, height: 900, scale: 1 });
      await closePreview();
      await inPanel(`host.dataset.theme = 'light'; return 1;`);
    }
  } finally {
    await chrome.close();
  }
  return checks;
}
