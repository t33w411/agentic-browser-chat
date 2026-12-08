// The short preview of a note or clip: in the notes list, the note history and the attach picker.
//
// Note and clip bodies are Markdown, so each line loses its heading marks before the lines are
// joined. Without this a saved transcript previews as "## Transcript ### Chapter 1: Water". Only a
// real heading mark goes: one to six "#" at the start of a line followed by a space, a tab or the
// end of the line, and a closing run of "#" after a space. "#hashtag", "#1", "issue #12" and "C#"
// keep theirs.
//
// Only the start of the body is read. The preview shows 120 characters, and a note can hold a
// copied page of half a million, which every list render would otherwise flatten whole.
//
// Nothing here touches the DOM or chrome.*, so it loads as an ordinary IIFE in the content script
// and exports through the CommonJS tail under Node (`module` is undefined in the browser, so that
// branch is inert there).

(function () {
  const globalScopeForNoteExcerpt = globalThis;
  const nsForNoteExcerpt = globalScopeForNoteExcerpt.ABChatContent || {};

  const PREVIEW_CHARS_FOR_NOTE_EXCERPT = 120;
  const READ_CHARS_FOR_NOTE_EXCERPT = 4000;
  const HEADING_MARK_FOR_NOTE_EXCERPT = /^ {0,3}#{1,6}(?:[ \t]+|$)/;
  const CLOSING_MARKS_FOR_NOTE_EXCERPT = /(?:^|[ \t]+)#+[ \t]*$/;

  function stripHeadingMarkForNoteExcerpt(lineForStrip) {
    const markForStrip = HEADING_MARK_FOR_NOTE_EXCERPT.exec(lineForStrip);
    if (!markForStrip) return lineForStrip;
    return lineForStrip.slice(markForStrip[0].length).replace(CLOSING_MARKS_FOR_NOTE_EXCERPT, '');
  }

  // The preview on one line, cut to 120 characters with "..." when there is more. '' when the body
  // has no text, so the caller picks its own placeholder.
  function previewForNoteExcerpt(bodyForPreview) {
    const fullForPreview = String(bodyForPreview == null ? '' : bodyForPreview);
    const readForPreview = fullForPreview.length > READ_CHARS_FOR_NOTE_EXCERPT
      ? fullForPreview.slice(0, READ_CHARS_FOR_NOTE_EXCERPT)
      : fullForPreview;
    const flatForPreview = readForPreview
      .split(/\r?\n/)
      .map(stripHeadingMarkForNoteExcerpt)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!flatForPreview) return '';
    const moreUnreadForPreview = fullForPreview.length > readForPreview.length;
    if (flatForPreview.length <= PREVIEW_CHARS_FOR_NOTE_EXCERPT && !moreUnreadForPreview) return flatForPreview;
    if (flatForPreview.length <= PREVIEW_CHARS_FOR_NOTE_EXCERPT - 3) return flatForPreview + '...';
    return flatForPreview.slice(0, PREVIEW_CHARS_FOR_NOTE_EXCERPT - 3) + '...';
  }

  nsForNoteExcerpt.noteExcerpt = {
    preview: previewForNoteExcerpt,
    PREVIEW_CHARS: PREVIEW_CHARS_FOR_NOTE_EXCERPT
  };
  globalScopeForNoteExcerpt.ABChatContent = nsForNoteExcerpt;

  if (typeof module === 'object' && module && module.exports) {
    module.exports = nsForNoteExcerpt.noteExcerpt;
  }
})();
