// The composer's bottom row at every panel width, with the real extension and a chat whose token
// counter has text. The mic and send buttons always stay in the row. The token counter only takes
// the space the model picker leaves over and is shown whole or not at all, so it gives way before
// the picker shrinks; the picker then shrinks to no less than 100px. Also checks the tasks filter
// row at the same widths, since it shares the squeeze.
//
// Checked against the code before this change, where 5 of the 16 checks fail. Against this change
// with the counter styled inline as before, 5 fail, among them the counter giving way first and
// send staying in the row. Without min-width: 0 on .input-left, 3 fail, the picker holding at 147px
// and pushing the row past its edge. With the picker's floor set to 0, the 200px row and the short
// name fail, at 88px and 67px. Removing the floor rule entirely is not the same test: .model-wrap
// then keeps its automatic minimum, the full name's width, and the picker never shrinks.
//
// It also sends a message after a reply that made two images, one the agent loop showed the model
// and one whose pictures the provider refused, and checks that only the second is attached. With
// the shown check in panel/panelGeneratedFiles.js turned off (every shown image attached, as
// before), that check fails with both images attached.
//
// The reasoning effort control is measured the same way, on a chat whose model lists levels: the
// row at every width down to 300px, the menu, the model-switch rule, and the level going with the
// run and staying with its chat. Run against the code before the control, 18 of its 19 checks fail;
// the one that passes checks the control is hidden on a chat whose model lists no levels.
//
// A model not listed as reasoning by default (Claude Haiku 5.5, which thinks with nothing sent) is
// checked too: the control shows Default, Off and Medium are picks that change it, and the model
// list's tooltip claims no default. Against the code that took Off as such a model's default, 6 of
// those 7 checks fail; the one that passes checks the first model's default after switching back.
// There the control read Off while the model thought, and an Off pick stored nothing. The model
// list's brain mark and Reasoning filter are checked on the same models: against the rule that used
// the listing's on-by-default flag alone, both checks fail, with Haiku 5.5 unmarked and filtered out.
//
// Last, a level picked in a new chat goes with that chat's first message. Against the send path
// that did not restore the level after selecting the chat it creates, 3 of those 5 checks fail: the
// run started with no level, the control fell back to Off, and the chat was saved with none.
//
// A model whose own default is Max (GLM 5.4's listing) starts at High. Against the module before
// that cap, 7 of those 9 checks fail: the control showed Max as the default, the menu ticked Max,
// the tooltip named only Max, and the run start carried no level to send. The two that pass check
// the first model after switching back and that the chat is saved with no level, which the old
// code also did.
//
// In a wide expanded panel a reply's paragraphs, lists and headings stop at 750px, while its table,
// code block and image, the message list and the composer use the whole chat column. A streaming
// reply's paragraph stops at 750px too. Against the earlier 80ch cap on the message list and the
// composer, 3 of these 5 checks fail, everything held to 705px. With no prose cap, the paragraph and
// streaming checks fail at 950px. With the image paragraph capped too, the image check fails at
// 750px. Without the streaming rule, the streaming check fails at 950px. With the whole reply
// capped at 750px, the paragraph check fails, since the reply itself is no wider than 750px.
import { createRequire } from 'node:module';
import { waitUntil } from '../lib/cdp.mjs';
import { checkList, startWithExtension } from '../lib/extension.mjs';
import { DEFAULT_MODEL, MODEL_CACHE_KEY, openPage, panelHelpers, prepareExtension, togglePanel, waitForPanelReady } from '../lib/panelPage.mjs';

// The texts the agent loop writes into an image's result, taken from the loop's own rules so this
// check does not lean on the panel's copy.
const fileViewRules = createRequire(import.meta.url)('../../../agent/fileViewRules.js');

export async function run({ extPath, urls }) {
  const pageUrl = urls.qa;
  const { checks, check, checkSoon } = checkList();
  const ext = await startWithExtension(extPath, { windowSize: '1600,1000' });
  const { chrome } = ext;
  try {
    const worker = await prepareExtension(ext);
    const chatId = await chrome.evaluate(worker, `(async () => {
      const repo = ABChatShared.panelDataRepo;
      const chat = await repo.createChat({ title: 'Counter test', type: 'chat' });
      await repo.createMessage(chat.id, { role: 'user', content: 'hi', md: 'hi' }, { touchChat: false });
      await repo.createMessage(chat.id, { role: 'assistant', content: 'hello', md: 'hello', usageTotalTokens: 123456, usagePromptTokens: 120000, usageCompletionTokens: 3456, usageCost: 0.01234 }, { touchChat: true });
      return chat.id;
    })()`);
    // A chat whose user message was sent with Deep research, saved through the repo so the field
    // has to survive its normalizer, then the panel's copy of the message.
    const researchChatId = await chrome.evaluate(worker, `(async () => {
      const repo = ABChatShared.panelDataRepo;
      const chat = await repo.createChat({ title: 'Research marker', type: 'chat' });
      await repo.createMessage(chat.id, { role: 'user', content: 'compare heat pumps', md: 'compare heat pumps', research: true }, { touchChat: false });
      await repo.createMessage(chat.id, { role: 'assistant', content: 'answer', md: 'answer', searchSources: [
        { url: 'https://a.example/read-one', title: 'Read one', read: true },
        { url: 'https://b.example/hit', title: 'Search hit', read: false },
        { url: 'https://c.example/read-two', title: 'Read two', read: true }
      ] }, { touchChat: false });
      await repo.createMessage(chat.id, { role: 'user', content: 'a plain question', md: 'a plain question' }, { touchChat: false });
      await repo.createMessage(chat.id, { role: 'assistant', content: 'plain answer', md: 'plain answer', searchSources: [
        { url: 'https://d.example/one', title: 'Plain hit one' },
        { url: 'https://e.example/two', title: 'Plain hit two' }
      ] }, { touchChat: false });
      return chat.id;
    })()`);
    // A reply that made two images. The agent loop showed the model the first; the provider refused
    // the pictures for the second, so the model never saw it.
    const imageChat = await chrome.evaluate(worker, `(async () => {
      const repo = ABChatShared.panelDataRepo;
      const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
      const seen = await repo.createAttachmentBlob({ name: 'generated-image', kind: 'generated_image', mimeType: 'image/png', dataUrl: png, size: png.length });
      const unseen = await repo.createAttachmentBlob({ name: 'generated-image', kind: 'generated_image', mimeType: 'image/png', dataUrl: png, size: png.length });
      const chat = await repo.createChat({ title: 'Image look', type: 'chat' });
      const add = (m) => repo.createMessage(chat.id, m, { touchChat: false });
      await add({ role: 'user', content: 'draw a lighthouse and a boat', md: 'draw a lighthouse and a boat' });
      await add({ role: 'assistant', content: '', md: '', tool_calls: [
        { id: 'img_seen', type: 'function', function: { name: 'generate_image', arguments: '{}' } },
        { id: 'img_unseen', type: 'function', function: { name: 'generate_image', arguments: '{}' } }
      ] });
      await add({ role: 'tool', tool_call_id: 'img_seen', content: JSON.stringify({ ok: true, prompt: 'a lighthouse', aspect_ratio: '1:1', pictures: ${JSON.stringify(fileViewRules.PICTURE_STATES.shown)} }) });
      await add({ role: 'tool', tool_call_id: 'img_unseen', content: JSON.stringify({ ok: true, prompt: 'a boat', aspect_ratio: '1:1', pictures: ${JSON.stringify(fileViewRules.PICTURE_STATES.refused)} }) });
      await add({ role: 'assistant', content: '', md: '![Generated image](__blob:' + seen.id + '__)', displayOnly: true, tool_call_id: 'img_seen' });
      await add({ role: 'assistant', content: '', md: '![Generated image](__blob:' + unseen.id + '__)', displayOnly: true, tool_call_id: 'img_unseen' });
      await add({ role: 'assistant', content: 'Here are both pictures.', md: 'Here are both pictures.' });
      return { chatId: chat.id, seen: seen.id, unseen: unseen.id };
    })()`);
    // A reasoning model with levels to choose from, added to the seeded list, and a chat that uses it.
    // The default model lists none, so the effort control stays hidden in the checks before its own.
    const REASONING_MODEL = { id: 'anthropic/claude-opus-5.5', name: 'Anthropic: Claude Opus 5.5', promptCostPerMillion: 5, completionCostPerMillion: 25, contextLength: 1000000, supportsVision: true, canReason: true, reasoningMandatory: true, reasoningDefaultOn: true, reasoningDefaultEffort: 'high', supportedEfforts: ['max', 'xhigh', 'high', 'medium', 'low'] };
    // Off by default, as OpenRouter lists it: not mandatory, no default_enabled, and a default_effort
    // that applies only once reasoning is turned on.
    const OFF_BY_DEFAULT_MODEL = { id: 'anthropic/claude-haiku-5.5', name: 'Anthropic: Claude Haiku 5.5', promptCostPerMillion: 0.1, completionCostPerMillion: 0.5, contextLength: 1000000, supportsVision: true, canReason: true, reasoningMandatory: false, reasoningDefaultOn: false, reasoningDefaultEffort: 'medium', supportedEfforts: ['max', 'xhigh', 'high', 'medium', 'low', 'none'] };
    // Listed with Max as its default, as GLM 5.4 is. A chat on it starts at High and sends High.
    const CAPPED_MODEL = { id: 'z-ai/glm-5.4', name: 'Z.ai: GLM 5.4', promptCostPerMillion: 0.6, completionCostPerMillion: 2.2, contextLength: 200000, supportsVision: false, canReason: true, reasoningMandatory: false, reasoningDefaultOn: true, reasoningDefaultEffort: 'max', supportedEfforts: ['max', 'high', 'low'] };
    await chrome.evaluate(worker, `new Promise((r) => chrome.storage.local.get(${JSON.stringify(MODEL_CACHE_KEY)}, (o) => { const e = o[${JSON.stringify(MODEL_CACHE_KEY)}]; e.chatModels.push(${JSON.stringify(REASONING_MODEL)}, ${JSON.stringify(OFF_BY_DEFAULT_MODEL)}, ${JSON.stringify(CAPPED_MODEL)}); chrome.storage.local.set({ ${JSON.stringify(MODEL_CACHE_KEY)}: e }, r); }))`);
    const effortChatId = await chrome.evaluate(worker, `(async () => {
      const repo = ABChatShared.panelDataRepo;
      const chat = await repo.createChat({ title: 'Effort test', type: 'chat', lastModel: ${JSON.stringify(REASONING_MODEL.id)} });
      await repo.createMessage(chat.id, { role: 'user', content: 'plan my week', md: 'plan my week' }, { touchChat: false });
      await repo.createMessage(chat.id, { role: 'assistant', content: 'a plan', md: 'a plan' }, { touchChat: false });
      return chat.id;
    })()`);
    // A reply with a long paragraph, a list, a heading, a table, a code block and an image 1400px
    // wide, for the prose width checks.
    const WIDE_SVG = 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1400" height="40"><rect width="1400" height="40" fill="#8aa"/></svg>').toString('base64');
    const LONG_LINE = 'A heat pump moves heat rather than making it, which is why its efficiency is quoted as a coefficient of performance instead of a percentage, and why that ratio falls as the outdoor air gets colder.';
    const PROSE_MD = ['## ' + LONG_LINE, '', LONG_LINE + ' ' + LONG_LINE, '', '- ' + LONG_LINE, '- short item', '',
      '| Option | Install cost | Yearly running cost | Lifespan |', '|---|---|---|---|', '| Air source heat pump | $9,000 to $14,000 | $900 | 15 to 20 years |', '',
      '```js', 'const yearlySaving = (gasCost - heatPumpCost) * years;', '```', '', '![wide](' + WIDE_SVG + ')'].join('\n');
    const proseChatId = await chrome.evaluate(worker, `(async () => {
      const repo = ABChatShared.panelDataRepo;
      const chat = await repo.createChat({ title: 'Prose width', type: 'chat' });
      await repo.createMessage(chat.id, { role: 'user', content: 'compare them', md: 'compare them' }, { touchChat: false });
      await repo.createMessage(chat.id, { role: 'assistant', content: ${JSON.stringify(PROSE_MD)}, md: ${JSON.stringify(PROSE_MD)} }, { touchChat: false });
      return chat.id;
    })()`);
    const page = await openPage(ext, pageUrl);
    await togglePanel(ext, pageUrl);
    await waitForPanelReady(ext, page);
    const { inPanel, setViewport, setMode, showTab, clickWhenPresent, mouseClick } = panelHelpers(ext, page);

    // The chat is open once its messages have loaded and the token counter shows their share of
    // the model's context, which needs the model list too.
    const chatShown = () => inPanel(`const c = root.getElementById('abchat-token-counter'); return { counter: c ? c.textContent : '', main: vis('#chat-main') };`);
    const chatLoaded = (x) => x.main === true && x.counter.indexOf('(12%)') !== -1;
    const openChat = async () => {
      await clickWhenPresent(`[data-action="select-chat"][data-chat-id="${chatId}"]`, 'test chat');
      return waitUntil(chatShown, chatLoaded);
    };
    // The counter's text is shown when it sits on the counter's one visible line; hidden text has
    // wrapped below it. Its box being narrower than the text while shown would mean it is cut.
    const row = () => inPanel(`const ib = root.querySelector('.input-bottom'); const ibr = ib.getBoundingClientRect(); const c = root.getElementById('abchat-token-counter'); const pick = root.getElementById('model-picker-btn').getBoundingClientRect(); const send = root.querySelector('.send-btn').getBoundingClientRect(); const mic = root.getElementById('voice-input-btn').getBoundingClientRect(); const label = root.getElementById('model-picker-label'); const main = root.getElementById('chat-main').getBoundingClientRect(); const panel = root.querySelector('.panel').getBoundingClientRect();
      let counter = null;
      if (c) { const cr = c.getBoundingClientRect(); const range = document.createRange(); range.selectNodeContents(c); const tr = range.getBoundingClientRect(); counter = { text: c.textContent, boxW: Math.round(cr.width), textW: Math.round(tr.width), shown: tr.width > 0 && tr.top >= cr.top - 0.5 && tr.bottom <= cr.bottom + 0.5 }; }
      return { vw: innerWidth, narrow: host.classList.contains('layout-narrow'), panelW: Math.round(panel.width), mainW: Math.round(main.width), rowW: Math.round(ibr.width), pickW: Math.round(pick.width), truncated: label.scrollWidth > label.clientWidth, pickInside: pick.left >= ibr.left - 0.5 && pick.right <= mic.left, sendInside: send.right <= ibr.right + 0.5 && send.left >= pick.right, overflow: ib.scrollWidth > ib.clientWidth + 1, counter };`);
    const counterOk = (r) => !r.counter || !r.counter.shown || r.counter.boxW >= r.counter.textW - 1;
    const effort = () => inPanel(`const btn = root.getElementById('effort-btn'); const menu = root.getElementById('effort-menu'); const ibEl = root.querySelector('.input-bottom'); const ib = ibEl.getBoundingClientRect(); const pick = root.getElementById('model-picker-btn').getBoundingClientRect(); const mic = root.getElementById('voice-input-btn').getBoundingClientRect(); const send = root.querySelector('.send-btn').getBoundingClientRect(); const b = btn.getBoundingClientRect(); const panel = root.querySelector('.panel').getBoundingClientRect(); const m = menu.getBoundingClientRect(); const lab = root.getElementById('model-picker-label');
      return { truncated: lab.scrollWidth > lab.clientWidth, shown: vis('#effort-wrap') === true, wide: vis('#effort-label') === true, label: root.getElementById('effort-label').textContent, title: btn.title, changed: btn.classList.contains('is-changed'), icon: root.getElementById('effort-icon-slot').dataset.icon, btnW: Math.round(b.width), btnH: Math.round(b.height), panelW: Math.round(panel.width), rowW: Math.round(ib.width), pickW: Math.round(pick.width), between: b.left >= pick.right - 0.5 && b.right <= mic.left + 0.5, sendInside: send.right <= ib.right + 0.5, overflow: ibEl.scrollWidth > ibEl.clientWidth + 1, menuOpen: menu.classList.contains('open'), menuInPanel: m.left >= panel.left - 0.5 && m.right <= panel.right + 0.5,
        rows: Array.from(root.querySelectorAll('#effort-menu-items .effort-item')).map((e) => (e.getAttribute('aria-checked') === 'true' ? '* ' : '') + e.querySelector('.effort-item-label').textContent + (e.querySelector('.effort-item-default') ? ' (default)' : '')),
        model: root.getElementById('chat-model-select').value };`);
    const pickModel = async (modelId) => {
      await mouseClick('#model-picker-btn');
      await clickWhenPresent(`[data-action="select-model"][data-model-id="${modelId}"]`, 'model ' + modelId);
    };
    // Widths in the open reply, plus a streaming reply's paragraph, staged in the message list
    // and removed again.
    const prose = () => inPanel(`const main = root.getElementById('chat-main').getBoundingClientRect(); const list = root.getElementById('chat-messages-content'); const comp = root.querySelector('.chat-input-area').getBoundingClientRect(); const text = root.querySelector('#chat-messages-content .msg-bubble.asst .msg-text');
      const w = (sel) => { const el = text && text.querySelector(sel); return el ? Math.round(el.getBoundingClientRect().width) : -1; };
      const live = document.createElement('div'); live.className = 'msg-wrap'; live.innerHTML = '<div class="msg-bubble asst"><div class="abchat-lt-text"><p>' + 'streamed words '.repeat(80) + '</p></div></div>'; list.appendChild(live); const liveP = Math.round(live.querySelector('p').getBoundingClientRect().width); live.remove();
      const img = text && text.querySelector('img');
      return { mainW: Math.round(main.width), listW: Math.round(list.getBoundingClientRect().width), compW: Math.round(comp.width), textW: text ? Math.round(text.getBoundingClientRect().width) : -1, p: w(':scope > p:not(:has(img))'), ul: w(':scope > ul'), h2: w(':scope > h2'), table: w(':scope > table'), code: w(':scope > .code-block-wrapper'), img: img ? Math.round(img.getBoundingClientRect().width) : -1, liveP };`);
    const tasksRow = async () => {
      await showTab('tasks');
      const out = await inPanel(`const m = root.querySelector('.tasks-main').getBoundingClientRect(); const f = root.querySelector('.tasks-row1 .filter-tabs').getBoundingClientRect(); const n = root.querySelector('.tasks-row1 .sec-btn').getBoundingClientRect(); return { mainR: Math.round(m.right), filterR: Math.round(f.right), wrapped: f.top > n.bottom - 1 };`);
      await showTab('chats');
      return out;
    };

    await setMode('reduced');
    const opened = await openChat();
    check('the test chat opens', chatLoaded(opened), opened);
    let r = await checkSoon('600px panel: the counter is shown whole and the picker is not truncated', row,
      (x) => x.counter && x.counter.shown && x.counter.text.length > 5 && !x.truncated && x.sendInside && !x.overflow);
    const naturalPickW = r.pickW;

    // Layout follows a resize at once, and setViewport returns after the page has handled it.
    const sweep = [];
    for (const width of [520, 470, 440, 420, 400, 380, 360, 336, 320]) {
      await setViewport(width);
      sweep.push(await row());
    }
    check('narrowing the panel to 300px: mic and send stay in the row', sweep.every((x) => x.sendInside && !x.overflow), sweep.filter((x) => !x.sendInside || x.overflow));
    check('narrowing the panel to 300px: the picker never drops below 100px', sweep.every((x) => x.pickW >= 100 && x.pickInside), sweep.map((x) => x.pickW));
    check('narrowing the panel to 300px: the counter is shown whole or hidden, never cut', sweep.every(counterOk), sweep.map((x) => x.counter));
    const hiddenCounter = sweep.find((x) => x.counter && !x.counter.shown);
    const shrunkBesideCounter = sweep.find((x) => x.counter && x.counter.shown && x.pickW < naturalPickW - 1);
    check('the counter gives way before the picker shrinks', !!hiddenCounter && !shrunkBesideCounter, { naturalPickW, hiddenCounter, shrunkBesideCounter });
    const floor = sweep[sweep.length - 1];
    check('300px panel: the picker label truncates instead of pushing send out', floor.panelW === 300 && floor.truncated && floor.sendInside, floor);

    // The 300px panel never squeezes the picker this far, so force a narrow row. Reading a box
    // lays the row out again, so no wait is needed after each change.
    await setViewport(1600, 1000);
    const forced = await inPanel(`const ib = root.querySelector('.input-bottom'); ib.style.width = '200px'; const w = Math.round(root.getElementById('model-picker-btn').getBoundingClientRect().width); ib.style.width = ''; return w;`);
    check('a 200px row: the picker holds at 100px', forced === 100, forced);
    const shortName = await inPanel(`const lab = root.getElementById('model-picker-label'); const before = lab.textContent; lab.textContent = 'GPT-5'; const b = root.getElementById('model-picker-btn').getBoundingClientRect(); const chev = root.querySelector('#model-picker-btn svg').getBoundingClientRect(); const out = { btnW: Math.round(b.width), chevronToEdge: Math.round(b.right - chev.right) }; lab.textContent = before; return out;`);
    check('a short model name: the picker fills its 100px with the arrow at the right edge', shortName.btnW === 100 && shortName.chevronToEdge <= 9, shortName);

    // Deep research. The "+" menu turns it on, a chip above the message box shows it and turns it
    // off, and the bottom row is laid out the same with it on as with it off, at every width.
    const draftKey = 'abchat_input_draft_sync:' + chatId;
    const research = () => inPanel(`const chip = root.getElementById('composer-research-chip'); const item = root.getElementById('ap-research-item'); const ta = root.querySelector('.chat-textarea').getBoundingClientRect(); const c = root.querySelector('.composer-research-chip').getBoundingClientRect();
      const stored = await new Promise((r) => chrome.storage.local.get(${JSON.stringify(draftKey)}, (o) => r(o && o[${JSON.stringify(draftKey)}])));
      return { shown: vis('#composer-research-chip') === true, pressed: item.getAttribute('aria-pressed'), menuOpen: root.getElementById('attach-picker').classList.contains('open'), chipInside: c.left >= ta.left - 0.5 && c.right <= ta.right + 0.5, chipH: Math.round(c.height), stored: stored ? stored.research === true : null };`);
    const offAt600 = await row();
    const startOff = await research();
    check('Deep research starts off: no chip, menu item not pressed', !startOff.shown && startOff.pressed === 'false', startOff);
    await mouseClick('#attach-btn');
    await checkSoon('the "+" menu opens with Deep research in it', () => inPanel(`return { open: root.getElementById('attach-picker').classList.contains('open'), item: vis('#ap-research-item') };`), (x) => x.open && x.item === true);
    await mouseClick('#ap-research-item');
    const on = await checkSoon('choosing Deep research shows the chip, presses the item, closes the menu and saves it in the draft', research,
      (x) => x.shown && x.pressed === 'true' && !x.menuOpen && x.stored === true);
    check('the chip is one chip high and sits inside the composer', on.chipH <= 28 && on.chipInside, on);
    const onAt600 = await row();
    check('600px panel: the bottom row is the same with Deep research on', onAt600.pickW === offAt600.pickW && onAt600.sendInside && !onAt600.overflow, { offAt600, onAt600 });
    const sweepOn = [];
    for (const width of [520, 470, 440, 420, 400, 380, 360, 336, 320]) {
      await setViewport(width);
      sweepOn.push({ row: await row(), chip: await research() });
    }
    check('narrowing to 300px with Deep research on: the picker is as wide as with it off, and mic and send stay in the row',
      sweepOn.every((x, i) => x.row.pickW === sweep[i].pickW && x.row.sendInside && !x.row.overflow), sweepOn.map((x, i) => [sweep[i].pickW, x.row.pickW]));
    check('narrowing to 300px: the Deep research chip stays whole inside the composer', sweepOn.every((x) => x.chip.shown && x.chip.chipInside && x.chip.chipH <= 28), sweepOn.map((x) => x.chip));
    await setViewport(1600, 1000);
    await mouseClick('.composer-research-chip-off');
    await checkSoon('the chip\'s close button turns Deep research off and saves that', research, (x) => !x.shown && x.pressed === 'false' && x.stored === false);

    await clickWhenPresent(`[data-action="select-chat"][data-chat-id="${researchChatId}"]`, 'research chat');
    await checkSoon('a message saved with research: true shows the Deep research marker', () => inPanel(`const m = root.querySelector('.user-msg .m-chip-research'); return m ? m.textContent.trim() : '';`), (x) => x === 'Deep research');
    // The read flag has to survive the worker's normalizer and the panel's copy of the message. Run
    // against the list before it had groups, this failed with no labels on the first reply.
    await checkSoon('a reply that read pages lists them before the search hits, under labels, and a reply that read none keeps one list', () => inPanel(`return Array.from(root.querySelectorAll('.msg-sources')).map((w) => ({
        toggle: w.querySelector('.msg-sources-toggle').textContent.replace(/^\\S+\\s*/, ''),
        items: Array.from(w.querySelectorAll('.msg-sources-group-label, .msg-source-link')).map((e) => (e.classList.contains('msg-sources-group-label') ? '# ' : '') + e.textContent.trim())
      }));`),
      (x) => JSON.stringify(x) === JSON.stringify([
        { toggle: 'Sources (3)', items: ['# Pages read (2)', 'Read one', 'Read two', '# Cited in search summaries (1)', 'Search hit'] },
        { toggle: 'Sources (2)', items: ['Plain hit one', 'Plain hit two'] }
      ]));

    // Deep research with attachments, down to the 300px floor. The draft is written while another
    // chat is open, so opening the chat loads it on mount. The attachments must be laid out exactly
    // as they are with the switch off: same row width, same chip heights. The first version of this
    // change put the chip beside them in one line, which left them 87px at 300px, wrapped each
    // label a word per line and ran the row under the copy button. Run against it, the layout
    // conditions of the first check below failed at 600px and at 300px.
    // The long page chip wraps to two lines at 300px with the switch off too, so "one line high"
    // would test something this change does not touch.
    await inPanel(`const now = Date.now(); await new Promise((r) => chrome.storage.local.set({ ${JSON.stringify(draftKey)}: { text: 'q', research: true, chips: [
      { type: 'page', label: 'Heat pump running costs explained', content: 'x', pageUrl: 'https://www.example.org/heat-pumps', pageTitle: 'Heat pumps' },
      { type: 'paste', label: 'Pasted tariff table', content: 'x' }
    ], chatScope: '${chatId}', sourceId: 'composer-test', revision: 1, version: 'composer-test:1:' + now, updatedAt: now, cleared: false, clearedThroughUpdatedAt: 0 } }, r)); return 1;`);
    await openChat();
    await checkSoon('the staged draft loads with Deep research on and two attachments', () => inPanel(`return { n: root.querySelectorAll('.input-chips-row .ic').length, on: vis('#composer-research-chip') === true };`), (x) => x.n === 2 && x.on);
    const attachRow = () => inPanel(`const bar = root.querySelector('.input-chips-bar'); const row = root.querySelector('.input-chips-row').getBoundingClientRect(); const chip = root.querySelector('.composer-research-chip').getBoundingClientRect(); const copy = root.querySelector('.chips-copy-btn').getBoundingClientRect(); const ta = root.querySelector('.chat-textarea').getBoundingClientRect(); const chips = Array.from(root.querySelectorAll('.input-chips-row .ic')).map((c) => Math.round(c.getBoundingClientRect().height));
      return { barOverflow: bar.scrollWidth > bar.clientWidth + 1, rowW: Math.round(row.width), taW: Math.round(ta.width), chipAboveRow: chip.bottom <= row.top + 0.5, copyBesideRow: copy.left >= row.right - 0.5 && copy.right <= ta.right + 0.5 && Math.abs(copy.top - row.top) < 1, chipHeights: chips };`);
    const attachWidths = [1600, 520, 400, 320];
    const attachOn = [];
    for (const width of attachWidths) {
      await setViewport(width);
      attachOn.push(await attachRow());
    }
    await setViewport(1600, 1000);
    await mouseClick('.composer-research-chip-off');
    await checkSoon('the chip\'s close button turns Deep research off with attachments present', research, (x) => !x.shown);
    const attachOff = [];
    for (const width of attachWidths) {
      await setViewport(width);
      attachOff.push(await attachRow());
    }
    check('Deep research with attachments, 600px down to 300px: the chip has its own line, the copy button stays beside the attachments, and nothing overflows',
      attachOn.every((a) => !a.barOverflow && a.chipAboveRow && a.copyBesideRow), attachOn);
    check('Deep research with attachments, 600px down to 300px: the attachments have the same row width and chip heights as with it off',
      attachOn.every((a, i) => a.rowW === attachOff[i].rowW && JSON.stringify(a.chipHeights) === JSON.stringify(attachOff[i].chipHeights)),
      attachOn.map((a, i) => ({ width: attachWidths[i], on: [a.rowW, a.chipHeights], off: [attachOff[i].rowW, attachOff[i].chipHeights] })));
    await setViewport(1600, 1000);
    // Put the composer back: no stored draft for the chat, so it mounts empty.
    await clickWhenPresent(`[data-action="select-chat"][data-chat-id="${researchChatId}"]`, 'research chat');
    await inPanel(`await new Promise((r) => chrome.storage.local.remove(${JSON.stringify(draftKey)}, r)); return 1;`);
    await openChat();
    await checkSoon('with no stored draft the composer opens empty with Deep research off', () => inPanel(`return { n: root.querySelectorAll('.input-chips-row .ic').length, on: vis('#composer-research-chip') === true, text: root.querySelector('.chat-textarea').value };`), (x) => x.n === 0 && !x.on && x.text === '');

    // Reasoning effort, on a chat whose model lists levels.
    await clickWhenPresent(`[data-action="select-chat"][data-chat-id="${effortChatId}"]`, 'effort chat');
    const effortAt600 = await checkSoon('a chat on a model with levels shows the effort control at the model default', effort,
      (x) => x.shown && x.model === REASONING_MODEL.id && x.label === 'High' && x.icon === 'brain' && !x.changed && x.title === 'Reasoning effort: High (model default)');
    check('600px panel: the level\'s word shows and the model name is whole', effortAt600.wide && effortAt600.label === 'High' && !effortAt600.truncated && effortAt600.between && effortAt600.sendInside && !effortAt600.overflow, effortAt600);
    const effortSweep = [];
    for (const width of [520, 470, 440, 420, 400, 380, 360, 336, 320]) {
      await setViewport(width);
      effortSweep.push(await effort());
    }
    check('narrowing to 300px with the effort control: mic and send stay in the row and nothing overflows', effortSweep.every((x) => x.sendInside && !x.overflow), effortSweep.filter((x) => !x.sendInside || x.overflow));
    check('narrowing to 300px: the picker never drops below 100px and the control sits between it and the mic', effortSweep.every((x) => x.pickW >= 100 && x.between), effortSweep.map((x) => [x.panelW, x.pickW, x.btnW]));
    // The word never costs the model name any width: while it shows, the picker is as wide as it is
    // with room to spare, and its label is not cut.
    check('the level\'s word shows only while the picker keeps its natural width', effortSweep.some((x) => x.wide) && effortSweep.every((x) => !x.wide || (x.pickW >= effortAt600.pickW - 1 && !x.truncated)), effortSweep.map((x) => [x.panelW, x.wide, x.pickW, x.truncated]));
    const effortFloor = effortSweep[effortSweep.length - 1];
    check('300px panel: the control is a 28px round button with no word, and the picker keeps more than its floor', effortFloor.panelW === 300 && !effortFloor.wide && effortFloor.btnW === 28 && effortFloor.btnH === 28 && effortFloor.pickW >= 110, effortFloor);
    await mouseClick('#effort-btn');
    await checkSoon('300px panel: the menu opens inside the panel with the model\'s levels, highest first, and the default ticked', effort,
      (x) => x.menuOpen && x.menuInPanel && JSON.stringify(x.rows) === JSON.stringify(['Max', 'Extra high', '* High (default)', 'Medium', 'Low']));
    await mouseClick('#effort-menu-items .effort-item[data-effort="max"]');
    await checkSoon('picking Max closes the menu and shows Max in the accent colour, with the default in the tooltip', effort,
      (x) => !x.menuOpen && x.changed && x.label === 'Max' && x.icon === 'brain' && x.title === 'Reasoning effort: Max. The model default is High.');
    await mouseClick('#effort-btn');
    await checkSoon('the menu ticks Max when it opens again', effort, (x) => x.menuOpen && x.rows.indexOf('* Max') === 0);
    await mouseClick('#effort-btn');
    await checkSoon('a second click on the button closes the menu', effort, (x) => !x.menuOpen);
    await pickModel(DEFAULT_MODEL.id);
    await checkSoon('a model with no levels hides the control', effort, (x) => !x.shown && x.model === DEFAULT_MODEL.id);
    await pickModel(REASONING_MODEL.id);
    await checkSoon('switching back shows the default: Max did not carry over through a model without it', effort, (x) => x.shown && !x.changed && x.label === 'High' && x.icon === 'brain');
    await setViewport(1600, 1000);

    // A model not listed as reasoning by default. The listing does not say what it does with nothing
    // sent (Haiku 5.5 thinks anyway), so the control shows Default and every level is a pick that is
    // sent, Off included.
    await mouseClick('#model-picker-btn');
    const pickerTooltips = await waitUntil(() => inPanel(`const t = (id) => { const b = root.querySelector('[data-action="select-model"][data-model-id="' + id + '"]'); return b ? b.title : null; }; return { off: t(${JSON.stringify(OFF_BY_DEFAULT_MODEL.id)}), on: t(${JSON.stringify(REASONING_MODEL.id)}) };`), (x) => typeof x.off === 'string' && typeof x.on === 'string');
    check('the model list claims no default for that model, and names the default level of one that is always on',
      /\nReasoning: supported$/.test(pickerTooltips.off) && /\nReasoning: always on \(High\)$/.test(pickerTooltips.on), pickerTooltips);
    // The brain mark and the Reasoning filter cover every model that can be made to reason here, so
    // Haiku 5.5 has the mark and passes the filter, and a model with no levels has neither.
    const markRead = () => inPanel(`const rowFor = (id) => root.querySelector('[data-action="select-model"][data-model-id="' + id + '"]');
      const markOf = (id) => { const b = rowFor(id); return b ? !!b.querySelector('.mp-reasoning-mark') : null; };
      const shownOf = (id) => { const b = rowFor(id); return b ? b.getClientRects().length > 0 : null; };
      return { marks: { haiku: markOf(${JSON.stringify(OFF_BY_DEFAULT_MODEL.id)}), opus: markOf(${JSON.stringify(REASONING_MODEL.id)}), plain: markOf(${JSON.stringify(DEFAULT_MODEL.id)}) },
        shown: { haiku: shownOf(${JSON.stringify(OFF_BY_DEFAULT_MODEL.id)}), opus: shownOf(${JSON.stringify(REASONING_MODEL.id)}), plain: shownOf(${JSON.stringify(DEFAULT_MODEL.id)}) },
        filterOn: root.getElementById('mp-reasoning-filter').getAttribute('aria-pressed') === 'true' };`);
    const marksBefore = await markRead();
    check('the brain mark is on Haiku 5.5 and Opus 5.5, and not on a model with no levels',
      marksBefore.marks.haiku === true && marksBefore.marks.opus === true && marksBefore.marks.plain === false, marksBefore);
    await mouseClick('#mp-reasoning-filter');
    await checkSoon('the Reasoning filter keeps Haiku 5.5 and Opus 5.5 and hides the model with no levels', markRead,
      (x) => x.filterOn && x.shown.haiku === true && x.shown.opus === true && x.shown.plain === false);
    await mouseClick('#mp-reasoning-filter');
    await checkSoon('turning the filter off shows every model again', markRead, (x) => !x.filterOn && x.shown.plain === true);
    await clickWhenPresent(`[data-action="select-model"][data-model-id="${OFF_BY_DEFAULT_MODEL.id}"]`, 'model ' + OFF_BY_DEFAULT_MODEL.id);
    await checkSoon('that model shows Default, not a level', effort,
      (x) => x.shown && x.model === OFF_BY_DEFAULT_MODEL.id && x.label === 'Default' && x.icon === 'brain' && x.label === 'Default' && !x.changed && x.title === 'Reasoning effort: model default');
    await mouseClick('#effort-btn');
    await checkSoon('its menu ticks Default first and lists every level, Off included, as a pick', effort,
      (x) => x.menuOpen && JSON.stringify(x.rows) === JSON.stringify(['* Default', 'Max', 'Extra high', 'High', 'Medium', 'Low', 'Off']));
    await mouseClick('#effort-menu-items .effort-item[data-effort="none"]');
    await checkSoon('picking Off shows it in the accent colour as a change', effort,
      (x) => !x.menuOpen && x.changed && x.label === 'Off' && x.icon === 'brain-off' && x.label === 'Off' && x.title === 'Reasoning effort: Off');
    await mouseClick('#effort-btn');
    await mouseClick('#effort-menu-items .effort-item[data-effort="medium"]');
    await checkSoon('picking Medium shows it in the accent colour as a change', effort,
      (x) => !x.menuOpen && x.changed && x.label === 'Medium' && x.icon === 'brain' && x.label === 'Medium' && x.title === 'Reasoning effort: Medium');
    // Back to Default before switching, so Medium does not carry over to the model the checks below use.
    await mouseClick('#effort-btn');
    await mouseClick('#effort-menu-items .effort-item[data-effort=""]');
    await checkSoon('picking Default goes back to it', effort, (x) => !x.menuOpen && !x.changed && x.label === 'Default' && x.icon === 'brain');
    await pickModel(REASONING_MODEL.id);
    await checkSoon('back on the first model, the control shows its default', effort, (x) => x.shown && !x.changed && x.label === 'High' && x.icon === 'brain');

    // A model whose own default is Max starts at High, and Max is a pick.
    await mouseClick('#model-picker-btn');
    const cappedTooltip = await waitUntil(() => inPanel(`const b = root.querySelector('[data-action="select-model"][data-model-id="${CAPPED_MODEL.id}"]'); return b ? b.title : null;`), (x) => typeof x === 'string');
    check('the model list names both levels for a model whose default is above High', /\nReasoning: on by default \(High in chats, model default Max\)$/.test(cappedTooltip), cappedTooltip);
    await clickWhenPresent(`[data-action="select-model"][data-model-id="${CAPPED_MODEL.id}"]`, 'model ' + CAPPED_MODEL.id);
    await checkSoon('a model whose default is Max shows High as the default, with Max in the tooltip', effort,
      (x) => x.shown && x.model === CAPPED_MODEL.id && x.label === 'High' && !x.changed && x.title === 'Reasoning effort: High (default). The model default is Max.');
    await mouseClick('#effort-btn');
    await checkSoon('its menu ticks High as the default, and Max is a plain pick', effort,
      (x) => x.menuOpen && JSON.stringify(x.rows) === JSON.stringify(['Max', '* High (default)', 'Low']));
    await mouseClick('#effort-menu-items .effort-item[data-effort="max"]');
    await checkSoon('picking Max on it shows Max as a change', effort,
      (x) => !x.menuOpen && x.changed && x.label === 'Max' && x.title === 'Reasoning effort: Max. The default is High. The model default is Max.');
    await mouseClick('#effort-btn');
    await mouseClick('#effort-menu-items .effort-item[data-effort=""]');
    await checkSoon('picking High goes back to the default', effort, (x) => !x.menuOpen && !x.changed && x.label === 'High');
    await pickModel(REASONING_MODEL.id);
    await checkSoon('back on the first model after the capped one, the control shows its default', effort, (x) => x.shown && !x.changed && x.label === 'High' && x.model === REASONING_MODEL.id);

    await setMode('expanded');
    await openChat();
    r = await row();
    let t = await tasksRow();
    check('expanded at 1600px: picker not truncated, tasks filter on one row', !r.truncated && r.sendInside && !t.wrapped && t.filterR <= t.mainR, { r, t });
    await clickWhenPresent(`[data-action="select-chat"][data-chat-id="${proseChatId}"]`, 'prose chat');
    let pr = await checkSoon('expanded at 1600px: the message list and the composer fill the chat column', prose,
      (x) => x.table > 0 && x.listW >= x.mainW - 30 && Math.abs(x.compW - (x.mainW - 20)) <= 1);
    check('expanded at 1600px: a reply\'s paragraph, list and heading stop at 750px', pr.textW > 900 && pr.p === 750 && pr.ul === 750 && pr.h2 === 750, pr);
    check('expanded at 1600px: its table, code block and image use the whole reply width', pr.table === pr.textW && pr.code === pr.textW && pr.img === pr.textW, pr);
    check('expanded at 1600px: a streaming reply\'s paragraph stops at 750px too', pr.liveP === 750, pr);
    await setViewport(720);
    pr = await prose();
    check('expanded at 720px, under 750px: the paragraph and the composer fill their columns', pr.textW < 750 && pr.p === pr.textW && Math.abs(pr.compW - (pr.mainW - 20)) <= 1, pr);
    await setViewport(1600, 1000);
    await openChat();
    for (const width of [900, 720]) {
      await setViewport(width);
      r = await row();
      t = await tasksRow();
      check('expanded at ' + width + 'px: send in, picker not truncated, counter whole or hidden, tasks filter on one row', r.sendInside && !r.overflow && !r.truncated && counterOk(r) && !t.wrapped && t.filterR <= t.mainR, { r, t });
    }
    await setViewport(640);
    r = await row();
    t = await tasksRow();
    check('expanded at 640px, the narrowest side-by-side layout: send in, picker at least 100px, counter whole or hidden', !r.narrow && r.sendInside && !r.overflow && r.pickW >= 100 && counterOk(r), r);
    check('expanded at 640px: the tasks filter stays inside the list', t.filterR <= t.mainR, t);
    await setViewport(500, 844, 2);
    r = await row();
    t = await tasksRow();
    check('expanded at 500px (one pane): the chat fills the panel, picker not truncated, send in', r.narrow && r.mainW >= r.panelW - 2 && !r.truncated && r.sendInside, r);
    check('expanded at 500px (one pane): tasks filter on one row', !t.wrapped && t.filterR <= t.mainR, t);

    // Sending with Deep research on puts research: true on the saved message and turns the switch
    // off. The hand-off to the agent loop is swallowed in this world, so no request leaves the
    // browser; the chat already has messages, so no title is generated either.
    await inPanel(`const sendForTest = chrome.runtime.sendMessage.bind(chrome.runtime);
      chrome.runtime.sendMessage = function (m, cb) { if (m && m.action === 'agentRunStart') { (window.__runStartsForTest = window.__runStartsForTest || []).push(m.params || {}); if (typeof cb === 'function') cb({ ok: true }); return undefined; } return sendForTest.apply(null, arguments); };
      return 1;`);
    await mouseClick('#attach-btn');
    await mouseClick('#ap-research-item');
    await checkSoon('Deep research turns on in the one-pane layout too', research, (x) => x.shown && x.stored === true);
    await inPanel(`const ta = root.querySelector('.chat-textarea'); ta.value = 'deep research send check'; ta.dispatchEvent(new Event('input', { bubbles: true })); return 1;`);
    await mouseClick('.send-btn');
    await checkSoon('after the send the composer is empty and Deep research is off in it and in the draft', async () => {
      const x = await research();
      x.text = await inPanel(`return root.querySelector('.chat-textarea').value;`);
      return x;
    }, (x) => !x.shown && x.text === '' && x.stored !== true);
    await checkSoon('the sent message is saved with research: true', () => chrome.evaluate(worker, `(async () => {
      const chat = await ABChatShared.panelDataRepo.getChat(${chatId});
      const sent = chat.messages.filter((m) => m.role === 'user' && m.content === 'deep research send check');
      return sent.length === 1 && sent[0].research === true;
    })()`), (x) => x === true);
    // The hour-long prompt cache setting goes with the run, read at send time. Nothing is stored, so
    // it is on. Fails against the code before the setting, where the run start carries no such field.
    const runStartsCache = () => inPanel(`return (window.__runStartsForTest || []).map((p) => p.longPromptCache);`);
    await checkSoon('the run starts with the hour-long prompt cache on, the default', runStartsCache, (x) => Array.isArray(x) && x.length === 1 && x[0] === true);
    await chrome.evaluate(worker, `new Promise((r) => chrome.storage.sync.get('abchatSettings', (v) => chrome.storage.sync.set({ abchatSettings: Object.assign({}, v.abchatSettings, { longPromptCache: false }) }, r)))`);

    // The next message in the image chat carries only the image the model has not seen. The hand-off
    // is still swallowed, so the saved user message is what the next request would be built from.
    await setViewport(1600, 1000);
    await clickWhenPresent(`[data-action="select-chat"][data-chat-id="${imageChat.chatId}"]`, 'image chat');
    await waitUntil(() => inPanel(`const c = root.getElementById('chat-messages-content'); return !!c && c.textContent.indexOf('Here are both pictures.') !== -1;`), (x) => x === true);
    await inPanel(`const ta = root.querySelector('.chat-textarea'); ta.value = 'image staging check'; ta.dispatchEvent(new Event('input', { bubbles: true })); return 1;`);
    await mouseClick('.send-btn');
    await checkSoon('the next message attaches the image the model was not shown, and not the one it was', () => chrome.evaluate(worker, `(async () => {
      const chat = await ABChatShared.panelDataRepo.getChat(${imageChat.chatId});
      const sent = chat.messages.filter((m) => m.role === 'user' && m.content === 'image staging check');
      return sent.length === 1 ? (sent[0].chips || []).map((c) => Number(c.refId)) : null;
    })()`), (x) => Array.isArray(x) && x.length === 1 && x[0] === imageChat.unseen);
    await checkSoon('with the setting turned off, the next run starts with longPromptCache: false', runStartsCache, (x) => Array.isArray(x) && x.length === 2 && x[1] === false);

    // A level picked in a chat goes with the run and is saved on the chat, which keeps it: another
    // chat does not show it, coming back does, and a new chat starts at the default. Against the
    // code before the level was sent, the run starts carry no reasoningEffort.
    const runStartsEffort = () => inPanel(`return (window.__runStartsForTest || []).map((p) => p.reasoningEffort);`);
    await clickWhenPresent(`[data-action="select-chat"][data-chat-id="${effortChatId}"]`, 'effort chat');
    await checkSoon('the effort chat shows its default level', effort, (x) => x.shown && !x.changed && x.model === REASONING_MODEL.id);
    await mouseClick('#effort-btn');
    await checkSoon('the effort menu opens', effort, (x) => x.menuOpen);
    await mouseClick('#effort-menu-items .effort-item[data-effort="low"]');
    await checkSoon('Low is picked, and the word shows at 1600px', effort, (x) => x.changed && x.label === 'Low' && x.icon === 'brain' && x.wide && x.label === 'Low');
    await inPanel(`const ta = root.querySelector('.chat-textarea'); ta.value = 'effort send check'; ta.dispatchEvent(new Event('input', { bubbles: true })); return 1;`);
    await mouseClick('.send-btn');
    await checkSoon('runs on a model with no levels send none, and the effort chat\'s run sends Low', runStartsEffort,
      (x) => Array.isArray(x) && x.length === 3 && x[0] === '' && x[1] === '' && x[2] === 'low');
    await checkSoon('the chat is saved with its level', () => chrome.evaluate(worker, `(async () => (await ABChatShared.panelDataRepo.getChat(${effortChatId})).lastReasoningEffort)()`), (x) => x === 'low');
    await clickWhenPresent(`[data-action="select-chat"][data-chat-id="${chatId}"]`, 'test chat');
    await checkSoon('a chat on a model with no levels hides the control', effort, (x) => !x.shown);
    await clickWhenPresent(`[data-action="select-chat"][data-chat-id="${effortChatId}"]`, 'effort chat');
    await checkSoon('coming back, the effort chat still shows Low', effort, (x) => x.shown && x.changed && x.label === 'Low' && x.icon === 'brain' && x.label === 'Low');
    await clickWhenPresent('[data-action="new-chat"]', 'new chat button');
    await pickModel(REASONING_MODEL.id);
    await checkSoon('a new chat on the same model starts at the default, not the last chat\'s Low', effort, (x) => x.shown && !x.changed && x.label === 'High' && x.icon === 'brain');

    // A level picked before a new chat's first send goes with that send. The send creates the chat
    // and selects it, and selecting loads the new chat's saved level, which is still empty. The
    // title request a first send makes is stubbed, so no request leaves the browser. The three runs
    // started above were swallowed and never end, which would hold the panel at its cap of three
    // active runs, so each is ended the way a real run's end reaches the panel.
    await inPanel(`const relayForRunEnd = ((globalThis.ABChatContent || {}).ui || {}).panelRuntime;
      (window.__runStartsForTest || []).forEach((p) => relayForRunEnd.handleRemoteStreamEvent('stream_end', p.chatId, {}));
      return 1;`);
    await pickModel(OFF_BY_DEFAULT_MODEL.id);
    await mouseClick('#effort-btn');
    await checkSoon('the new chat\'s effort menu opens on the off-by-default model', effort, (x) => x.menuOpen && x.model === OFF_BY_DEFAULT_MODEL.id);
    await mouseClick('#effort-menu-items .effort-item[data-effort="medium"]');
    await checkSoon('Medium is picked in the new chat', effort, (x) => !x.menuOpen && x.changed && x.label === 'Medium');
    await inPanel(`const clientForTitleStub = (globalThis.ABChatAgent || {}).client; if (clientForTitleStub) clientForTitleStub.generateTitle = async () => ({ title: 'Stubbed title', model: 'stub' });
      const ta = root.querySelector('.chat-textarea'); ta.value = 'new chat effort check'; ta.dispatchEvent(new Event('input', { bubbles: true })); return 1;`);
    await mouseClick('.send-btn');
    const newChatRuns = await checkSoon('a new chat\'s first send carries the level picked before it', () => inPanel(`return (window.__runStartsForTest || []).map((p) => ({ chatId: p.chatId, model: p.model, effort: p.reasoningEffort }));`),
      (x) => Array.isArray(x) && x.length === 4 && x[3].model === OFF_BY_DEFAULT_MODEL.id && x[3].effort === 'medium');
    await checkSoon('after that send the control still shows Medium', effort, (x) => x.shown && x.changed && x.label === 'Medium' && x.model === OFF_BY_DEFAULT_MODEL.id);
    const newChatIdForEffort = newChatRuns && newChatRuns[3] ? newChatRuns[3].chatId : 0;
    await checkSoon('the new chat is saved with the level', () => chrome.evaluate(worker, `(async () => { const c = await ABChatShared.panelDataRepo.getChat(${Number(newChatIdForEffort) || 0}); return c ? { model: c.lastModel, effort: c.lastReasoningEffort } : null; })()`),
      (x) => x && x.model === OFF_BY_DEFAULT_MODEL.id && x.effort === 'medium');

    // A new chat on the model whose default is Max sends High and saves nothing as its level, so a
    // later switch follows the next model's default. The runs above are ended first, as before.
    await inPanel(`const relayForRunEnd = ((globalThis.ABChatContent || {}).ui || {}).panelRuntime;
      (window.__runStartsForTest || []).forEach((p) => relayForRunEnd.handleRemoteStreamEvent('stream_end', p.chatId, {}));
      return 1;`);
    await clickWhenPresent('[data-action="new-chat"]', 'new chat button');
    await pickModel(CAPPED_MODEL.id);
    await checkSoon('a new chat on the capped model shows High as its default', effort, (x) => x.shown && !x.changed && x.label === 'High' && x.model === CAPPED_MODEL.id);
    await inPanel(`const ta = root.querySelector('.chat-textarea'); ta.value = 'capped effort check'; ta.dispatchEvent(new Event('input', { bubbles: true })); return 1;`);
    await mouseClick('.send-btn');
    const cappedRuns = await checkSoon('its run start carries High to send and no level for the chat', () => inPanel(`return (window.__runStartsForTest || []).map((p) => ({ chatId: p.chatId, model: p.model, effort: p.reasoningEffort, toSend: p.reasoningEffortToSend }));`),
      (x) => Array.isArray(x) && x.length === 5 && x[4].model === CAPPED_MODEL.id && x[4].effort === '' && x[4].toSend === 'high');
    const cappedChatIdForEffort = cappedRuns && cappedRuns[4] ? cappedRuns[4].chatId : 0;
    await checkSoon('the capped chat is saved with no level', () => chrome.evaluate(worker, `(async () => { const c = await ABChatShared.panelDataRepo.getChat(${Number(cappedChatIdForEffort) || 0}); return c ? { model: c.lastModel, effort: c.lastReasoningEffort } : null; })()`),
      (x) => x && x.model === CAPPED_MODEL.id && x.effort === '');
    return checks;
  } finally {
    await chrome.close();
  }
}
