// The model selects with the real extension. There is no hard-coded model list to fall back on and
// no image model is picked for the user: with no API key, or no list loaded, each select says why
// and keeps the saved model; a saved image model that is not in the list is still shown.
//
// The two helper model selects (shared/secondaryModels.js) start on their "(default)" line, which
// stores '' so a later default reaches the user; list only priced models with a context window of
// at least 1M tokens (and, for vision, that take images), each with its price and context size;
// save a pick and the default line again; show a saved model the list leaves out; and fit their
// settings rows in expanded mode, reduced mode and at phone width. Set ABCHAT_TEST_SHOTS to a
// folder to save screenshots of the Models section.
//
// The API key onboarding screen, up because the suite starts with no key, closes when a key is
// stored from elsewhere. Checked against the panel without that fix, where the screen stayed up:
// the two onboarding checks fail and the other 44 pass, the layout checks among them, since they
// measure the rows under the screen.
//
// Checked against the code before this change, where 9 of the 12 model list checks fail. With no key the
// selects held the hard-coded lists and google/gemini-3.1-flash-lite was saved as the image model.
// A saved image model missing from the list showed "-- Choose a model --". With the list
// unavailable, the composer select held the built-in default instead of the saved chat model, so
// a send would have used the wrong model. The three checks on a loaded list pass against both.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { wait, waitUntil } from '../lib/cdp.mjs';
import { checkList, startWithExtension } from '../lib/extension.mjs';
import { openPage, panelHelpers, togglePanel, waitForPanelReady, waitForWorker } from '../lib/panelPage.mjs';

const NO_KEY_TEXT = 'Add your OpenRouter API key to load models';
const LOAD_FAILED_TEXT = 'Could not load the model list. Open Settings to try again.';
const CACHE_KEY = 'abchat_model_cache_v17';
// How long the panel is given to save an image model the user did not pick, before the check that
// it saved none. It would save in the same pass that fills the selects, which the check waits for.
const UNPICKED_SAVE_SETTLE_MS = 300;

export async function run({ extPath, urls }) {
  const pageUrl = urls.qa;
  const { checks, check, checkSoon } = checkList();
  const ext = await startWithExtension(extPath, { windowSize: '1600,1000' });
  const { chrome } = ext;
  const inWorker = async (expr) => chrome.evaluate(await ext.serviceWorker(), expr);
  try {
    // No API key and no model list, so this does not use prepareExtension.
    await waitForWorker(ext);
    await inWorker(`new Promise((r) => chrome.storage.sync.set({ abchat_tour_done: true }, r))`);
    const page = await openPage(ext, pageUrl);
    await togglePanel(ext, pageUrl);
    await waitForPanelReady(ext, page);
    const ctx = ext.isolatedContextId(page);
    const selects = () => chrome.evaluate(page, `(() => {
      const root = document.getElementById('abchat-panel-shadow-host').shadowRoot;
      const read = (id) => {
        const sel = root.getElementById(id);
        if (!sel) return null;
        const options = Array.from(sel.options).map((o) => ({ value: o.value, text: o.textContent, disabled: o.disabled }));
        const picked = sel.options[sel.selectedIndex];
        return { value: sel.value, selectedText: picked ? picked.textContent : '', options };
      };
      const empty = root.getElementById('model-picker-empty');
      return { chat: read('chat-model-select'), settings: read('settings-default-model-select'), image: read('settings-image-model-select'), cheap: read('settings-cheap-model-select'), vision: read('settings-vision-model-select'), pickerEmpty: empty ? empty.textContent : null };
    })()`, ctx);
    const onboardingUp = () => chrome.evaluate(page, `(() => {
      const overlay = document.getElementById('abchat-panel-shadow-host').shadowRoot.getElementById('api-key-onboarding-overlay');
      return !!overlay && !overlay.classList.contains('hidden');
    })()`, ctx);
    const savedImageModel = () => inWorker(`new Promise((r) => chrome.storage.local.get('abchat_selected_image_model', (v) => r(v.abchat_selected_image_model || '')))`);

    // No API key and no cached list. The selects start empty in the markup, so none of these can
    // pass before the panel has filled them.
    await checkSoon('with no key, the chat select says to add a key and keeps the default chat model', selects,
      (s) => s.chat && s.chat.options.length === 2 && s.chat.options[0].disabled && s.chat.options[0].text === NO_KEY_TEXT && s.chat.value === 'google/gemini-3.1-flash-lite');
    await checkSoon('with no key, the settings default select matches', selects, (s) => s.settings && s.settings.options[0].text === NO_KEY_TEXT && s.settings.value === 'google/gemini-3.1-flash-lite');
    await checkSoon('with no key, the image select only says to add a key', selects, (s) => s.image && s.image.options.length === 1 && s.image.options[0].disabled && s.image.options[0].text === NO_KEY_TEXT);
    await checkSoon('with no key, the model picker says to add a key', selects, (s) => s.pickerEmpty === NO_KEY_TEXT);
    await checkSoon('with no key, each helper select says to add a key and stays on its default line', selects,
      (s) => s.cheap && s.vision
        && s.cheap.options[0].disabled && s.cheap.options[0].text === NO_KEY_TEXT && s.cheap.value === '' && s.cheap.selectedText === 'openai/gpt-6-luna (default)'
        && s.vision.options[0].disabled && s.vision.options[0].text === NO_KEY_TEXT && s.vision.value === '' && s.vision.selectedText === 'openai/gpt-6-luna (default)');
    await wait(UNPICKED_SAVE_SETTLE_MS);
    check('with no key, no image model is saved', (await savedImageModel()) === '', await savedImageModel());
    await checkSoon('with no key, the onboarding screen asks for one', onboardingUp, (v) => v === true);

    // A loaded list, and no image model saved.
    const list = {
      chatModels: [
        { id: 'testvendor/chat-a', name: 'Chat A', promptCostPerMillion: 0.1, completionCostPerMillion: 0.4, supportsVision: true },
        { id: 'testvendor/chat-b', name: 'Chat B', promptCostPerMillion: 1, completionCostPerMillion: 4, supportsVision: true }
      ],
      imageModels: [
        { id: 'google/gemini-test-image', name: 'Gemini Test Image', imageCost: null, completionCostPerMillion: 2, created: 2 },
        { id: 'testvendor/image-b', name: 'Image B', imageCost: 0.04, completionCostPerMillion: null, created: 1 }
      ]
    };
    await inWorker(`new Promise((r) => chrome.storage.local.set({ ${JSON.stringify(CACHE_KEY)}: Object.assign(${JSON.stringify(list)}, { ts: Date.now() }) }, () => chrome.storage.local.set({ abchat_api_key: 'sk-or-test-not-used' }, r)))`);
    // The worker stores the key, as another tab's onboarding screen or Settings field would.
    await checkSoon('a key stored from elsewhere closes the onboarding screen', onboardingUp, (v) => v === false);
    await checkSoon('with a list loaded, the chat select lists it with no notice', selects, (s) => s.chat && s.chat.options.every((o) => !o.disabled) && s.chat.options.some((o) => o.value === 'testvendor/chat-a'));
    await checkSoon('with a list loaded, the image select asks for a choice', selects, (s) => s.image && s.image.value === '' && s.image.selectedText === '-- Choose a model --');
    await wait(UNPICKED_SAVE_SETTLE_MS);
    check('with a list loaded, no image model is picked for the user', (await savedImageModel()) === '', await savedImageModel());
    await checkSoon('with a list loaded, the picker notice is back to its search text', selects, (s) => s.pickerEmpty === 'No matching models');

    // A saved image model the list does not include.
    await inWorker(`new Promise((r) => chrome.storage.local.set({ abchat_selected_image_model: 'retiredvendor/old-image' }, r))`);
    await checkSoon('a saved image model missing from the list is still shown as selected', selects,
      (s) => s.image && s.image.value === 'retiredvendor/old-image' && /not in the current list/.test(s.image.selectedText));

    // The helper model selects, over a list that has the default in it (both settings default to the
    // same model) and the old defaults as ordinary models.
    const helperList = {
      chatModels: [
        { id: 'openai/gpt-6-luna', name: 'OpenAI: GPT-6 Luna', promptCostPerMillion: 0.1, completionCostPerMillion: 0.5, contextLength: 1050000, supportsVision: true },
        { id: 'openai/gpt-4.1-nano', name: 'OpenAI: GPT-4.1 Nano', promptCostPerMillion: 0.1, completionCostPerMillion: 0.4, contextLength: 1047576, supportsVision: true },
        { id: 'openai/gpt-4.1-mini', name: 'OpenAI: GPT-4.1 Mini', promptCostPerMillion: 0.4, completionCostPerMillion: 1.6, contextLength: 1047576, supportsVision: true },
        { id: 'google/gemini-test-flash', name: 'Google: Gemini Test Flash', promptCostPerMillion: 0.075, completionCostPerMillion: 0.3, contextLength: 1048576, supportsVision: true },
        { id: 'testvendor/big-text', name: 'Big Text', promptCostPerMillion: 0.05, completionCostPerMillion: 0.2, contextLength: 1000000, supportsVision: false },
        // Left out of both: too small a window, free, or no fixed price.
        { id: 'testvendor/text-only', name: 'Text Only', promptCostPerMillion: 0.05, completionCostPerMillion: 0.2, contextLength: 131072, supportsVision: false },
        { id: 'testvendor/small-eyes', name: 'Small Eyes', promptCostPerMillion: 0.8, completionCostPerMillion: 4, contextLength: 200000, supportsVision: true },
        { id: 'testvendor/free-one', name: 'Free One', promptCostPerMillion: 0, completionCostPerMillion: 0, contextLength: 32768, supportsVision: false },
        { id: 'testvendor/big-free:free', name: 'Big Free (free)', promptCostPerMillion: 0, completionCostPerMillion: 0, contextLength: 1048576, supportsVision: true },
        { id: 'openrouter/auto', name: 'Auto Router', promptCostPerMillion: -1000000, completionCostPerMillion: -1000000, contextLength: 2000000, supportsVision: true }
      ],
      imageModels: list.imageModels
    };
    const savedHelperModels = () => inWorker(`new Promise((r) => chrome.storage.local.get(['abchat_selected_cheap_model', 'abchat_selected_vision_model'], (v) => r({ cheap: v.abchat_selected_cheap_model, vision: v.abchat_selected_vision_model })))`);
    const pickHelper = (id, value) => chrome.evaluate(page, `(() => {
      const root = document.getElementById('abchat-panel-shadow-host').shadowRoot;
      const sel = root.getElementById(${JSON.stringify(id)});
      sel.value = ${JSON.stringify(value)};
      sel.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
      return sel.value;
    })()`, ctx);
    const valuesOf = (sel) => sel.options.filter((o) => !o.disabled).map((o) => o.value);
    const textOf = (sel, value) => (sel.options.find((o) => o.value === value) || {}).text;
    // Writing the cache alone repaints nothing; a new API key makes the panel read the list again.
    const seedHelperList = (keyForSeed) => inWorker(`new Promise((r) => chrome.storage.local.set({ ${JSON.stringify(CACHE_KEY)}: Object.assign(${JSON.stringify(helperList)}, { ts: Date.now() }) }, () => chrome.storage.local.set({ abchat_api_key: ${JSON.stringify(keyForSeed)} }, r)))`);
    await seedHelperList('sk-or-test-not-used-helpers');
    await checkSoon('the helper select starts on its default line, named with its price and context size', selects,
      (s) => s.cheap && s.cheap.value === '' && s.cheap.selectedText === 'GPT-6 Luna (default) -- $0.10 in, $0.50 out -- 1.1M context');
    await checkSoon('the helper select lists only priced models with at least 1M context, with price and context size', selects,
      (s) => s.cheap && JSON.stringify(valuesOf(s.cheap).slice().sort()) === JSON.stringify(['', 'google/gemini-test-flash', 'openai/gpt-4.1-mini', 'openai/gpt-4.1-nano', 'openai/gpt-6-luna', 'testvendor/big-text'])
        && textOf(s.cheap, 'google/gemini-test-flash') === 'Gemini Test Flash -- $0.075 in, $0.30 out -- 1M context'
        && textOf(s.cheap, 'testvendor/big-text') === 'Big Text -- $0.05 in, $0.20 out -- 1M context');
    await checkSoon('the helper vision select starts on its default line and lists only those of them that take images', selects,
      (s) => s.vision && s.vision.value === '' && s.vision.selectedText === 'GPT-6 Luna (default) -- $0.10 in, $0.50 out -- 1.1M context'
        && JSON.stringify(valuesOf(s.vision).slice().sort()) === JSON.stringify(['', 'google/gemini-test-flash', 'openai/gpt-4.1-mini', 'openai/gpt-4.1-nano', 'openai/gpt-6-luna']));
    check('nothing is saved for either helper model until the user picks one', JSON.stringify(await savedHelperModels()) === '{}', await savedHelperModels());

    await pickHelper('settings-cheap-model-select', 'google/gemini-test-flash');
    await checkSoon('picking a helper model saves it', savedHelperModels, (v) => v.cheap === 'google/gemini-test-flash');
    await checkSoon('the helper select keeps the pick after the storage change repaints it', selects, (s) => s.cheap && s.cheap.value === 'google/gemini-test-flash');
    await pickHelper('settings-vision-model-select', 'google/gemini-test-flash');
    await checkSoon('picking a helper vision model saves it', savedHelperModels, (v) => v.vision === 'google/gemini-test-flash');
    await pickHelper('settings-cheap-model-select', '');
    await checkSoon('picking the default line again saves an empty value, not the default id', savedHelperModels, (v) => v.cheap === '' && v.vision === 'google/gemini-test-flash');
    await inWorker(`new Promise((r) => chrome.storage.local.set({ abchat_selected_cheap_model: 'retiredvendor/old-small' }, r))`);
    await checkSoon('a saved helper model missing from the list is still shown as selected', selects,
      (s) => s.cheap && s.cheap.value === 'retiredvendor/old-small' && s.cheap.selectedText === 'retiredvendor/old-small (not in the current list)');
    await inWorker(`new Promise((r) => chrome.storage.local.set({ abchat_selected_cheap_model: 'testvendor/text-only' }, r))`);
    await checkSoon('a saved helper model under the context floor is still shown, as not in the list', selects,
      (s) => s.cheap && s.cheap.value === 'testvendor/text-only' && s.cheap.selectedText === 'testvendor/text-only (not in the current list)');
    await inWorker(`new Promise((r) => chrome.storage.local.remove(['abchat_selected_cheap_model', 'abchat_selected_vision_model'], r))`);


    // The composer's model picker with a list too long to fit, and the current model near its end.
    // Checked against two earlier versions. Before the picker scrolled, it opened at the top with
    // the current model out of view, and the open and clear checks fail. Once it scrolled but
    // before it took keys, no row was ever highlighted, and the ten checks that need a highlighted
    // row fail. The search check passes against both. It guards against a search starting where
    // the centred list was left.
    const longChatList = [];
    for (let i = 1; i <= 60; i++) {
      longChatList.push({ id: 'testvendor/chat-' + String(i).padStart(2, '0'), name: 'Chat ' + i, promptCostPerMillion: i / 10, completionCostPerMillion: i, supportsVision: true });
    }
    const currentModel = 'testvendor/chat-55';
    await inWorker(`new Promise((r) => chrome.storage.local.set({ ${JSON.stringify(CACHE_KEY)}: { chatModels: ${JSON.stringify(longChatList)}, imageModels: ${JSON.stringify(list.imageModels)}, ts: Date.now() } }, () => chrome.storage.local.set({ abchat_selected_model: ${JSON.stringify(currentModel)} }, r)))`);
    const picker = (action) => chrome.evaluate(page, `(() => {
      const root = document.getElementById('abchat-panel-shadow-host').shadowRoot;
      ${action}
      const listEl = root.getElementById('model-picker-list');
      const item = root.querySelector('.mp-item[data-model-id=${JSON.stringify(currentModel)}]');
      if (!listEl || !item) return { missing: true };
      const lr = listEl.getBoundingClientRect();
      const ir = item.getBoundingClientRect();
      const hl = listEl.querySelector('.mp-item.highlighted');
      const hr = hl ? hl.getBoundingClientRect() : null;
      const search = root.getElementById('model-picker-search');
      const focused = root.activeElement;
      return {
        open: root.getElementById('model-picker-dropdown').classList.contains('open'),
        scrollTop: listEl.scrollTop,
        listHeight: listEl.clientHeight,
        // A pixel of slack for fractional layout. A row scrolled fully to the end of the list can
        // still overhang it by a fraction of a pixel.
        inView: ir.top >= lr.top - 1 && ir.bottom <= lr.bottom + 1,
        offCentre: Math.round(Math.abs((ir.top + ir.bottom) / 2 - (lr.top + lr.bottom) / 2)),
        rowHeight: Math.round(ir.height),
        highlighted: hl ? hl.dataset.modelId : null,
        highlightCount: listEl.querySelectorAll('.mp-item.highlighted').length,
        activeDescendantMatches: !!hl && search.getAttribute('aria-activedescendant') === hl.id,
        highlightInView: !!hr && hr.top >= lr.top - 1 && hr.bottom <= lr.bottom + 1,
        chatModel: root.getElementById('chat-model-select').value,
        focus: focused ? (focused.id || focused.className) : null
      };
    })()`, ctx);
    const press = (key) => `root.getElementById('model-picker-search').dispatchEvent(new KeyboardEvent('keydown', { key: '${key}', bubbles: true, composed: true, cancelable: true }));`;
    const highlightedAt = (state, id) => state.open && state.highlighted === id && state.highlightCount === 1 && state.activeDescendantMatches && state.highlightInView;
    // The long list is in once the picker has a row for the current model and the composer has it selected.
    await waitUntil(() => picker(''), (state) => !state.missing && state.chatModel === currentModel);
    const opened = await picker(`root.getElementById('model-picker-btn').click();`);
    check('the model picker opens with the current model centred in view and highlighted',
      opened.open && opened.scrollTop > 0 && opened.inView && opened.offCentre <= opened.rowHeight && highlightedAt(opened, currentModel), opened);
    const searched = await picker(`const s = root.getElementById('model-picker-search'); s.value = 'chat'; s.dispatchEvent(new Event('input', { bubbles: true }));`);
    check('a search in the model picker starts at the top of the results', searched.open && searched.scrollTop === 0, searched);
    const cleared = await picker(`root.querySelector('.mp-search-clear').click();`);
    check('clearing the search goes back to the current model', cleared.open && cleared.inView && cleared.offCentre <= cleared.rowHeight && highlightedAt(cleared, currentModel), cleared);

    // Keys, pressed in the search box, which keeps focus while the picker is open.
    const down = await picker(press('ArrowDown'));
    check('Down moves the highlight to the next model', highlightedAt(down, 'testvendor/chat-56'), down);
    const up = await picker(press('ArrowUp') + press('ArrowUp'));
    check('Up moves the highlight to the previous model', highlightedAt(up, 'testvendor/chat-54'), up);
    const pagedTwice = await picker(press('PageDown') + press('PageDown'));
    check('Page Down moves a listful and stops at the last model', highlightedAt(pagedTwice, 'testvendor/chat-60'), pagedTwice);
    const wrapped = await picker(press('ArrowDown'));
    check('Down on the last model wraps to the first, scrolled into view', highlightedAt(wrapped, 'testvendor/chat-01'), wrapped);
    const hovered = await picker(`root.querySelector('.mp-item[data-model-id="testvendor/chat-03"]').dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 7, clientY: 7 }));`);
    check('moving the pointer over a row moves the same highlight', highlightedAt(hovered, 'testvendor/chat-03'), hovered);
    const narrowed = await picker(`const s = root.getElementById('model-picker-search'); s.value = 'chat 1'; s.dispatchEvent(new Event('input', { bubbles: true }));`);
    check('a search highlights its first result', highlightedAt(narrowed, 'testvendor/chat-01'), narrowed);
    const chosen = await picker(press('ArrowUp') + press('Enter'));
    check('Enter picks the highlighted model, closes the picker and returns to the message box',
      !chosen.open && chosen.chatModel === 'testvendor/chat-19' && chosen.focus === 'chat-textarea', chosen);
    const escaped = await picker(`root.getElementById('model-picker-btn').click();` + press('Escape'));
    check('Esc closes the picker without changing the model and returns focus to its button',
      !escaped.open && escaped.chatModel === 'testvendor/chat-19' && escaped.focus === 'model-picker-btn', escaped);

    // The list cannot load: no cache, and the fetch fails.
    await chrome.evaluate(page, `(() => { globalThis.ABChatAgent.client.fetchRawModels = async () => { throw new Error('offline'); }; return true; })()`, ctx);
    await inWorker(`new Promise((r) => chrome.storage.local.remove(${JSON.stringify(CACHE_KEY)}, () => chrome.storage.local.set({ abchat_selected_model: 'testvendor/saved-chat' }, r)))`);
    await checkSoon('when the list cannot load, the chat select says so and keeps the saved chat model', selects,
      (s) => s.chat && s.chat.options[0].disabled && s.chat.options[0].text === LOAD_FAILED_TEXT && s.chat.value === 'testvendor/saved-chat');
    await checkSoon('when the list cannot load, the image select keeps the saved image model', selects,
      (s) => s.image && s.image.options[0].text === LOAD_FAILED_TEXT && s.image.value === 'retiredvendor/old-image');

    // "Keep Claude's prompt cache for an hour", in the same settings section: on with nothing
    // stored, a change saves it to the synced settings, and a change from another tab repaints it.
    // Fails against the code before the setting, where the toggle does not exist.
    const longCache = () => chrome.evaluate(page, `(() => {
      const root = document.getElementById('abchat-panel-shadow-host').shadowRoot;
      const toggle = root.getElementById('settings-long-prompt-cache-toggle');
      return toggle ? { checked: toggle.checked } : null;
    })()`, ctx);
    const storedLongCache = () => inWorker(`new Promise((r) => chrome.storage.sync.get('abchatSettings', (v) => r(v.abchatSettings && 'longPromptCache' in v.abchatSettings ? v.abchatSettings.longPromptCache : 'unset')))`);
    await checkSoon('the hour-long prompt cache toggle is on when nothing is stored', longCache, (x) => !!x && x.checked === true);
    await chrome.evaluate(page, `(() => {
      const toggle = document.getElementById('abchat-panel-shadow-host').shadowRoot.getElementById('settings-long-prompt-cache-toggle');
      toggle.checked = false;
      toggle.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`, ctx);
    await checkSoon('turning the toggle off saves longPromptCache: false', storedLongCache, (x) => x === false);
    await inWorker(`new Promise((r) => chrome.storage.sync.get('abchatSettings', (v) => chrome.storage.sync.set({ abchatSettings: Object.assign({}, v.abchatSettings, { longPromptCache: true }) }, r)))`);
    await checkSoon('turning it on in another tab repaints the toggle here', longCache, (x) => !!x && x.checked === true);
    // The rows in the settings view. A select sizes itself to its longest option, so a long helper
    // line must not push the row past the panel or squeeze its label to nothing.
    const { setMode, inPanel, setViewport } = panelHelpers(ext, page);
    // Settings opens from the header's gear button, which is not one of the panel tabs.
    const openSettings = () => checkSoon('the settings view opens', () => inPanel(`
      const view = root.getElementById('view-settings');
      if (view && view.classList.contains('hidden')) root.querySelector('.ctrl-btn[data-action="set-tab"][data-tab="settings"]').click();
      await sleep(50);
      return !!view && !view.classList.contains('hidden') && view.getBoundingClientRect().width > 0;`), (v) => v === true);
    const shoot = async (name) => {
      if (!process.env.ABCHAT_TEST_SHOTS) return;
      const shot = await chrome.send('Page.captureScreenshot', { format: 'png' }, page);
      if (shot.result && shot.result.data) writeFileSync(join(process.env.ABCHAT_TEST_SHOTS, name), Buffer.from(shot.result.data, 'base64'));
    };
    const helperRows = () => chrome.evaluate(page, `(() => {
      const root = document.getElementById('abchat-panel-shadow-host').shadowRoot;
      const sel = root.getElementById('settings-cheap-model-select');
      sel.closest('.stg-section').scrollIntoView({ block: 'start' });
      return ['settings-cheap-model-select', 'settings-vision-model-select'].map((id) => {
        const select = root.getElementById(id);
        const row = select.closest('.stg-row');
        const label = row.querySelector('.stg-label');
        const r = row.getBoundingClientRect();
        const sr = select.getBoundingClientRect();
        const lr = label.getBoundingClientRect();
        return { id, rowWidth: Math.round(r.width), selectLeft: Math.round(sr.left - r.left), selectRight: Math.round(sr.right - r.left), selectWidth: Math.round(sr.width), labelWidth: Math.round(lr.width), rowScroll: row.scrollWidth - row.clientWidth, onScreen: sr.left >= 0 && sr.right <= innerWidth, innerWidth };
      });
    })()`, ctx);
    const rowsFit = (rows) => Array.isArray(rows) && rows.every((r) => r.selectRight <= r.rowWidth && r.rowScroll <= 0 && r.labelWidth >= Math.min(200, r.rowWidth * 0.4) && r.selectWidth >= 120);
    // Last, since switching modes and tabs leaves the composer's model picker out of view.
    await seedHelperList('sk-or-test-not-used-layout');
    await checkSoon('the helper list is back for the layout checks', selects, (s) => s.cheap && s.cheap.options.length > 4);
    check('the onboarding screen is still closed for the layout checks', (await onboardingUp()) === false);
    const fitsInRow = (rows) => Array.isArray(rows) && rows.every((r) => r.selectRight <= r.rowWidth && r.rowScroll <= 0 && r.onScreen);
    await setMode('expanded');
    await openSettings();
    await checkSoon('in expanded mode, both helper rows fit, with room for the label', helperRows, (rows) => rowsFit(rows) && fitsInRow(rows));
    await shoot('helper-models-expanded-settings.png');
    // A native dropdown does not draw in a headless screenshot, so the vision list is shown as a
    // list box for the picture only.
    if (process.env.ABCHAT_TEST_SHOTS) {
      await inPanel(`const sel = root.getElementById('settings-vision-model-select'); sel.size = 8; return 1;`);
      await shoot('helper-vision-list-staged.png');
      await inPanel(`const sel = root.getElementById('settings-vision-model-select'); sel.removeAttribute('size'); return 1;`);
    }
    await setMode('reduced');
    await openSettings();
    await checkSoon('in reduced mode, both helper rows fit inside the panel', helperRows, fitsInRow);
    await shoot('helper-models-reduced-settings.png');
    await setViewport(390, 844);
    await checkSoon('at phone width in reduced mode, both helper selects stay inside their rows and on screen', helperRows, fitsInRow);
    await shoot('helper-models-phone-settings.png');
    await inWorker(`new Promise((r) => chrome.storage.local.remove(['abchat_selected_cheap_model', 'abchat_selected_vision_model'], r))`);
    return checks;
  } finally {
    await chrome.close();
  }
}
