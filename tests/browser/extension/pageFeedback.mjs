// What page_act tells the model after an action, through the real content scripts, worker and
// offscreen document: the page's messages (a field's error, a toast that came and went, a browser
// refusal, an empty state, never a banner that was already there), the hint that a Save left its
// dialog open, the tab's capture with the box of each listed ref, the drawing of those boxes, the
// site notes store in the worker, and the settings list of noted sites.
//
// Checked against the extension before this change, by running this suite on a copy of HEAD: 31 of
// the 42 checks that run there fail (the two drawing checks are skipped, since there is no capture
// to draw). That includes the dead button, which read as "page reacted" because the click diff
// counted the trial banner. Those that pass there do so on purpose: the observe and dialog checks
// test the fixture, the refused form not submitting is the browser's doing, and "the same error a
// second time is not reported again" holds trivially when nothing is ever reported.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { wait } from '../lib/cdp.mjs';
import { checkList, startWithExtension } from '../lib/extension.mjs';
import { activateTab, openPage, panelHelpers, prepareExtension, togglePanel, waitForPanelReady } from '../lib/panelPage.mjs';

const findItem = (r, name) => (r && Array.isArray(r.items) ? r.items.find((i) => (i.name || '') === name) : undefined);
const brief = (r) => (r ? { ok: r.ok, error: r.error, effect: r.effect, messages: r.messages, dialogs: r.dialogs, hint: r._lookHint } : r);

export async function run({ extPath, urls }) {
  const pageUrl = urls.feedback;
  const shotsDir = process.env.ABCHAT_TEST_SHOTS || '';
  const { checks, check, checkSoon } = checkList();
  const ext = await startWithExtension(extPath, { windowSize: '1400,1000' });
  const { chrome } = ext;
  const save = (name, dataUrl) => {
    if (!shotsDir || typeof dataUrl !== 'string' || dataUrl.indexOf('base64,') === -1) return;
    writeFileSync(join(shotsDir, name), Buffer.from(dataUrl.split('base64,')[1], 'base64'));
  };
  try {
    const worker = await prepareExtension(ext);
    // Advanced automation on, as for a user who allowed it: a click the page ignored is sent again
    // as a real click, which otherwise waits for the permission prompt.
    await chrome.evaluate(worker, `new Promise((r) => chrome.storage.local.set({ abchatAutomationEnabled: true, abchatAutomationEnabledTs: Date.now() }, () => r(true)))`);
    const page = await openPage(ext, pageUrl);
    await activateTab(ext, pageUrl);
    await wait(500);
    const observe = (args) => ext.callTool(pageUrl, 'page_observe', args || {});
    const act = (args) => ext.callTool(pageUrl, 'page_act', args);

    // ---- messages ----
    const first = await observe({});
    const saveRef = findItem(first, 'Save profile');
    const emailRef = findItem(first, 'Email');
    check('page_observe lists the profile controls', first && first.ok && saveRef && emailRef, first && { ok: first.ok, names: (first.items || []).map((i) => i.name) });
    check('the result carries no private field', first && first._lookHint === undefined);

    const saved = await act({ action: 'click', ref: saveRef && saveRef.ref });
    const emailError = saved && Array.isArray(saved.messages) ? saved.messages.find((m) => m.field) : null;
    check('a field the click marked invalid is reported with its error text, its name and its ref',
      emailError && emailError.text === 'Enter a valid email address' && emailError.field === 'Email' && emailError.ref === (emailRef && emailRef.ref), brief(saved));
    check('the banner that was there before the click is not reported',
      saved && Array.isArray(saved.messages) && !saved.messages.some((m) => /trial ends/.test(m.text)), brief(saved));
    check('messages come before items in the result', saved && Object.keys(saved).indexOf('messages') !== -1 && Object.keys(saved).indexOf('messages') < Object.keys(saved).indexOf('items'), saved && Object.keys(saved));

    const again = await act({ action: 'click', ref: saveRef && saveRef.ref });
    check('the same error a second time is not reported again', again && again.ok && !again.messages, brief(again));

    const published = await act({ action: 'click', ref: findItem(first, 'Publish').ref });
    const toast = published && Array.isArray(published.messages) ? published.messages.find((m) => m.text === 'Post published') : null;
    check('a toast that came and went inside the wait is reported, marked gone', toast && toast.gone === true, brief(published));

    const searched = await act({ action: 'click', ref: findItem(first, 'Search').ref });
    check('an empty state that appeared is reported', searched && Array.isArray(searched.messages) && searched.messages.some((m) => m.text === 'No results for "kite"'), brief(searched));

    const sent = await act({ action: 'click', ref: findItem(first, 'Send').ref });
    const refused = sent && Array.isArray(sent.messages) ? sent.messages.find((m) => m.browser === true) : null;
    check('a submit the browser refused names the empty required field, marked browser',
      refused && refused.field === 'Phone' && refused.text.length > 0 && Number.isInteger(refused.ref), brief(sent));
    const hash = await chrome.evaluate(page, 'location.hash');
    check('the refused form did not submit', hash === '', hash);

    const nothing = await act({ action: 'click', ref: findItem(first, 'Does nothing').ref });
    // The trial banner is a role="alert" that was there before the click. Before this change every
    // alert visible after a click counted as a reaction, so this button read as "page reacted".
    check('a button that does nothing says so in effect and has no messages, though an alert stands on the page', nothing && /no observable change/.test(nothing.effect || '') && !nothing.messages, nothing && Object.assign({}, nothing, { items: undefined }));

    // ---- the dialog hint ----
    const opened = await act({ action: 'click', ref: findItem(first, 'Edit name').ref });
    check('opening the dialog is reported in dialogs.opened', opened && opened.dialogs && Array.isArray(opened.dialogs.opened), brief(opened));
    const inDialog = await observe({ name_filter: 'Save changes' });
    const dialogSave = findItem(inDialog, 'Save changes');
    const stayed = await act({ action: 'click', ref: dialogSave && dialogSave.ref });
    check('a Save that reacted but left its dialog open, with nothing said, carries the look hint', stayed && stayed.ok && /page reacted/.test(stayed.effect || '') && stayed._lookHint === 'dialog_stayed', brief(stayed));

    // ---- the tab's capture and the boxes ----
    const listed = await observe({});
    const refs = (listed.items || []).map((i) => i.ref);
    const look = await ext.callTool(pageUrl, '__page_look__', { refs: refs.concat([99999]) });
    check('the tab captures the screen and boxes the listed refs on it',
      look && look.ok === true && typeof look.dataUrl === 'string' && look.dataUrl.indexOf('data:image/jpeg') === 0 && Array.isArray(look.labels) && look.labels.length >= 5,
      look && { ok: look.ok, error: look.error, labels: look.labels && look.labels.length });
    check('a ref the model was never shown is not boxed', look && Array.isArray(look.labels) && !look.labels.some((l) => l.ref === 99999));
    const saveBox = look && Array.isArray(look.labels) ? look.labels.find((l) => l.ref === (saveRef && saveRef.ref)) : null;
    const realBox = await chrome.evaluate(page, `(() => { const r = document.getElementById('save-profile').getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) }; })()`);
    check('a box is where the control is on screen, in CSS pixels', saveBox && Math.abs(saveBox.x - realBox.x) <= 1 && Math.abs(saveBox.y - realBox.y) <= 1 && Math.abs(saveBox.width - realBox.width) <= 1, { saveBox, realBox });
    check('the viewport is reported with the capture', look && look.viewport && look.viewport.width > 0 && look.viewport.height > 0, look && look.viewport);
    check('with no maxObstacles, the tab measures no obstacles and no focus', look && Array.isArray(look.obstacles) && look.obstacles.length === 0 && look.focus === undefined, look && { obstacles: look.obstacles, focus: look.focus });

    // The controls on screen that a look does not number come back as obstacles, so tags keep clear
    // of them. Publish is left out of the list here, and Save profile is the acted control.
    const publishItem = findItem(listed, 'Publish');
    const partial = await ext.callTool(pageUrl, '__page_look__', { refs: refs.filter((r) => r !== (publishItem && publishItem.ref)), focusRef: saveRef && saveRef.ref, maxObstacles: 400 });
    const publishBox = await chrome.evaluate(page, `(() => { const r = document.getElementById('publish').getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) }; })()`);
    const sameBox = (a, b) => !!a && !!b && Math.abs(a.x - b.x) <= 1 && Math.abs(a.y - b.y) <= 1 && Math.abs(a.width - b.width) <= 1 && Math.abs(a.height - b.height) <= 1;
    const obstacles = partial && Array.isArray(partial.obstacles) ? partial.obstacles : [];
    check('a control left out of the list comes back as an obstacle, where it is on screen', obstacles.some((o) => sameBox(o, publishBox)), { publishBox, obstacles: obstacles.length });
    check('no listed control comes back as an obstacle', !obstacles.some((o) => sameBox(o, realBox)), obstacles.length);
    check('the focus is the acted control\'s box', partial && sameBox(partial.focus, realBox), { focus: partial && partial.focus, realBox });

    // ---- the drawing, in the offscreen document ----
    const offscreenReady = await chrome.evaluate(worker, 'ensureOffscreenDocumentForServiceWorker()');
    const offscreenTarget = offscreenReady === true
      && (await chrome.send('Target.getTargets')).result.targetInfos.find((t) => t.url.indexOf(ext.extId) !== -1 && t.url.endsWith('/offscreen/offscreen.html'));
    const offscreen = offscreenTarget ? await chrome.attach(offscreenTarget.targetId) : null;
    check('the offscreen document loads the look rules, the site notes rules and the drawing',
      offscreen && (await chrome.evaluate(offscreen, 'typeof ABChatAgent.pageLookRules === "object" && typeof ABChatAgent.siteNotesRules === "object" && typeof ABChatOffscreen.fileViewRender.labelRefs === "function" && typeof ABChatShared.siteNotes === "object"')) === true);
    if (offscreen && look && look.ok && typeof look.dataUrl === 'string' && Array.isArray(look.labels)) {
      const drawn = await chrome.evaluate(offscreen, `(async () => {
        const look = ${JSON.stringify({ dataUrl: look.dataUrl, labels: look.labels, viewport: look.viewport })};
        const out = await ABChatOffscreen.fileViewRender.labelRefs(look.dataUrl, look.labels, look.viewport);
        const bitmap = await createImageBitmap(await (await fetch(out.dataUrl)).blob());
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const ctx = canvas.getContext('2d');
        ctx.drawImage(bitmap, 0, 0);
        const factor = bitmap.width / look.viewport.width;
        const box = look.labels.find((l) => l.ref === ${JSON.stringify(saveRef && saveRef.ref)});
        // The box's bottom edge, half way along, where no tag sits: the 2px line covers the two
        // rows above the box's bottom. The redder of the two, since JPEG blurs the line's edge.
        const cx = Math.round((box.x + box.width / 2) * factor);
        const bottom = Math.round((box.y + box.height) * factor);
        const rows = [bottom - 2, bottom - 1].map((y) => ctx.getImageData(cx, y, 1, 1).data);
        const px = rows.sort((a, b) => (b[0] - b[1]) - (a[0] - a[1]))[0];
        return { width: bitmap.width, height: bitmap.height, drawn: out.drawn.length, url: out.dataUrl, edge: [px[0], px[1], px[2]] };
      })()`);
      const drew = !!drawn && !drawn.error && Array.isArray(drawn.edge);
      if (drew) save('look-with-refs.jpg', drawn.url);
      check('the drawn look is within 1536 pixels and boxes every label', drew && drawn.width <= 1536 && drawn.height <= 1536 && drawn.drawn === look.labels.length, drew ? { width: drawn.width, height: drawn.height, drawn: drawn.drawn } : drawn);
      check('the box line is red where the control\'s edge is', drew && drawn.edge[0] > 170 && drawn.edge[1] < 90 && drawn.edge[2] < 120, drew ? drawn.edge : drawn);
    }

    // ---- a wide screen: a look taken on its own is cropped to the area around the acted control ----
    // At 1920 CSS pixels the whole screen would be drawn at 0.8 of the page's size, so with a focus
    // the renderer draws the 960 x 640 area around it at 1.25 instead.
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false }, page);
    await wait(500);
    const wideListed = await observe({});
    const wideSave = findItem(wideListed, 'Save profile');
    const wideLook = await ext.callTool(pageUrl, '__page_look__', { refs: (wideListed.items || []).map((i) => i.ref), focusRef: wideSave && wideSave.ref, maxObstacles: 400 });
    if (offscreen && wideLook && wideLook.ok && wideLook.focus) {
      const wide = await chrome.evaluate(offscreen, `(async () => {
        const look = ${JSON.stringify({ dataUrl: wideLook.dataUrl, labels: wideLook.labels, viewport: wideLook.viewport, focus: wideLook.focus, obstacles: wideLook.obstacles })};
        const cropped = await ABChatOffscreen.fileViewRender.labelRefs(look.dataUrl, look.labels, look.viewport, { focus: look.focus, obstacles: look.obstacles });
        const whole = await ABChatOffscreen.fileViewRender.labelRefs(look.dataUrl, look.labels, look.viewport, { obstacles: look.obstacles });
        const bitmap = await createImageBitmap(await (await fetch(cropped.dataUrl)).blob());
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const ctx = canvas.getContext('2d');
        ctx.drawImage(bitmap, 0, 0);
        const cap = await createImageBitmap(await (await fetch(look.dataUrl)).blob());
        const plan = ABChatAgent.pageLookRules.planPicture({ width: cap.width, height: cap.height }, look.viewport, look.focus, ABChatAgent.fileViewRules.LIMITS.imageEdge);
        const factor = plan.picture.width / plan.crop.width;
        const box = look.focus;
        const cx = Math.round((box.x - plan.crop.x + box.width / 2) * factor);
        const bottom = Math.round((box.y - plan.crop.y + box.height) * factor);
        const rows = [bottom - 2, bottom - 1].map((y) => ctx.getImageData(cx, y, 1, 1).data);
        const px = rows.sort((a, b) => (b[0] - b[1]) - (a[0] - a[1]))[0];
        return { cropped: cropped.cropped, width: bitmap.width, height: bitmap.height, url: cropped.dataUrl, edge: [px[0], px[1], px[2]],
          whole: { cropped: whole.cropped, width: whole.width, height: whole.height, url: whole.dataUrl }, capture: [cap.width, cap.height] };
      })()`);
      const wideDrew = !!wide && !wide.error && Array.isArray(wide.edge);
      if (wideDrew) { save('look-wide-cropped.jpg', wide.url); save('look-wide-whole.jpg', wide.whole.url); }
      check('at 1920px, a look with a focus is the 960 x 640 area around it, drawn at 1200 x 800', wideDrew && wide.cropped === true && wide.width === 1200 && wide.height === 800, wideDrew ? { cropped: wide.cropped, width: wide.width, height: wide.height, capture: wide.capture } : wide);
      check('in the cropped look, the acted control\'s box line is red where its edge is', wideDrew && wide.edge[0] > 170 && wide.edge[1] < 90 && wide.edge[2] < 120, wideDrew ? wide.edge : wide);
      check('without a focus, the same capture is drawn whole within 1536 pixels', wideDrew && wide.whole.cropped === false && wide.whole.width === 1536, wideDrew ? wide.whole.width : wide);
    } else {
      check('at 1920px, the tab returns the focus box for a cropped look', false, wideLook && { ok: wideLook.ok, error: wideLook.error, focus: wideLook.focus });
    }
    await chrome.send('Emulation.clearDeviceMetricsOverride', {}, page);
    await wait(300);

    // ---- the site notes store in the worker ----
    // An extension with no store answers with an error object, so each check below reads its field
    // with a guard and fails on its own.
    const store = await chrome.evaluate(worker, `(async () => {
      const s = ABChatBackground.siteNotesStore;
      const out = {};
      await s.clearAll();
      const step = { origin: 'https://notes.test', path: '/settings', action: 'click', role: 'button', name: 'Save', outcome: 'page said "Saved"' };
      out.failFirst = await s.recordStep({ kind: 'fail', step }, null);
      out.ok1 = await s.recordStep({ kind: 'ok', step }, null);
      out.ok2 = await s.recordStep({ kind: 'ok', step: Object.assign({}, step, { name: 'SAVE' }) }, { action: 'click', role: 'link', name: 'Settings' });
      out.note = await s.getNote('https://notes.test', '/settings');
      for (let i = 0; i < 205; i++) {
        await s.recordStep({ kind: 'ok', step: Object.assign({}, step, { name: 'Row ' + i, path: '/list' }) }, null);
      }
      out.sites = await s.listSites(20, 0);
      out.refused = await new Promise((resolve) => s.handleOp({ fn: 'recordStep', args: [{ kind: 'ok', step }, null] }, { tab: { id: 3 } }, resolve));
      out.listFromTab = await new Promise((resolve) => s.handleOp({ fn: 'listSites', args: [5, 0] }, { tab: { id: 3 } }, resolve));
      for (let i = 0; i < 3; i++) await s.recordStep({ kind: 'ok', step: Object.assign({}, step, { origin: 'https://site' + i + '.test' }) }, null);
      out.paged = [await s.listSites(2, 0), await s.listSites(2, 2)];
      await s.deleteSite('https://notes.test');
      out.afterDelete = await s.getNote('https://notes.test', '/settings');
      out.total = (await s.listSites(20, 0)).total;
      return out;
    })()`);
    check('a failure of a step never seen working is not stored', store.failFirst && store.failFirst.recorded === false, store.failFirst);
    check('two successes of one control, named in different case, are one record worked twice, with what it followed',
      store.note && store.note.steps.length === 1 && /worked 2 times/.test(store.note.steps[0]) && /after click link "Settings"/.test(store.note.steps[0]), store.note);
    const notesSite = store.sites && store.sites.sites.find((x) => x.origin === 'https://notes.test');
    check('a site keeps at most 200 steps', notesSite && notesSite.steps === 200, store.sites);
    check('a write from a tab is refused, a list from a tab is answered', store.refused && store.refused.ok === false && store.listFromTab && store.listFromTab.ok === true, { refused: store.refused, list: store.listFromTab });
    const [page1, page2] = Array.isArray(store.paged) ? store.paged : [];
    check('sites are listed newest first, a page at a time', !!page1 && !!page2 && page1.sites.length === 2 && page2.sites.length === 2 && page1.total === 4
      && page1.sites[0].origin === 'https://site2.test' && page2.sites[1].origin === 'https://notes.test', store.paged || store);
    check('deleting a site removes its notes and its row', store.afterDelete === null && store.total === 3, { afterDelete: store.afterDelete, total: store.total });

    // ---- the settings list ----
    await togglePanel(ext, pageUrl);
    await waitForPanelReady(ext, page);
    const { inPanel, setMode, setViewport } = panelHelpers(ext, page);
    const ctx = ext.isolatedContextId(page);
    const shoot = async (name) => {
      if (!shotsDir) return;
      const shot = await chrome.send('Page.captureScreenshot', { format: 'png' }, page);
      if (shot.result && shot.result.data) writeFileSync(join(shotsDir, name), Buffer.from(shot.result.data, 'base64'));
    };
    const openSettings = () => checkSoon('the settings view opens', () => inPanel(`
      const view = root.getElementById('view-settings');
      if (view && view.classList.contains('hidden')) root.querySelector('.ctrl-btn[data-action="set-tab"][data-tab="settings"]').click();
      await sleep(50);
      return !!view && !view.classList.contains('hidden') && view.getBoundingClientRect().width > 0;`), (v) => v === true);
    // A long origin, to check that it truncates instead of pushing Delete out of the row.
    await chrome.evaluate(worker, `ABChatBackground.siteNotesStore.recordStep({ kind: 'ok', step: { origin: 'https://a-very-long-subdomain-name-for-testing.example-company-intranet.test', path: '/', action: 'click', role: 'button', name: 'Go', outcome: 'opened "Menu"' } }, null)`);
    const siteRows = () => inPanel(`
      const row = root.getElementById('settings-site-notes-row');
      if (!row) return null;
      row.scrollIntoView({ block: 'center' });
      const items = Array.from(row.querySelectorAll('.stg-site-note')).map((li) => {
        const r = li.getBoundingClientRect();
        const b = li.querySelector('button').getBoundingClientRect();
        const o = li.querySelector('.stg-site-note-origin');
        return { text: o.textContent, rowRight: Math.round(r.right), buttonRight: Math.round(b.right), buttonLeft: Math.round(b.left), truncated: o.scrollWidth > o.clientWidth, onScreen: b.right <= innerWidth };
      });
      return { summary: root.getElementById('settings-site-notes-summary').textContent, items, toggle: root.getElementById('settings-site-notes-toggle').checked, clearShown: !root.getElementById('settings-site-notes-clear-btn').classList.contains('hidden') };`);
    const rowsFit = (s) => !!s && s.items.length === 4 && s.items.every((i) => i.buttonRight <= i.rowRight && i.onScreen);
    await setMode('expanded');
    await openSettings();
    const expanded = await checkSoon('in expanded mode, the settings list shows every noted site with its Delete button in the row', siteRows, rowsFit);
    check('the summary counts the sites and the toggle is on by default', expanded && expanded.summary === 'Notes on 4 sites' && expanded.toggle === true && expanded.clearShown === true, expanded);
    await shoot('site-notes-settings-expanded.png');
    await setMode('reduced');
    await openSettings();
    await checkSoon('in reduced mode, the rows fit inside the panel', siteRows, rowsFit);
    await shoot('site-notes-settings-reduced.png');
    await setViewport(390, 844);
    const phone = await checkSoon('at phone width, every Delete button stays in its row and on screen', siteRows, rowsFit);
    check('at phone width, the long origin truncates instead of widening its row', phone && phone.items.some((i) => i.truncated), phone);
    await shoot('site-notes-settings-phone.png');
    // Tablet in reduced mode, then laptop, wide and a 1728x925 laptop screen at 2x in expanded mode.
    for (const [width, height, scale, mode] of [[820, 1180, 1, 'reduced'], [1440, 900, 1, 'expanded'], [1920, 1080, 1, 'expanded'], [1728, 925, 2, 'expanded']]) {
      await setViewport(width, height, scale);
      await setMode(mode);
      await openSettings();
      await checkSoon('at ' + width + 'x' + height + (scale > 1 ? ' at 2x' : '') + ' in ' + mode + ' mode, the rows fit', siteRows, rowsFit);
      await shoot('site-notes-settings-' + width + (scale > 1 ? '-2x' : '') + '.png');
    }
    await setViewport(1400, 1000);

    await chrome.evaluate(page, `(() => {
      const toggle = document.getElementById('abchat-panel-shadow-host').shadowRoot.getElementById('settings-site-notes-toggle');
      toggle.checked = false;
      toggle.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`, ctx);
    await checkSoon('turning the toggle off saves learnSiteNotes: false', () => chrome.evaluate(worker, `new Promise((r) => chrome.storage.sync.get('abchatSettings', (v) => r(v.abchatSettings && v.abchatSettings.learnSiteNotes)))`), (v) => v === false);
    await chrome.evaluate(worker, `new Promise((r) => chrome.storage.sync.get('abchatSettings', (v) => chrome.storage.sync.set({ abchatSettings: Object.assign({}, v.abchatSettings, { learnSiteNotes: true }) }, r)))`);
    await checkSoon('turning it on in another tab repaints the toggle here', siteRows, (s) => !!s && s.toggle === true);

    // A row's Delete asks first, and No keeps the site. Verified against the old one-click delete,
    // where the prompt never appeared and the row was gone after the first click.
    const promptState = () => inPanel(`
      const prompt = root.querySelector('#settings-site-notes-row .confirm-prompt');
      const yes = prompt && prompt.querySelector('.confirm-prompt-yes');
      return { text: prompt ? prompt.querySelector('.confirm-prompt-text').textContent : null, yesBg: yes ? getComputedStyle(yes).backgroundColor : null, count: root.querySelectorAll('#settings-site-notes-row .stg-site-note').length };`);
    await inPanel(`root.querySelector('.stg-site-note button[data-site-origin="https://site0.test"]').click(); return 1;`);
    const asked = await checkSoon('Delete on a row asks before deleting, naming the site', promptState, (v) => !!v && v.text === 'Delete the notes for site0.test? This cannot be undone.');
    check('while it asks, the site is still in the list', asked && asked.count === 4, asked);
    check('the prompt\'s Delete button is red', asked && asked.yesBg === 'rgb(220, 38, 38)', asked);
    await shoot('site-notes-delete-confirm.png');
    await inPanel(`root.querySelector('#settings-site-notes-row .confirm-prompt-no').click(); return 1;`);
    await checkSoon('No closes the prompt and keeps the site', siteRows, (s) => !!s && s.items.length === 4 && s.items.some((i) => i.text === 'site0.test'));
    check('No leaves the site in the store', (await chrome.evaluate(worker, `ABChatBackground.siteNotesStore.listSites(10, 0).then((p) => p.sites.some((x) => x.origin === 'https://site0.test'))`)) === true);
    await inPanel(`root.querySelector('.stg-site-note button[data-site-origin="https://site0.test"]').click(); await sleep(50); root.querySelector('#settings-site-notes-row .confirm-prompt-yes').click(); return 1;`);
    await checkSoon('Yes removes that site from the list and the store', siteRows, (s) => !!s && s.items.length === 3 && !s.items.some((i) => i.text === 'site0.test'));
    return checks;
  } finally {
    await chrome.close();
  }
}
