// The notes editor after a clip, with the real extension. Clips reuse the note editor with the
// body locked and a source box on top. Opening a clip and then New note must give a plain new
// note: the body field shown and editable, no source box, no search button in edit mode, the
// title focused, and "All notes" on the back button. Text typed into the body is saved as a new
// note, and the clip opens as a clip again afterwards. New Note in the + New menu, picked from the
// Chats tab with the Clips sub-tab last shown, opens the Notes sub-tab with its list; on the Notes
// sub-tab already, New note keeps the list's search.
//
// Checked against the code before New note drew through the shared render path, where it kept
// the clip's mode: the body field was hidden and read-only, the source box stayed on screen, the
// search button showed, the back button said "All clips", typing put nothing in the body, and Save
// stored no note, so 6 of the first 9 checks fail. Against the code before New note switched the
// sub-tab, the menu left it on Clips with the clip listed and the New note button hidden, and 4 of
// the 15 fail. With the switch made even from the Notes sub-tab, the search check fails.
//
// With ABCHAT_TEST_SHOTS set to a folder, it saves the clip, the new note, the typed note, and the
// note opened from the menu there.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { wait } from '../lib/cdp.mjs';
import { checkList, startWithExtension } from '../lib/extension.mjs';
import { openPage, panelHelpers, prepareExtension, togglePanel, waitForPanelReady } from '../lib/panelPage.mjs';

const TYPED_BODY = 'Typed into a new note after a clip';
const SEARCH_TEXT = 'Typed';
// How long New note is given to clear the search before the check that it did not. A sub-tab
// switch clears it in the click itself, and writes panel state 50 ms later.
const STATE_SETTLE_MS = 300;

export async function run({ extPath, urls }) {
  const pageUrl = urls.qa;
  const { checks, check, checkSoon } = checkList();
  const ext = await startWithExtension(extPath, { windowSize: '1600,1000' });
  const { chrome } = ext;
  try {
    const worker = await prepareExtension(ext);
    const clip = await chrome.evaluate(worker, `ABChatShared.panelDataRepo.createNote({
      noteType: 'clip',
      title: 'iron-selector#chips',
      body: '<div><button>All</button></div><div><button>Related</button></div>',
      clipKind: 'page',
      sourceUrl: ${JSON.stringify(pageUrl)},
      sourceTitle: 'Q & A',
      sourceSelector: '#chips',
      sourceHtmlFormat: 'simplified',
      capturedAt: new Date().toISOString()
    })`);
    const clipId = clip && clip.id;
    check('test clip created', Number.isFinite(clipId) && clip.noteType === 'clip', clip);

    const page = await openPage(ext, pageUrl);
    await togglePanel(ext, pageUrl);
    await waitForPanelReady(ext, page);
    const { inPanel, setMode, showTab, clickWhenPresent, mouseClick } = panelHelpers(ext, page);
    const shoot = async (name) => {
      if (!process.env.ABCHAT_TEST_SHOTS) return;
      const shot = await chrome.send('Page.captureScreenshot', { format: 'png' }, page);
      if (shot.result && shot.result.data) writeFileSync(join(process.env.ABCHAT_TEST_SHOTS, name), Buffer.from(shot.result.data, 'base64'));
    };
    const editor = () => inPanel(`
      const form = root.getElementById('note-editor-form');
      const body = root.getElementById('ne-body');
      return {
        open: !form.classList.contains('hidden'),
        clipMode: form.classList.contains('is-clip-mode'),
        editMode: form.classList.contains('in-edit-mode'),
        body: vis('#ne-body'),
        bodyReadOnly: body.readOnly,
        bodyValue: body.value,
        source: vis('#ne-clip-source'),
        search: vis('#note-editor-form .cs-toggle'),
        backLabel: root.getElementById('ne-back-label').textContent,
        title: root.getElementById('ne-title').value,
        focused: root.activeElement ? root.activeElement.id : ''
      };`);
    const openClip = async () => {
      await inPanel(`root.querySelector('[data-action="set-note-type"][data-note-type="clips"]').click(); return 1;`);
      await clickWhenPresent('.note-item[data-note-id="' + clipId + '"]', 'clip in the list');
    };
    const isClipView = (s) => s.open && s.clipMode && !s.editMode && s.source === true && s.body === false && s.bodyReadOnly === true;

    await setMode('expanded');
    await showTab('notes');
    await openClip();
    // The search button is checked here too, so its absence after New note is not just a
    // selector that never matches.
    await checkSoon('a clip opens with its source box, a read-only body and the search button', editor,
      (s) => isClipView(s) && s.search === true && s.backLabel === 'All clips');
    await shoot('1-clip.png');

    await inPanel(`root.querySelector('[data-action="set-note-type"][data-note-type="notes"]').click(); return 1;`);
    await clickWhenPresent('#new-note-btn', 'New note button');
    const fresh = await checkSoon('New note after a clip opens in edit mode with the body field shown and editable', editor,
      (s) => s.open && s.editMode && s.body === true && s.bodyReadOnly === false);
    check('New note after a clip drops the clip source box and clip mode', fresh.source === false && !fresh.clipMode, fresh);
    check('New note after a clip has no search button in edit mode', fresh.search === false, fresh);
    check('New note after a clip starts empty with the title focused and "All notes" on the back button',
      fresh.title === '' && fresh.bodyValue === '' && fresh.focused === 'ne-title' && fresh.backLabel === 'All notes', fresh);
    await shoot('2-new-note.png');

    await mouseClick('#ne-body');
    await chrome.send('Input.insertText', { text: TYPED_BODY }, page);
    await checkSoon('text typed into the body lands in it', editor, (s) => s.bodyValue === TYPED_BODY);
    await shoot('3-typed.png');

    await inPanel(`root.querySelector('#note-editor-form [data-action="save-note"]').click(); return 1;`);
    const saved = () => chrome.evaluate(worker, `ABChatShared.panelDataRepo.listNotes().then((notes) => notes
      .filter((n) => n.body === ${JSON.stringify(TYPED_BODY)})
      .map((n) => ({ id: n.id, noteType: n.noteType })))`);
    const savedList = await checkSoon('Save stores the typed text as one new note, not a clip', saved,
      (list) => Array.isArray(list) && list.length === 1 && list[0].noteType !== 'clip' && list[0].id !== clipId);
    const savedId = savedList && savedList[0] ? savedList[0].id : -1;
    // The store has the note before the panel hears back from the worker, and the panel then shows
    // the saved note. Opening the clip before that lets the late reply put the note back over the
    // clip, which happened on a busy machine, so wait for the panel's side of the save first.
    await checkSoon('after Save the editor shows the saved note, out of edit mode', editor,
      (s) => s.open && !s.editMode && !s.clipMode && s.bodyValue === TYPED_BODY);

    await openClip();
    await checkSoon('the clip opens as a clip again after the new note', editor,
      (s) => isClipView(s) && s.backLabel === 'All clips');

    // The + New menu from another tab, with the Clips sub-tab last shown. Its New note button is
    // hidden there, so a new note left on it had no list of notes beside it.
    const sidebar = () => inPanel(`
      const search = root.getElementById('notes-search-input');
      const active = root.querySelector('.ntab-btn.active');
      return {
        notesTab: vis('#view-notes'),
        subTab: active ? active.dataset.ntype : '',
        newNoteBtn: vis('#new-note-btn'),
        searchValue: search.value,
        searchPlaceholder: search.placeholder,
        noteRow: vis(${JSON.stringify('.note-item[data-note-id="' + savedId + '"]')}),
        clipRow: vis(${JSON.stringify('.note-item[data-note-id="' + clipId + '"]')})
      };`);
    await showTab('chats');
    await mouseClick('#new-menu-btn');
    await checkSoon('the + New menu opens', () => inPanel(`return root.getElementById('new-menu-dropdown').classList.contains('open');`), (v) => v === true);
    await mouseClick('[data-action="new-menu-create"][data-new-kind="note"]');
    const fromMenu = await checkSoon('New Note in the + New menu, from Chats with Clips last shown, opens Notes on the Notes sub-tab', sidebar,
      (s) => s.notesTab === true && s.subTab === 'notes' && s.newNoteBtn === true && s.searchPlaceholder === 'Search notes...');
    check('the list beside it shows the saved note and not the clip', fromMenu.noteRow === true && fromMenu.clipRow === false, fromMenu);
    const menuNote = await editor();
    check('the menu opens a blank, editable new note with the title focused',
      menuNote.editMode && !menuNote.clipMode && menuNote.body === true && !menuNote.bodyReadOnly && menuNote.source === false
        && menuNote.title === '' && menuNote.bodyValue === '' && menuNote.focused === 'ne-title', menuNote);
    await shoot('4-from-menu.png');

    // On the Notes sub-tab already, New note leaves the list's search alone. Switching sub-tabs
    // clears it, so the switch is made only from Clips.
    await mouseClick('#notes-search-input');
    await chrome.send('Input.insertText', { text: SEARCH_TEXT }, page);
    await checkSoon('a search typed on the Notes sub-tab keeps the saved note listed', sidebar,
      (s) => s.searchValue === SEARCH_TEXT && s.noteRow === true);
    await clickWhenPresent('#new-note-btn', 'New note button');
    await wait(STATE_SETTLE_MS);
    const afterSearch = { sidebar: await sidebar(), focused: (await editor()).focused };
    check('New note on the Notes sub-tab keeps the search, and moves focus to the title',
      afterSearch.sidebar.searchValue === SEARCH_TEXT && afterSearch.sidebar.subTab === 'notes' && afterSearch.focused === 'ne-title', afterSearch);
    return checks;
  } finally {
    await chrome.close();
  }
}
