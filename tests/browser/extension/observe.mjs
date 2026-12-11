// page_observe's omitted summary and its within and after arguments, through the real content
// scripts. A list cut by the item cap says how many controls it left out, which regions hold them,
// and how to list them; within lists one region whole, after continues the list, and neither call
// takes away the refs the model was shown before it. page_act's window carries the summary too.
import { wait, waitUntil } from '../lib/cdp.mjs';
import { checkList, startWithExtension } from '../lib/extension.mjs';

const refsOf = (r) => (r && Array.isArray(r.items) ? r.items.map((i) => i.ref) : []);
const namesOf = (r) => (r && Array.isArray(r.items) ? r.items.map((i) => i.name || i.text || '') : []);
const regionOf = (r, test) => (r && r.omitted && Array.isArray(r.omitted.regions) ? r.omitted.regions.find(test) : undefined);
const brief = (r) => (r ? { ok: r.ok, error: r.error, returned: r.returned, truncated: r.truncated, counts: r.counts, omitted: r.omitted, note: r.note } : r);

export async function run({ extPath, urls }) {
  const pageUrl = urls.observe;
  const { checks, check } = checkList();
  const ext = await startWithExtension(extPath, { windowSize: '1600,1100' });
  const { chrome } = ext;
  try {
    const created = await chrome.send('Target.createTarget', { url: pageUrl });
    await wait(5000);
    const page = await chrome.attach(created.result.targetId);
    const observe = (args) => ext.callTool(pageUrl, 'page_observe', args || {});
    const act = (args) => ext.callTool(pageUrl, 'page_act', args);

    // 170 controls are in view. The first 80 in page order are 30 nav links, 6 toolbar buttons and
    // the first 22 message rows, so the cut ones are 38 rows (76 controls) and the 14 sidebar ones.
    const full = await observe({});
    const om = full && full.omitted;
    check('the default list is cut at 80', full && full.ok && full.returned === 80 && full.truncated === true, brief(full));
    check('omitted counts every eligible control the cap left out', om && om.count === 90 && om.count === full.counts.in_viewport - full.returned, brief(full));
    const main = regionOf(full, (g) => g.kind === 'main');
    const aside = regionOf(full, (g) => g.kind === 'complementary');
    // -1 when a region is missing, so a check comparing it with an absent field fails instead of
    // matching undefined to undefined.
    const mainRef = main ? main.ref : -1;
    check('main is listed, named by its heading, with the 76 message controls', main && main.name === 'Inbox' && main.count === 76 && main.roles.checkbox === 38 && main.roles.link === 38 && main.sample[0] === 'Select message 23', om);
    check('the sidebar is listed with its 14 controls, named by its first heading', aside && aside.count === 14 && aside.name === 'Filters', om);
    check('every cut control is in a listed region', om && !om.other && om.regions.length === 2, om);
    check('continue_with is after: the last listed ref, and nothing else', om && om.continue_with && om.continue_with.after === refsOf(full)[refsOf(full).length - 1] && Object.keys(om.continue_with).length === 1, om && om.continue_with);
    check('the hint names within and continue_with', om && /within/.test(om.hint) && /continue_with/.test(om.hint), om && om.hint);

    const refused = await act({ action: 'click', ref: mainRef });
    check('page_act refuses a region ref, points to within, and sends no snapshot', refused && refused.ok === false && /within: /.test(refused.error || '') && !refused.items, refused);

    // main holds 6 toolbar buttons, 120 message controls and, below the fold, 3 buttons in a
    // labelled group. within lists it whole, so the group counts though it is out of view.
    const inMain = await observe({ within: mainRef });
    const mainNames = namesOf(inMain);
    check('within lists main only, offscreen controls included', inMain && inMain.ok && inMain.within === mainRef && inMain.counts.total_interactive === 129 && inMain.returned === 80 && mainNames[0] === 'Archive' && mainNames.every((n) => !/^(Nav|Filter|Saved|Footer|Loose) /.test(n)), brief(inMain));
    const grid = regionOf(inMain, (g) => g.kind === 'grid');
    const group = regionOf(inMain, (g) => g.kind === 'group');
    check('within main breaks the rest down by the regions inside it', grid && grid.name === 'Messages' && grid.count === 46 && group && group.name === 'Archive settings' && group.count === 3 && inMain.omitted.count === 49, inMain && inMain.omitted);
    const mainContinue = inMain && inMain.omitted && inMain.omitted.continue_with;
    check('continue_with on a within call keeps within', mainContinue && mainContinue.within === mainRef && mainContinue.after === refsOf(inMain)[79] && mainContinue.include_offscreen === undefined, mainContinue);

    const rest = await observe(mainContinue || {});
    const restNames = namesOf(rest);
    check('the continuation lists the other 49 controls of main, none twice', rest && rest.ok && rest.returned === 49 && rest.truncated === false && !rest.omitted && refsOf(rest).every((r) => refsOf(inMain).indexOf(r) === -1), brief(rest));
    check('the continuation starts right after the last listed control', restNames[0] === 'Select message 38' && restNames[48] === 'Export archive', restNames.slice(0, 2).concat(restNames.slice(-2)));

    const done = await observe({ within: mainRef, after: refsOf(rest)[48] });
    check('continuing past the end says the list is complete', done && done.ok && done.returned === 0 && /complete/.test(done.note || ''), brief(done));

    // Nav 3 was listed by the first call only. Three within and after calls later, its ref still acts.
    const nav3 = full && Array.isArray(full.items) && full.items.find((i) => i.name === 'Nav 3');
    const clicked = await act({ action: 'click', ref: nav3 && nav3.ref });
    const hash = await chrome.evaluate(page, 'location.hash');
    check('a ref shown before within and after calls can still be acted on', clicked && clicked.ok && hash === '#nav-3', { clicked: clicked && (clicked.error || clicked.effect), hash });

    // page_act's window is 40 controls centered on the one acted on, so its cut controls sit on both
    // sides of it: the summary lists regions and offers no continue_with.
    const found = await observe({ name_filter: 'Select message 50' });
    const box = found && Array.isArray(found.items) ? found.items[0] : null;
    const ticked = await act({ action: 'click', ref: box && box.ref });
    const tickedOm = ticked && ticked.omitted;
    check('page_act\'s window carries the summary, with no continue_with', ticked && ticked.ok && ticked.truncated === true && tickedOm && tickedOm.count === ticked.counts.in_viewport - ticked.returned && !tickedOm.continue_with && tickedOm.regions && tickedOm.regions.length > 0 && /within/.test(tickedOm.hint) && !/continue_with/.test(tickedOm.hint), brief(ticked));
    const banner = regionOf(ticked, (g) => g.kind === 'banner');
    check('a heading that wraps the top bar does not name it: the bar is a banner, not a section named after its links', banner && banner.count === 30 && !banner.name && !regionOf(ticked, (g) => /^Nav 1/.test(g.name || '')), tickedOm && tickedOm.regions);
    const isTicked = await chrome.evaluate(page, `document.querySelector('[aria-label="Select message 50"]').checked`);
    check('the acted checkbox is ticked', isTicked === true, isTicked);

    // The sidebar has no landmarks or labels inside it, only two headings.
    const again = await observe({});
    const aside2 = regionOf(again, (g) => g.kind === 'complementary');
    const aside2Ref = aside2 ? aside2.ref : -1;
    const inAside = await observe({ within: aside2Ref, max_items: 3 });
    const filters = regionOf(inAside, (g) => g.name === 'Filters');
    const saved = regionOf(inAside, (g) => g.name === 'Saved searches');
    check('headings give regions where there are no landmarks or labels', filters && filters.kind === 'section' && filters.count === 5 && saved && saved.kind === 'section' && saved.count === 6 && JSON.stringify(saved.sample) === '["Saved 1","Saved 2","Saved 3"]', inAside && inAside.omitted);
    const asideContinue = inAside && inAside.omitted && inAside.omitted.continue_with;
    check('continue_with leaves max_items out', asideContinue && asideContinue.max_items === undefined && asideContinue.within === aside2Ref, asideContinue);

    // With offscreen controls included, all 188 are eligible: the footer and the 5 loose buttons too.
    const wide = await observe({ include_offscreen: true });
    const wideOm = wide && wide.omitted;
    check('the footer is listed and main counts its offscreen group', regionOf(wide, (g) => g.kind === 'contentinfo') && regionOf(wide, (g) => g.kind === 'contentinfo').count === 10 && regionOf(wide, (g) => g.kind === 'main') && regionOf(wide, (g) => g.kind === 'main').count === 79, wideOm);
    check('controls in no region are counted under other', wideOm && wideOm.other && wideOm.other.count === 5 && wideOm.other.sample[0] === 'Loose 1' && wideOm.count === 108, wideOm);
    check('continue_with keeps include_offscreen', wideOm && wideOm.continue_with && wideOm.continue_with.include_offscreen === true, wideOm && wideOm.continue_with);

    const unknown = await observe({ within: 999999 });
    check('an unknown within ref is refused', unknown && unknown.ok === false && /within: ref 999999/.test(unknown.error || ''), unknown);
    const wideMain = regionOf(wide, (g) => g.kind === 'main');
    const afterRegion = await observe({ after: wideMain && wideMain.ref });
    check('after refuses a region ref, and the refused call left the regions in place', afterRegion && afterRegion.ok === false && /after takes the ref of a control/.test(afterRegion.error || ''), afterRegion);
    const blank = await observe({ within: 0, after: '' });
    check('within 0 and after "" read as absent', blank && blank.ok && blank.returned === 80 && blank.within === undefined && blank.after === undefined && blank.truncated === true, brief(blank));

    const small = await observe({ name_filter: 'archive' });
    check('a list that was not cut has no omitted', small && small.ok && small.returned === 4 && small.truncated === false && !small.omitted, brief(small));

    // page_read's outline skips the same heading: listed, it read "H1 Nav 1 Nav 2 ...", as the lab's
    // app bar read "H1 Projectly TO".
    const outline = await ext.callTool(pageUrl, 'page_read', { mode: 'context' });
    const outlineHeadings = (outline && outline.headings) || [];
    check('page_read\'s outline leaves out the heading that wraps the top bar',
      outline && outline.ok && outlineHeadings.length > 0 && outlineHeadings[0].text === 'Inbox' && outlineHeadings.every((h) => !/Nav \d/.test(h.text)),
      outlineHeadings.slice(0, 3));

    // Unlabelled icon buttons below the fold, one per row, as in an admin table's action column.
    // Added last so the counts above stay as they are. Offscreen listings dropped every nameless
    // control, so within on these rows used to list nothing.
    await chrome.evaluate(page, `(() => {
      const rows = [1, 2, 3, 4].map((n) => '<div class="icon-row"><span>Item ' + n + '</span><button type="button"><svg width="16" height="16" viewBox="0 0 24 24"><path d="M4 4h16v16H4z"/></svg></button></div>').join('');
      document.body.insertAdjacentHTML('beforeend', '<section aria-label="Icon rows" style="margin-top: 400px">' + rows + '</section>');
      return true;
    })()`);
    const withIcons = await observe({ include_offscreen: true });
    const iconRegion = regionOf(withIcons, (g) => g.name === 'Icon rows');
    check('an offscreen region of unlabelled icon buttons is counted', iconRegion && iconRegion.count === 4 && iconRegion.roles.button === 4, withIcons && withIcons.omitted);
    const inIcons = await observe({ within: iconRegion ? iconRegion.ref : -1 });
    check('within lists the unlabelled icon buttons, in page order', inIcons && inIcons.ok && inIcons.returned === 4 && inIcons.items.every((i) => i.role === 'button' && !i.name), brief(inIcons));

    // A control the page replaces when it is clicked, as Gmail does with a row's star, and a row
    // that removes itself. The acted element is gone afterwards, so the window used to fall back to
    // the top of the page: 30 nav links and the toolbar, nowhere near the row.
    await chrome.evaluate(page, `(() => {
      const redraw = document.querySelector('[aria-label="Select message 40"]');
      redraw.addEventListener('click', () => {
        const copy = document.createElement('input');
        copy.type = 'checkbox';
        copy.setAttribute('aria-label', 'Select message 40');
        copy.checked = redraw.checked;
        redraw.replaceWith(copy);
      });
      const leaving = document.querySelector('[aria-label="Select message 45"]');
      leaving.addEventListener('click', () => { leaving.closest('[role="row"]').remove(); });
      // A page that draws the whole row again on a click, as a framework re-render can.
      const rowRedraw = document.querySelector('[aria-label="Select message 50"]');
      rowRedraw.addEventListener('click', () => {
        const oldRow = rowRedraw.closest('[role="row"]');
        const newRow = oldRow.cloneNode(true);
        newRow.querySelector('input').checked = true;
        oldRow.replaceWith(newRow);
      });
      return true;
    })()`);
    const redrawFound = await observe({ name_filter: 'Select message 40' });
    const redrawRef = refsOf(redrawFound)[0];
    const redrawn = await act({ action: 'click', ref: redrawRef });
    const centeredItem = redrawn && redrawn.acted && (redrawn.items || []).find((i) => i.ref === redrawn.acted.centered_on);
    check('a control the click replaced: the window centers on its new copy, named in acted.centered_on',
      redrawn && redrawn.ok && redrawn.acted && redrawn.acted.still_connected === false && centeredItem &&
      centeredItem.name === 'Select message 40' && centeredItem.state && centeredItem.state.checked === true &&
      centeredItem.ref !== redrawRef && namesOf(redrawn)[0] !== 'Nav 1',
      redrawn && { acted: redrawn.acted, first: namesOf(redrawn).slice(0, 3), centered: centeredItem });
    // A row the click removed. The control nearest the old spot is the next row's, and centered_on
    // was described as the new copy, so a model could take the next row's delete button for the one
    // it clicked. The result names the removed row instead, and still shows the rows around it.
    const leavingFound = await observe({ name_filter: 'Select message 45' });
    const removed = await act({ action: 'click', ref: refsOf(leavingFound)[0] });
    check('a row the click removed: acted.row_removed names it, there is no centered_on, and the window shows the rows around it',
      removed && removed.ok && removed.acted && removed.acted.still_connected === false && removed.acted.row_removed === 'Message 45 subject' &&
      removed.acted.centered_on === undefined && namesOf(removed).includes('Select message 46') && namesOf(removed).includes('Message 44 subject'),
      removed && { acted: removed.acted, names: namesOf(removed).slice(0, 6) });
    const rowRedrawFound = await observe({ name_filter: 'Select message 50' });
    const rowRedrawn = await act({ action: 'click', ref: refsOf(rowRedrawFound)[0] });
    const rowRedrawItem = rowRedrawn && rowRedrawn.acted && (rowRedrawn.items || []).find((i) => i.ref === rowRedrawn.acted.centered_on);
    check('a row the page drew again keeps centered_on on the new copy, with no row_removed',
      rowRedrawn && rowRedrawn.ok && rowRedrawn.acted && rowRedrawn.acted.still_connected === false && rowRedrawn.acted.row_removed === undefined &&
      rowRedrawItem && rowRedrawItem.name === 'Select message 50' && rowRedrawItem.state && rowRedrawItem.state.checked === true,
      rowRedrawn && { acted: rowRedrawn.acted, centered: rowRedrawItem });

    // within on a link returns only the link. The model passed a find_text hit hoping for its row and
    // then listed 200 controls instead; the note points it to after.
    const navFound = await observe({ name_filter: 'Nav 5' });
    const navRef = refsOf(navFound)[0];
    const lone = await observe({ within: navRef });
    check('within on a single control says so and names the after call', lone && lone.ok && lone.returned === 1 && new RegExp('after: ' + navRef).test(lone.note || ''), lone && { returned: lone.returned, note: lone.note });

    // When every cut control sits in one region, the summary lists the regions inside it and names
    // the shared one in inside, with the ref the model was shown for it before.
    await chrome.evaluate(page, 'window.scrollTo(0, 0)');
    const top = await observe({});
    const topAside = regionOf(top, (g) => g.kind === 'complementary');
    const nextPage = await observe((top && top.omitted && top.omitted.continue_with) || { after: -1 });
    const nextOm = nextPage && nextPage.omitted;
    check('a summary of regions inside one region names that region in inside, with the ref shown before',
      nextOm && Array.isArray(nextOm.inside) && nextOm.inside.length === 1 && nextOm.inside[0].kind === 'complementary' &&
      topAside && nextOm.inside[0].ref === topAside.ref && (nextOm.regions || []).length === 2 && nextOm.regions.every((g) => g.kind === 'section'),
      nextOm && { inside: nextOm.inside, regions: nextOm.regions, topAside });
    const topMain = regionOf(top, (g) => g.kind === 'main');
    check('a summary of regions that share nothing has no inside', top && top.omitted && !top.omitted.inside && topMain, top && top.omitted);

    // A native checkbox styled cursor: pointer. Ticking it changes no attribute, so the click read as
    // "no observable change", passed the widget test on its pointer cursor, and went to the trusted
    // retry: with automation off a click that had worked came back as needing permission, and with it
    // on the trusted click ticked the box again, which unticked it.
    await chrome.evaluate(page, `(() => { const s = document.createElement('style'); s.textContent = '#filters input { cursor: pointer; }'; document.head.appendChild(s); return true; })()`);
    const filterFound = await observe({ name_filter: 'Filter 2' });
    const ticked2 = await act({ action: 'click', ref: refsOf(filterFound)[0] });
    const filterChecked = await chrome.evaluate(page, `document.querySelectorAll('#filters input')[1].checked`);
    check('ticking a pointer-styled checkbox reports the change and stops there',
      ticked2 && ticked2.ok === true && /page reacted/.test(ticked2.effect || '') && !ticked2.consent_required && filterChecked === true,
      ticked2 && { ok: ticked2.ok, effect: ticked2.effect, error: ticked2.error, filterChecked });

    // A table at the foot of main, below the fold, whose rows hold an unlabelled checkbox, a link and an
    // unlabelled star, as in the lab's projects table. The sidebar after main in page order is on
    // screen, which is what an after call from a row's link used to list instead of the row.
    await chrome.evaluate(page, `(() => {
      const rows = [];
      for (let n = 1; n <= 8; n++) {
        rows.push('<tr><td><input type="checkbox"' + (n === 3 ? ' aria-label="Keep row 3" value="row-3"' : '') + '></td><td><a href="#row-' + n + '">Row ' + n +
          '</a></td><td>Owner ' + n + '</td><td><button type="button" aria-pressed="false"><svg width="16" height="16" viewBox="0 0 24 24">' +
          '<path d="M4 4h16v16H4z"/></svg></button></td></tr>');
      }
      document.querySelector('main').insertAdjacentHTML('beforeend', '<table aria-label="Projects"><tbody>' + rows.join('') + '</tbody></table>');
      window.scrollTo(0, 0);
      return true;
    })()`);
    const rowFound = await observe({ name_filter: 'Row 5' });
    const rowItems = (rowFound && rowFound.items) || [];
    check('name_filter matches unnamed controls on their row text: the row\'s checkbox, link and star',
      rowFound && rowFound.ok && rowItems.length === 3 && rowItems[0].role === 'checkbox' && rowItems[1].name === 'Row 5' &&
      rowItems[2].role === 'button' && rowItems[0].row === 'Row 5 Owner 5' && rowItems[2].row === 'Row 5 Owner 5' && !rowItems[1].row,
      rowItems);

    // Straight after the call that showed the link, so this tests the offscreen rule alone.
    const link5Ref = (rowItems.find((i) => i.name === 'Row 5') || { ref: -1 }).ref;
    const afterRow = await observe({ after: link5Ref, max_items: 4 });
    const afterItems = (afterRow && afterRow.items) || [];
    check('after from an offscreen link lists the rest of its row and the rows below, not what is on screen',
      afterRow && afterRow.ok && afterItems.length === 4 && afterItems[0].role === 'button' && afterItems[0].row === 'Row 5 Owner 5' &&
      afterItems[1].row === 'Row 6 Owner 6' && afterItems[2].name === 'Row 6',
      afterItems.map((i) => ({ ref: i.ref, role: i.role, name: i.name, row: i.row })));
    const afterContinue = afterRow && afterRow.omitted && afterRow.omitted.continue_with;
    check('its continue_with keeps listing offscreen controls', afterContinue && afterContinue.include_offscreen === true && afterItems[3] && afterContinue.after === afterItems[3].ref, afterContinue);

    // Filter 2's checkbox is labelled and has no value attribute; row 3's has one.
    const keep3 = await observe({ name_filter: 'Keep row 3' });
    const filterBox = ((filterFound && filterFound.items) || [])[0];
    const keep3Box = ((keep3 && keep3.items) || [])[0];
    check('a checkbox with no value attribute reports no value, one with a value keeps it',
      filterBox && filterBox.role === 'checkbox' && filterBox.value === undefined && keep3Box && keep3Box.value === 'row-3', { filterBox, keep3Box });

    // A name_filter call replaces the refs of the latest result. The lab's model was refused twice here.
    await observe({ name_filter: 'Nav 7' });
    const afterEarlier = await observe({ after: link5Ref, max_items: 2, include_offscreen: true });
    check('after takes a ref from an earlier result while its control is still on the page',
      afterEarlier && afterEarlier.ok && ((afterEarlier.items || [])[0] || {}).role === 'button' && ((afterEarlier.items || [])[1] || {}).role === 'checkbox', brief(afterEarlier));
    const withinEarlier = await observe({ within: wideMain ? wideMain.ref : -1, max_items: 1 });
    check('within takes a region ref offered several results ago', withinEarlier && withinEarlier.ok && withinEarlier.within === (wideMain && wideMain.ref), brief(withinEarlier));
    // A click may use an earlier ref while its control reads the same; every other action takes
    // only the latest result's refs.
    await observe({ name_filter: 'Nav 7' });
    const hoverEarlier = await act({ action: 'hover', ref: link5Ref });
    check('page_act refuses a ref that was not in the latest result for any action but a click',
      hoverEarlier && hoverEarlier.ok === false && hoverEarlier.stale_ref === true, { ok: hoverEarlier && hoverEarlier.ok, error: hoverEarlier && hoverEarlier.error });
    await observe({ name_filter: 'Nav 7' });
    const actEarlier = await act({ action: 'click', ref: link5Ref });
    const hashAfterAct = await chrome.evaluate(page, 'location.hash');
    check('a click takes a ref from an earlier result while its control reads the same', actEarlier && actEarlier.ok === true && hashAfterAct === '#row-5', { ok: actEarlier && actEarlier.ok, error: actEarlier && actEarlier.error, hashAfterAct });
    await chrome.evaluate(page, `(() => { history.replaceState(null, '', location.pathname + location.search); window.scrollTo(0, 0); return true; })()`);

    const row8 = await observe({ name_filter: 'Row 8' });
    const link8Ref = (((row8 && row8.items) || []).find((i) => i.name === 'Row 8') || {}).ref;
    await observe({ name_filter: 'Nav 7' });
    await chrome.evaluate(page, `(() => { document.querySelector('a[href="#row-8"]').closest('tr').remove(); return true; })()`);
    const afterGone = await observe({ after: link8Ref });
    check('an earlier ref whose control was removed is refused as gone', afterGone && afterGone.ok === false && /no longer on the page/.test(afterGone.error || ''), afterGone);

    // Unnamed icon buttons whose markup says what they are, and two whose classes say nothing: a
    // Tailwind one and one with scrambled classes, as Gmail's are. The lab's star buttons were
    // "icon-btn star" and nothing else, and the model spent four calls looking for "star".
    await chrome.evaluate(page, `(() => {
      const icon = '<svg width="16" height="16" viewBox="0 0 16 16"><path d="M0 0h16v16H0z"/></svg>';
      document.body.insertAdjacentHTML('beforeend', '<section aria-label="Icon tools" style="margin-top: 300px">' +
        '<button type="button">Tools start</button>' +
        '<button type="button" class="icon-btn star">' + icon + '</button>' +
        '<button type="button"><i class="fa-solid fa-trash-can"></i></button>' +
        '<button type="button"><svg width="16" height="16"><use href="#icon-pencil"></use></svg></button>' +
        '<button type="button" data-testid="share-button">' + icon + '</button>' +
        '<button type="button" class="inline-flex items-center rounded-md px-2">' + icon + '</button>' +
        '<button type="button" class="T-I J-J5-Ji aoO">' + icon + '</button>' +
        '</section>');
      return true;
    })()`);
    const toolsStart = await observe({ name_filter: 'Tools start' });
    const tools = await observe({ after: refsOf(toolsStart)[0], max_items: 6 });
    const toolHints = ((tools && tools.items) || []).map((i) => i.hint || '');
    check('an unnamed icon button carries a hint from its class, icon class, sprite or test id, and none from layout or scrambled classes',
      tools && tools.ok && JSON.stringify(toolHints) === JSON.stringify(['star', 'trash can', 'pencil', 'share', '', '']), toolHints);
    const trash = await observe({ name_filter: 'trash' });
    check('name_filter matches an unnamed control on its hint', trash && trash.ok && trash.returned === 1 && trash.items[0].hint === 'trash can', brief(trash));

    // find_text on a section's heading returns the region it titles, so within is the next call.
    const savedHeading = await ext.callTool(pageUrl, 'page_read', { mode: 'find_text', query: 'Saved searches' });
    const savedRegion = savedHeading && savedHeading.matches && savedHeading.matches[0] && savedHeading.matches[0].region;
    check('find_text on a section heading carries the region it names', savedRegion && savedRegion.kind === 'section' && savedRegion.name === 'Saved searches', savedHeading && savedHeading.matches);
    const inSaved = await observe({ within: savedRegion ? savedRegion.ref : -1 });
    check('within takes that region ref and lists the section', inSaved && inSaved.ok && inSaved.returned === 6 && namesOf(inSaved).every((n) => /^Saved \d$/.test(n)), brief(inSaved));
    const inboxHeading = await ext.callTool(pageUrl, 'page_read', { mode: 'find_text', query: 'Inbox' });
    const inboxRegion = inboxHeading && inboxHeading.matches && inboxHeading.matches[0] && inboxHeading.matches[0].region;
    check('a heading that names a landmark returns the landmark', inboxRegion && inboxRegion.kind === 'main' && inboxRegion.name === 'Inbox', inboxHeading && inboxHeading.matches);

    // within on a link inside a row lists the row. Models pass a find_text link this way every run.
    const subject = await observe({ name_filter: 'Message 12 subject' });
    const subjectRef = refsOf(subject)[0];
    const rowOfLink = await observe({ within: subjectRef });
    check('within on a link in a row lists the row, with a note naming the after call',
      rowOfLink && rowOfLink.ok && rowOfLink.returned === 2 && namesOf(rowOfLink)[0] === 'Select message 12' && namesOf(rowOfLink)[1] === 'Message 12 subject' &&
      /lists the row it sits in/.test(rowOfLink.note || '') && new RegExp('after: ' + subjectRef).test(rowOfLink.note || ''),
      rowOfLink && { names: namesOf(rowOfLink), note: rowOfLink.note });

    // page_act refuses a destructive click without confirm. It read only the element's own text,
    // aria-label and value, so an unnamed trash button and a delete button labelled only by its
    // title were clicked with no confirm. A link named "Trash" is a folder, not an action.
    await chrome.evaluate(page, `(() => {
      const tools = document.querySelector('section[aria-label="Icon tools"]');
      tools.insertAdjacentHTML('beforeend', '<button type="button" title="Delete draft"><svg width="16" height="16"><path d="M0 0h16v16H0z"/></svg></button>' +
        '<a href="#trash-folder">Trash</a>');
      // The class is what tells the click it worked; a data attribute alone is not counted as a reaction.
      for (const b of tools.querySelectorAll('button')) b.addEventListener('click', () => { b.setAttribute('data-clicked', '1'); b.classList.add('is-done'); });
      return true;
    })()`);
    const clickedState = () => chrome.evaluate(page, `(() => {
      const tools = document.querySelector('section[aria-label="Icon tools"]');
      return { trash: tools.querySelector('.fa-trash-can').parentElement.hasAttribute('data-clicked'),
        titled: tools.querySelector('[title="Delete draft"]').hasAttribute('data-clicked'),
        star: tools.querySelector('.star').hasAttribute('data-clicked') };
    })()`);
    const trashAgain = await observe({ name_filter: 'trash' });
    const trashButton = ((trashAgain && trashAgain.items) || []).find((i) => i.hint === 'trash can');
    const trashRefused = await act({ action: 'click', ref: trashButton ? trashButton.ref : -1 });
    const afterRefusal = await clickedState();
    check('an unnamed button with a trash icon is refused without confirm, and nothing is clicked',
      trashRefused && trashRefused.ok === false && /Refusing to click "trash can icon"/.test(trashRefused.error || '') && afterRefusal.trash === false,
      { error: trashRefused && trashRefused.error, afterRefusal });
    const trashConfirmed = await act({ action: 'click', ref: trashButton ? trashButton.ref : -1, confirm: true });
    check('with confirm the same click goes through', trashConfirmed && trashConfirmed.ok === true && (await clickedState()).trash === true,
      trashConfirmed && { ok: trashConfirmed.ok, effect: trashConfirmed.effect, error: trashConfirmed.error });
    const titled = await observe({ name_filter: 'Delete draft' });
    const titledRefused = await act({ action: 'click', ref: refsOf(titled)[0] });
    check('a delete button labelled only by its title is refused without confirm',
      titledRefused && titledRefused.ok === false && /Refusing to click "Delete draft"/.test(titledRefused.error || '') && (await clickedState()).titled === false,
      titledRefused && titledRefused.error);
    const trashLink = ((await observe({ name_filter: 'Trash' })).items || []).find((i) => i.name === 'Trash');
    const toFolder = await act({ action: 'click', ref: trashLink ? trashLink.ref : -1 });
    const folderHash = await chrome.evaluate(page, 'location.hash');
    check('a link named Trash is clicked without a refusal', toFolder && toFolder.ok === true && folderHash === '#trash-folder', { ok: toFolder && toFolder.ok, error: toFolder && toFolder.error, folderHash });
    const starButton = ((await observe({ name_filter: 'star' })).items || []).find((i) => i.hint === 'star');
    const starClicked = await act({ action: 'click', ref: starButton ? starButton.ref : -1 });
    check('a star button is clicked without a refusal', starClicked && starClicked.ok === true && (await clickedState()).star === true,
      starClicked && { ok: starClicked.ok, error: starClicked.error });

    // An after list names the regions all of its controls sit in. In the lab, a model shown the two
    // rows after Kestrel listed them again with name_filter only to check which table they were in.
    const insideOf = (r) => (r && Array.isArray(r.inside) ? r.inside.map((x) => x.kind + ':' + (x.name || '')) : null);
    const message10 = refsOf(await observe({ name_filter: 'Message 10 subject' }))[0];
    const inGrid = await observe({ after: message10, max_items: 4 });
    check('an after list inside one grid names main and the grid as inside',
      inGrid && inGrid.ok && JSON.stringify(insideOf(inGrid)) === JSON.stringify(['main:Inbox', 'grid:Messages']), { inside: inGrid && inGrid.inside, names: namesOf(inGrid) });
    const gridRef = inGrid && inGrid.inside ? inGrid.inside[1].ref : -1;
    const inGridAgain = await observe({ within: gridRef, max_items: 2 });
    check('within takes a ref from inside', inGridAgain && inGridAgain.ok && inGridAgain.within === gridRef && inGridAgain.returned === 2, brief(inGridAgain));
    const message59 = refsOf(await observe({ name_filter: 'Message 59 subject' }))[0];
    const outOfGrid = await observe({ after: message59, max_items: 4 });
    check('an after list that runs from the grid into the next group names only main',
      outOfGrid && outOfGrid.ok && namesOf(outOfGrid)[3] === 'Reset archive settings' && JSON.stringify(insideOf(outOfGrid)) === JSON.stringify(['main:Inbox']),
      { inside: outOfGrid && outOfGrid.inside, names: namesOf(outOfGrid) });
    const saved5 = refsOf(await observe({ name_filter: 'Saved 5' }))[0];
    const acrossPage = await observe({ after: saved5, max_items: 3 });
    check('an after list that runs from the sidebar into the footer has no inside',
      acrossPage && acrossPage.ok && namesOf(acrossPage)[0] === 'Saved 6' && /^Footer/.test(namesOf(acrossPage)[1] || '') && acrossPage.inside === undefined,
      { inside: acrossPage && acrossPage.inside, names: namesOf(acrossPage) });

    // find_text's own snapshot stops at 200 controls. A match on a control past that came back as
    // text with no ref: in the lab, the last ten Active projects rows and every Archived checkbox.
    await chrome.evaluate(page, `(() => {
      document.body.insertAdjacentHTML('beforeend', '<p><a href="#past-cap">Past the cap link</a> <button type="button">Past the cap button</button></p>');
      return true;
    })()`);
    const pageSize = await observe({ include_offscreen: true, max_items: 1 });
    const pastCap = await ext.callTool(pageUrl, 'page_read', { mode: 'find_text', query: 'Past the cap link' });
    const pastCapMatch = pastCap && pastCap.matches && pastCap.matches[0];
    check('find_text gives a ref to a matched link past the 200th control',
      pageSize && pageSize.counts && pageSize.counts.total_interactive > 200 && pastCapMatch && typeof pastCapMatch.ref === 'number' && pastCapMatch.role === 'link' && pastCapMatch.name === 'Past the cap link',
      { total: pageSize && pageSize.counts && pageSize.counts.total_interactive, matches: pastCap && pastCap.matches });
    // after runs before any click: page_act's own snapshot centers on the control it acted on and
    // would remember the ref by itself.
    await observe({ name_filter: 'Inbox' });
    const afterPastCap = await observe({ after: pastCapMatch ? pastCapMatch.ref : -1, max_items: 1 });
    check('after takes that ref once another call has replaced the list', afterPastCap && afterPastCap.ok && namesOf(afterPastCap)[0] === 'Past the cap button', brief(afterPastCap));
    const pastCapAgain = await ext.callTool(pageUrl, 'page_read', { mode: 'find_text', query: 'Past the cap link' });
    const pastCapRef = pastCapAgain && pastCapAgain.matches && pastCapAgain.matches[0] ? pastCapAgain.matches[0].ref : -1;
    const pastCapClick = await act({ action: 'click', ref: pastCapRef });
    const pastCapHash = await chrome.evaluate(page, 'location.hash');
    check('page_act clicks that ref', pastCapClick && pastCapClick.ok === true && pastCapHash === '#past-cap', { ok: pastCapClick && pastCapClick.ok, error: pastCapClick && pastCapClick.error, pastCapHash });

    // Rows whose buttons take the row away only after a delay, as a page does when it waits for its
    // server. page_act read 300 ms of quiet as a click that did nothing and clicked again with
    // trusted input. That sent a delete twice, or, once the row had gone, clicked the next row's
    // button. The observe lab's case 6 did both. Each button logs its clicks with isTrusted, and
    // Advanced automation is on except where a check needs the permission prompt.
    await chrome.evaluate(page, `(() => {
      const rows = [];
      for (let n = 1; n <= 9; n++) {
        rows.push('<tr><td><a href="#slow-' + n + '">Slow ' + n + '</a></td><td>Owner ' + n + '</td>' +
          '<td><button type="button" class="row-action" data-kind="delete" data-row="' + n + '"><svg class="lucide lucide-trash-2" width="16" height="16"><path d="M0 0h16v16H0z"/></svg></button></td>' +
          '<td><button type="button" class="row-action" data-kind="snooze" data-row="' + n + '"><svg class="lucide lucide-clock" width="16" height="16"><path d="M0 0h16v16H0z"/></svg></button></td></tr>');
      }
      document.body.insertAdjacentHTML('beforeend', '<table id="slow-table"><tbody>' + rows.join('') + '</tbody></table>');
      window.__slowClicks = [];
      window.__slowDelay = 0;
      document.getElementById('slow-table').addEventListener('click', (e) => {
        const b = e.target.closest('button');
        if (!b) return;
        window.__slowClicks.push({ row: Number(b.dataset.row), kind: b.dataset.kind, trusted: e.isTrusted });
        const tr = b.closest('tr');
        setTimeout(() => tr.remove(), window.__slowDelay);
      });
      return true;
    })()`);
    const slowRow = async (n) => {
      const items = ((await observe({ name_filter: 'Slow ' + n })) || {}).items || [];
      return { trash: items.find((i) => i.hint === 'trash'), other: items.find((i) => i.role === 'button' && i.hint !== 'trash') };
    };
    const slowClicks = async () => JSON.parse(await chrome.evaluate(page, 'JSON.stringify(window.__slowClicks)'));
    const slowSet = (delay) => chrome.evaluate(page, `window.__slowDelay = ${delay}; window.__slowClicks = []; true`);
    const setAutomation = async (on) => {
      const worker = await ext.serviceWorker();
      return chrome.evaluate(worker, `new Promise((r) => chrome.storage.local.set({ abchatAutomationEnabled: ${on ? 'true' : 'false'}, abchatAutomationEnabledTs: Date.now() }, () => r(true)))`);
    };
    // find_text on a row's link lists the row's other controls, with hints for the unnamed ones, so
    // the model can act without a second lookup. In the lab every model found "Kite" by its link and
    // then spent a call on page_observe to get the row's trash button.
    const slow2Found = await ext.callTool(pageUrl, 'page_read', { mode: 'find_text', query: 'Slow 2' });
    const slow2Match = slow2Found && slow2Found.matches && slow2Found.matches[0];
    const slow2Controls = (slow2Match && slow2Match.controls) || [];
    const slow2Trash = slow2Controls.find((c) => c.hint === 'trash');
    const slow2Scroll = await act({ action: 'scroll', ref: slow2Trash ? slow2Trash.ref : -1 });
    check('find_text on a row\'s link lists the row\'s other controls with their hints, and page_act takes their refs',
      slow2Found && slow2Found.count === 1 && slow2Match.role === 'link' && slow2Match.name === 'Slow 2' && slow2Controls.length === 2 &&
      slow2Controls.every((c) => c.role === 'button' && typeof c.hint === 'string' && c.hint) && slow2Trash && slow2Scroll && slow2Scroll.ok === true,
      { matches: slow2Found && slow2Found.matches, scroll: slow2Scroll && { ok: slow2Scroll.ok, error: slow2Scroll.error } });
    const slowAll = await ext.callTool(pageUrl, 'page_read', { mode: 'find_text', query: 'Slow' });
    check('a search with more than 3 matches gives no row controls',
      slowAll && slowAll.count === 9 && slowAll.matches.every((m) => m.controls === undefined),
      slowAll && { count: slowAll.count, withControls: (slowAll.matches || []).filter((m) => m.controls).length });

    await setAutomation(true);
    try {
      // A field that throws away typing from a script, so page_act falls back to real keystrokes, and
      // whose real mousedown rewrites the address without loading a page, as an editor does when it
      // records the open field in the URL. The trusted path used to check for a screenshot at every
      // step against the URL it saw at the first, so the keystrokes after the focus click were
      // refused and the model was told to call take_screenshot. Checked against that code: this
      // check failed with "Trusted typing failed: Visual preflight is stale because the page URL
      // changed after the screenshot".
      const hrefBeforeUrlField = await chrome.evaluate(page, 'location.href');
      await chrome.evaluate(page, `(() => {
        document.body.insertAdjacentHTML('beforeend', '<div id="url-field-box"><div id="url-field" contenteditable="true" role="textbox" aria-label="Ticket title" style="min-height: 24px; border: 1px solid #999;"></div></div>');
        const field = document.getElementById('url-field');
        field.addEventListener('input', (e) => { if (!e.isTrusted) field.textContent = ''; });
        field.addEventListener('mousedown', (e) => { if (e.isTrusted) history.replaceState(null, '', location.pathname + location.search + '#editing-title'); });
        field.scrollIntoView({ block: 'center' });
        return true;
      })()`);
      // An agent run keeps the debugger attached to its tab through an address change. Headless Chrome
      // reports a replaceState as the tab loading, which detaches it from a tab no run is working on,
      // so the tab is registered as a run's for this check.
      const runWorker = await ext.serviceWorker();
      const runTab = (key, on) => chrome.evaluate(runWorker, `(async () => {
        const tab = (await chrome.tabs.query({})).find((t) => (t.url || '').startsWith(${JSON.stringify(pageUrl)}));
        if (${on ? 'true' : 'false'}) offscreenRunTargetTabsForServiceWorker.set(${JSON.stringify(key)}, tab.id);
        else offscreenRunTargetTabsForServiceWorker.delete(${JSON.stringify(key)});
        return true;
      })()`);
      const urlFieldFound = await observe({ name_filter: 'Ticket title' });
      await runTab('observe-url-field', true);
      let urlTyped;
      try {
        urlTyped = await act({ action: 'type', ref: refsOf(urlFieldFound)[0], text: 'Login fails' });
      } finally {
        await runTab('observe-url-field', false);
      }
      const urlFieldState = JSON.parse(await chrome.evaluate(page, `JSON.stringify({ value: document.getElementById('url-field').textContent, hash: location.hash })`));
      check('typing into a field whose real click changes the address goes through, with no call for a screenshot',
        urlTyped && urlTyped.ok === true && urlFieldState.value === 'Login fails' && urlFieldState.hash === '#editing-title',
        { ok: urlTyped && urlTyped.ok, error: urlTyped && urlTyped.error, effect: urlTyped && urlTyped.effect, state: urlFieldState });
      await chrome.evaluate(page, `(document.getElementById('url-field-box').remove(), history.replaceState(null, '', ${JSON.stringify(hrefBeforeUrlField)}), true)`);

      // A stopped run reaches a page_act still running in the tab. With automation off, typing into
      // a field that refuses script input waits for the permission prompt. The worker passes the
      // stop on, so the call ends at once and types nothing, even when automation is turned on after.
      // Checked against a tab that ignores the stop: the call waited out the whole 60-second
      // permission wait (59 s after the stop) and then failed for lack of permission.
      await chrome.evaluate(page, `(() => {
        document.body.insertAdjacentHTML('beforeend', '<div id="stop-field-box"><div id="stop-field" contenteditable="true" role="textbox" aria-label="Stop field" style="min-height: 24px; border: 1px solid #999;"></div></div>');
        const field = document.getElementById('stop-field');
        field.addEventListener('input', (e) => { if (!e.isTrusted) field.textContent = ''; });
        field.scrollIntoView({ block: 'center' });
        return true;
      })()`);
      const stopFieldFound = await observe({ name_filter: 'Stop field' });
      await setAutomation(false);
      let stopped;
      let stopSentTo;
      let stopMs;
      try {
        const stopPending = act({ action: 'type', ref: refsOf(stopFieldFound)[0], text: 'Should not appear' });
        await wait(1500);
        const stopAt = Date.now();
        const stopWorker = await ext.serviceWorker();
        stopSentTo = await chrome.evaluate(stopWorker, `(async () => {
          const tab = (await chrome.tabs.query({})).find((t) => (t.url || '').startsWith(${JSON.stringify(pageUrl)}));
          return forwardPageToolCancelForServiceWorker(1, 'browser-test', [tab.id]);
        })()`);
        stopped = await stopPending;
        stopMs = Date.now() - stopAt;
      } finally {
        await setAutomation(true);
      }
      await wait(1500);
      const stopFieldText = await chrome.evaluate(page, `document.getElementById('stop-field').textContent`);
      check('a stop passed on by the worker ends a page_act waiting for permission, and nothing is typed after',
        stopped && stopped.ok === false && /Cancelled/.test(stopped.error || '') && Array.isArray(stopSentTo) && stopSentTo.length === 1 &&
        stopMs < 2000 && stopFieldText === '',
        { error: stopped && stopped.error, stopMs, stopSentTo, stopFieldText });
      await chrome.evaluate(page, `(document.getElementById('stop-field-box').remove(), true)`);

      // A stop that reaches the worker while it is still getting a call ready for the tab. The worker
      // waits for the tab's content script before it forwards a call, and a stop sent to the tab in
      // that time finds nothing to stop. The wait is held open here, the stop arrives during it, and
      // the call must never reach the tab. Checked against a worker with no list of stopped runs, and
      // against one that checks the list before the wait instead of after it: in both the call went
      // through once the wait was released and typed into the field.
      await chrome.evaluate(page, `(() => {
        document.body.insertAdjacentHTML('beforeend', '<label id="held-field-box">Held field <input id="held-field" type="text"></label>');
        window.__heldEvents = [];
        const field = document.getElementById('held-field');
        for (const t of ['focus', 'click', 'keydown', 'input']) field.addEventListener(t, () => window.__heldEvents.push(t));
        field.scrollIntoView({ block: 'center' });
        return true;
      })()`);
      const heldRef = refsOf(await observe({ name_filter: 'Held field' }))[0];
      const heldWorker = await ext.serviceWorker();
      const heldReady = await chrome.evaluate(heldWorker, 'ensureOffscreenDocumentForServiceWorker()');
      const heldTarget = heldReady === true
        && (await chrome.send('Target.getTargets')).result.targetInfos.find((t) => t.url.indexOf(ext.extId) !== -1 && t.url.endsWith('/offscreen/offscreen.html'));
      const heldOffscreen = heldTarget ? await chrome.attach(heldTarget.targetId) : null;
      const heldTabId = await chrome.evaluate(heldWorker, `(async () => (await chrome.tabs.query({})).find((t) => (t.url || '').startsWith(${JSON.stringify(pageUrl)})).id)()`);
      const heldMapHadChat = await chrome.evaluate(heldWorker, 'offscreenRunTargetTabsForServiceWorker.has(1)');
      await chrome.evaluate(heldWorker, `(() => {
        const tm = tabMessagingForServiceWorker;
        globalThis.__heldEnsureOriginal = tm.ensureContentInjected;
        globalThis.__heldEnsureCalls = 0;
        globalThis.__heldEnsureGate = new Promise((r) => { globalThis.__heldEnsureRelease = r; });
        tm.ensureContentInjected = async function (tabId) {
          globalThis.__heldEnsureCalls++;
          await globalThis.__heldEnsureGate;
          return globalThis.__heldEnsureOriginal.call(tm, tabId);
        };
        return true;
      })()`);
      let heldStopSent = false;
      try {
        await chrome.evaluate(heldOffscreen, `(() => {
          globalThis.__heldDelegate = new Promise((resolve) => chrome.runtime.sendMessage({
            action: 'delegatePageTool', tool: 'page_act', args: { action: 'type', ref: ${JSON.stringify(heldRef)}, text: 'Should not appear' },
            chatId: 1, targetTabId: ${JSON.stringify(heldTabId)}, runId: 'held-stop', toolCallId: 'held-1', iteration: 1
          }, (response) => resolve(response || { noResponse: (chrome.runtime.lastError && chrome.runtime.lastError.message) || true })));
          return true;
        })()`);
        await waitUntil(() => chrome.evaluate(heldWorker, 'globalThis.__heldEnsureCalls'), (n) => n >= 1, { timeout: 5000 });
        heldStopSent = await chrome.evaluate(heldWorker, `(forwardPageToolCancelForServiceWorker(1, 'held-stop', [${JSON.stringify(heldTabId)}]), true)`);
      } finally {
        await chrome.evaluate(heldWorker, `(globalThis.__heldEnsureRelease && globalThis.__heldEnsureRelease(), tabMessagingForServiceWorker.ensureContentInjected = globalThis.__heldEnsureOriginal, true)`);
      }
      const heldAnswer = await chrome.evaluate(heldOffscreen, 'globalThis.__heldDelegate');
      await wait(800);
      const heldState = JSON.parse(await chrome.evaluate(page, `JSON.stringify({ value: document.getElementById('held-field').value, events: window.__heldEvents })`));
      check('a stop that reaches the worker while it waits for the tab keeps the call from ever reaching the tab',
        heldStopSent === true && heldAnswer && heldAnswer.ok === true && heldAnswer.result && heldAnswer.result.cancelled === true &&
        heldState.value === '' && heldState.events.length === 0,
        { answer: heldAnswer, state: heldState });
      if (!heldMapHadChat) await chrome.evaluate(heldWorker, '(offscreenRunTargetTabsForServiceWorker.delete(1), true)');
      await chrome.evaluate(page, `(document.getElementById('held-field-box').remove(), true)`);

      // A delete gets the 800 ms wait a Save button gets.
      await slowSet(500);
      const slow1 = await slowRow(1);
      const answered = await act({ action: 'click', ref: slow1.trash ? slow1.trash.ref : -1, confirm: true });
      await wait(800);
      const clicks1 = await slowClicks();
      check('a confirmed delete the page answers after 500 ms is clicked once, and acted.row_removed names its row',
        answered && answered.ok === true && answered.acted && /^Slow 1 Owner 1/.test(answered.acted.row_removed || '') &&
        clicks1.length === 1 && clicks1[0].row === 1 && clicks1[0].trusted === false,
        { effect: answered && answered.effect, error: answered && answered.error, acted: answered && answered.acted, clicks: clicks1 });

      // A delete that has changed nothing waits for its first change, up to 5 s, so a server that
      // answers after 1500 ms still gives row_removed in the click's own result.
      await slowSet(1500);
      const slow2 = await slowRow(2);
      const lateAnswer = await act({ action: 'click', ref: slow2.trash ? slow2.trash.ref : -1, confirm: true });
      const clicks2 = await slowClicks();
      check('a confirmed delete the page answers after 1500 ms is waited for: clicked once, and acted.row_removed names its row',
        lateAnswer && lateAnswer.ok === true && lateAnswer.acted && /^Slow 2 Owner 2/.test(lateAnswer.acted.row_removed || '') &&
        clicks2.length === 1 && clicks2[0].row === 2 && clicks2[0].trusted === false,
        { effect: lateAnswer && lateAnswer.effect, error: lateAnswer && lateAnswer.error, acted: lateAnswer && lateAnswer.acted, clicks: clicks2 });

      // Past the 5 s cap a delete is not clicked again, and the result says why.
      await slowSet(6000);
      const slow9 = await slowRow(9);
      const unanswered = await act({ action: 'click', ref: slow9.trash ? slow9.trash.ref : -1, confirm: true });
      await wait(1500);
      const clicks9 = await slowClicks();
      const row9Gone = await chrome.evaluate(page, `!document.querySelector('a[href="#slow-9"]')`);
      check('a confirmed delete the page answers after 6 s is clicked once, and effect says there is no change yet',
        unanswered && unanswered.ok === true && /no change yet/.test(unanswered.effect || '') && /not clicked a second time/.test(unanswered.effect || '') &&
        unanswered.acted && unanswered.acted.still_connected === true && clicks9.length === 1 && clicks9[0].row === 9 && clicks9[0].trusted === false && row9Gone,
        { effect: unanswered && unanswered.effect, error: unanswered && unanswered.error, acted: unanswered && unanswered.acted, clicks: clicks9, row9Gone });

      // A shown ref whose row then left the page. Its selector counts rows by position, so it names
      // the next row, whose unnamed button has the same fingerprint.
      await slowSet(0);
      const slow3 = await slowRow(3);
      await chrome.evaluate(page, `(document.querySelector('a[href="#slow-3"]').closest('tr').remove(), true)`);
      const goneRef = await act({ action: 'click', ref: slow3.trash ? slow3.trash.ref : -1, confirm: true });
      await wait(300);
      const clicks3 = await slowClicks();
      const row4Here = await chrome.evaluate(page, `!!document.querySelector('a[href="#slow-4"]')`);
      check('a ref whose row has left the page is stale, and the next row\'s button is not clicked',
        goneRef && goneRef.ok === false && goneRef.stale_ref === true && clicks3.length === 0 && row4Here,
        { ok: goneRef && goneRef.ok, error: goneRef && goneRef.error, clicks: clicks3, row4Here });

      // A click that is not a delete still goes to the trusted retry, behind the permission prompt.
      // It uses row 5, so a wrong click in the check above cannot fail this one too. The row leaves
      // a second after the click and the prompt is approved after 2.5 s. The retry used to find its
      // target by the selector from when the page was observed, which by then named the next row.
      await setAutomation(false);
      await slowSet(1000);
      const slow5 = await slowRow(5);
      const pendingSnooze = act({ action: 'click', ref: slow5.other ? slow5.other.ref : -1 });
      await wait(2500);
      await setAutomation(true);
      const snoozed = await pendingSnooze;
      await wait(300);
      const clicks4 = await slowClicks();
      check('a click whose control leaves the page while the permission prompt is open is not sent again',
        snoozed && snoozed.ok === true && /left the page/.test(snoozed.effect || '') &&
        clicks4.length === 1 && clicks4[0].row === 5 && clicks4[0].kind === 'snooze' && clicks4[0].trusted === false,
        { ok: snoozed && snoozed.ok, effect: snoozed && snoozed.effect, error: snoozed && snoozed.error, clicks: clicks4 });

      // The control stays, but a row above it leaves while the prompt is open. The selector from
      // when the page was observed then names the row below, so the retry has to find the control
      // by a selector built again from the element. Row 6 sits between rows 4 and 7 by now.
      await setAutomation(false);
      await slowSet(30000);
      const slow6 = await slowRow(6);
      const pendingAbove = act({ action: 'click', ref: slow6.other ? slow6.other.ref : -1 });
      await wait(1500);
      await chrome.evaluate(page, `(document.querySelector('a[href="#slow-4"]').closest('tr').remove(), true)`);
      await wait(1000);
      await setAutomation(true);
      const retried = await pendingAbove;
      await wait(300);
      const clicks5 = await slowClicks();
      check('a retry after a row above has left still clicks its own control',
        retried && retried.ok === true && /trusted/.test(retried.effect || '') &&
        clicks5.length === 2 && clicks5.every((c) => c.row === 6 && c.kind === 'snooze') && clicks5[1].trusted === true,
        { ok: retried && retried.ok, effect: retried && retried.effect, error: retried && retried.error, clicks: clicks5 });
      // Row 6's clicks took the row away after 30 s, in the middle of a later check, where the
      // removal read as that check's click making the page react. Removing the row now makes those
      // timers change nothing.
      await chrome.evaluate(page, `(document.querySelector('a[href="#slow-6"]') && document.querySelector('a[href="#slow-6"]').closest('tr').remove(), true)`);

      // Enter or Space on a focused button clicks it with real input, so a press on a delete needs
      // confirm as a click does. A model told a delete showed no change yet could otherwise send it
      // again with a key. Automation is on, so without the check the key would go out at once.
      await slowSet(0);
      const slow7 = await slowRow(7);
      const pressRefused = await act({ action: 'press', ref: slow7.trash ? slow7.trash.ref : -1, keys: 'Enter' });
      await wait(300);
      const clicks6 = await slowClicks();
      check('Enter on an unnamed trash button is refused without confirm, and nothing is clicked',
        pressRefused && pressRefused.ok === false && /Refusing to press Enter on "trash icon"/.test(pressRefused.error || '') && clicks6.length === 0,
        { ok: pressRefused && pressRefused.ok, error: pressRefused && pressRefused.error, clicks: clicks6 });
      const pressConfirmed = await act({ action: 'press', ref: slow7.trash ? slow7.trash.ref : -1, keys: 'Enter', confirm: true });
      await wait(300);
      const clicks7 = await slowClicks();
      check('with confirm the same press clicks it',
        pressConfirmed && pressConfirmed.ok === true && clicks7.length === 1 && clicks7[0].row === 7 && clicks7[0].kind === 'delete' && clicks7[0].trusted === true,
        { ok: pressConfirmed && pressConfirmed.ok, error: pressConfirmed && pressConfirmed.error, clicks: clicks7 });
      // With no ref the key goes to whatever holds focus, which after a trusted click is the button.
      await slowSet(0);
      await chrome.evaluate(page, `(document.querySelector('#slow-table [data-kind="delete"][data-row="8"]').focus(), true)`);
      const focusedRefused = await act({ action: 'press', keys: 'Space' });
      await wait(300);
      const clicks8 = await slowClicks();
      check('Space with no ref is refused when the focused button is a delete',
        focusedRefused && focusedRefused.ok === false && /Refusing to press Space/.test(focusedRefused.error || '') && clicks8.length === 0,
        { ok: focusedRefused && focusedRefused.ok, error: focusedRefused && focusedRefused.error, clicks: clicks8 });

      // A delete the page answers at once settles on the ordinary 300 ms window once its control has
      // gone, not the 800 ms one a slow server needs. The page adds an Undo button 550 ms after the
      // click, which the result shows only if page_act waited the longer window.
      await slowSet(0);
      await chrome.evaluate(page, `(document.getElementById('slow-table').addEventListener('click', () => setTimeout(() => {
        document.querySelector('#slow-table tbody').insertAdjacentHTML('beforeend', '<tr><td><button type="button" id="slow-undo">Undo</button></td></tr>');
      }, 550), { once: true }), true)`);
      const slow8 = await slowRow(8);
      const instantStart = Date.now();
      const instant = await act({ action: 'click', ref: slow8.trash ? slow8.trash.ref : -1, confirm: true });
      const instantMs = Date.now() - instantStart;
      await wait(600);
      const undoOnPage = await chrome.evaluate(page, `!!document.getElementById('slow-undo')`);
      check('a delete the page answers at once returns on the 300 ms window, before an Undo button added 550 ms later',
        instant && instant.ok === true && instant.acted && /^Slow 8 Owner 8/.test(instant.acted.row_removed || '') &&
        !namesOf(instant).includes('Undo') && undoOnPage,
        { ok: instant && instant.ok, effect: instant && instant.effect, acted: instant && instant.acted, names: namesOf(instant), undoOnPage, instantMs });

      // A delete two steps from its row, as in the observe lab's case 7: the row's "more" button
      // opens a menu, the menu's Delete opens a dialog, and the dialog's Delete takes the row away
      // after window.__menuDelay ms, or with __menuMark set writes "Deleting" into it instead. The
      // dialog's button is not in the row, so page_act returned with the row still listed and the
      // model searched the page to check. Its centered_on also named the dialog's Delete button after
      // the menu item, and the next row's star after the dialog's button. "More actions" sits outside
      // the rows, so a delete through it is not held.
      await chrome.evaluate(page, `(() => {
        const rows = [];
        for (let n = 1; n <= 6; n++) {
          rows.push('<tr><td><a href="#menu-' + n + '">Menu row ' + n + '</a></td><td class="holder">Holder ' + n + '</td>' +
            '<td><button type="button" class="icon-btn star" aria-pressed="false"><svg class="lucide lucide-star" width="16" height="16"><path d="M0 0h16v16H0z"/></svg></button></td>' +
            '<td><button type="button" class="row-more" aria-haspopup="menu" data-row="' + n + '"><svg class="lucide lucide-ellipsis" width="16" height="16"><path d="M0 0h16v16H0z"/></svg></button></td></tr>');
        }
        document.body.insertAdjacentHTML('beforeend', '<div><button type="button" id="menu-bulk" aria-haspopup="menu">More actions</button></div>' +
          '<table id="menu-table"><tbody>' + rows.join('') + '</tbody></table>');
        window.__menuDelay = 0;
        window.__menuMark = false;
        window.__menuDeletes = [];
        let openMenu = null;
        let openDialog = null;
        document.addEventListener('click', (e) => {
          const t = e.target && e.target.closest ? e.target : null;
          if (!t) return;
          const more = t.closest('.row-more, #menu-bulk');
          if (more) {
            if (openMenu) openMenu.remove();
            openMenu = document.createElement('div');
            openMenu.setAttribute('role', 'menu');
            openMenu.setAttribute('aria-label', 'Row actions');
            openMenu.dataset.row = more.dataset.row || 'bulk';
            openMenu.innerHTML = '<div role="menuitem" tabindex="-1" data-item="edit">Edit</div><div role="menuitem" tabindex="-1" data-item="delete">Delete</div>';
            openMenu.style.cssText = 'position:fixed;top:40px;right:40px;width:140px;background:#fff;border:1px solid #ccc;z-index:20';
            document.body.appendChild(openMenu);
            return;
          }
          const item = t.closest('[role="menu"][aria-label="Row actions"] [role="menuitem"]');
          if (item && openMenu) {
            const rowForItem = openMenu.dataset.row;
            openMenu.remove();
            openMenu = null;
            if (item.dataset.item !== 'delete') return;
            openDialog = document.createElement('div');
            openDialog.setAttribute('role', 'alertdialog');
            openDialog.setAttribute('aria-modal', 'true');
            openDialog.setAttribute('aria-label', 'Delete row ' + rowForItem + '?');
            openDialog.dataset.row = rowForItem;
            openDialog.innerHTML = '<button type="button" data-dlg="cancel">Cancel</button><button type="button" data-dlg="delete">Delete</button>';
            openDialog.style.cssText = 'position:fixed;top:120px;right:40px;width:200px;padding:12px;background:#fff;border:1px solid #ccc;z-index:21';
            document.body.appendChild(openDialog);
            return;
          }
          const dlgButton = t.closest('[role="alertdialog"] [data-dlg]');
          if (dlgButton && openDialog) {
            const rowForDialog = openDialog.dataset.row;
            openDialog.remove();
            openDialog = null;
            if (dlgButton.dataset.dlg !== 'delete') return;
            window.__menuDeletes.push(rowForDialog);
            if (rowForDialog === 'bulk') return;
            setTimeout(() => {
              const tr = document.querySelector('.row-more[data-row="' + rowForDialog + '"]').closest('tr');
              if (window.__menuMark) tr.querySelector('.holder').textContent = 'Deleting';
              else tr.remove();
            }, window.__menuDelay);
          }
        }, true);
        return true;
      })()`);
      const menuSet = (delay, mark) => chrome.evaluate(page, `window.__menuDelay = ${delay}; window.__menuMark = ${mark ? 'true' : 'false'}; window.__menuDeletes = []; true`);
      const menuDeletes = async () => JSON.parse(await chrome.evaluate(page, 'JSON.stringify(window.__menuDeletes)'));
      // Opens row n's menu and its Delete dialog, and returns the dialog's Delete item plus the
      // result of the menu step.
      const openRowDialog = async (n) => {
        const rowItems = ((await observe({ name_filter: 'Menu row ' + n })) || {}).items || [];
        const moreForRow = rowItems.find((i) => i.state && i.state.hasPopup);
        const menuOpened = await act({ action: 'click', ref: moreForRow ? moreForRow.ref : -1 });
        const menuDelete = ((menuOpened && menuOpened.items) || []).find((i) => i.role === 'menuitem' && i.name === 'Delete');
        const dialogOpened = await act({ action: 'click', ref: menuDelete ? menuDelete.ref : -1, confirm: true });
        const dialogDelete = ((dialogOpened && dialogOpened.items) || []).find((i) => i.role === 'button' && i.name === 'Delete');
        return { dialogOpened, dialogDelete };
      };

      await menuSet(1200, false);
      const viaMenu = await openRowDialog(2);
      const viaMenuStart = Date.now();
      const viaMenuDone = await act({ action: 'click', ref: viaMenu.dialogDelete ? viaMenu.dialogDelete.ref : -1, confirm: true });
      const viaMenuMs = Date.now() - viaMenuStart;
      const viaMenuDeletes = await menuDeletes();
      check('a delete confirmed in a row menu\'s dialog waits for the row, and acted.row_removed names it',
        viaMenuDone && viaMenuDone.ok === true && viaMenuDone.acted && /^Menu row 2 Holder 2/.test(viaMenuDone.acted.row_removed || '') &&
        viaMenuDone.acted.centered_on === undefined && viaMenuMs >= 1200 && viaMenuDeletes.length === 1 && viaMenuDeletes[0] === '2' &&
        !namesOf(viaMenuDone).includes('Menu row 2') && namesOf(viaMenuDone).includes('Menu row 3'),
        { effect: viaMenuDone && viaMenuDone.effect, acted: viaMenuDone && viaMenuDone.acted, viaMenuMs, deletes: viaMenuDeletes, names: namesOf(viaMenuDone).slice(0, 12) });
      check('a menu item that opened a dialog, and that dialog\'s button, get no centered_on',
        viaMenu.dialogOpened && viaMenu.dialogOpened.ok === true && viaMenu.dialogOpened.acted && viaMenu.dialogOpened.acted.still_connected === false &&
        viaMenu.dialogOpened.acted.centered_on === undefined && viaMenu.dialogOpened.dialogs && (viaMenu.dialogOpened.dialogs.opened || []).length === 1,
        viaMenu.dialogOpened && { acted: viaMenu.dialogOpened.acted, dialogs: viaMenu.dialogOpened.dialogs });

      // A page that marks the row instead of removing it ends the wait as soon as the row changes. The
      // mark comes 1 s after the click, well after the old 300 ms settle, which at 400 ms it raced.
      await menuSet(1000, true);
      const marked = await openRowDialog(5);
      const markedStart = Date.now();
      const markedDone = await act({ action: 'click', ref: marked.dialogDelete ? marked.dialogDelete.ref : -1, confirm: true });
      const markedMs = Date.now() - markedStart;
      const markedRow = ((markedDone && markedDone.items) || []).filter((i) => /^Menu row 5 /.test(i.row || '')).map((i) => i.row);
      check('a row the page marks instead of removing ends the wait when it changes, and the items show the change',
        markedDone && markedDone.ok === true && markedMs >= 1000 && markedMs < 2500 && markedDone.acted && markedDone.acted.row_removed === undefined &&
        markedRow.length > 0 && markedRow.every((r) => r === 'Menu row 5 Deleting') && !/has not changed/.test(markedDone.effect || ''),
        { effect: markedDone && markedDone.effect, acted: markedDone && markedDone.acted, markedMs, markedRow });

      // Past 5 s the row is still listed, so effect says not to delete it again.
      await menuSet(7000, false);
      const slowMenu = await openRowDialog(4);
      const slowMenuStart = Date.now();
      const slowMenuDone = await act({ action: 'click', ref: slowMenu.dialogDelete ? slowMenu.dialogDelete.ref : -1, confirm: true });
      const slowMenuMs = Date.now() - slowMenuStart;
      check('a menu delete the page answers after 7 s stops waiting at 5 s, and effect says the row has not changed',
        slowMenuDone && slowMenuDone.ok === true && slowMenuMs >= 4500 && slowMenuMs < 6500 && slowMenuDone.acted && slowMenuDone.acted.row_removed === undefined &&
        /"Menu row 4 Holder 4[^"]*", has not changed 5 s after the click/.test(slowMenuDone.effect || '') && /do not delete it again/.test(slowMenuDone.effect || ''),
        { effect: slowMenuDone && slowMenuDone.effect, acted: slowMenuDone && slowMenuDone.acted, slowMenuMs });

      // A menu opened from outside any row has no row to wait for. This one passes on the code before
      // the row wait too; it is here so the wait does not spread to every delete in a menu.
      await menuSet(0, false);
      const bulkFound = await observe({ name_filter: 'More actions' });
      const bulkMenu = await act({ action: 'click', ref: refsOf(bulkFound)[0] });
      const bulkDelete = ((bulkMenu && bulkMenu.items) || []).find((i) => i.role === 'menuitem' && i.name === 'Delete');
      const bulkDialog = await act({ action: 'click', ref: bulkDelete ? bulkDelete.ref : -1, confirm: true });
      const bulkConfirm = ((bulkDialog && bulkDialog.items) || []).find((i) => i.role === 'button' && i.name === 'Delete');
      const bulkStart = Date.now();
      const bulkDone = await act({ action: 'click', ref: bulkConfirm ? bulkConfirm.ref : -1, confirm: true });
      const bulkMs = Date.now() - bulkStart;
      check('a delete through a menu outside any row is not held for a row',
        bulkDone && bulkDone.ok === true && bulkMs < 2000 && (await menuDeletes()).join(',') === 'bulk' && !/has not changed/.test(bulkDone.effect || ''),
        { effect: bulkDone && bulkDone.effect, acted: bulkDone && bulkDone.acted, bulkMs });

      // Buttons whose click only rewrites their label with textContent, as Vue 3 sets a template's
      // text. That replaces the text node, and the click diff counted only element nodes, so the
      // click read as doing nothing and page_act clicked again with trusted input, which set the label
      // back. Each button logs its clicks with isTrusted. "Same text" writes its label back unchanged,
      // which is no reaction, so it still gets the trusted retry; that check passes on the code before
      // the fix too, and is here so a rewrite of the same text is not counted as a change.
      await chrome.evaluate(page, `(() => {
        document.body.insertAdjacentHTML('beforeend', '<div id="swap-box">' +
          '<button type="button" id="swap-own">Follow alpha</button>' +
          '<button type="button" id="swap-span"><span>Follow beta</span></button>' +
          '<button type="button" id="swap-same">Same text</button></div>');
        window.__swapClicks = [];
        const flip = (t, a, b) => { t.textContent = t.textContent === a ? b : a; };
        document.getElementById('swap-box').addEventListener('click', (e) => {
          const b = e.target.closest('button');
          if (!b) return;
          window.__swapClicks.push(b.id + (e.isTrusted ? ' trusted' : ' script'));
          if (b.id === 'swap-own') flip(b, 'Follow alpha', 'Following alpha');
          else if (b.id === 'swap-span') flip(b.firstElementChild, 'Follow beta', 'Following beta');
          else b.textContent = b.textContent;
        });
        return true;
      })()`);
      const swapClick = async (name) => {
        await chrome.evaluate(page, 'window.__swapClicks = []; true');
        const found = await observe({ name_filter: name });
        const res = await act({ action: 'click', ref: refsOf(found)[0] });
        await wait(300);
        return { res, clicks: JSON.parse(await chrome.evaluate(page, 'JSON.stringify(window.__swapClicks)')) };
      };
      const swapOwn = await swapClick('Follow alpha');
      const swapOwnText = await chrome.evaluate(page, `document.getElementById('swap-own').textContent`);
      check('a button whose click only rewrites its own text is clicked once and keeps the new text',
        swapOwn.res && swapOwn.res.ok === true && /page reacted/.test(swapOwn.res.effect || '') &&
        swapOwn.clicks.length === 1 && swapOwn.clicks[0] === 'swap-own script' && swapOwnText === 'Following alpha',
        { effect: swapOwn.res && swapOwn.res.effect, clicks: swapOwn.clicks, text: swapOwnText });
      const swapSpan = await swapClick('Follow beta');
      const swapSpanText = await chrome.evaluate(page, `document.getElementById('swap-span').textContent`);
      check('a button whose click rewrites the text of an element inside it is clicked once',
        swapSpan.res && swapSpan.res.ok === true && /page reacted/.test(swapSpan.res.effect || '') &&
        swapSpan.clicks.length === 1 && swapSpan.clicks[0] === 'swap-span script' && swapSpanText === 'Following beta',
        { effect: swapSpan.res && swapSpan.res.effect, clicks: swapSpan.clicks, text: swapSpanText });
      const swapSame = await swapClick('Same text');
      check('a button that writes its own text back unchanged still reads as no change and gets the trusted retry',
        swapSame.res && swapSame.res.ok === true && /trusted/.test(swapSame.res.effect || '') &&
        swapSame.clicks.length === 2 && swapSame.clicks[0] === 'swap-same script' && swapSame.clicks[1] === 'swap-same trusted',
        { effect: swapSame.res && swapSame.res.effect, clicks: swapSame.clicks });

      // Menu triggers that never look at a click event. The Radix-style one opens on pointerdown and
      // cancels it, as Radix does; it also toggles on mousedown, which a browser suppresses after a
      // cancelled pointerdown, so sending mousedown anyway would close it again. The MUI-style one
      // opens on mousedown. page_act sent only click, read both as doing nothing, and fell back to a
      // real click, which needs Advanced automation. "Gone on press" removes itself on mousedown, so
      // a browser sends it no click. Each logs its events with isTrusted; automation is on, so a
      // fallback shows up as a trusted event and a trusted effect.
      await chrome.evaluate(page, `(() => {
        document.body.insertAdjacentHTML('beforeend', '<div id="press-box">' +
          '<button type="button" id="press-radix" aria-haspopup="menu" aria-expanded="false">Radix trigger</button>' +
          '<button type="button" id="press-mui" aria-haspopup="listbox" aria-expanded="false">MUI trigger</button>' +
          '<span id="press-gone-wrap"><button type="button" id="press-gone">Gone on press</button></span></div>');
        window.__pressEvents = [];
        const log = (e) => window.__pressEvents.push(e.currentTarget.id + ' ' + e.type + (e.isTrusted ? ' trusted' : ' script'));
        const toggle = (b, label) => {
          const open = b.getAttribute('aria-expanded') !== 'true';
          b.setAttribute('aria-expanded', open ? 'true' : 'false');
          const existing = document.querySelector('[data-press-menu="' + b.id + '"]');
          if (existing) existing.remove();
          if (open) document.body.insertAdjacentHTML('beforeend', '<div role="menu" aria-label="' + label + '" data-press-menu="' + b.id + '"><div role="menuitem">One</div></div>');
          return open;
        };
        const radix = document.getElementById('press-radix');
        const mui = document.getElementById('press-mui');
        const gone = document.getElementById('press-gone');
        for (const b of [radix, mui, gone]) for (const t of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) b.addEventListener(t, log);
        radix.addEventListener('pointerdown', (e) => {
          if (e.button !== 0 || e.ctrlKey || e.pointerType !== 'mouse') return;
          if (toggle(radix, 'Radix menu')) e.preventDefault();
        });
        radix.addEventListener('mousedown', () => toggle(radix, 'Radix menu'));
        mui.addEventListener('mousedown', (e) => { if (e.button === 0) toggle(mui, 'MUI list'); });
        gone.addEventListener('mousedown', () => gone.remove());
        return true;
      })()`);
      const pressClick = async (name) => {
        await chrome.evaluate(page, 'window.__pressEvents = []; true');
        const found = await observe({ name_filter: name });
        const res = await act({ action: 'click', ref: refsOf(found)[0] });
        await wait(300);
        return { res, events: JSON.parse(await chrome.evaluate(page, 'JSON.stringify(window.__pressEvents)')) };
      };
      const radixPress = await pressClick('Radix trigger');
      check('a trigger that opens on a cancelled pointerdown opens from the script click, with no mousedown and no real click',
        radixPress.res && radixPress.res.ok === true && radixPress.res.effect === 'clicked (synthetic); page reacted' &&
        radixPress.res.dialogs && (radixPress.res.dialogs.opened || []).some((d) => d.label === 'Radix menu') &&
        radixPress.events.join(',') === 'press-radix pointerdown script,press-radix pointerup script,press-radix click script',
        { effect: radixPress.res && radixPress.res.effect, dialogs: radixPress.res && radixPress.res.dialogs, events: radixPress.events });
      const muiPress = await pressClick('MUI trigger');
      check('a trigger that opens on mousedown opens from the script click, with no real click',
        muiPress.res && muiPress.res.ok === true && muiPress.res.effect === 'clicked (synthetic); page reacted' &&
        muiPress.res.dialogs && (muiPress.res.dialogs.opened || []).some((d) => d.label === 'MUI list') &&
        muiPress.events.every((ev) => / script$/.test(ev)) && muiPress.events.filter((ev) => ev === 'press-mui mousedown script').length === 1,
        { effect: muiPress.res && muiPress.res.effect, dialogs: muiPress.res && muiPress.res.dialogs, events: muiPress.events });
      const gonePress = await pressClick('Gone on press');
      check('a control that leaves the page on mousedown gets no click',
        gonePress.res && gonePress.res.ok === true && /page reacted/.test(gonePress.res.effect || '') &&
        gonePress.events.join(',') === 'press-gone pointerdown script,press-gone mousedown script',
        { effect: gonePress.res && gonePress.res.effect, events: gonePress.events });

      // Controls under the extension's own panel. The covered test counted any point where our
      // panel was topmost as reachable, without looking under it, so with the panel over the left of
      // the observe lab, 38 rows behind its "Delete Kite?" modal were listed as clickable. A fixed
      // element whose id starts with "abchat-" stands in for the panel over three buttons. With no
      // modal they stay reachable, which passes on the code before the fix too and is here so the
      // fix does not hide everything under the panel; with a modal they are covered.
      await chrome.evaluate(page, `(() => {
        document.body.insertAdjacentHTML('beforeend',
          '<div id="under-panel-box" style="position:fixed;left:20px;top:200px;z-index:10;display:flex;flex-direction:column;gap:8px">' +
          '<button type="button">Under panel 1</button><button type="button">Under panel 2</button><button type="button">Under panel 3</button></div>' +
          '<div id="abchat-test-cover" style="position:fixed;left:0;top:0;width:300px;height:100vh;background:rgba(200,220,255,.9);z-index:2147483647"></div>');
        return true;
      })()`);
      const underPanel = async () => (((await observe({ name_filter: 'Under panel' })) || {}).items || []).filter((i) => /^Under panel/.test(i.name || ''));
      const underNoModal = await underPanel();
      check('controls under our own panel with nothing of the page over them are reachable',
        underNoModal.length === 3 && underNoModal.every((i) => !(i.state && i.state.covered)),
        underNoModal.map((i) => ({ name: i.name, state: i.state })));
      await chrome.evaluate(page, `(document.body.insertAdjacentHTML('beforeend',
        '<div id="under-panel-modal" style="position:fixed;inset:0;z-index:1000;background:rgba(0,0,0,.4);display:flex;align-items:center;justify-content:center">' +
        '<div role="dialog" aria-modal="true" aria-label="Page modal" style="background:#fff;padding:16px"><button type="button">Modal OK</button></div></div>'), true)`);
      const underModal = await underPanel();
      check('controls under our own panel and behind a page modal are covered',
        underModal.length === 3 && underModal.every((i) => i.state && i.state.covered === true),
        underModal.map((i) => ({ name: i.name, state: i.state })));
      await chrome.evaluate(page, `(['under-panel-box', 'abchat-test-cover', 'under-panel-modal'].forEach((id) => { const el = document.getElementById(id); if (el) el.remove(); }), true)`);

      // Toggles whose server answers late, as in the observe lab's case 8. A star that changed
      // nothing in 300 ms got the trusted retry, which sent a second request and turned it off again
      // when both answers landed. Each control flips its own aria state window.__toggleDelay[id] ms
      // after each click it takes, logs its clicks with isTrusted, and "Picky star" reacts only to a
      // trusted click, at once. Automation is on, so a retry shows up as a trusted click.
      await chrome.evaluate(page, `(() => {
        document.body.insertAdjacentHTML('beforeend', '<div id="toggle-box"><ul>' +
          '<li><a href="#tg-star-row">Toggle row star</a> <button type="button" id="tg-star" class="icon-btn star" aria-pressed="false"><svg class="lucide lucide-star" width="16" height="16"><path d="M0 0h16v16H0z"/></svg></button></li>' +
          '<li><a href="#tg-late-row">Toggle row heart</a> <button type="button" id="tg-late" class="icon-btn heart" aria-pressed="false"><svg class="lucide lucide-heart" width="16" height="16"><path d="M0 0h16v16H0z"/></svg></button></li>' +
          '<li><input type="checkbox" class="tg-row-check" checked> <a href="#tg-redraw-row">Toggle row redraw</a> <button type="button" class="icon-btn star tg-redraw" aria-pressed="true"><svg class="lucide lucide-star" width="16" height="16"><path d="M0 0h16v16H0z"/></svg></button></li></ul>' +
          '<div id="tg-check" role="checkbox" aria-checked="false" aria-label="Slow check" tabindex="0" style="cursor:pointer;display:inline-block;width:20px;height:20px;border:1px solid #888"></div>' +
          '<button type="button" id="tg-picky" aria-pressed="false" aria-label="Picky star">P</button>' +
          '<label><input type="checkbox" id="tg-native"> Native check</label></div>');
        window.__toggleClicks = [];
        window.__toggleDelay = { 'tg-star': 600, 'tg-check': 800, 'tg-late': 2500 };
        const flip = (el, attr) => el.setAttribute(attr, el.getAttribute(attr) === 'true' ? 'false' : 'true');
        for (const id of ['tg-star', 'tg-check', 'tg-picky', 'tg-native', 'tg-late']) {
          const el = document.getElementById(id);
          el.addEventListener('click', (e) => {
            window.__toggleClicks.push(id + (e.isTrusted ? ' trusted' : ' script'));
            if (id === 'tg-native') return;
            const attr = id === 'tg-check' ? 'aria-checked' : 'aria-pressed';
            if (id === 'tg-picky') { if (e.isTrusted) flip(el, attr); return; }
            setTimeout(() => flip(el, attr), window.__toggleDelay[id]);
          });
        }
        // The redraw star starts on, as Kite did in the lab when a second chat ran on the same page,
        // and is drawn again with the other state when clicked, as the lab's stars are.
        document.addEventListener('click', (e) => {
          const star = e.target && e.target.closest ? e.target.closest('.tg-redraw') : null;
          if (!star) return;
          window.__toggleClicks.push('tg-redraw' + (e.isTrusted ? ' trusted' : ' script'));
          const copy = star.cloneNode(true);
          copy.setAttribute('aria-pressed', star.getAttribute('aria-pressed') === 'true' ? 'false' : 'true');
          star.replaceWith(copy);
        });
        return true;
      })()`);
      // An unnamed toggle is found as its row's control from find_text on the row's link, as a model
      // finds it; a named one by name_filter.
      const rowControl = async (rowText, hint) => {
        const found = await ext.callTool(pageUrl, 'page_read', { mode: 'find_text', query: rowText });
        const match = found && found.matches && found.matches[0];
        return { match, control: ((match && match.controls) || []).find((c) => c.hint === hint) || null };
      };
      const rowControlRef = async (rowText, hint) => {
        const { control } = await rowControl(rowText, hint);
        return control ? control.ref : -1;
      };
      const toggleClick = async (filter, pick) => {
        await chrome.evaluate(page, 'window.__toggleClicks = []; true');
        const found = typeof filter === 'number' ? [{ ref: filter }] : (((await observe({ name_filter: filter })) || {}).items || []).filter(pick);
        const t0 = Date.now();
        const res = await act({ action: 'click', ref: found[0] ? found[0].ref : -1 });
        const ms = Date.now() - t0;
        await wait(300);
        return { res, ms, clicks: JSON.parse(await chrome.evaluate(page, 'JSON.stringify(window.__toggleClicks)')) };
      };
      const attrOf = (id, attr) => chrome.evaluate(page, `document.getElementById('${id}').getAttribute('${attr}')`);
      // find_text lists a row's toggles with their state, so a model asked to star something can see
      // it is already starred. Without it, a model turned an already starred project off and said the
      // click had not registered. The link the search hit has no on or off state, so it gets none.
      const starRow = await rowControl('Toggle row star', 'star');
      check('find_text lists a row\'s star with its pressed state, and the row\'s link with no state',
        !!starRow.control && JSON.stringify(starRow.control.state) === '{"pressed":false}' &&
        !!starRow.match && starRow.match.role === 'link' && starRow.match.state === undefined,
        { match: starRow.match });
      const slowStar = await toggleClick(starRow.control ? starRow.control.ref : -1);
      const slowStarPressed = await attrOf('tg-star', 'aria-pressed');
      check('a star whose server answers after 600 ms is clicked once and ends up on',
        slowStar.res && slowStar.res.ok === true && /^clicked \(synthetic\); page reacted/.test(slowStar.res.effect || '') &&
        slowStar.clicks.join(',') === 'tg-star script' && slowStarPressed === 'true',
        { effect: slowStar.res && slowStar.res.effect, clicks: slowStar.clicks, pressed: slowStarPressed, ms: slowStar.ms });
      check('the effect of a click that turned a star on in place names the change',
        slowStar.res && slowStar.res.effect === 'clicked (synthetic); page reacted. Its pressed state went from false to true, so it is now on.',
        { effect: slowStar.res && slowStar.res.effect });
      const slowCheck = await toggleClick('Slow check', (i) => i.name === 'Slow check');
      const slowCheckChecked = await attrOf('tg-check', 'aria-checked');
      check('a checkbox role whose server answers after 800 ms is clicked once and ends up checked',
        slowCheck.res && slowCheck.res.ok === true && /^clicked \(synthetic\); page reacted/.test(slowCheck.res.effect || '') &&
        slowCheck.clicks.join(',') === 'tg-check script' && slowCheckChecked === 'true',
        { effect: slowCheck.res && slowCheck.res.effect, clicks: slowCheck.clicks, checked: slowCheckChecked, ms: slowCheck.ms });
      check('the effect of a click on a role=checkbox names the checked change',
        slowCheck.res && / Its checked state went from false to true, so it is now on\.$/.test(slowCheck.res.effect || ''),
        { effect: slowCheck.res && slowCheck.res.effect });
      // A second click on the checkbox above, on code that still retries, flips it again 800 ms later,
      // which would land in this check's window and read as its click working.
      await wait(1000);
      const picky = await toggleClick('Picky star', (i) => i.name === 'Picky star');
      const pickyPressed = await attrOf('tg-picky', 'aria-pressed');
      check('a toggle that ignores script clicks still gets the real click, after the 1.5 s wait',
        picky.res && picky.res.ok === true && /trusted/.test(picky.res.effect || '') && picky.ms >= 1500 &&
        picky.clicks.join(',') === 'tg-picky script,tg-picky trusted' && pickyPressed === 'true',
        { effect: picky.res && picky.res.effect, clicks: picky.clicks, pressed: pickyPressed, ms: picky.ms });
      // A native checkbox ticks by property, which no mutation records. The toggle wait must end on
      // that, or every checkbox click would take 1.5 s. Passes on the code before the toggle wait too.
      const native = await toggleClick('Native check', (i) => i.role === 'checkbox' && /Native check/.test(i.name || ''));
      const nativeChecked = await chrome.evaluate(page, `document.getElementById('tg-native').checked`);
      check('a native checkbox returns without waiting out the toggle wait',
        native.res && native.res.ok === true && native.ms < 1200 && native.clicks.join(',') === 'tg-native script' && nativeChecked === true,
        { effect: native.res && native.res.effect, clicks: native.clicks, checked: nativeChecked, ms: native.ms });
      // A star that was already on, drawn again by the click. find_text shows it on, and the click,
      // which a model makes when it does not look, is reported as turning it off, read from the copy
      // that took its place.
      const redrawRow = await rowControl('Toggle row redraw', 'star');
      check('find_text shows a star that is already on as pressed',
        !!redrawRow.control && JSON.stringify(redrawRow.control.state) === '{"pressed":true}',
        { control: redrawRow.control });
      const redrawRowCheck = ((redrawRow.match && redrawRow.match.controls) || []).find((c) => c.role === 'checkbox');
      check('find_text shows a row\'s ticked checkbox as checked',
        !!redrawRowCheck && JSON.stringify(redrawRowCheck.state) === '{"checked":true}',
        { controls: redrawRow.match && redrawRow.match.controls });
      const redraw = await toggleClick(redrawRow.control ? redrawRow.control.ref : -1);
      check('clicking a star that was on names the change from its new copy: it is now off',
        redraw.res && redraw.res.ok === true && redraw.res.acted && redraw.res.acted.still_connected === false &&
        redraw.res.acted.centered_on != null && redraw.clicks.join(',') === 'tg-redraw script' &&
        / Its pressed state went from true to false, so it is now off\.$/.test(redraw.res.effect || ''),
        { effect: redraw.res && redraw.res.effect, acted: redraw.res && redraw.res.acted, clicks: redraw.clicks });
      // Past the 1.5 s wait with automation off, the click waits for the permission prompt. The heart
      // changes in place 2.5 s after the click, while the prompt is open, and the prompt is approved
      // at 3.5 s. The first click worked, so no real click may follow.
      await setAutomation(false);
      await chrome.evaluate(page, 'window.__toggleClicks = []; true');
      const lateRef = await rowControlRef('Toggle row heart', 'heart');
      const latePending = act({ action: 'click', ref: lateRef });
      await wait(3500);
      await setAutomation(true);
      const late = await latePending;
      await wait(300);
      const lateClicks = JSON.parse(await chrome.evaluate(page, 'JSON.stringify(window.__toggleClicks)'));
      const latePressed = await attrOf('tg-late', 'aria-pressed');
      check('a toggle that changes in place while the permission prompt is open is not clicked again',
        late && late.ok === true && /changed after the click/.test(late.effect || '') && lateClicks.join(',') === 'tg-late script' && latePressed === 'true',
        { effect: late && late.effect, error: late && late.error, clicks: lateClicks, pressed: latePressed });
      await chrome.evaluate(page, `(document.getElementById('toggle-box').remove(), true)`);

    } finally {
      await setAutomation(false);
    }
    return checks;
  } finally {
    await chrome.close();
  }
}
