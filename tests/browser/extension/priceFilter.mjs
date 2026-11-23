// The model picker's price range, with the real extension. Each axis has a min and a max box, both
// ends inclusive, laid out as two rows whose boxes share columns, with the clear button beside both
// rows. A bound equal to a listed price keeps that model even when the price carries float error
// (1.425 is listed as 1.4249999999999998). A model with no known price on an axis is hidden only
// when that axis has a bound; that covers a null price and the -1 per token OpenRouter lists for a
// router such as Auto Router. A min above its max marks both boxes and keeps the typed values. The
// clear button and reopening the picker empty all four boxes.
//
// The dropdown is as wide as its longest model name and opens from the picker button, so it is
// checked from 600px down to 300px with a long name in the list: it stays inside the panel, and so
// do the price row and its clear button, both when the window narrows with the picker open and when
// the picker opens at 300px.
//
// Checked against the code before this change, where the suite stops with an error at its first
// read, which finds no min boxes. Against this change with each part undone in turn: with the
// dropdown fit turned off, the two width checks fail, the dropdown's right edge 425px past the panel
// at 300px; with no float slack, the 1.425 check fails with Test: Mid hidden; with no invalid
// marking, the min above max check fails; and with the row price rule from before (Number(null) is
// 0, and -1 counted as a price), the unknown price check fails with Auto Router and Test: Unpriced
// listed under a $0.035 input maximum.
import { waitUntil } from '../lib/cdp.mjs';
import { checkList, startWithExtension } from '../lib/extension.mjs';
import { DEFAULT_MODEL, MODEL_CACHE_KEY, openPage, panelHelpers, prepareExtension, togglePanel, waitForPanelReady } from '../lib/panelPage.mjs';

const MODELS = [
  DEFAULT_MODEL,
  { id: 'testvendor/budget', name: 'Test: Budget', promptCostPerMillion: 0.000000035 * 1e6, completionCostPerMillion: 0.25, contextLength: 128000, supportsVision: false },
  { id: 'testvendor/mid', name: 'Test: Mid', promptCostPerMillion: 0.000001425 * 1e6, completionCostPerMillion: 4.275, contextLength: 128000, supportsVision: true },
  { id: 'testvendor/pro', name: 'Test: Pro', promptCostPerMillion: 3, completionCostPerMillion: 15, contextLength: 200000, supportsVision: true },
  { id: 'testvendor/premium', name: 'Test: Premium', promptCostPerMillion: 30, completionCostPerMillion: 180, contextLength: 400000, supportsVision: true },
  { id: 'testvendor/unpriced', name: 'Test: Unpriced', promptCostPerMillion: null, completionCostPerMillion: 2, contextLength: 32000, supportsVision: false },
  // OpenRouter lists a router's price as -1 per token, which the model list keeps as -1,000,000.
  { id: 'openrouter/auto', name: 'Auto Router', promptCostPerMillion: -1000000, completionCostPerMillion: -1000000, contextLength: 2000000, supportsVision: true },
  { id: 'testvendor/long', name: 'Test: A Model With A Name Long Enough To Run Past A Narrow Panel (extended preview)', promptCostPerMillion: 0.5, completionCostPerMillion: 2, contextLength: 64000, supportsVision: true }
];
const FIELDS = { inMin: 'mp-min-input-cost', inMax: 'mp-max-input-cost', outMin: 'mp-min-output-cost', outMax: 'mp-max-output-cost' };

export async function run({ extPath, urls }) {
  const pageUrl = urls.qa;
  const { checks, check, checkSoon } = checkList();
  const ext = await startWithExtension(extPath, { windowSize: '1600,1000' });
  const { chrome } = ext;
  try {
    const worker = await prepareExtension(ext);
    await chrome.evaluate(worker, `new Promise((r) => chrome.storage.local.set({ ${JSON.stringify(MODEL_CACHE_KEY)}: { chatModels: ${JSON.stringify(MODELS)}, imageModels: [], ts: Date.now() } }, r))`);
    const chatId = await chrome.evaluate(worker, `(async () => {
      const repo = ABChatShared.panelDataRepo;
      const chat = await repo.createChat({ title: 'Price range test', type: 'chat' });
      await repo.createMessage(chat.id, { role: 'user', content: 'hi', md: 'hi' }, { touchChat: false });
      await repo.createMessage(chat.id, { role: 'assistant', content: 'hello', md: 'hello' }, { touchChat: true });
      return chat.id;
    })()`);
    const page = await openPage(ext, pageUrl);
    await togglePanel(ext, pageUrl);
    await waitForPanelReady(ext, page);
    const { inPanel, setViewport, setMode, clickWhenPresent, mouseClick } = panelHelpers(ext, page);
    await setMode('reduced');
    await clickWhenPresent(`[data-action="select-chat"][data-chat-id="${chatId}"]`, 'test chat');
    await waitUntil(() => inPanel(`return vis('#model-picker-btn');`), (v) => v === true);

    const read = () => inPanel(`const ids = ${JSON.stringify(FIELDS)};
      const box = (el) => { const r = el.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom }; };
      const field = (id) => { const el = root.getElementById(id); return el ? Object.assign(box(el), { value: el.value, placeholder: el.placeholder, invalid: el.getAttribute('aria-invalid') === 'true' }) : null; };
      const fields = {}; for (const k of Object.keys(ids)) fields[k] = field(ids[k]);
      const dd = root.getElementById('model-picker-dropdown'); const row = root.getElementById('mp-price-row');
      const count = root.getElementById('model-picker-count');
      return { visible: Array.from(root.querySelectorAll('.mp-item')).filter((b) => b.getClientRects().length > 0).map((b) => b.dataset.modelId.replace('testvendor/', '')),
        open: dd.classList.contains('open'), rowShown: !row.classList.contains('hidden'), dd: box(dd), panel: box(root.querySelector('.panel')),
        rowOverflow: row.scrollWidth > row.clientWidth + 1, clear: box(root.getElementById('mp-price-clear')), fields,
        chipActive: root.getElementById('mp-price-filter').classList.contains('active'),
        count: count.classList.contains('hidden') ? '' : count.textContent };`);
    const setFields = (values) => inPanel(`const ids = ${JSON.stringify(FIELDS)}; const v = ${JSON.stringify(values)};
      for (const k of Object.keys(v)) { const el = root.getElementById(ids[k]); el.value = v[k]; el.dispatchEvent(new Event('input', { bubbles: true })); } return 1;`);
    const near = (a, b) => Math.abs(a - b) <= 1;
    const inside = (inner, outer) => inner.l >= outer.l - 0.5 && inner.r <= outer.r + 0.5;
    const fitsInPanel = (x) => x.open && x.rowShown && inside(x.dd, x.panel) && !x.rowOverflow && inside(x.clear, x.dd) && Object.values(x.fields).every((f) => inside(f, x.dd));
    const openPicker = async () => {
      await mouseClick('#model-picker-btn');
      await waitUntil(read, (x) => x.open);
    };
    const showPriceRow = async () => {
      await mouseClick('#mp-price-filter');
      return waitUntil(read, (x) => x.rowShown);
    };

    await setViewport(600);
    await openPicker();
    const empty = await showPriceRow();
    const f = empty.fields;
    check('the price row has min and max boxes for input and output, empty, with min and max placeholders',
      f.inMin && f.inMax && f.outMin && f.outMax && [f.inMin, f.outMin].every((x) => x.placeholder === 'min' && x.value === '') && [f.inMax, f.outMax].every((x) => x.placeholder === 'max' && x.value === ''), f);
    const midRows = (f.inMin.t + f.inMin.b + f.outMin.t + f.outMin.b) / 4;
    check('the two rows\' boxes share columns, and the clear button sits beside both rows, centred between them',
      f.inMin && near(f.inMin.l, f.outMin.l) && near(f.inMax.l, f.outMax.l) && f.outMin.t >= f.inMin.b - 0.5 && empty.clear.l >= Math.max(f.inMax.r, f.outMax.r) && Math.abs((empty.clear.t + empty.clear.b) / 2 - midRows) <= 2,
      { fields: f, clear: empty.clear });

    // The window narrows with the picker open, so the resize path fits it.
    const sweep = [];
    for (const width of [520, 440, 400, 360, 320, 300]) {
      await setViewport(width);
      const x = await read();
      sweep.push({ width, fits: fitsInPanel(x), ddL: Math.round(x.dd.l - x.panel.l), ddR: Math.round(x.panel.r - x.dd.r), rowOverflow: x.rowOverflow });
    }
    check('narrowing from 600px to 300px with the picker open: the dropdown, the price row and its clear button stay inside the panel', sweep.every((x) => x.fits), sweep);
    await mouseClick('#model-picker-btn');
    await waitUntil(read, (x) => !x.open);
    await openPicker();
    const at300 = await showPriceRow();
    check('opening the picker at 300px: the dropdown, the price row and its clear button stay inside the panel', fitsInPanel(at300),
      { dd: at300.dd, panel: at300.panel, clear: at300.clear, rowOverflow: at300.rowOverflow });

    await setFields({ inMin: '1.425', inMax: '20', outMax: '180' });
    await checkSoon('input 1.425 to 20 with output up to 180 keeps Mid, listed at 1.4249999999999998, and Pro, and lights the Price chip', read,
      (x) => JSON.stringify(x.visible) === JSON.stringify(['mid', 'pro']) && x.count === '2 of ' + MODELS.length && x.chipActive);
    await setFields({ inMin: '', inMax: '', outMax: '', outMin: '180' });
    await checkSoon('an output minimum equal to the top price keeps that model: both ends are inclusive', read, (x) => JSON.stringify(x.visible) === JSON.stringify(['premium']));
    await setFields({ outMin: '', inMax: '0.035' });
    await checkSoon('an input maximum equal to the lowest price keeps that model and hides the ones whose input price is unknown, null or Auto Router\'s -1', read, (x) => JSON.stringify(x.visible) === JSON.stringify(['budget']));
    await setFields({ inMax: '', outMax: '2' });
    await checkSoon('a range on output alone keeps a model whose input price is unknown', read, (x) => x.visible.includes('unpriced') && !x.visible.includes('pro'));

    await setFields({ outMax: '', inMin: '10', inMax: '5' });
    await checkSoon('a min above its max marks both input boxes, keeps the typed values and matches nothing', read,
      (x) => x.fields.inMin.invalid && x.fields.inMax.invalid && !x.fields.outMin.invalid && x.fields.inMin.value === '10' && x.fields.inMax.value === '5' && x.visible.length === 0 && x.count === '0 of ' + MODELS.length);
    await setFields({ inMax: '50' });
    await checkSoon('raising the max above the min clears the marks', read,
      (x) => !x.fields.inMin.invalid && !x.fields.inMax.invalid && JSON.stringify(x.visible) === JSON.stringify(['premium']));

    await mouseClick('#mp-price-clear');
    await checkSoon('the clear button empties all four boxes, turns the chip off and shows every model', read,
      (x) => Object.values(x.fields).every((fl) => fl.value === '' && !fl.invalid) && !x.chipActive && x.visible.length === MODELS.length && x.count === '');

    await setFields({ inMin: '10', inMax: '5' });
    await mouseClick('#model-picker-btn');
    await waitUntil(read, (x) => !x.open);
    await openPicker();
    await checkSoon('reopening the picker empties the boxes, clears the marks and hides the price row', read,
      (x) => x.open && !x.rowShown && !x.chipActive && Object.values(x.fields).every((fl) => fl.value === '' && !fl.invalid) && x.visible.length === MODELS.length);
  } finally {
    await chrome.close();
  }
  return checks;
}
