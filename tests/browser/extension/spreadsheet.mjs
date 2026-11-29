// page_spreadsheet through the real content scripts and trusted input, on a stand-in for a Google
// Sheet (site/sheet.html) served at a docs.google.com address by request interception, since the
// tool runs only there.
//
// It covers how the tool gets from cell to cell. A fill moves by Tab along a row and by Enter to
// the next one, and a read moves by arrow key, each move checked against the Name Box, with a trip
// through the Name Box only where a move did not land: a 3-by-2 fill and its read-back take 2 trips
// where they took 12. Checked against the tool with the key moves turned off, which is how it
// worked before: the eight trip-count checks failed (12, 6 and 6 trips for the fill, the read and
// the column), with every value right.
//
// It also covers what the tool says when keyboard focus leaves the sheet partway: in a real chat
// page_act's advice to click the target sent the model through five calls of clicking around the
// sheet, when calling page_spreadsheet again was all it needed, since every call starts with a click
// on the Name Box. Checked against the tool before that change: the five focus checks failed on
// page_act's advice. Their hooks are timed for the trips the tool takes now.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { wait } from '../lib/cdp.mjs';
import { checkList, startWithExtension } from '../lib/extension.mjs';

const SHEET_URL = 'https://docs.google.com/spreadsheets/d/abchat-test/edit';
const SHEET_HTML = readFileSync(fileURLToPath(new URL('../site/sheet.html', import.meta.url)), 'utf8');

// Answers every request the page makes to docs.google.com: the sheet's address with the stand-in,
// anything else with a 404. Returns a function that stops answering.
async function serveStandInSheet(chrome, pageSession) {
  await chrome.send('Fetch.enable', { patterns: [{ urlPattern: 'https://docs.google.com/*' }] }, pageSession);
  const answered = new Set();
  let serving = true;
  (async () => {
    while (serving) {
      for (const e of chrome.events) {
        if (e.sessionId !== pageSession || e.method !== 'Fetch.requestPaused' || answered.has(e.params.requestId)) continue;
        answered.add(e.params.requestId);
        const isSheet = e.params.request.url.split('#')[0] === SHEET_URL;
        chrome.send('Fetch.fulfillRequest', {
          requestId: e.params.requestId,
          responseCode: isSheet ? 200 : 404,
          responseHeaders: [{ name: 'Content-Type', value: 'text/html; charset=utf-8' }],
          body: Buffer.from(isSheet ? SHEET_HTML : '').toString('base64')
        }, pageSession);
      }
      await wait(20);
    }
  })();
  return () => { serving = false; };
}

export async function run({ extPath }) {
  const { checks, check } = checkList();
  const ext = await startWithExtension(extPath, { windowSize: '1280,900' });
  const { chrome } = ext;
  let stopServing = () => {};
  try {
    const created = await chrome.send('Target.createTarget', { url: 'about:blank' });
    const page = await chrome.attach(created.result.targetId);
    stopServing = await serveStandInSheet(chrome, page);
    await chrome.send('Page.navigate', { url: SHEET_URL }, page);
    await wait(5000);
    const worker = await ext.serviceWorker();
    await chrome.evaluate(worker, `new Promise((r) => chrome.storage.local.set({ abchatAutomationEnabled: true, abchatAutomationEnabledTs: Date.now() }, () => r(true)))`);
    const sheet = (args, toolCallId) => ext.callTool(SHEET_URL, 'page_spreadsheet', args, { toolCallId: toolCallId || 'sheet' });
    const cells = async () => JSON.parse(await chrome.evaluate(page, 'JSON.stringify(window.__sheet.cells)'));
    const setSheet = (assignments) => chrome.evaluate(page, `(Object.assign(window.__sheet, ${JSON.stringify(assignments)}), true)`);
    // Trips through the Name Box during one call, counted by the stand-in itself.
    const tripsDuring = async (call) => {
      await setSheet({ nameBoxEnters: 0 });
      const result = await call();
      return { result, trips: await chrome.evaluate(page, 'window.__sheet.nameBoxEnters') };
    };
    const dropFocusOn = (ref, nth) => setSheet({ dropFocusOn: { ref, nth } });
    const panelFocusOnSelect = (ref, nth) => setSheet({ panelFocusOnSelect: { ref, nth } });
    const panelFocusOnNameBoxClick = (n) => setSheet({ nameBoxFocuses: 0, panelFocusOnNameBoxClick: n });
    const noClickAdvice = (r) => r && typeof r.error === 'string' && /do not click in the sheet/.test(r.error) && !/Click the (page target|target field) first/.test(r.error);
    const block = (got, refs) => refs.map((ref) => got[ref]).join(',');

    const started = Date.now();
    const fill = await tripsDuring(() => sheet({ intent: 'set_range', anchor: 'A1', values: [['Region', 'Units'], ['North', 120], ['South', 85]] }));
    const msPerCell = Math.round((Date.now() - started) / 6);
    const filled = fill.result;
    const afterFill = await cells();
    check('set_range fills the block and reads every cell back',
      filled && filled.ok === true && filled.value_verified === true && filled.cells_verified === 6 &&
      block(afterFill, ['A1', 'B1', 'A2', 'B2', 'A3', 'B3']) === 'Region,Units,North,120,South,85',
      { filled, afterFill });
    check('the fill moves by Tab and Enter and the read-back by arrow key: one Name Box trip for each',
      fill.trips === 2 && filled.name_box_trips === 2, { trips: fill.trips, filled });

    const readStarted = Date.now();
    const read = await tripsDuring(() => sheet({ intent: 'read_range', range: 'A1:B3' }));
    const msPerRead = Math.round((Date.now() - readStarted) / 6);
    const cleanRead = read.result;
    check('read_range returns the block in row order', cleanRead && cleanRead.ok === true && cleanRead.cells.map((c) => c.value).join(',') === 'Region,Units,North,120,South,85', cleanRead);
    check('read_range takes one Name Box trip for the whole block', read.trips === 1 && cleanRead.name_box_trips === 1, { trips: read.trips, cleanRead });
    console.log('    (stand-in sheet: about ' + msPerCell + ' ms per cell written and read back, ' + msPerRead + ' ms per cell read)');

    // The most one call takes: 10 rows of 5. The moves hold across every row, and the time is logged.
    const fiftyValues = Array.from({ length: 10 }, (_, r) => ['2026-01-0' + (r % 9 + 1), 'North', 'Widget ' + r, 100 + r, 'ok']);
    const fiftyStarted = Date.now();
    const fifty = await tripsDuring(() => sheet({ intent: 'set_range', anchor: 'A30', values: fiftyValues }));
    const fiftySeconds = Math.round((Date.now() - fiftyStarted) / 1000);
    const afterFifty = await cells();
    check('a 50-cell fill takes one trip to write and one to read back, and every cell lands',
      fifty.result && fifty.result.ok === true && fifty.result.cells_verified === 50 && fifty.trips === 2 &&
      afterFifty.A30 === '2026-01-01' && afterFifty.E39 === 'ok' && afterFifty.D39 === '109',
      { fifty, A30: afterFifty.A30, E39: afterFifty.E39 });
    console.log('    (stand-in sheet: a 50-cell fill and its read-back took ' + fiftySeconds + ' s)');

    const column = await tripsDuring(() => sheet({ intent: 'set_range', anchor: 'F1', values: ['x', 'y', 'z'] }));
    check('a column is filled with Enter alone, one trip to write and one to read back',
      column.result && column.result.ok === true && column.trips === 2 && block(await cells(), ['F1', 'F2', 'F3']) === 'x,y,z',
      { column, cells: await cells() });

    // A sheet whose Enter goes straight down: each row starts with a trip, and that is no miss.
    await setSheet({ enterReturnsToTabStart: false });
    const straight = await tripsDuring(() => sheet({ intent: 'set_range', anchor: 'H1', values: [['a', 'b'], ['c', 'd'], ['e', 'f']] }));
    await setSheet({ enterReturnsToTabStart: true });
    check('when Enter goes straight down, each row starts with a trip and Tab still moves along it',
      straight.result && straight.result.ok === true && straight.trips === 4 &&
      block(await cells(), ['H1', 'I1', 'H2', 'I2', 'H3', 'I3']) === 'a,b,c,d,e,f',
      { straight, cells: await cells() });

    // A Tab taken by a suggestion list: the value is committed with Enter, and the next cell gets a trip.
    await setSheet({ swallowCommitOn: ['K2'] });
    const swallowed = await tripsDuring(() => sheet({ intent: 'set_range', anchor: 'J1', values: [[1, 2, 3], [4, 5, 6]] }));
    check('a Tab that does not move commits the value with Enter and goes on with a trip',
      swallowed.result && swallowed.result.ok === true && swallowed.trips === 3 &&
      block(await cells(), ['J1', 'K1', 'L1', 'J2', 'K2', 'L2']) === '1,2,3,4,5,6',
      { swallowed, cells: await cells() });

    // Two misses in one call: the rest of the fill takes a trip for every cell.
    await setSheet({ swallowCommitOn: ['O1', 'O2'] });
    const twoMisses = await tripsDuring(() => sheet({ intent: 'set_range', anchor: 'N1', values: [[1, 2, 3], [4, 5, 6], [7, 8, 9]] }));
    check('after two moves miss, the rest of the fill takes a trip for every cell, and every value lands',
      twoMisses.result && twoMisses.result.ok === true && twoMisses.trips === 8 &&
      block(await cells(), ['N1', 'O1', 'P1', 'N2', 'O2', 'P2', 'N3', 'O3', 'P3']) === '1,2,3,4,5,6,7,8,9',
      { twoMisses, cells: await cells() });

    // A formula commits with two Enters, never Tab, and the next cell gets a trip.
    const formula = await tripsDuring(() => sheet({ intent: 'set_range', anchor: 'R1', values: [['=1+1', 'x']] }));
    check('a formula cell commits with Enter and the cell after it gets a trip',
      formula.result && formula.result.ok === true && formula.trips === 3 && block(await cells(), ['R1', 'S1']) === '=1+1,x',
      { formula, cells: await cells() });

    // An empty value clears the cell with Delete and moves on by arrow key.
    await sheet({ intent: 'set_cell', cell: 'T1', value: 'old' });
    const cleared = await tripsDuring(() => sheet({ intent: 'set_range', anchor: 'T1', values: [['', 'u']] }));
    const afterClear = await cells();
    check('an empty value clears its cell and the fill moves on by arrow key',
      cleared.result && cleared.result.ok === true && cleared.trips === 2 && afterClear.T1 === undefined && afterClear.U1 === 'u',
      { cleared, afterClear });

    // Focus lost in the middle of a row: the rest of that row, then the rows below.
    await dropFocusOn('B6', 1);
    const midRow = await sheet({ intent: 'set_range', anchor: 'A5', values: [[1, 2], [3, 4], [5, 6]] });
    check('a fill that loses focus mid-row says where it stopped and how to finish, without page_act',
      midRow && midRow.ok === false && midRow.stopped_at === 'B6' && midRow.cells_filled === 3 &&
      /nothing on the page had keyboard focus/.test(midRow.error) &&
      /set the rest of row 6 with anchor B6, then the rows below with anchor A7/.test(midRow.error) && noClickAdvice(midRow),
      midRow);
    const resumeRow = await sheet({ intent: 'set_range', anchor: 'B6', values: [[4]] });
    const resumeBelow = await sheet({ intent: 'set_range', anchor: 'A7', values: [[5, 6]] });
    const afterResume = await cells();
    check('calling page_spreadsheet again, as told, finishes the block with no click first',
      resumeRow && resumeRow.ok === true && resumeBelow && resumeBelow.ok === true &&
      block(afterResume, ['A5', 'B5', 'A6', 'B6', 'A7', 'B7']) === '1,2,3,4,5,6',
      { resumeRow, resumeBelow, afterResume });

    // Focus lost at the start of a row: one call from there.
    await dropFocusOn('A10', 1);
    const rowStart = await sheet({ intent: 'set_range', anchor: 'A9', values: [[1, 2], [3, 4], [5, 6]] });
    check('a fill that loses focus at the start of a row is finished by one call from that row',
      rowStart && rowStart.ok === false && rowStart.stopped_at === 'A10' && rowStart.cells_filled === 2 &&
      /call set_range again with anchor A10 and the rows from row 10 on/.test(rowStart.error) && noClickAdvice(rowStart),
      rowStart);

    // Focus lost while reading the block back: the cells are written, so check them, do not rewrite.
    // Its second Name Box click is the read-back's, after the one that started the row.
    await panelFocusOnNameBoxClick(2);
    const duringCheck = await sheet({ intent: 'set_range', anchor: 'D1', values: [['7', '8']] });
    check('focus lost during the read-back says every cell was typed and to check, not rewrite, them',
      duringCheck && duringCheck.ok === false && duringCheck.stopped_at === 'D1' && duringCheck.cells_filled === 2 &&
      /All 2 cells were typed, but reading them back stopped at D1 because keyboard focus moved to the extension panel/.test(duringCheck.error) && /rather than writing them again/.test(duringCheck.error) && noClickAdvice(duringCheck),
      duringCheck);

    // A read that loses focus keeps the cells it read before the first one it missed, in row order.
    // The block is read A1, B1, B2, A2, A3, B3; focus goes after B2, so the move to A2 is refused,
    // and A2 is the first cell in row order not read.
    await panelFocusOnSelect('B2', 1);
    const lostRead = await sheet({ intent: 'read_range', range: 'A1:B3' });
    check('a read that loses focus returns the cells before where it stopped and says to read again from there',
      lostRead && lostRead.ok === false && lostRead.stopped_at === 'A2' && Array.isArray(lostRead.read) &&
      lostRead.read.map((c) => c.cell + '=' + c.value).join(',') === 'A1=Region,B1=Units' &&
      /keyboard focus moved to the extension panel/.test(lostRead.error) && /Call read_range again from A2/.test(lostRead.error) && noClickAdvice(lostRead),
      lostRead);

    await dropFocusOn('C3', 1);
    const one = await sheet({ intent: 'set_cell', cell: 'C3', value: 'x' });
    check('set_cell that loses focus says to call it again',
      one && one.ok === false && /Could not set C3 because nothing on the page had keyboard focus/.test(one.error) && /Call set_cell again/.test(one.error) && noClickAdvice(one),
      one);
  } finally {
    stopServing();
    await chrome.close();
  }
  return checks;
}
