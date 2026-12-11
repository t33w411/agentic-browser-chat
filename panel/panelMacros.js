// The panel's side of macros: the Macros list, the editor and review screen, and the run card
// that shows a running macro's steps. panelRuntime.js creates it once the panel's shadow root is
// ready, routes its data-action clicks and changes here, and passes the helpers it needs. The run
// itself happens in offscreen/macroRun.js; this file only starts it, answers its questions and
// draws its progress.
//
// Buttons that start a run, save a macro or answer a run's question act only on a trusted click.
// The panel's shadow root is open, so a page script could otherwise press them.
(function () {
  const globalScope = globalThis;
  const ns = globalScope.ABChatContent || {};
  ns.ui = ns.ui || {};

  const PAGE_SIZE_FOR_MACROS = 50;
  const ROLE_CHOICES_FOR_MACROS = ['', 'button', 'link', 'textbox', 'select', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'combobox', 'clickable'];
  // The kinds a click turns on or off, whose card offers the state the click leaves them in.
  const TOGGLE_ROLES_FOR_MACROS = ['checkbox', 'radio', 'switch'];
  const ACTION_LABELS_FOR_MACROS = { click: 'Click', click_each: 'Click each', type: 'Type', select: 'Choose', press: 'Press a key', hover: 'Point at', copy: 'Copy text', ai: 'Ask AI', note: 'Save note', clip: 'Save clip', images: 'Save images' };
  // The marks Update macro puts on a step it added or changed.
  const CHANGE_LABELS_FOR_MACROS = { new: 'New', changed: 'Changed' };
  const PROOF_LABELS_FOR_MACROS = { '': 'No proof', textAppears: 'Text appears', textGone: 'Text goes away', urlIncludes: 'Address includes', dialogClosed: 'Dialog closes' };
  // A finished run's card is shown again after a reload for this long, then left closed.
  const FINISHED_CARD_KEEP_MS_FOR_MACROS = 15 * 60 * 1000;

  function createMacrosUi(depsForMacros) {
    const deps = depsForMacros || {};
    const root = deps.root;
    const esc = typeof deps.escapeHtml === 'function' ? deps.escapeHtml : function (text) { return String(text == null ? '' : text); };
    const ic = deps.icons || {};

    const listState = { origin: '', site: { rows: [], done: false }, others: { rows: [], done: false }, loading: false };
    let editorState = null;
    let runUpdate = null;
    let pendingStart = null;
    let lastStart = null;
    let runCardClosedFor = '';
    // The run whose finished card shows its steps; any other finished card keeps them folded.
    let runStepsShownFor = '';

    function rules() { return (globalScope.ABChatAgent || {}).macroRules || null; }
    function repo() { return typeof deps.getRepo === 'function' ? deps.getRepo() : null; }
    function byId(id) { return root ? root.getElementById(id) : null; }
    function toast(text) { if (typeof deps.toast === 'function') deps.toast(text); }
    function hostOf(origin) { return String(origin || '').replace(/^https?:\/\//, ''); }
    function activeTab() { return typeof deps.getTab === 'function' ? String(deps.getTab() || '') : 'macros'; }

    // "Today 8:22 PM", "Yesterday 8:22 PM" or "8 Dec, 8:22 PM", in the user's time zone. Run times
    // are stored in UTC.
    function whenText(isoForWhen) {
      const ms = Date.parse(isoForWhen || '');
      if (!ms) return '';
      const at = new Date(ms);
      const now = new Date();
      const time = at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      if (ms >= new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) return 'Today ' + time;
      if (ms >= new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime()) return 'Yesterday ' + time;
      const date = at.toLocaleDateString([], at.getFullYear() === now.getFullYear()
        ? { day: 'numeric', month: 'short' }
        : { day: 'numeric', month: 'short', year: 'numeric' });
      return date + ', ' + time;
    }

    function whenHtml(isoForWhen, classForWhen) {
      const text = whenText(isoForWhen);
      if (!text) return '';
      return '<time class="' + classForWhen + '" datetime="' + esc(isoForWhen) + '" title="' + esc(new Date(Date.parse(isoForWhen)).toLocaleString()) + '">' + esc(text) + '</time>';
    }

    // How long a run took, waits for the user's yes included.
    function tookText(startIso, endIso) {
      const ms = Date.parse(endIso || '') - Date.parse(startIso || '');
      if (!Number.isFinite(ms) || ms < 0) return '';
      if (ms < 1000) return 'took under 1 s';
      const seconds = Math.round(ms / 1000);
      if (seconds < 60) return 'took ' + seconds + ' s';
      const minutes = Math.floor(seconds / 60);
      if (minutes < 60) return 'took ' + minutes + ' min' + (seconds % 60 ? ' ' + (seconds % 60) + ' s' : '');
      return 'took ' + Math.floor(minutes / 60) + ' h ' + (minutes % 60) + ' min';
    }

    function sendRuntime(message) {
      return new Promise(function (resolve) {
        try {
          chrome.runtime.sendMessage(message, function (reply) {
            if (chrome.runtime.lastError) { resolve({ ok: false, error: chrome.runtime.lastError.message || 'The extension did not answer.' }); return; }
            resolve(reply || { ok: false, error: 'The extension did not answer.' });
          });
        } catch (err) {
          resolve({ ok: false, error: (err && err.message) || 'The extension did not answer.' });
        }
      });
    }

    function currentOrigin() {
      const rulesNow = rules();
      return rulesNow ? rulesNow.originOf(location.href) : '';
    }

    // ---- List ----

    function lastRunText(row) {
      if (row.lastRunStatus === 'ok') return '<span class="macro-last macro-last-ok">Last run worked</span>';
      if (row.lastRunStatus === 'failed') return '<span class="macro-last macro-last-failed">Last run failed</span>';
      if (row.lastRunStatus === 'stopped') return '<span class="macro-last">Last run stopped</span>';
      return '<span class="macro-last">Not run yet</span>';
    }

    // The dot before an item wraps with it, so a wrapped line never ends on a dot, and the row clips
    // the dot of an item that starts a line, so none starts with one either.
    function metaItem(html) {
      return '<span class="macro-meta-item"><span class="macro-dot" aria-hidden="true">&middot;</span>' + html + '</span>';
    }

    function usesAi(row) {
      return Array.isArray(row.steps) && row.steps.some(function (step) { return step && step.action === 'ai'; });
    }

    function rowHtml(row, onThisSite) {
      const steps = Array.isArray(row.steps) ? row.steps.length : 0;
      // A macro with no start page runs on any page of its site, so from another site there is
      // nothing to open; Run explains that instead.
      const canOpen = !onThisSite && Boolean(row.startUrl);
      const runTitle = onThisSite ? 'Run on this page' : (canOpen ? 'Open its site in this tab, then run' : 'Runs on any page of ' + hostOf(row.origin) + '. Open one first.');
      return '' +
        '<div class="macro-row">' +
          '<div class="macro-row-main" data-action="macro-edit" data-macro-id="' + Number(row.id) + '" title="Edit steps">' +
            '<div class="macro-row-title">' + esc(row.title || 'Untitled') + '</div>' +
            '<div class="macro-row-meta">' +
              '<span class="macro-slug">/' + esc(row.slug || '') + '</span>' +
              metaItem(steps + (steps === 1 ? ' step' : ' steps')) +
              (usesAi(row) ? metaItem('<span class="macro-ai-mark" title="An Ask AI step sends copied page text to a model on every run">Uses AI</span>') : '') +
              (onThisSite ? '' : metaItem('<span class="macro-host">' + esc(hostOf(row.origin)) + '</span>')) +
              metaItem(lastRunText(row)) +
              (row.lastRunStatus && row.lastRunAt ? metaItem(whenHtml(row.lastRunAt, 'macro-last-when')) : '') +
            '</div>' +
          '</div>' +
          '<div class="macro-row-actions">' +
            '<button class="macro-run-btn" data-action="macro-run" data-macro-id="' + Number(row.id) + '"' + (canOpen ? ' data-open-start="1"' : '') +
              ' title="' + esc(runTitle) + '">' +
              (ic.play11 || '') + '<span>' + (canOpen ? 'Open and run' : 'Run') + '</span></button>' +
            '<button class="btn-icon btn-delete macro-del-btn" data-action="macro-delete" data-macro-id="' + Number(row.id) + '" title="Delete macro" aria-label="Delete macro">' + (ic.trash11 || '&times;') + '</button>' +
          '</div>' +
        '</div>';
    }

    // What the list was last given. A reload that reads the same rows leaves it alone: rewriting it
    // between a press and its release removed the pressed button, so the click never fired, and it
    // also closed a delete prompt open in the list.
    let renderedListEl = null;
    let renderedListHtml = '';

    function renderList() {
      const listEl = byId('macros-list');
      if (!listEl) return;
      const html = listHtml();
      if (listEl === renderedListEl && html === renderedListHtml) return;
      renderedListEl = listEl;
      renderedListHtml = html;
      listEl.innerHTML = html;
    }

    function listHtml() {
      const site = listState.site;
      const others = listState.others;
      if (!site.rows.length && !others.rows.length) {
        return listState.loading
          ? '<div class="logs-empty">Loading...</div>'
          : '<div class="macro-empty">' +
              '<div class="macro-empty-title">No macros yet</div>' +
              '<p>A macro repeats page steps with one click, without the AI. Ask the agent to do a task on a page, then choose <b>Save as macro</b> under its reply.</p>' +
            '</div>';
      }
      let html = '';
      html += '<div class="macro-section">' +
        '<div class="macro-section-head">On this site' + (listState.origin ? ' <span class="macro-section-host">' + esc(hostOf(listState.origin)) + '</span>' : '') + '</div>';
      html += site.rows.length
        ? site.rows.map(function (row) { return rowHtml(row, true); }).join('')
        : '<div class="macro-section-empty">None for this site yet.</div>';
      if (!site.done) html += '<button class="btn-ghost btn-sm macro-more" data-action="macro-more" data-scope="site">Show more</button>';
      html += '</div>';
      if (others.rows.length) {
        html += '<div class="macro-section"><div class="macro-section-head">Other sites</div>' +
          others.rows.map(function (row) { return rowHtml(row, false); }).join('');
        if (!others.done) html += '<button class="btn-ghost btn-sm macro-more" data-action="macro-more" data-scope="others">Show more</button>';
        html += '</div>';
      }
      return html;
    }

    // Show more: the next page of one section.
    async function loadPage(scope) {
      const repoNow = repo();
      if (!repoNow || typeof repoNow.listMacros !== 'function') return;
      const bucket = listState[scope];
      const rows = await repoNow.listMacros({ origin: listState.origin, scope: scope, limit: PAGE_SIZE_FOR_MACROS, offset: bucket.rows.length }).catch(function () { return []; });
      // A reload that finished meanwhile replaced the section. Its rows were read before this page,
      // so the page is dropped and Show more is offered again.
      if (listState[scope] !== bucket) return;
      const list = Array.isArray(rows) ? rows : [];
      bucket.rows = bucket.rows.concat(list);
      bucket.done = list.length < PAGE_SIZE_FOR_MACROS;
    }

    // The first `count` rows of a section or more, a page at a time, since the repo caps a page.
    async function fetchRows(origin, scope, count) {
      const repoNow = repo();
      if (!repoNow || typeof repoNow.listMacros !== 'function') return { rows: [], done: true };
      let rows = [];
      for (;;) {
        const page = await repoNow.listMacros({ origin: origin, scope: scope, limit: PAGE_SIZE_FOR_MACROS, offset: rows.length }).catch(function () { return []; });
        const list = Array.isArray(page) ? page : [];
        rows = rows.concat(list);
        if (list.length < PAGE_SIZE_FOR_MACROS) return { rows: rows, done: true };
        if (rows.length >= count) return { rows: rows, done: false };
      }
    }

    // Each load gets a number, and only the newest draws, since several store changes can land
    // together and two loads writing into one list doubled its rows.
    let listLoadSeq = 0;

    // Opening the tab and every change to the macros store, from any tab, reload the list. The rows
    // on screen stay until the new ones are read: clearing them first showed "Loading..." for a
    // database round trip, and a Run click landing then went nowhere. A reload also reads as many
    // rows as Show more had added, so it does not fold the list back to its first page.
    async function loadList() {
      const seq = ++listLoadSeq;
      const origin = currentOrigin();
      const sameSite = origin === listState.origin;
      const siteCount = sameSite ? Math.max(PAGE_SIZE_FOR_MACROS, listState.site.rows.length) : PAGE_SIZE_FOR_MACROS;
      const othersCount = sameSite ? Math.max(PAGE_SIZE_FOR_MACROS, listState.others.rows.length) : PAGE_SIZE_FOR_MACROS;
      if (!listState.site.rows.length && !listState.others.rows.length) {
        listState.loading = true;
        renderList();
      }
      const site = origin ? await fetchRows(origin, 'site', siteCount) : { rows: [], done: true };
      const others = await fetchRows(origin, 'others', othersCount);
      if (seq !== listLoadSeq) return;
      listState.origin = origin;
      listState.site = site;
      listState.others = others;
      listState.loading = false;
      renderList();
    }

    // ---- Editor ----

    function stepToEditor(step) {
      const target = step.target || {};
      const expect = step.expect || null;
      let proofKind = '';
      let proofText = '';
      if (expect) {
        ['textAppears', 'textGone', 'urlIncludes'].forEach(function (kind) { if (expect[kind]) { proofKind = kind; proofText = expect[kind]; } });
        if (expect.dialogClosed) proofKind = 'dialogClosed';
      }
      const value = step.value;
      return {
        action: step.action || 'click',
        targetKind: !target.name && target.hint ? 'hint' : 'name',
        name: target.name || target.hint || '',
        role: target.role || '',
        within: target.within || '',
        nth: target.nth ? String(target.nth) : '',
        valueSource: value && typeof value === 'object' ? value.input : 'text',
        value: typeof value === 'string' ? value : '',
        keys: step.keys || '',
        // On or off: the click is left out when the control is already that way. Carried through
        // editorToStep, or Save drops it and the next run unticks a box an earlier run ticked.
        toggleState: step.state === 'on' || step.state === 'off' ? step.state : '',
        proofKind: proofKind,
        proofText: proofText,
        proofSeconds: expect && expect.timeoutMs ? String(Math.round(expect.timeoutMs / 1000)) : '',
        optional: step.optional === true,
        commit: step.commit === true,
        from: step.from || '',
        noteTitle: typeof step.title === 'string' && step.title ? step.title : '{page title}',
        noteBody: typeof step.body === 'string' ? step.body : '{copied}',
        aiPrompt: typeof step.prompt === 'string' ? step.prompt : '',
        aiModel: step.model === 'chat' ? 'chat' : '',
        findSeconds: step.findTimeoutMs ? String(Math.round(step.findTimeoutMs / 1000)) : '',
        growSeconds: step.growMs ? String(Math.round(step.growMs / 100) / 10) : '',
        minSize: step.minSize ? String(step.minSize) : '',
        // A click_each step's words and what it does when no row has them.
        rowHas: typeof step.rowHas === 'string' ? step.rowHas : '',
        whenNone: step.whenNone === 'continue' ? 'continue' : '',
        // Set by Update macro on a step it added or changed; travels with the row when it moves.
        change: CHANGE_LABELS_FOR_MACROS[step.change] ? step.change : ''
      };
    }

    function editorToStep(row) {
      if (row.action === 'copy') {
        const copyStep = { action: 'copy' };
        if (String(row.from || '').trim()) copyStep.from = String(row.from).trim();
        if (copyStep.from && String(row.growSeconds || '').trim()) copyStep.growMs = Math.round(Number(row.growSeconds) * 1000);
        if (row.optional) copyStep.optional = true;
        return copyStep;
      }
      if (row.action === 'note') return { action: 'note', title: String(row.noteTitle || ''), body: String(row.noteBody || '') };
      if (row.action === 'clip') return { action: 'clip', title: String(row.noteTitle || '') };
      if (row.action === 'images') {
        const imagesStep = { action: 'images' };
        if (String(row.from || '').trim()) imagesStep.from = String(row.from).trim();
        // Left as typed, so a bad number reaches validateMacro and is named there, not dropped.
        if (String(row.minSize || '').trim()) imagesStep.minSize = Number(row.minSize);
        if (row.optional) imagesStep.optional = true;
        return imagesStep;
      }
      if (row.action === 'ai') {
        const aiStep = { action: 'ai', prompt: String(row.aiPrompt || '') };
        if (row.aiModel === 'chat') aiStep.model = 'chat';
        return aiStep;
      }
      if (row.action === 'click_each') {
        // Left as typed, so an empty kind or words reach validateMacro and are named there.
        const eachTarget = {};
        const eachName = String(row.name || '').trim();
        if (row.role) eachTarget.role = row.role;
        if (eachName) eachTarget[row.targetKind === 'hint' ? 'hint' : 'name'] = eachName;
        if (String(row.within || '').trim()) eachTarget.within = String(row.within).trim();
        const eachStep = { action: 'click_each', target: eachTarget, rowHas: String(row.rowHas || '') };
        if (row.toggleState === 'on' || row.toggleState === 'off') eachStep.state = row.toggleState;
        if (row.whenNone === 'continue') eachStep.whenNone = 'continue';
        if (String(row.findSeconds || '').trim()) eachStep.findTimeoutMs = Math.round(Number(row.findSeconds) * 1000);
        return eachStep;
      }
      const step = { action: row.action };
      const name = String(row.name || '').trim();
      if (row.action !== 'press' || name) {
        const target = row.targetKind === 'hint' ? { hint: name } : { name: name };
        if (row.role) target.role = row.role;
        if (String(row.within || '').trim()) target.within = row.within;
        if (String(row.nth || '').trim()) target.nth = Number(row.nth);
        step.target = target;
      }
      if (row.action === 'click' && (row.toggleState === 'on' || row.toggleState === 'off')) step.state = row.toggleState;
      if (row.action === 'type' || row.action === 'select') {
        step.value = row.valueSource && row.valueSource !== 'text' ? { input: row.valueSource } : String(row.value || '');
      }
      if (row.action === 'press') step.keys = row.keys;
      if (row.proofKind) {
        const expect = {};
        if (row.proofKind === 'dialogClosed') expect.dialogClosed = true;
        else expect[row.proofKind] = row.proofText;
        if (String(row.proofSeconds || '').trim()) expect.timeoutMs = Math.round(Number(row.proofSeconds) * 1000);
        step.expect = expect;
      }
      if (step.target && String(row.findSeconds || '').trim()) step.findTimeoutMs = Math.round(Number(row.findSeconds) * 1000);
      if (row.optional) step.optional = true;
      if (row.commit) step.commit = true;
      return step;
    }

    function draftFromMacro(macro) {
      return {
        title: macro.title || '',
        slug: macro.slug || '',
        origin: macro.origin || '',
        startUrl: macro.startUrl || '',
        askBeforeCommit: macro.askBeforeCommit !== false,
        inputs: (Array.isArray(macro.inputs) ? macro.inputs : []).map(function (input) { return { key: input.key, label: input.label, default: input.default || '' }; }),
        steps: (Array.isArray(macro.steps) ? macro.steps : []).map(stepToEditor)
      };
    }

    function macroFromDraft(draft) {
      const rulesNow = rules();
      return {
        format: rulesNow ? rulesNow.FORMAT : 4,
        title: draft.title,
        slug: draft.slug,
        origin: draft.origin,
        startUrl: draft.startUrl,
        askBeforeCommit: draft.askBeforeCommit,
        inputs: draft.inputs.map(function (input) { return { key: input.key, label: input.label, default: input.default }; }),
        steps: draft.steps.map(editorToStep)
      };
    }

    // Reads what the user typed back into the editor state, so a structural change (a step added,
    // moved or removed) redraws from it without losing an edit.
    function collectEditor() {
      if (!editorState) return;
      const draft = editorState.draft;
      const read = function (id) { const el = byId(id); return el ? el.value : ''; };
      draft.title = read('macro-ed-title').trim();
      draft.slug = read('macro-ed-slug').trim().toLowerCase();
      draft.startUrl = read('macro-ed-start').trim();
      const askEl = byId('macro-ed-ask');
      if (askEl) draft.askBeforeCommit = askEl.checked;
      root.querySelectorAll('#macro-editor-body .macro-input-row').forEach(function (rowEl) {
        const input = draft.inputs[Number(rowEl.dataset.inputIndex)];
        if (!input) return;
        const labelEl = rowEl.querySelector('[data-field="label"]');
        const defaultEl = rowEl.querySelector('[data-field="default"]');
        if (labelEl) input.label = labelEl.value;
        if (defaultEl) input.default = defaultEl.value;
      });
      root.querySelectorAll('#macro-editor-body .macro-step').forEach(function (stepEl) {
        const row = draft.steps[Number(stepEl.dataset.stepIndex)];
        if (!row) return;
        stepEl.querySelectorAll('[data-field]').forEach(function (fieldEl) {
          const field = fieldEl.dataset.field;
          row[field] = fieldEl.type === 'checkbox' ? fieldEl.checked : fieldEl.value;
          if (field === 'proofText') row.proofText = proofTextFromShown(fieldEl.value, draft);
        });
      });
    }

    // A row keeps its proof with {key}; the field shows {label}, the name the user gave the value.
    function proofTextShown(text, draft) {
      const rulesNow = rules();
      return rulesNow && typeof rulesNow.proofKeysToNames === 'function' ? rulesNow.proofKeysToNames(text, draft.inputs) : String(text || '');
    }

    // Read back with the labels as last drawn as well as as they are now, so a proof still showing a
    // value's old name, after the name was changed above it, names the same value.
    function proofTextFromShown(text, draft) {
      const rulesNow = rules();
      if (!rulesNow || typeof rulesNow.proofNamesToKeys !== 'function') return String(text || '');
      const shown = editorState && Array.isArray(editorState.shownLabels) ? editorState.shownLabels : [];
      return rulesNow.proofNamesToKeys(text, shown.concat(draft.inputs));
    }

    function optionHtml(value, label, selected) {
      return '<option value="' + esc(value) + '"' + (selected ? ' selected' : '') + '>' + esc(label) + '</option>';
    }

    // A collapsed card's one line, in the words the run card uses. A step still missing what it acts
    // on says so, rather than "Click the unnamed icon".
    function stepSummary(row, draft) {
      const label = ACTION_LABELS_FOR_MACROS[row.action] || 'Step';
      const needsControl = row.action === 'click' || row.action === 'type' || row.action === 'select' || row.action === 'hover';
      if ((needsControl && !String(row.name || '').trim())
        || (row.action === 'click_each' && (!row.role || !String(row.rowHas || '').trim()))
        || (row.action === 'press' && !String(row.keys || '').trim())
        || (row.action === 'ai' && !String(row.aiPrompt || '').trim())) {
        return label + ' (not set up yet)';
      }
      const rulesNow = rules();
      if (!rulesNow || typeof rulesNow.describeStep !== 'function') return label;
      return rulesNow.describeStep(editorToStep(row), { inputs: draft.inputs });
    }

    // Every card carries all its fields, and CSS hides them while the card is collapsed, so
    // collectEditor reads every card back before a redraw. Only the open card shows the action
    // choice and the move and remove buttons.
    function stepEditorHtml(row, index, draft) {
      const count = draft.steps.length;
      const suggestion = editorState.suggestion && editorState.suggestion.index === index ? editorState.suggestion : null;
      const open = editorState.openIndex === index;
      const number = index + 1;
      const summary = stepSummary(row, draft);
      let html = '<div class="macro-step' + (open ? ' is-open' : '') + '" data-step-index="' + index + '">';
      html += '<div class="macro-step-head">' +
        '<span class="macro-step-num" aria-hidden="true">' + number + '</span>' +
        '<button type="button" class="macro-step-summary" data-action="macro-step-toggle" data-step-index="' + index + '" aria-expanded="false" title="' + esc(summary) + '">' +
          '<span class="macro-step-summary-text">' + esc(summary) + '</span></button>' +
        '<select class="stg-input macro-step-action" data-field="action" data-action="macro-step-change" aria-label="Step ' + number + ' action">' +
          Object.keys(ACTION_LABELS_FOR_MACROS).map(function (action) { return optionHtml(action, ACTION_LABELS_FOR_MACROS[action], row.action === action); }).join('') +
        '</select>' +
        (row.change ? '<span class="macro-change-mark is-' + row.change + '">' + CHANGE_LABELS_FOR_MACROS[row.change] + '</span>' : '') +
        '<span class="macro-step-tools">' +
          '<button class="btn-icon macro-step-edit-tool" data-action="macro-step-up" data-step-index="' + index + '" title="Move up" aria-label="Move step ' + number + ' up"' + (index === 0 ? ' disabled' : '') + '>' + (ic.arrowUp12 || '&uarr;') + '</button>' +
          '<button class="btn-icon macro-step-edit-tool" data-action="macro-step-down" data-step-index="' + index + '" title="Move down" aria-label="Move step ' + number + ' down"' + (index === count - 1 ? ' disabled' : '') + '>' + (ic.arrowDown12 || '&darr;') + '</button>' +
          '<button class="btn-icon btn-delete macro-step-edit-tool" data-action="macro-step-remove" data-step-index="' + index + '" title="Remove step" aria-label="Remove step ' + number + '">' + (ic.trash11 || '&times;') + '</button>' +
          '<button class="btn-icon macro-step-toggle" data-action="macro-step-toggle" data-step-index="' + index + '" aria-expanded="' + (open ? 'true' : 'false') + '" title="' + (open ? 'Close step' : 'Edit step') + '" aria-label="' + (open ? 'Close step ' : 'Edit step ') + number + '">' +
            (open ? (ic.chevronUp12 || '&minus;') : (ic.chevronDown12 || '+')) + '</button>' +
        '</span>' +
      '</div>';
      html += '<div class="macro-step-body">';
      if (row.action === 'copy' || row.action === 'note' || row.action === 'clip' || row.action === 'ai' || row.action === 'images') return html + readStepEditorHtml(row) + '</div></div>';
      if (row.action === 'click_each') return html + eachStepEditorHtml(row) + '</div></div>';
      html += '<div class="macro-step-grid">';
      html += '<label class="macro-field macro-field-wide"><span>' + (row.targetKind === 'hint' ? 'Icon (no name on the page)' : (row.action === 'press' ? 'Control (empty sends the key to the focused control)' : 'Control name, as on the page')) + '</span>' +
        '<input class="stg-input" data-field="name" value="' + esc(row.name) + '" maxlength="120" autocomplete="off" spellcheck="false"></label>';
      const roles = ROLE_CHOICES_FOR_MACROS.indexOf(row.role) === -1 ? ROLE_CHOICES_FOR_MACROS.concat([row.role]) : ROLE_CHOICES_FOR_MACROS;
      html += '<label class="macro-field"><span>Kind</span><select class="stg-input" data-field="role" data-action="macro-step-change">' +
        roles.map(function (role) { return optionHtml(role, role || 'Any', row.role === role); }).join('') + '</select></label>';
      html += '<label class="macro-field"><span>In (dialog or section)</span><input class="stg-input" data-field="within" value="' + esc(row.within) + '" maxlength="120" placeholder="Anywhere" autocomplete="off"></label>';
      if (row.action === 'type' || row.action === 'select') {
        html += '<label class="macro-field"><span>' + (row.action === 'type' ? 'Text' : 'Option') + '</span><select class="stg-input" data-field="valueSource" data-action="macro-step-change">' +
          optionHtml('text', 'Fixed', row.valueSource === 'text') +
          draft.inputs.map(function (input) { return optionHtml(input.key, 'Ask: ' + (input.label || input.key), row.valueSource === input.key); }).join('') +
          '</select></label>';
        if (row.valueSource === 'text') {
          html += '<label class="macro-field macro-field-wide"><span>' + (row.action === 'type' ? 'Text to type (empty clears the field)' : 'Option to choose') + '</span>' +
            '<input class="stg-input" data-field="value" value="' + esc(row.value) + '" maxlength="2000" autocomplete="off"></label>';
        }
      }
      if (row.action === 'click' && (row.toggleState || TOGGLE_ROLES_FOR_MACROS.indexOf(row.role) !== -1)) {
        html += '<label class="macro-field"><span>After the click</span><select class="stg-input" data-field="toggleState">' +
          optionHtml('', 'Either way', !row.toggleState) +
          optionHtml('on', 'On (ticked)', row.toggleState === 'on') +
          optionHtml('off', 'Off (unticked)', row.toggleState === 'off') +
          '</select><small class="macro-step-hint">On or off skips the click when it is already that way.</small></label>';
      }
      if (row.action === 'press') {
        html += '<label class="macro-field"><span>Key</span><input class="stg-input" data-field="keys" value="' + esc(row.keys) + '" maxlength="40" placeholder="Enter" autocomplete="off" spellcheck="false"></label>';
      }
      html += '<label class="macro-field"><span>Proof it worked</span><select class="stg-input" data-field="proofKind" data-action="macro-step-change">' +
        Object.keys(PROOF_LABELS_FOR_MACROS).map(function (kind) { return optionHtml(kind, PROOF_LABELS_FOR_MACROS[kind], row.proofKind === kind); }).join('') + '</select></label>';
      if (row.proofKind && row.proofKind !== 'dialogClosed') {
        html += '<label class="macro-field macro-field-wide"><span>' + (row.proofKind === 'urlIncludes' ? 'Part of the address' : 'Text on the page') + '</span>' +
          '<input class="stg-input" data-field="proofText" value="' + esc(proofTextShown(row.proofText, draft)) + '" maxlength="200" autocomplete="off">' +
          (row.proofKind !== 'urlIncludes' && draft.inputs.length ? '<small class="macro-step-hint">' + esc('{' + (draft.inputs[0].label || draft.inputs[0].key) + '} stands for the value typed on that run.') + '</small>' : '') +
          '</label>';
      }
      if (row.proofKind) {
        html += '<label class="macro-field macro-field-narrow"><span>Wait (seconds)</span><input class="stg-input" type="number" min="1" max="60" data-field="proofSeconds" value="' + esc(row.proofSeconds) + '" placeholder="10"></label>';
      }
      html += '<label class="macro-field macro-field-narrow"><span>Which match</span><input class="stg-input" type="number" min="1" max="50" data-field="nth" value="' + esc(row.nth) + '" placeholder="Only one"></label>';
      if (row.action !== 'press' || String(row.name || '').trim()) {
        html += '<label class="macro-field macro-field-narrow"><span>Wait to appear (s)</span><input class="stg-input" type="number" min="1" max="60" data-field="findSeconds" value="' + esc(row.findSeconds) + '" placeholder="' + (row.optional ? '2' : '10') + '"></label>';
      }
      html += '</div>';
      html += '<div class="macro-step-checks">' +
        '<label class="macro-check"><input type="checkbox" data-field="optional"' + (row.optional ? ' checked' : '') + '> Skip when not on the page</label>' +
        '<label class="macro-check"><input type="checkbox" data-field="commit"' + (row.commit ? ' checked' : '') + '> Sends, saves, pays or deletes</label>' +
      '</div>';
      if (suggestion && suggestion.regions.length) {
        html += '<div class="macro-suggest"><span>The page has several of these. Use the one in:</span>' +
          suggestion.regions.map(function (region) {
            return '<button class="macro-chip" data-action="macro-use-within" data-step-index="' + index + '" data-within="' + esc(region) + '">' + esc(region) + '</button>';
          }).join('') + '</div>';
      } else if (suggestion) {
        html += '<div class="macro-suggest"><span>The page has several of these with no section names. Set "Which match" to pick one by its order on the page.</span></div>';
      }
      html += '</div></div>';
      return html;
    }

    // The steps as a chain: a + above the first card, between each pair and below the last. Each
    // adds a Click step at its own place.
    function flowHtml(draft) {
      const count = draft.steps.length;
      const addHtml = function (at) {
        const label = !count ? 'Add the first step'
          : (at === 0 ? 'Add a step before step 1'
            : (at === count ? 'Add a step after step ' + count : 'Add a step between steps ' + at + ' and ' + (at + 1)));
        const place = !count ? ' is-only' : (at === 0 ? ' is-first' : (at === count ? ' is-last' : ''));
        return '<div class="macro-flow-link' + place + '">' +
          '<button type="button" class="macro-flow-add" data-action="macro-add-step" data-insert-at="' + at + '" title="' + label + '" aria-label="' + label + '">' + (ic.plus12 || '+') + '</button>' +
        '</div>';
      };
      if (!count) return '<div class="macro-flow">' + addHtml(0) + '<div class="macro-section-empty macro-flow-empty">No steps yet. Press + to add one.</div></div>';
      let html = '<div class="macro-flow">';
      draft.steps.forEach(function (row, index) { html += addHtml(index) + stepEditorHtml(row, index, draft); });
      return html + addHtml(count) + '</div>';
    }

    // Where an element sits in the editor's scroll box, so a redraw can put a card back under the
    // pointer that changed it.
    function topInEditor(el) {
      const body = byId('macro-editor-body');
      if (!body || !el) return null;
      return el.getBoundingClientRect().top - body.getBoundingClientRect().top;
    }

    // After a redraw: card place.index goes back to place.top, the spot the click was at, so a card
    // that opens, closes or moves stays under the pointer while the cards around it change height.
    // With reveal, an open card is then scrolled only as far as needed to show it whole, or its top
    // when it is taller than the box.
    function placeStep(body, place) {
      const stepEl = body.querySelector('.macro-step[data-step-index="' + Number(place.index) + '"]');
      if (!stepEl) return;
      const margin = 12;
      if (typeof place.top === 'number') body.scrollTop += (stepEl.getBoundingClientRect().top - body.getBoundingClientRect().top) - place.top;
      if (!place.reveal || !stepEl.classList.contains('is-open')) return;
      const box = stepEl.getBoundingClientRect();
      const bodyBox = body.getBoundingClientRect();
      if (box.top < bodyBox.top + margin) body.scrollTop -= (bodyBox.top + margin) - box.top;
      else if (box.bottom > bodyBox.bottom - margin) body.scrollTop += Math.min(box.bottom - (bodyBox.bottom - margin), box.top - (bodyBox.top + margin));
    }

    // Keeps the open card and the "Use the one in" offer on the same step when steps are added,
    // moved or removed. mapIndex returns the step's new index, or null when it is gone.
    function remapStepIndexes(mapIndex) {
      if (editorState.openIndex != null) editorState.openIndex = mapIndex(editorState.openIndex);
      if (editorState.suggestion) {
        const moved = mapIndex(editorState.suggestion.index);
        editorState.suggestion = moved == null ? null : Object.assign({}, editorState.suggestion, { index: moved });
      }
    }

    // Save's errors name a step by number ("Step 3: ..."). A collapsed card hides the field at
    // fault, so the cards named are marked until the next redraw.
    function markStepErrors(errors) {
      const named = {};
      (Array.isArray(errors) ? errors : []).forEach(function (line) {
        const match = /^Step (\d+)\b/.exec(String(line || ''));
        if (match) named[Number(match[1]) - 1] = true;
      });
      root.querySelectorAll('#macro-editor-body .macro-step').forEach(function (stepEl) {
        stepEl.classList.toggle('has-error', Boolean(named[Number(stepEl.dataset.stepIndex)]));
      });
    }

    // The fields of a step that clicks every control of a kind whose row has some words. The kind and
    // the words are required; a name narrows it to one control of each row.
    function eachStepEditorHtml(row) {
      const roles = ROLE_CHOICES_FOR_MACROS.indexOf(row.role) === -1 ? ROLE_CHOICES_FOR_MACROS.concat([row.role]) : ROLE_CHOICES_FOR_MACROS;
      let html = '<div class="macro-step-grid">' +
        '<label class="macro-field"><span>Kind</span><select class="stg-input" data-field="role" data-action="macro-step-change">' +
          roles.map(function (role) { return optionHtml(role, role || 'Choose one', row.role === role); }).join('') + '</select></label>' +
        '<label class="macro-field macro-field-wide"><span>Rows that have these words</span>' +
          '<input class="stg-input" data-field="rowHas" value="' + esc(row.rowHas) + '" maxlength="120" placeholder="reddit" autocomplete="off" spellcheck="false"></label>' +
        '<label class="macro-field macro-field-wide"><span>' + (row.targetKind === 'hint' ? 'Icon (no name on the page)' : 'Control name (empty for any of this kind)') + '</span>' +
          '<input class="stg-input" data-field="name" value="' + esc(row.name) + '" maxlength="120" autocomplete="off" spellcheck="false"></label>' +
        '<label class="macro-field"><span>In (dialog or section)</span><input class="stg-input" data-field="within" value="' + esc(row.within) + '" maxlength="120" placeholder="Anywhere" autocomplete="off"></label>';
      if (row.toggleState || TOGGLE_ROLES_FOR_MACROS.indexOf(row.role) !== -1) {
        html += '<label class="macro-field"><span>After the click</span><select class="stg-input" data-field="toggleState">' +
          optionHtml('', 'Either way', !row.toggleState) +
          optionHtml('on', 'On (ticked)', row.toggleState === 'on') +
          optionHtml('off', 'Off (unticked)', row.toggleState === 'off') +
          '</select></label>';
      }
      html += '<label class="macro-field"><span>When no row has them</span><select class="stg-input" data-field="whenNone">' +
          optionHtml('', 'End as done', row.whenNone !== 'continue') +
          optionHtml('continue', 'Go to next step', row.whenNone === 'continue') +
        '</select></label>' +
        '<label class="macro-field macro-field-narrow"><span>Wait to appear (s)</span><input class="stg-input" type="number" min="1" max="60" data-field="findSeconds" value="' + esc(row.findSeconds) + '" placeholder="10"></label>' +
        '</div>' +
        '<div class="macro-step-hint">Clicks every control of this kind in a row that has these words, up to 50. The first two are clicked one at a time and the rest together. A control already as the step leaves it is not clicked. Nothing is clicked when a row has two such controls or more than 50 rows match, and never a control that sends, saves, pays or deletes.</div>';
      return html;
    }

    // The fields of a step that reads the page or saves a note or clip, which has no control to find.
    function readStepEditorHtml(row) {
      if (row.action === 'copy') {
        return '<div class="macro-step-grid">' +
          '<label class="macro-field macro-field-wide"><span>Section to copy</span>' +
          '<input class="stg-input" data-field="from" value="' + esc(row.from) + '" maxlength="120" placeholder="Whole page" autocomplete="off" spellcheck="false"></label>' +
          '<label class="macro-field"><span>Wait for more rows (s)</span>' +
          '<input class="stg-input" data-field="growSeconds" type="number" min="0.5" max="60" step="0.5" value="' + esc(row.growSeconds) + '" placeholder="2"></label>' +
          '</div>' +
          '<div class="macro-step-hint">The heading of the part to copy, as the page shows it. Empty copies the whole page. The text is saved as Markdown. A long list is scrolled to load all its rows; the copy stops once the end shows no new rows for this long and no sign of loading. Raise it for a site slow to load more.</div>' +
          '<div class="macro-step-checks">' +
            '<label class="macro-check"><input type="checkbox" data-field="optional"' + (row.optional ? ' checked' : '') + '> Skip when not on the page</label>' +
          '</div>';
      }
      if (row.action === 'ai') {
        return '<div class="macro-step-grid">' +
          '<label class="macro-field macro-field-wide"><span>Instruction</span>' +
          '<textarea class="stg-input macro-ai-prompt" data-field="aiPrompt" rows="3" maxlength="2000" placeholder="Summarize the copied text in five bullet points">' + esc(row.aiPrompt) + '</textarea></label>' +
          '<label class="macro-field"><span>Model</span><select class="stg-input" data-field="aiModel">' +
            optionHtml('', 'Helper model', row.aiModel !== 'chat') +
            optionHtml('chat', 'Chat model', row.aiModel === 'chat') +
          '</select></label>' +
          '</div>' +
          '<div class="macro-step-hint">Each run sends the text the copy steps before this one took, with this instruction, to the model. Its answer is {ai} in a later note. {page title}, {page url} and {date} can go in the instruction. The helper model is the default; both are the ones picked in Settings.</div>';
      }
      if (row.action === 'images') {
        return '<div class="macro-step-grid">' +
          '<label class="macro-field macro-field-wide"><span>Section with the images</span>' +
          '<input class="stg-input" data-field="from" value="' + esc(row.from) + '" maxlength="120" placeholder="Whole page" autocomplete="off" spellcheck="false"></label>' +
          '<label class="macro-field"><span>Smallest size (px)</span>' +
          '<input class="stg-input" data-field="minSize" type="number" min="1" max="10000" step="1" value="' + esc(row.minSize) + '" placeholder="Any"></label>' +
          '</div>' +
          '<div class="macro-step-hint">Saves up to 100 images from this section, found by its heading as the page shows it, or from the whole page when it is empty. An image that links straight to a larger file is saved from the link. Images whose shorter side is under the smallest size, such as icons, are left out. One image comes as a file and several as one zip, in Downloads/ABChat when "Save images straight to Downloads" is on in Settings.</div>' +
          '<div class="macro-step-checks">' +
            '<label class="macro-check"><input type="checkbox" data-field="optional"' + (row.optional ? ' checked' : '') + '> Skip when the section is not on the page</label>' +
          '</div>';
      }
      if (row.action === 'clip') {
        return '<div class="macro-step-grid">' +
          '<label class="macro-field macro-field-wide"><span>Clip title</span>' +
          '<input class="stg-input" data-field="noteTitle" value="' + esc(row.noteTitle) + '" maxlength="200" autocomplete="off"></label>' +
          '</div>' +
          '<div class="macro-step-hint">Saves exactly what the copy steps since the last save took, as a clip. {page title}, {page url} and {date} can go in the title. Clips are deleted after the days set in Settings unless starred; use Save note for text to keep. A later Ask AI step and note still get the copied text.</div>';
      }
      return '<div class="macro-step-grid">' +
        '<label class="macro-field macro-field-wide"><span>Note title</span>' +
        '<input class="stg-input" data-field="noteTitle" value="' + esc(row.noteTitle) + '" maxlength="200" autocomplete="off"></label>' +
        '<label class="macro-field macro-field-wide"><span>Note text</span>' +
        '<textarea class="stg-input macro-note-body" data-field="noteBody" rows="3" maxlength="2000" spellcheck="false">' + esc(row.noteBody) + '</textarea></label>' +
        '</div>' +
        '<div class="macro-step-hint">{page title}, {page url} and {date} name the page and the day. {copied} is the text the copy steps before this one took, and {ai} is what an Ask AI step before this one wrote.</div>';
    }

    // fresh: a newly opened editor. Chrome gives a hidden element back its old scroll offset when it
    // is shown again, so without this the editor opens where the last one was left.
    function renderEditor(fresh) {
      const overlay = byId('macro-editor-overlay');
      const body = byId('macro-editor-body');
      const heading = byId('macro-editor-heading');
      if (!overlay || !body || !editorState) return;
      const draft = editorState.draft;
      editorState.shownLabels = draft.inputs.map(function (input) { return { key: input.key, label: input.label }; });
      if (heading) heading.textContent = editorState.id == null ? 'New macro' : (editorState.repair ? 'Update macro' : 'Edit macro');
      let html = '';
      if (editorState.repair) html += repairBannerHtml(editorState.repair);
      if (editorState.problems && editorState.problems.length) {
        html += '<div class="macro-problems" role="note"><div class="macro-problems-title">Check these before saving</div><ul>' +
          editorState.problems.map(function (problem) { return '<li>' + (problem.step ? 'Near step ' + problem.step + ': ' : '') + esc(problem.text) + '</li>'; }).join('') +
          '</ul></div>';
      }
      if (editorState.fromReply && editorState.fromReply.starts.length > 1) html += startPickerHtml(editorState.fromReply);
      html += '<div class="agent-editor-field"><label class="agent-editor-label" for="macro-ed-title">Name</label>' +
        '<input class="stg-input agent-editor-full" id="macro-ed-title" type="text" maxlength="80" value="' + esc(draft.title) + '" placeholder="Update my phone number"></div>';
      html += '<div class="agent-editor-field"><label class="agent-editor-label" for="macro-ed-slug">Command</label>' +
        '<div class="agent-editor-slug-wrap"><span class="agent-editor-slug-prefix">/</span>' +
        '<input class="stg-input agent-editor-slug-input" id="macro-ed-slug" type="text" maxlength="48" autocomplete="off" spellcheck="false" value="' + esc(draft.slug) + '"></div>' +
        '<span class="agent-editor-hint">Type it in the chat box to run the macro. Lowercase letters, numbers and hyphens.</span></div>';
      html += '<div class="agent-editor-field"><label class="agent-editor-label" for="macro-ed-start">Start page</label>' +
        '<input class="stg-input agent-editor-full" id="macro-ed-start" type="text" value="' + esc(draft.startUrl) + '" autocomplete="off" spellcheck="false">' +
        '<span class="agent-editor-hint">Runs only on ' + esc(hostOf(draft.origin) || 'its site') + '. From another site, Open and run loads this page first. Leave it empty to run on whichever page of the site is open.</span></div>';
      html += '<label class="macro-check macro-check-block"><input type="checkbox" id="macro-ed-ask"' + (draft.askBeforeCommit ? ' checked' : '') + '> Ask me before a step that sends, saves, pays or deletes</label>';
      html += '<div class="macro-sub-head"><span>Values asked each run</span><button class="btn-ghost btn-sm" data-action="macro-add-input">' + (ic.plus12 || '+') + ' Add</button></div>';
      if (draft.inputs.length) {
        html += draft.inputs.map(function (input, index) {
          return '<div class="macro-input-row" data-input-index="' + index + '">' +
            '<input class="stg-input" data-field="label" value="' + esc(input.label) + '" maxlength="80" placeholder="What to ask for" aria-label="Value name">' +
            '<input class="stg-input" data-field="default" value="' + esc(input.default) + '" maxlength="2000" placeholder="Default (optional)" aria-label="Default value">' +
            '<button class="btn-icon" data-action="macro-remove-input" data-input-index="' + index + '" title="Remove value" aria-label="Remove value">' + (ic.x12 || '&times;') + '</button>' +
          '</div>';
        }).join('');
      } else {
        html += '<div class="macro-section-empty">None. Add one to type something different each run.</div>';
      }
      html += '<div class="macro-sub-head"><span>Steps</span></div>';
      html += flowHtml(draft);
      html += '<div class="agent-editor-error" id="macro-ed-error" role="alert"></div>';
      body.innerHTML = html;
      overlay.classList.remove('hidden');
      if (fresh === true) body.scrollTop = 0;
      // A redraw with no place keeps the scroll where it was, so changing a field's choice inside
      // the open card does not move the page.
      const place = editorState.place;
      editorState.place = null;
      if (place) placeStep(body, place);
    }

    // Save as macro: which of the chat's messages the steps start at. The guess is chosen, and
    // marked when it reaches back past the reply's own turn, so a wrong one is plain to see.
    function startPickerHtml(fromReply) {
      const options = fromReply.starts.map(function (start, index) {
        const label = (index === 0 ? 'This turn' : 'Last ' + (index + 1) + ' turns') + ': "' + start.text + '"';
        return optionHtml(String(start.id), label, start.id === fromReply.startAt);
      }).join('');
      const own = fromReply.starts[0];
      let hint = 'The steps run from this message to the reply. Changing it builds the steps again, and changes made to them are lost.';
      if (fromReply.agent) {
        hint = (fromReply.startAt === fromReply.agent.startAt
          ? 'The agent chose this message as where the task started.'
          : 'The agent chose "' + fromReply.agent.startText + '". From another message, steps it left out as mistakes are put back.') +
          ' Changing it builds the steps again, and changes made to them are lost.';
      } else if (fromReply.guess !== own.id && fromReply.startAt === fromReply.guess) {
        hint = 'Your last message, "' + own.text + '", answered a question the agent asked, so the steps start at the request before it. ' + hint;
      }
      return '<div class="agent-editor-field"><label class="agent-editor-label" for="macro-ed-from">Steps from</label>' +
        '<select class="stg-input agent-editor-full" id="macro-ed-from" data-action="macro-start-change">' + options + '</select>' +
        '<span class="agent-editor-hint">' + esc(hint) + '</span></div>';
    }

    // What Update macro changed, above the review screen.
    function repairBannerHtml(repairForBanner) {
      let text;
      if (repairForBanner.slow) {
        text = 'The agent did the same steps this macro has, and they worked, so the page was probably slow. Step ' +
          (repairForBanner.slow.index + 1) + ' now waits up to ' + repairForBanner.slow.seconds + ' seconds.';
      } else {
        const failedNumber = repairForBanner.failedIndex + 1;
        text = 'The agent finished this macro after step ' + failedNumber + ' failed. ' +
          (repairForBanner.failedIndex > 0 ? (failedNumber === 2 ? 'Step 1 is kept as it was. ' : 'Steps 1 to ' + (failedNumber - 1) + ' are kept as they were. ') : '') +
          'From step ' + failedNumber + ' on, the steps are the agent\'s, marked where they are new or changed.';
      }
      let html = '<div class="macro-repair" role="note"><div class="macro-repair-title">' + esc(text) + ' Nothing is saved until you click Save.</div>';
      if (repairForBanner.removed && repairForBanner.removed.length) {
        html += '<div class="macro-repair-removed">Taken out, since the agent did not do them:<ul>' +
          repairForBanner.removed.map(function (line) { return '<li>' + esc(line) + '</li>'; }).join('') + '</ul></div>';
      }
      return html + '</div>';
    }

    function showEditorError(lines) {
      const errEl = byId('macro-ed-error');
      if (!errEl) return;
      const list = Array.isArray(lines) ? lines : [String(lines || '')];
      errEl.innerHTML = list.filter(Boolean).slice(0, 6).map(function (line) { return '<div>' + esc(line) + '</div>'; }).join('');
    }

    async function openEditor(macroId, focus) {
      const repoNow = repo();
      if (!repoNow) return;
      const macro = await repoNow.getMacro(macroId).catch(function () { return null; });
      if (!macro) { toast('That macro no longer exists.'); loadList(); return; }
      // openIndex: the one card showing its fields, or null with every card collapsed. place: where
      // the next redraw puts a card (placeStep), used once.
      editorState = { id: Number(macro.id), draft: draftFromMacro(macro), problems: [], openIndex: null, place: null, suggestion: null };
      if (focus && Number.isInteger(focus.index) && focus.index >= 0 && focus.index < editorState.draft.steps.length) {
        editorState.openIndex = focus.index;
        editorState.place = { index: focus.index, top: 12, reveal: true };
        if (focus.candidates) {
          const seen = {};
          const regions = [];
          focus.candidates.forEach(function (candidate) {
            const region = String((candidate && candidate.region) || '').trim();
            if (region && !seen[region.toLowerCase()]) { seen[region.toLowerCase()] = true; regions.push(region); }
          });
          editorState.suggestion = { index: focus.index, regions: regions };
        }
      }
      if (typeof deps.setTab === 'function') deps.setTab('macros');
      renderEditor(true);
    }

    function closeEditor() {
      editorState = null;
      const overlay = byId('macro-editor-overlay');
      if (overlay) overlay.classList.add('hidden');
    }

    async function saveEditor() {
      if (!editorState) return;
      collectEditor();
      const rulesNow = rules();
      const repoNow = repo();
      if (!rulesNow || !repoNow) return;
      const macro = macroFromDraft(editorState.draft);
      const checked = rulesNow.validateMacro(macro);
      const errors = checked.errors.slice();
      const skillSlugs = typeof deps.getSkillSlugs === 'function' ? await deps.getSkillSlugs().catch(function () { return []; }) : [];
      const slugProblem = rulesNow.slugProblem(macro.slug, skillSlugs);
      if (slugProblem && errors.indexOf(slugProblem) === -1) errors.unshift(slugProblem);
      if (errors.length) { showEditorError(errors); markStepErrors(errors); return; }
      // An update is built on the macro as it was when it opened. Edited since, in this tab or
      // another, it would be overwritten with steps made for the old version.
      if (editorState.repair) {
        const current = await repoNow.getMacro(editorState.id).catch(function () { return null; });
        if (!current) { showEditorError('That macro no longer exists.'); return; }
        if (rulesNow.fingerprint(current) !== editorState.repair.fingerprint) {
          showEditorError('The macro was changed while this was open, so the update was not saved. Close this and choose Update macro again.');
          return;
        }
      }
      try {
        if (editorState.id == null) await repoNow.createMacro(checked.macro);
        else await repoNow.updateMacro(editorState.id, checked.macro);
      } catch (err) {
        showEditorError((err && err.message) || 'The macro could not be saved.');
        return;
      }
      const wasRepair = Boolean(editorState.repair);
      // A macro that saves images asks for the downloads permission now, while the user is here,
      // so a run never stops to ask. The worker opens the window only when they have not answered.
      if (checked.macro.steps.some(function (step) { return step.action === 'images'; })) {
        sendRuntime({ action: 'downloadsAskForMacro' });
      }
      closeEditor();
      toast(wasRepair ? 'Macro updated. Run it again to check it.' : 'Macro saved. Run it from this list or with /' + checked.macro.slug + '.');
      loadList();
    }

    async function uniqueSlug(base) {
      const repoNow = repo();
      const rulesNow = rules();
      const skillSlugs = typeof deps.getSkillSlugs === 'function' ? await deps.getSkillSlugs().catch(function () { return []; }) : [];
      let slug = base;
      for (let attempt = 2; attempt < 50; attempt++) {
        const taken = skillSlugs.indexOf(slug) !== -1 || rulesNow.slugProblem(slug, []) !== ''
          || Boolean(repoNow && await repoNow.getMacroBySlug(slug).catch(function () { return null; }));
        if (!taken) return slug;
        slug = base.slice(0, rulesNow.LIMITS.slugChars - String(attempt).length - 1) + '-' + attempt;
      }
      return slug;
    }

    // "Save as macro" under a reply: the steps come from the chat's saved messages, with no model
    // call, and open in the editor. They start at the reply's turn, or earlier when the user's last
    // message answered the agent's question (turnStarts), and "Steps from" changes it. Nothing is
    // saved until the user clicks Save.
    async function saveFromReply(chatId, messageId) {
      const rulesNow = rules();
      const repoNow = repo();
      if (!rulesNow || !repoNow) return;
      const messages = await repoNow.listMessagesByChatId(chatId).catch(function () { return []; });
      const list = Array.isArray(messages) ? messages : [];
      const startInfo = rulesNow.turnStarts(list, messageId);
      let startAt = startInfo.guess;
      let built = rulesNow.stepsFromRun(list, messageId, startAt != null ? { startAt: startAt } : undefined);
      if (!built.steps.length && startInfo.starts.length && startAt !== startInfo.starts[0].id) {
        startAt = startInfo.starts[0].id;
        built = rulesNow.stepsFromRun(list, messageId);
      }
      if (!built.steps.length) {
        toast(built.problems.length ? built.problems[0].text : 'This reply has no page steps a macro can repeat.');
        return;
      }
      const title = (built.suggestedTitle || 'New macro').slice(0, rulesNow.LIMITS.titleChars);
      const slug = await uniqueSlug(rulesNow.slugify(title).slice(0, 32).replace(/-+$/, '') || 'macro');
      editorState = {
        id: null,
        draft: draftFromMacro({
          title: title,
          slug: slug,
          origin: built.origin,
          startUrl: built.startUrl,
          askBeforeCommit: true,
          inputs: built.inputs,
          steps: built.steps
        }),
        problems: built.problems,
        openIndex: null,
        place: null,
        suggestion: null,
        fromReply: {
          chatId: chatId,
          messageId: messageId,
          starts: startInfo.starts,
          guess: startInfo.guess,
          startAt: startAt,
          // What the editor suggested, so a new start replaces only what the user left alone.
          suggested: { title: title, slug: slug, startUrl: built.startUrl }
        }
      };
      if (typeof deps.setTab === 'function') deps.setTab('macros');
      renderEditor(true);
    }

    // The problems the review screen lists for an agent's draft, with each step it left out as a
    // mistake named, so a wrong leave-out is plain to see.
    function draftProblems(built) {
      return built.problems.concat(built.leftOut.map(function (entry) {
        return { step: 0, text: 'The agent left out a step it took by mistake: ' + entry.text + '.' };
      }));
    }

    // "Review macro" under a reply, and the screen the panel opens when a run that drafted ends in
    // the tab that sent it (auto). The agent's draft_macro call is read back from the chat and the
    // steps built again from its own arguments, the way the loop built them, so the screen holds
    // what the agent was told. Nothing is saved until the user clicks Save. An editor already open
    // is left alone when auto.
    async function reviewDraft(chatId, draftMessageId, auto) {
      const rulesNow = rules();
      const repoNow = repo();
      if (!rulesNow || !repoNow || !Number.isFinite(draftMessageId)) return;
      if (auto === true && editorState) {
        toast('The agent drafted a macro. Choose Review macro under its reply when you are done here.');
        return;
      }
      const messages = await repoNow.listMessagesByChatId(chatId).catch(function () { return []; });
      if (auto === true && editorState) return;
      const list = Array.isArray(messages) ? messages : [];
      const call = rulesNow.draftCall(list, draftMessageId);
      if (!call) { toast('The agent\'s draft is no longer in this chat.'); return; }
      const request = {
        startsAt: typeof call.args.starts_at === 'string' ? call.args.starts_at : '',
        leaveOut: Array.isArray(call.args.leave_out) ? call.args.leave_out : [],
        title: typeof call.args.title === 'string' ? call.args.title : ''
      };
      const built = rulesNow.draftFromChat(list, draftMessageId, request);
      if (!built.ok) { toast(built.error || 'This draft has no page steps a macro can repeat.'); return; }
      const title = (built.title || 'New macro').slice(0, rulesNow.LIMITS.titleChars);
      const slug = await uniqueSlug(rulesNow.slugify(title).slice(0, 32).replace(/-+$/, '') || 'macro');
      if (auto === true && editorState) return;
      editorState = {
        id: null,
        draft: draftFromMacro({
          title: title,
          slug: slug,
          origin: built.origin,
          startUrl: built.startUrl,
          askBeforeCommit: true,
          inputs: built.inputs,
          steps: built.steps
        }),
        problems: draftProblems(built),
        openIndex: null,
        place: null,
        suggestion: null,
        fromReply: {
          chatId: chatId,
          messageId: draftMessageId,
          starts: built.starts,
          guess: built.startAt,
          startAt: built.startAt,
          suggested: { title: title, slug: slug, startUrl: built.startUrl },
          // The agent's own start and leave-outs. Its leave-outs name steps counted from its start,
          // so they apply only while the steps start there.
          agent: { startAt: built.startAt, startText: built.startText, request: request }
        }
      };
      if (typeof deps.setTab === 'function') deps.setTab('macros');
      renderEditor(true);
    }

    // "Steps from" changed: the steps are built again from that message. The name, command and
    // start page follow only when the user had not changed them.
    async function changeStart(startId) {
      const state = editorState;
      if (!state || !state.fromReply || !Number.isFinite(startId)) return;
      collectEditor();
      const rulesNow = rules();
      const repoNow = repo();
      if (!rulesNow || !repoNow) return;
      const from = state.fromReply;
      const messages = await repoNow.listMessagesByChatId(from.chatId).catch(function () { return []; });
      if (editorState !== state) return;
      const list = Array.isArray(messages) ? messages : [];
      const agent = from.agent || null;
      const built = agent
        ? rulesNow.draftFromChat(list, from.messageId, {
          startAtId: startId,
          leaveOut: startId === agent.startAt ? agent.request.leaveOut : [],
          title: agent.request.title
        })
        : rulesNow.stepsFromRun(list, from.messageId, { startAt: startId });
      if (!built.steps.length) {
        renderEditor();
        showEditorError(built.problems.length ? built.problems[0].text : (built.error || 'From that message there are no page steps a macro can repeat.'));
        return;
      }
      const draft = state.draft;
      const title = (built.suggestedTitle || 'New macro').slice(0, rulesNow.LIMITS.titleChars);
      if (draft.title === from.suggested.title) { draft.title = title; from.suggested.title = title; }
      if (draft.slug === from.suggested.slug) {
        const slug = await uniqueSlug(rulesNow.slugify(title).slice(0, 32).replace(/-+$/, '') || 'macro');
        if (editorState !== state) return;
        draft.slug = slug;
        from.suggested.slug = slug;
      }
      if (draft.startUrl === from.suggested.startUrl) { draft.startUrl = built.startUrl; from.suggested.startUrl = built.startUrl; }
      draft.origin = built.origin || draft.origin;
      draft.inputs = built.inputs.map(function (input) { return { key: input.key, label: input.label, default: input.default || '' }; });
      draft.steps = built.steps.map(stepToEditor);
      state.openIndex = null;
      state.suggestion = null;
      state.problems = agent ? draftProblems(built) : built.problems;
      from.startAt = startId;
      renderEditor();
    }

    // "Update macro" under a reply in a chat "Let the agent finish" started: the macro that failed,
    // with the agent's steps in place of the failed step and the ones after it. Opens the review
    // screen; nothing is saved until the user clicks Save.
    async function updateFromReply(chatId, messageId, handoffMessageId) {
      const rulesNow = rules();
      const repoNow = repo();
      if (!rulesNow || !repoNow) return;
      const messages = await repoNow.listMessagesByChatId(chatId).catch(function () { return []; });
      const list = Array.isArray(messages) ? messages : [];
      const handoff = list.find(function (message) { return message && Number(message.id) === Number(handoffMessageId); });
      const link = handoff ? rulesNow.normalizeRepairLink(handoff.macroRepair) : null;
      if (!link) { toast('This chat no longer says which macro it was finishing.'); return; }
      const macro = await repoNow.getMacro(link.macroId).catch(function () { return null; });
      if (!macro) { toast('That macro no longer exists.'); return; }
      const built = rulesNow.repairFromRun(macro, list, messageId, handoffMessageId, link);
      if (built.error) { toast(built.error); return; }
      if (built.unchanged) { toast('The agent did the same steps the macro has, so there is nothing to change. The page may have been briefly different. Run the macro again.'); return; }
      const draft = draftFromMacro(macro);
      draft.inputs = built.macro.inputs.map(function (input) { return { key: input.key, label: input.label, default: input.default || '' }; });
      draft.steps = built.macro.steps.map(function (step, index) {
        const change = built.changes[index];
        return stepToEditor(Object.assign({}, step, { change: change === 'new' || change === 'changed' ? change : '' }));
      });
      editorState = {
        id: Number(macro.id),
        draft: draft,
        problems: built.problems,
        openIndex: null,
        place: null,
        suggestion: null,
        repair: { failedIndex: link.failedIndex, removed: built.removed, slow: built.slow, fingerprint: rulesNow.fingerprint(macro) }
      };
      if (typeof deps.setTab === 'function') deps.setTab('macros');
      renderEditor(true);
    }

    function editStructure(change) {
      if (!editorState) return;
      collectEditor();
      change(editorState.draft);
      renderEditor();
    }

    // ---- Running ----

    function isRunActive() {
      return Boolean(runUpdate && !runUpdate.final);
    }

    async function startRun(macroId, values, openStart) {
      if (isRunActive()) { toast('A macro is already running in this tab.'); return; }
      lastStart = { macroId: Number(macroId), values: values || {}, openStart: openStart === true };
      pendingStart = null;
      runCardClosedFor = '';
      runUpdate = { runId: '', macroId: Number(macroId), title: runUpdate && runUpdate.title || '', state: 'starting', final: false, steps: [], current: -1 };
      renderRunCard();
      const reply = await sendRuntime({ action: 'macroRunStart', macroId: Number(macroId), values: values || {}, openStart: openStart === true });
      if (!reply.ok) {
        const failedAt = new Date().toISOString();
        runUpdate = { runId: '', macroId: Number(macroId), title: '', state: 'failed', final: true, steps: [], reason: reply.error || 'The macro could not start.', failedIndex: -1, startedAt: failedAt, finishedAt: failedAt };
        renderRunCard();
        return;
      }
      if (runUpdate && !runUpdate.runId) runUpdate.runId = reply.runId || '';
    }

    // Run from the list or a /command. A macro that asks for values shows its form in the run card
    // first. prefill: text typed after the /command, used for the first value.
    async function requestRun(macroId, openStart, prefill) {
      if (isRunActive()) { toast('A macro is already running in this tab.'); return; }
      const repoNow = repo();
      if (!repoNow) return;
      const macro = await repoNow.getMacro(macroId).catch(function () { return null; });
      if (!macro) { toast('That macro no longer exists.'); return; }
      const inputs = Array.isArray(macro.inputs) ? macro.inputs : [];
      if (inputs.length === 1 && prefill) {
        const values = {};
        values[inputs[0].key] = prefill;
        startRun(macro.id, values, openStart);
        return;
      }
      if (inputs.length) {
        pendingStart = { macro: macro, openStart: openStart === true, prefill: prefill || '' };
        runUpdate = null;
        runCardClosedFor = '';
        renderRunCard();
        const firstInput = root.querySelector('#macro-run-card .macro-run-input');
        if (firstInput) firstInput.focus();
        return;
      }
      startRun(macro.id, {}, openStart);
    }

    // The chat box's /command. Resolves true when it named a macro and the run was started here;
    // false sends the text as an ordinary message. A skill with the same command wins, so a message
    // that worked before macros keeps its meaning.
    async function runCommand(text, trusted) {
      const match = /^\/([a-z0-9-]+)(?:\s+([\s\S]*))?$/.exec(String(text || '').trim());
      if (!match || !trusted) return false;
      const repoNow = repo();
      if (!repoNow || typeof repoNow.getMacroBySlug !== 'function') return false;
      const macro = await repoNow.getMacroBySlug(match[1]).catch(function () { return null; });
      if (!macro) return false;
      const skillSlugs = typeof deps.getSkillSlugs === 'function' ? await deps.getSkillSlugs().catch(function () { return []; }) : [];
      if (skillSlugs.indexOf(match[1]) !== -1) return false;
      // On another site the run card offers to open the start page; a typed command never loads a
      // page on its own.
      requestRun(macro.id, false, String(match[2] || '').trim());
      return true;
    }

    function stepMark(status) {
      if (status === 'ok') return ic.check12 || '&#10003;';
      if (status === 'failed') return ic.x12 || '&times;';
      if (status === 'running') return '<span class="macro-spin"></span>';
      if (status === 'skipped') return '&ndash;';
      return '';
    }

    function runStateText(update) {
      const total = update.steps.length;
      if (update.state === 'starting') return 'Starting';
      if (update.state === 'running') return update.question ? 'Waiting for you' : 'Step ' + (Math.max(0, update.current) + 1) + ' of ' + total;
      if (update.state === 'done') return 'Done';
      if (update.state === 'stopped') return 'Stopped';
      if (update.failedIndex >= 0) return 'Failed at step ' + (update.failedIndex + 1);
      return 'Could not run';
    }

    function renderRunCard() {
      const card = byId('macro-run-card');
      if (!card) return;
      if (pendingStart) {
        const macro = pendingStart.macro;
        card.className = 'macro-run-card is-inputs';
        card.innerHTML =
          '<div class="macro-run-head"><span class="macro-run-title">' + esc(macro.title || 'Macro') + '</span>' +
            '<button class="btn-icon macro-run-close" data-action="macro-run-cancel-inputs" title="Cancel" aria-label="Cancel">' + (ic.x12 || '&times;') + '</button></div>' +
          '<div class="macro-run-inputs">' +
            macro.inputs.map(function (input, index) {
              const value = index === 0 && pendingStart.prefill ? pendingStart.prefill : (input.default || '');
              return '<label class="macro-field macro-field-wide"><span>' + esc(input.label) + '</span>' +
                '<input class="stg-input macro-run-input" data-input-key="' + esc(input.key) + '" value="' + esc(value) + '" maxlength="2000" autocomplete="off"></label>';
            }).join('') +
          '</div>' +
          '<div class="macro-run-actions">' +
            '<button class="btn-primary btn-sm" data-action="macro-run-start">' + (pendingStart.openStart ? 'Open and run' : 'Run') + '</button>' +
            '<button class="btn-ghost btn-sm" data-action="macro-run-cancel-inputs">Cancel</button>' +
          '</div>';
        return;
      }
      if (!runUpdate || (runUpdate.final && runCardClosedFor && runCardClosedFor === (runUpdate.runId || 'none'))) {
        card.className = 'macro-run-card hidden';
        card.innerHTML = '';
        return;
      }
      const update = runUpdate;
      const stateClass = update.final ? (update.state === 'done' ? 'is-done' : (update.state === 'stopped' ? 'is-stopped' : 'is-failed')) : 'is-running';
      const stepsShown = !update.final || runStepsShownFor === (update.runId || 'none');
      let html = '<div class="macro-run-head">' +
        '<span class="macro-run-badge ' + stateClass + '">' + esc(runStateText(update)) + '</span>' +
        '<span class="macro-run-title">' + esc(update.title || 'Macro') + '</span>' +
        (update.final
          // Details shows only on the one-line strip a failed run leaves on other tabs.
          ? '<button class="btn-ghost btn-sm macro-run-details" data-action="set-tab" data-tab="macros">Details</button>' +
            '<button class="btn-icon macro-run-close" data-action="macro-run-close" title="Close" aria-label="Close">' + (ic.x12 || '&times;') + '</button>'
          : '<button class="btn-ghost btn-sm macro-run-stop" data-action="macro-run-stop">' + (ic.stopSquare13 || '') + ' Stop</button>') +
      '</div>';
      if (update.final) {
        const summary = runSummaryText(update);
        const took = tookText(update.startedAt, update.finishedAt);
        const parts = [
          summary ? '<span class="macro-run-summary-text">' + esc(summary) + '</span>' : '',
          whenHtml(update.finishedAt, 'macro-run-when'),
          took ? '<span class="macro-run-took">' + esc(took) + '</span>' : ''
        ].filter(Boolean);
        if (update.steps.length) {
          parts.push('<button class="macro-run-steps-toggle" data-action="macro-run-toggle-steps" aria-expanded="' + (stepsShown ? 'true' : 'false') + '">' +
            (stepsShown ? 'Hide steps' : 'Show steps') + '</button>');
        }
        if (parts.length) html += '<div class="macro-run-summary">' + parts.join('') + '</div>';
      }
      if (update.steps.length) {
        html += '<ol class="macro-run-steps">' + update.steps.map(function (step, index) {
          return '<li class="macro-run-step is-' + esc(step.status) + (index === update.current && !update.final ? ' is-current' : '') + '">' +
            '<span class="macro-run-mark" aria-hidden="true">' + stepMark(step.status) + '</span>' +
            '<span class="macro-run-text">' + esc(step.text) +
              (step.detail && step.status !== 'failed' ? '<span class="macro-run-detail">' + esc(step.detail) + '</span>' : '') +
            '</span></li>';
        }).join('') + '</ol>';
      }
      if (update.question && !update.final) {
        html += '<div class="macro-run-question" role="alertdialog" aria-label="Confirm step">' +
          '<div class="macro-run-question-text">' + esc(update.question.text) + '</div>' +
          '<div class="macro-run-actions">' +
            '<button class="btn-primary btn-sm" data-action="macro-run-yes">Yes, go ahead</button>' +
            '<button class="btn-ghost btn-sm" data-action="macro-run-no">No, stop here</button>' +
          '</div></div>';
      }
      if (update.final && update.reason) html += '<div class="macro-run-reason">' + esc(update.reason) + '</div>';
      if (update.final && update.state !== 'done') {
        const actions = [];
        if (update.wrongSite && update.wrongSite.startUrl) actions.push('<button class="btn-primary btn-sm" data-action="macro-run-open-start">Open start page and run</button>');
        if (update.state === 'failed' && update.failedIndex >= 0) {
          actions.push('<button class="btn-ghost btn-sm" data-action="macro-run-fix">Fix this step</button>');
          if (update.handoff) actions.push('<button class="btn-ghost btn-sm" data-action="macro-run-handoff">Let the agent finish</button>');
        }
        if (lastStart && !update.wrongSite) actions.push('<button class="btn-ghost btn-sm" data-action="macro-run-again">Run again</button>');
        if (actions.length) html += '<div class="macro-run-actions">' + actions.join('') + '</div>';
      }
      // A finished card is drawn whole on every tab; is-away hides it off the Macros tab, or cuts a
      // failed run's to its head row, so a tab change only flips the class (onTab).
      card.className = 'macro-run-card ' + stateClass + (update.final ? ' is-final' : '') +
        (stepsShown ? '' : ' steps-folded') + (update.final && activeTab() !== 'macros' ? ' is-away' : '');
      card.innerHTML = html;
      const stepsEl = card.querySelector('.macro-run-steps');
      const currentEl = card.querySelector('.macro-run-step.is-current') || card.querySelector('.macro-run-step.is-failed');
      if (stepsEl && currentEl) stepsEl.scrollTop = Math.max(0, currentEl.offsetTop - stepsEl.offsetTop - 24);
    }

    // What a finished run's card says under its head: "All 8 steps passed", or how many passed.
    function runSummaryText(update) {
      const total = update.steps.length;
      if (!total) return '';
      const passed = update.steps.filter(function (step) { return step.status === 'ok'; }).length;
      const skipped = update.steps.filter(function (step) { return step.status === 'skipped'; }).length;
      const ofTotal = ' of ' + total + (total === 1 ? ' step' : ' steps');
      if (update.state === 'done') {
        if (!skipped) return total === 1 ? 'The step passed' : 'All ' + total + ' steps passed';
        return passed + ofTotal + ' passed, ' + skipped + ' skipped';
      }
      return passed + ofTotal + ' passed';
    }

    // The panel's tab changed. A finished card is shown in full on the Macros tab only.
    function onTab(tabForCard) {
      const card = byId('macro-run-card');
      if (!card || !runUpdate || !runUpdate.final) return;
      card.classList.toggle('is-away', String(tabForCard || '') !== 'macros');
    }

    // Tells the worker the card was closed, so the next page load in this tab leaves it closed.
    function dismissRunCard() {
      runCardClosedFor = (runUpdate && runUpdate.runId) || 'none';
      if (runUpdate && runUpdate.final && runUpdate.runId) sendRuntime({ action: 'macroRunDismiss', runId: runUpdate.runId });
    }

    function handleRunUpdate(update, optionsForUpdate) {
      if (!update || typeof update !== 'object') return;
      // Open and run went on in a new tab, which shows the card from then on. Kept here, the card
      // would say a step is starting forever, and the chat would refuse to send.
      if (update.moved === true) {
        if (runUpdate && runUpdate.runId && runUpdate.runId !== update.runId) return;
        runUpdate = null;
        pendingStart = null;
        renderRunCard();
        return;
      }
      const quiet = Boolean(optionsForUpdate && optionsForUpdate.quiet);
      const steps = Array.isArray(update.steps) ? update.steps : [];
      // A run seen going that has just ended, while the card for it is hidden on this tab.
      const endedNow = update.final === true && Boolean(runUpdate) && !runUpdate.final;
      runUpdate = Object.assign({}, update, { steps: steps, failedIndex: Number.isInteger(update.failedIndex) ? update.failedIndex : -1 });
      if (lastStart && update.macroId && Number(update.macroId) !== lastStart.macroId) lastStart = null;
      if (!lastStart && update.macroId) lastStart = { macroId: Number(update.macroId), values: {}, openStart: false };
      pendingStart = null;
      renderRunCard();
      if (!quiet && endedNow && activeTab() !== 'macros' && (update.state === 'done' || update.state === 'stopped')) {
        toast('Macro "' + (update.title || 'Macro') + '" ' + (update.state === 'done' ? 'finished' : 'stopped') + '. Its steps are in Macros.');
      }
    }

    // Draws the tab's run as the worker has it: when a panel loads mid-run (a step loaded a new
    // page) or soon after, when a page comes back from the back/forward cache, and when Stop finds
    // no run. The last two hold a card from before the run moved on, since its later updates went
    // to another page; with nothing to show, that card goes, or it says a step is running forever
    // and the chat refuses to send. No toast, since the run ended where the user could see it.
    async function restoreRunCard() {
      const seen = runUpdate;
      const reply = await sendRuntime({ action: 'macroRunSnapshot' });
      // An update that arrived during the wait is newer than the snapshot.
      if (runUpdate !== seen) return;
      const update = reply && reply.ok ? reply.update : null;
      const startedMs = update ? (Date.parse(update.startedAt || '') || 0) : 0;
      if (update && (!update.final || (startedMs && Date.now() - startedMs <= FINISHED_CARD_KEEP_MS_FOR_MACROS))) {
        handleRunUpdate(update, { quiet: true });
        return;
      }
      if (!runUpdate) return;
      runUpdate = null;
      renderRunCard();
    }

    // Chrome keeps a page it leaves and gives it back on Back or Forward, frozen as it was, with
    // every update sent meanwhile lost.
    function onPageShowForMacros(evt) {
      if (!evt || !evt.persisted) return;
      restoreRunCard();
      if (activeTab() === 'macros') loadList();
    }
    window.addEventListener('pageshow', onPageShowForMacros);

    function readRunValues() {
      const values = {};
      root.querySelectorAll('#macro-run-card .macro-run-input').forEach(function (inputEl) {
        values[inputEl.dataset.inputKey] = inputEl.value;
      });
      return values;
    }

    // ---- Actions routed from panelRuntime.js ----

    function onClick(action, target, evt) {
      const trusted = Boolean(evt && evt.isTrusted);
      const macroId = Number(target && target.dataset.macroId);
      const stepIndex = Number(target && target.dataset.stepIndex);
      switch (action) {
        case 'macro-edit': openEditor(macroId); break;
        case 'macro-run':
          if (!trusted) return;
          requestRun(macroId, target.dataset.openStart === '1', '');
          break;
        case 'macro-delete': {
          const listEl = byId('macros-list');
          if (!listEl || typeof deps.confirm !== 'function') return;
          deps.confirm(listEl, 'Delete this macro and its run history?', 'Delete', async function () {
            const repoNow = repo();
            if (repoNow) await repoNow.deleteMacro(macroId).catch(function () {});
            loadList();
          });
          break;
        }
        case 'macro-more': {
          const scope = target.dataset.scope === 'site' ? 'site' : 'others';
          loadPage(scope).then(renderList);
          break;
        }
        case 'macro-editor-cancel': closeEditor(); break;
        case 'macro-editor-save':
          if (!trusted) return;
          saveEditor();
          break;
        // A + in the chain: a Click step at that place, opened, where the + was.
        case 'macro-add-step': {
          const insertAt = Number(target && target.dataset.insertAt);
          const topOfAdd = topInEditor(target);
          editStructure(function (draft) {
            const at = Number.isInteger(insertAt) && insertAt >= 0 && insertAt <= draft.steps.length ? insertAt : draft.steps.length;
            draft.steps.splice(at, 0, stepToEditor({ action: 'click', target: { name: '' } }));
            remapStepIndexes(function (index) { return index >= at ? index + 1 : index; });
            editorState.openIndex = at;
            editorState.place = { index: at, top: topOfAdd, reveal: true };
          });
          break;
        }
        // Opens a collapsed card and closes the one that was open, or closes the open card.
        case 'macro-step-toggle': {
          const topOfToggle = topInEditor(target && target.closest('.macro-step'));
          editStructure(function (draft) {
            if (!draft.steps[stepIndex]) return;
            const opening = editorState.openIndex !== stepIndex;
            editorState.openIndex = opening ? stepIndex : null;
            editorState.place = { index: stepIndex, top: topOfToggle, reveal: opening };
          });
          break;
        }
        // No reveal: the card stays where it was, so its arrows stay under the pointer for the next press.
        case 'macro-step-up':
        case 'macro-step-down': {
          const topOfMove = topInEditor(target && target.closest('.macro-step'));
          editStructure(function (draft) {
            const to = action === 'macro-step-up' ? stepIndex - 1 : stepIndex + 1;
            if (!draft.steps[stepIndex] || to < 0 || to >= draft.steps.length) return;
            const moved = draft.steps.splice(stepIndex, 1)[0];
            draft.steps.splice(to, 0, moved);
            remapStepIndexes(function (index) { return index === stepIndex ? to : (index === to ? stepIndex : index); });
            editorState.place = { index: to, top: topOfMove, reveal: false };
          });
          break;
        }
        case 'macro-step-remove':
          editStructure(function (draft) {
            if (!draft.steps[stepIndex]) return;
            draft.steps.splice(stepIndex, 1);
            remapStepIndexes(function (index) { return index === stepIndex ? null : (index > stepIndex ? index - 1 : index); });
          });
          break;
        case 'macro-add-input':
          editStructure(function (draft) {
            let number = draft.inputs.length + 1;
            const keys = draft.inputs.map(function (input) { return input.key; });
            while (keys.indexOf('value' + number) !== -1) number++;
            draft.inputs.push({ key: 'value' + number, label: '', default: '' });
          });
          break;
        case 'macro-remove-input':
          editStructure(function (draft) {
            const removed = draft.inputs.splice(Number(target.dataset.inputIndex), 1)[0];
            if (!removed) return;
            draft.steps.forEach(function (row) { if (row.valueSource === removed.key) row.valueSource = 'text'; });
          });
          break;
        case 'macro-use-within':
          editStructure(function (draft) {
            const row = draft.steps[stepIndex];
            if (row) row.within = target.dataset.within || '';
            editorState.suggestion = null;
          });
          break;
        case 'macro-run-start':
          if (!trusted || !pendingStart) return;
          startRun(pendingStart.macro.id, readRunValues(), pendingStart.openStart);
          break;
        case 'macro-run-cancel-inputs':
          pendingStart = null;
          renderRunCard();
          break;
        case 'macro-run-stop':
          // No run to stop means the card is from before the run moved on, so it is drawn again.
          sendRuntime({ action: 'macroRunStop', runId: (runUpdate && runUpdate.runId) || '' }).then(function (reply) {
            if (!reply || !reply.ok) restoreRunCard();
          });
          break;
        case 'macro-run-yes':
        case 'macro-run-no':
          if (!trusted || !runUpdate || !runUpdate.question) return;
          sendRuntime({ action: 'macroRunAnswer', runId: runUpdate.runId, yes: action === 'macro-run-yes' });
          runUpdate.question = null;
          renderRunCard();
          break;
        case 'macro-run-close':
          dismissRunCard();
          renderRunCard();
          break;
        case 'macro-run-toggle-steps':
          if (!runUpdate || !runUpdate.final) return;
          runStepsShownFor = runStepsShownFor === (runUpdate.runId || 'none') ? '' : (runUpdate.runId || 'none');
          renderRunCard();
          break;
        case 'macro-run-again':
          if (!trusted || !lastStart) return;
          requestRun(lastStart.macroId, false, '');
          break;
        case 'macro-run-open-start':
          if (!trusted || !lastStart) return;
          startRun(lastStart.macroId, lastStart.values, true);
          break;
        case 'macro-run-fix':
          if (!runUpdate) return;
          openEditor(runUpdate.macroId, {
            index: runUpdate.failedIndex,
            candidates: runUpdate.ambiguous && runUpdate.ambiguous.index === runUpdate.failedIndex ? runUpdate.ambiguous.candidates : null
          });
          break;
        case 'macro-run-handoff':
          if (!trusted || !runUpdate || !runUpdate.handoff) return;
          if (typeof deps.handOff === 'function') deps.handOff(runUpdate.handoff, runUpdate.repair || null, runUpdate.title || '');
          dismissRunCard();
          renderRunCard();
          break;
        default: break;
      }
    }

    function onChange(action, target) {
      if (action === 'macro-step-change') editStructure(function () {});
      else if (action === 'macro-start-change' && target) changeStart(Number(target.value));
    }

    function teardown() {
      editorState = null;
      pendingStart = null;
      window.removeEventListener('pageshow', onPageShowForMacros);
    }

    return {
      loadList: loadList,
      onClick: onClick,
      onChange: onChange,
      saveFromReply: saveFromReply,
      reviewDraft: reviewDraft,
      updateFromReply: updateFromReply,
      runCommand: runCommand,
      isRunActive: isRunActive,
      handleRunUpdate: handleRunUpdate,
      restoreRunCard: restoreRunCard,
      onTab: onTab,
      closeEditor: closeEditor,
      isEditorOpen: function () { return Boolean(editorState); },
      teardown: teardown
    };
  }

  ns.ui.macros = { create: createMacrosUi };
  globalScope.ABChatContent = ns;
})();
