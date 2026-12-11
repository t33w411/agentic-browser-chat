// page_act click_each through the real content scripts, on site/bulk-click.html: find_text leaves
// out hidden copies of a visible match and the hidden text a listed checkbox is named from; a ref no result showed is refused; no bulk click before
// two single clicks and none after one; a click may use a ref from an earlier result while its
// control reads the same, and is refused when it was renamed or hidden; two ticked checkboxes let
// the other ten be ticked in one call, an already ticked one is skipped, the batch waits for the
// page's late count, and a star button in the batch refuses the whole call; a typed search ends
// the proof; two stars the page draws again on every click prove the pattern, and the batch stops
// at the star that opens a dialog; two Add to cart clicks let the rest run until the dead button,
// and a button already clicked is not clicked twice; a run making a macro may tick in bulk, and a
// batch there holding a control named Send is refused whole.
//
// Checked against the extension before click_each, by running the first 27 checks on a copy of
// HEAD: page_act refused click_each as an unknown action there, and 21 of them failed. The checks
// that a refused click keeps the proof and that a left-out ref is not called gone were also run
// with each fix undone, and each failed. The earlier-ref checks were run against four broken
// copies: no earlier refs at all, every registered control kept instead of those shown, no name
// check, and no hidden check. Each failed at least one of them. The hidden-copy check fails with
// the copy filter removed, the hidden-name check with only the exact-text rule (both digests' texts
// come back), and the late-count check with the batch's wait removed ("8 selected"). The macro
// checks fail against the old refusal of every batch in a run making a macro, and the Send check
// against a copy with the commit-name check removed, which clicked both stars.
import { wait } from '../lib/cdp.mjs';
import { checkList, startWithExtension } from '../lib/extension.mjs';
import { activateTab, openPage, prepareExtension, reloadPage } from '../lib/panelPage.mjs';

const BOX_NAMES = ['Kite', 'Hawk', 'Owl', 'Wren', 'Crow', 'Lark', 'Swan', 'Dove', 'Rook', 'Teal', 'Kiwi', 'Ibis'];

export async function run({ extPath, urls }) {
  const pageUrl = urls.bulkClick;
  const { checks, check } = checkList();
  const ext = await startWithExtension(extPath, { windowSize: '1400,1200' });
  const { chrome } = ext;
  try {
    await prepareExtension(ext);
    const page = await openPage(ext, pageUrl);
    await activateTab(ext, pageUrl);
    await wait(500);
    const act = (args) => ext.callTool(pageUrl, 'page_act', args);
    const observe = () => ext.callTool(pageUrl, 'page_observe', { max_items: 120 });
    const read = (expr) => chrome.evaluate(page, expr);
    const ticked = () => read(`Array.from(document.querySelectorAll('#inbox input')).filter((b) => b.checked).length`);
    const starred = () => read(`Array.from(document.querySelectorAll('#inbox .star')).map((b) => b.getAttribute('aria-pressed') === 'true')`);

    // The refs of the controls, in page order.
    async function refs() {
      const snapshot = await observe();
      const items = snapshot && Array.isArray(snapshot.items) ? snapshot.items : [];
      const byName = new Map(items.map((item) => [item.name, item.ref]));
      return {
        snapshot,
        boxes: BOX_NAMES.map((name) => byName.get('Select ' + name)),
        stars: items.filter((item) => item.name === 'Star').map((item) => item.ref),
        adds: items.filter((item) => item.name === 'Add to cart').map((item) => item.ref),
        search: items.find((item) => item.role === 'searchbox' || item.name === 'Search mail')
      };
    }

    // ---- find_text and hidden copies ----
    // Gmail keeps a hidden copy of each row's sender, and a search listed one bare hidden entry per
    // row, which the model read as more emails that had not loaded.
    const kiteFound = await ext.callTool(pageUrl, 'page_read', { mode: 'find_text', query: 'Kite newsletter' });
    const kiteHidden = ((kiteFound && kiteFound.matches) || []).filter((match) => match.hidden);
    check('find_text leaves out a hidden copy of a visible match and keeps other hidden text',
      !!kiteFound && kiteFound.matches.length === 2 && kiteHidden.length === 1 && /archive/.test(kiteHidden[0].snippet || ''), kiteFound && kiteFound.matches);

    // Gmail names a row's checkbox from hidden text, and a search listed that text again as a
    // hidden match for each row: the whole name when it was one text, the sender when it was
    // built from pieces.
    const digestFound = await ext.callTool(pageUrl, 'page_read', { mode: 'find_text', query: 'digest' });
    const digestMatches = (digestFound && digestFound.matches) || [];
    const digestBoxNames = digestMatches.flatMap((match) => (match.controls || []).filter((control) => control.role === 'checkbox').map((control) => control.name));
    check('find_text lists both digest rows with their checkboxes named from hidden text',
      digestBoxNames.length === 2 && /^unread, Kite digest, .*\u2026$/.test(digestBoxNames[0] || '') && digestBoxNames[1] === 'unread, Owl digest weekly, Dec 8', digestMatches);
    check('and leaves out the hidden texts those names came from', !digestMatches.some((match) => match.hidden), digestMatches.filter((match) => match.hidden));

    // ---- a ref no result showed ----
    // A page load numbers its controls in the same order each time, so a first load gives the
    // number of Hawk's checkbox. After a reload, a find_text for the Add to cart buttons registers
    // every control on the page, Hawk's checkbox under that number, and shows only the buttons. A
    // click on that number must still be refused.
    let r = await refs();
    const hawkRef = r.boxes[1];
    await reloadPage(ext, page);
    await wait(300);
    const found = await ext.callTool(pageUrl, 'page_read', { mode: 'find_text', query: 'Add to cart' });
    const shownByFind = new Set();
    (found && Array.isArray(found.matches) ? found.matches : []).forEach((match) => {
      if (match.ref != null) shownByFind.add(match.ref);
      (match.controls || []).forEach((control) => shownByFind.add(control.ref));
    });
    check('a find_text for the Add to cart buttons shows them and not Hawk\'s checkbox',
      !!found && found.ok !== false && shownByFind.size >= 6 && !shownByFind.has(hawkRef), { hawkRef, shown: [...shownByFind] });
    // Another result first: a result's set is kept as an earlier one only once the next result
    // replaces it. A memory that kept every control the find_text registered, not only those it
    // showed, let this click through.
    const kiteOnly = await ext.callTool(pageUrl, 'page_observe', { name_filter: 'Select Kite' });
    check('a name_filter for Kite does not show Hawk\'s checkbox either', !((kiteOnly && kiteOnly.items) || []).some((item) => item.ref === hawkRef), kiteOnly && kiteOnly.items);
    const unseen = await act({ action: 'click', ref: hawkRef });
    check('a click on a ref no result showed is refused', unseen.ok === false && unseen.stale_ref === true && /never in a result/.test(unseen.error || ''), unseen);
    const unseenItem = (unseen.items || []).find((item) => item.ref === hawkRef);
    check('that ref was Hawk\'s checkbox, registered behind the find_text', !!unseenItem && unseenItem.name === 'Select Hawk', unseenItem);
    check('and nothing was ticked by it', (await ticked()) === 0, await ticked());

    r = await refs();
    check('the page lists 12 checkboxes, 12 stars and 6 Add to cart buttons',
      r.boxes.every(Boolean) && r.stars.length === 12 && r.adds.length === 6, { boxes: r.boxes, stars: r.stars, adds: r.adds });

    // ---- checkboxes ----
    const none = await act({ action: 'click_each', refs: r.boxes.slice(2) });
    check('no bulk click before any single click', none.ok === false && /No bulk click is allowed yet/.test(none.error || ''), none);
    check('and nothing was ticked', (await ticked()) === 0, await ticked());

    const first = await act({ action: 'click', ref: r.boxes[0] });
    check('the first single click is not enough on its own', first.ok === true && first.click_each_ready !== true, first);
    // A click refused before it reaches the page leaves the proof. In a Gmail run a refused click
    // cleared it, and the next click_each said no single click had been made.
    const bogus = await act({ action: 'click', ref: 999999 });
    check('a click on a ref never shown is refused', bogus.ok === false && bogus.stale_ref === true, bogus);
    const one = await act({ action: 'click_each', refs: r.boxes.slice(2) });
    check('one single click is not enough, and the refused click kept it', one.ok === false && /Only one single click/.test(one.error || ''), one);

    // A click may use a ref from an earlier result while its control reads the same. The latest
    // result here lists only Kite's checkbox; Hawk's ref comes from the observe before it.
    await ext.callTool(pageUrl, 'page_observe', { name_filter: 'Select Kite' });
    const second = await act({ action: 'click', ref: r.boxes[1] });
    check('a click on a ref from an earlier result works, and is the second proof', second.ok === true && second.click_each_ready === true, second);

    // A control that reads differently since it was shown may be another item, as in a list that
    // reuses its rows while scrolling (staged by renaming Wren's checkbox).
    await read(`document.querySelectorAll('#inbox input')[3].setAttribute('aria-label', 'Select Heron'), true`);
    await ext.callTool(pageUrl, 'page_observe', { name_filter: 'Select Kite' });
    const renamedClick = await act({ action: 'click', ref: r.boxes[3] });
    check('a click refuses an earlier ref whose control now reads differently',
      renamedClick.ok === false && /was shown to you as "Select Wren" but now reads "Select Heron"/.test(renamedClick.error || ''), renamedClick);
    // That refusal showed the page again, with Wren's checkbox as "Select Heron", so the ref now
    // stands for that name.
    await read(`document.querySelectorAll('#inbox input')[3].setAttribute('aria-label', 'Select Egret'), true`);
    await ext.callTool(pageUrl, 'page_observe', { name_filter: 'Select Kite' });
    const renamedBulk = await act({ action: 'click_each', refs: [r.boxes[3]] });
    check('click_each refuses it too, against the name it was last shown with',
      renamedBulk.ok === false && /was shown to you as "Select Heron" but now reads "Select Egret"/.test(renamedBulk.error || ''), renamedBulk);
    await read(`document.querySelectorAll('#inbox input')[3].setAttribute('aria-label', 'Select Wren'), true`);

    // A control the page has hidden is not clicked from an earlier ref (staged by hiding Ibis's row).
    await read(`document.querySelectorAll('#inbox tr')[11].style.display = 'none', true`);
    await ext.callTool(pageUrl, 'page_observe', { name_filter: 'Select Kite' });
    const hidden = await act({ action: 'click', ref: r.boxes[11] });
    check('an earlier ref whose control is hidden is refused as gone', hidden.ok === false && /no longer on the page/.test(hidden.error || ''), hidden);
    await read(`document.querySelectorAll('#inbox tr')[11].style.display = '', true`);
    check('and none of these refused clicks ticked anything', (await ticked()) === 2, await ticked());

    r = await refs();
    const mixed = await act({ action: 'click_each', refs: r.boxes.slice(2).concat([r.stars[0]]) });
    check('a star among checkboxes refuses the whole call', mixed.ok === false && /not a checkbox/.test(mixed.error || ''), mixed);
    check('and nothing more was ticked', (await ticked()) === 2, await ticked());

    r = await refs();
    const bulk = await act({ action: 'click_each', refs: [r.boxes[0]].concat(r.boxes.slice(2)) });
    check('click_each ticks the other ten', bulk.ok === true && Array.isArray(bulk.clicked) && bulk.clicked.length === 10, bulk);
    check('the box already ticked is skipped, not unticked',
      Array.isArray(bulk.skipped) && bulk.skipped.length === 1 && bulk.skipped[0].ref === r.boxes[0] && bulk.skipped[0].reason === 'already on', bulk.skipped);
    check('all twelve are ticked on the page', (await ticked()) === 12, await ticked());
    // The page shows each count 1.5 seconds late; the batch waits for it to settle, and the counts
    // it showed along the way are not listed.
    const bulkMessages = (bulk.messages || []).map((message) => message.text + (message.gone ? ' (gone)' : ''));
    check('the batch reports the page\'s count once it has caught up, and only that count',
      bulkMessages[0] === '12 selected' && !bulkMessages.some((text) => /selected \(gone\)$/.test(text)) && !bulk.messages_note, bulkMessages);

    r = await refs();
    const again = await act({ action: 'click_each', refs: [r.boxes[4]] });
    check('a batch that went as proven keeps the proof', again.ok === true && again.clicked.length === 0 && again.skipped && again.skipped.length === 1, again);

    if (r.search) await act({ action: 'type', ref: r.search.ref, text: 'news' });
    r = await refs();
    const afterType = await act({ action: 'click_each', refs: [r.boxes[4]] });
    check('another kind of action ends the proof', !!r.search && afterType.ok === false && /No bulk click is allowed yet/.test(afterType.error || ''), { search: r.search, afterType });

    // ---- stars the page draws again ----
    r = await refs();
    await act({ action: 'click', ref: r.stars[0] });
    r = await refs();
    const starTwo = await act({ action: 'click', ref: r.stars[1] });
    check('two redrawn stars prove the pattern', starTwo.click_each_ready === true, starTwo);
    r = await refs();
    const stars = await act({ action: 'click_each', refs: r.stars.slice(2) });
    check('the star batch stops at the star that opens a dialog',
      stars.ok === false && stars.stopped_at && stars.stopped_at.ref === r.stars[6] && /menu or dialog/.test(stars.stopped_at.reason || ''), stars);
    check('the four stars before it were clicked, and the five after it were not',
      Array.isArray(stars.clicked) && stars.clicked.length === 4 && Array.isArray(stars.not_clicked) && stars.not_clicked.length === 5,
      { clicked: stars.clicked, not_clicked: stars.not_clicked });
    const starState = await starred();
    check('stars 1 to 6 are on and the rest off', JSON.stringify(starState) === JSON.stringify(BOX_NAMES.map((n, i) => i < 6)), starState);
    check('the dialog star was clicked once and nothing after it', JSON.stringify(await read('window.__starClicks')) === JSON.stringify(BOX_NAMES.slice(0, 7)), await read('window.__starClicks'));
    await read(`document.querySelectorAll('[role="dialog"]').forEach((d) => d.remove()), true`);
    r = await refs();
    const afterStop = await act({ action: 'click_each', refs: [r.stars[7]] });
    check('a stopped batch ends the proof', afterStop.ok === false && /No bulk click is allowed yet/.test(afterStop.error || ''), afterStop);

    // ---- Add to cart, with a dead button ----
    r = await refs();
    await act({ action: 'click', ref: r.adds[0] });
    r = await refs();
    const addTwo = await act({ action: 'click', ref: r.adds[1] });
    check('two Add to cart clicks prove the pattern', addTwo.click_each_ready === true, addTwo);
    r = await refs();
    const adds = await act({ action: 'click_each', refs: r.adds.slice(1) });
    check('a button already clicked is skipped', Array.isArray(adds.skipped) && adds.skipped[0] && adds.skipped[0].ref === r.adds[1] && adds.skipped[0].reason === 'already clicked', adds.skipped);
    check('the batch stops at the dead button',
      adds.ok === false && adds.stopped_at && adds.stopped_at.ref === r.adds[3] && /no observable change/.test(adds.effect || ''), adds);
    check('product 3 was added and products 5 and 6 were not', (await read('window.__cart')) === 3 && Array.isArray(adds.not_clicked) && adds.not_clicked.length === 2,
      { cart: await read('window.__cart'), not_clicked: adds.not_clicked });

    // ---- a run making a macro ----
    // It may tick in bulk, which the macro repeats as one Click each step. A batch holding a control
    // that sends is refused whole, since such a click is held back for the user's yes and a batch
    // has no one step to hold.
    r = await refs();
    await act({ action: 'click', ref: r.stars[7], _macroAskFirst: true });
    r = await refs();
    const macroTwo = await act({ action: 'click', ref: r.stars[8], _macroAskFirst: true });
    check('in a run making a macro, two star clicks prove the pattern', macroTwo.click_each_ready === true, macroTwo);
    r = await refs();
    const macroBatch = await act({ action: 'click_each', refs: [r.stars[9]], _macroAskFirst: true });
    check('a run making a macro may click in bulk', macroBatch.ok === true && Array.isArray(macroBatch.clicked) && macroBatch.clicked.length === 1, macroBatch);
    await read(`(() => { const b = document.querySelectorAll('#inbox .star')[10]; b.setAttribute('aria-label', 'Send'); return true; })()`);
    r = await refs();
    const sendItem = (r.snapshot.items || []).find((item) => item.name === 'Send');
    const clicksBeforeSend = (await read('window.__starClicks')).length;
    const macroSend = await act({ action: 'click_each', refs: [r.stars[10], sendItem ? sendItem.ref : 0], _macroAskFirst: true });
    const clicksAfterSend = (await read('window.__starClicks')).length;
    check('a batch holding a control named Send is refused whole in a run making a macro, and nothing is clicked',
      Boolean(sendItem) && macroSend.ok === false && /reads as "Send".*asked for a macro/.test(macroSend.error || '') && clicksAfterSend === clicksBeforeSend,
      { error: macroSend.error, clicksBeforeSend, clicksAfterSend });
  } finally {
    await ext.chrome.close();
  }
  return checks;
}
