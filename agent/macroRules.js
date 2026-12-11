// Macros: saved page steps the user runs with one click, with no model involved. Each step finds a
// control by its name, acts on it through page_act, and waits for proof that it worked.
//
// The rules that decide what a macro may hold and when a step counts as done:
//
// - A macro is data, never code. Steps come from a fixed set of actions, and the runner sends only
//   names, values and refs, so a saved record can do no more than the editor allows.
// - A target is found by its exact name, ignoring case and spacing, the name page_observe shows. A
//   name followed by a count ("Inbox 12" for "Inbox") is accepted only when one control matches that
//   way. Two matches are refused, never resolved by taking the first: that is how a script clicks
//   the wrong Delete.
// - Proof is counted, not just seen. "Saved" may already be on the page from an earlier save, so a
//   textAppears step passes only when the text shows up more times than before the action.
// - A value typed when the macro was made never stays in its proof. The page's echo of it becomes
//   {key}, filled with each run's value, or is cut out when the page showed it in another form.
// - A step that sends, saves, pays or deletes needs proof, and pauses for a yes unless the macro
//   says not to ask. isCommitName holds every word page_act treats as destructive, plus the words
//   for sending and paying, and a test keeps the two lists in step.
// - Typed text is never stored in a step. The converter turns it into an input whose default the
//   user sees and can clear on the review screen.
// - Three steps read and save instead of acting on a control. "copy" takes a section of the page (or
//   all of it) as Markdown, "note" saves a new note from a template, and "clip" saves exactly what
//   was copied as a clip, with only its title a template. The section is found by its heading as a
//   control is by its name: two are refused, never resolved to the first.
// - A clip is a capture, never written text, so a clip step holds no {ai} and no text of its own.
//   It takes what was copied since the last clip or note, and leaves it for a later note and Ask AI
//   step, so "copy, Ask AI, clip, note" keeps the page as a clip and the summary as a note.
// - One step saves files. "images" saves the images on the page, or in one section found by its
//   heading as a copy finds it, to the user's Downloads folder, through the same code as the
//   agent's page_download. It fails when it saves none, so a page that stopped showing them is a
//   failed run, not a quiet one.
// - One step clicks many controls. "click_each" clicks every control of one kind whose row holds
//   some words ("every checkbox whose row has reddit"), the rule the agent's search picked them by,
//   so it picks the same kind of rows on a later run, never the same names. It never sends, saves,
//   pays or deletes, clicks at most 50, and stops before clicking anything when a row holds two
//   such controls or more than 50 rows match: never the first of several, as a find never is.
// - One step calls a model. "ai" sends what the copy steps took to the helper model with an
//   instruction, with no tools, and a later note holds the answer as {ai}. It is how a run that
//   summarized a page is repeated; nothing it returns acts on the page.
// - A macro the agent finished after a failure is updated from that chat (repairFromRun): the steps
//   before the failure stay, the agent's steps replace the rest, and what the old steps set by hand
//   carries over. Nothing is saved until the user reviews it.
// - Save as macro reads a reply's turn, or more when the user's last message was a short answer to
//   a question the agent asked (turnStarts). The guess is shown and can be changed, never hidden.
// - The agent drafts a macro with draft_macro, but never writes its steps: draftFromChat builds them
//   from the chat's saved messages, as Save as macro does. The agent picks only where the task
//   started and which of its own page steps were mistakes, and the user saves it.
// - A click with proof is never sent twice for a slow page. page_act clicks again with trusted input
//   when a click shows nothing within 300 ms; a macro step waits for its proof instead, and sends
//   that trusted click only when the page's text never changed through the wait (trustedClickDue).
//
// Pure: no DOM, no chrome.*, no storage. Loaded in the tab (the find and wait operations in
// agent/toolExec.js and the panel), the offscreen document (offscreen/macroRun.js), and required by
// tests/macroRules.test.js.
(function () {
  const globalScopeForMacroRules = globalThis;
  const nsForMacroRules = globalScopeForMacroRules.ABChatAgent || {};

  // 2 added the copy and note steps; 3 the ai step and a step's findTimeoutMs; 4 a copy step's
  // growMs; 5 the clip step; 6 a value asked each run, as {key}, in a step's proof; 7 the images
  // step; 8 a click step's state, on or off, for a checkbox or toggle; 9 the click_each step. Older
  // records are still read as they are, braces in their proofs as text.
  const FORMAT_FOR_MACRO_RULES = 9;

  const LIMITS_FOR_MACRO_RULES = Object.freeze({
    steps: 100,
    inputs: 20,
    titleChars: 80,
    slugChars: 48,
    nameChars: 120,
    hintChars: 40,
    roleChars: 30,
    withinChars: 120,
    nth: 50,
    valueChars: 2000,
    keysChars: 40,
    expectChars: 200,
    inputLabelChars: 80,
    findTimeoutMs: 10000,
    optionalFindTimeoutMs: 2000,
    waitTimeoutMs: 10000,
    minTimeoutMs: 500,
    maxTimeoutMs: 60000,
    runMs: 10 * 60 * 1000,
    runsKept: 20,
    candidatesShown: 8,
    commitNameChars: 40,
    fromChars: 120,
    noteTitleChars: 200,
    noteBodyChars: 2000,
    aiPromptChars: 2000,
    // The most copied text an ai step sends. Every helper model the picker lists has a window of a
    // million tokens; this is about 125,000.
    aiInputChars: 500000,
    // A copy waits this long with the section's text unchanged before it reads it, so rows that
    // load after the section appears are in the copy.
    copySettleMs: 1200,
    // A copy of a section that scrolls, or runs past the bottom of the window, scrolls it to load
    // every row: it stops once the end has shown no new rows for copyGrowMs, and after copyScrollMs
    // in all, so a feed with no end stops too. Half of copyScrollMs goes to loading rows and the
    // rest to reading a list that keeps only the rows near the screen.
    copyGrowMs: 2000,
    copyScrollMs: 120000,
    // The earlier messages Save as macro offers as a start, and the longest answer it reads as a
    // reply to the agent's question rather than a new request.
    startChoices: 10,
    shortAnswerChars: 80,
    // Once a held-back trusted click has worked in a run, the page ignores script clicks, so a later
    // click that shows nothing waits this long for its proof, not the step's whole wait, before its
    // own trusted click.
    trustedClickAfterMs: 2000,
    // The agent's draft_macro calls in one run: enough to find nothing, do the task, draft, and
    // leave out a mistake, with one more to redo a missing step.
    draftCallsPerRun: 4,
    // An images step's smallest shorter side, in pixels, as page_download's min_size allows.
    imageMinSizeMax: 10000,
    // A click_each step clicks at most this many, as page_act's click_each does, and refuses more
    // rather than clicking the first 50.
    eachMax: 50,
    rowHasChars: 120,
    // With nothing matching, a click_each step looks again while the page changes, and finds none
    // once it has not changed for this long. With matches, it counts them once the page has held
    // still this long, so rows still loading are in the count.
    eachNoneQuietMs: 2000,
    eachSettleMs: 600
  });

  const PAGE_ACTIONS_FOR_MACRO_RULES = Object.freeze(['click', 'type', 'select', 'press', 'hover']);
  const ACTIONS_FOR_MACRO_RULES = Object.freeze(PAGE_ACTIONS_FOR_MACRO_RULES.concat(['click_each', 'copy', 'note', 'clip', 'ai', 'images']));
  // What a note step's title and text can hold. Anything else in braces is refused when the macro is
  // saved, so a typo never lands in a note as written.
  const NOTE_VALUES_FOR_MACRO_RULES = Object.freeze(['page title', 'page url', 'date', 'copied', 'ai']);
  // What an ai step's instruction can name. The copied text is always sent with it, so {copied}
  // would send it twice, and {ai} has no answer yet.
  const AI_PROMPT_VALUES_FOR_MACRO_RULES = Object.freeze(['page title', 'page url', 'date']);
  // What a clip step's title can name. Its content is always what was copied, so {copied} has no
  // place in the title, and {ai} is written text, which a clip never holds.
  const CLIP_TITLE_VALUES_FOR_MACRO_RULES = Object.freeze(['page title', 'page url', 'date']);
  // A clip that holds a whole page is labelled "whole page" in the Clips list. 'page' is what the
  // content selector saves for one element, so its label says "page element".
  const CLIP_KIND_WHOLE_PAGE_FOR_MACRO_RULES = 'whole-page';
  const CLIP_KIND_SECTION_FOR_MACRO_RULES = 'page';
  const EXPECT_KINDS_FOR_MACRO_RULES = Object.freeze(['textAppears', 'textGone', 'urlIncludes', 'dialogClosed']);
  const RESERVED_SLUGS_FOR_MACRO_RULES = Object.freeze(['compact', 'remember']);

  // page_act's destructive words (DESTRUCTIVE_LABEL_REGEX_FOR_TOOL_EXEC in agent/toolExec.js), then
  // the words for sending, saving and paying. tests/macroRules.test.js reads the first list from
  // toolExec.js and fails when a word there is missing here.
  const COMMIT_NAME_RE_FOR_MACRO_RULES = /\b(delete|remove|deactivate|disable|revoke|terminate|unsubscribe|discard|erase|destroy|purge|wipe|permanently|send|submit|save|pay|purchase|buy|order|checkout|post|publish|confirm|transfer|book|reserve|approve|subscribe|donate)\b/i;
  // An unnamed icon button is known by its hint, and a trash or bin icon is how a delete is drawn.
  const COMMIT_HINT_RE_FOR_MACRO_RULES = /\b(trash|bin)\b/i;
  const NO_CHANGE_RE_FOR_MACRO_RULES = /no observable change|no change yet/i;
  // What a click step leaves a checkbox, radio or toggle button as, and the sentence page_act adds
  // to a click's effect when it changed one (describeToggleChangeForToolExec in agent/toolExec.js).
  const TOGGLE_STATES_FOR_MACRO_RULES = Object.freeze(['on', 'off']);
  const TOGGLE_EFFECT_RE_FOR_MACRO_RULES = /\b(?:checked|pressed) state went from [a-z]+ to (true|false), so it is now (?:on|off)\b/i;
  const COUNT_SUFFIX_RE_FOR_MACRO_RULES = /^\(?\d[\d,.]*[k+]?\)?(\s+(new|unread))?$/i;
  const TAB_TOOLS_FOR_MACRO_RULES = { switch_tab: 1, create_tab: 1, close_tab: 1 };
  // Tools that change something outside the page, which a macro cannot repeat. The converter names
  // each one it leaves out. Tools that only read are left out without a word.
  const LEFT_OUT_TOOLS_FOR_MACRO_RULES = {
    edit: 'edited a note or file',
    memory: 'saved a memory',
    create_document: 'made a document',
    edit_document: 'edited a document',
    convert_document: 'converted a document',
    generate_image: 'made an image',
    generate_questions: 'made quiz questions',
    page_layout: 'changed the page\'s layout',
    page_spreadsheet: 'worked in a spreadsheet on the page',
    page_guide: 'showed you a step to do yourself',
    video: 'made a video or sound file, or moved a video\'s player'
  };
  // The video tool's operations that only read (look, transcribe, page_look) are left out without
  // a word, like any reading tool.
  const VIDEO_READ_OPERATIONS_FOR_MACRO_RULES = { look: true, transcribe: true, page_look: true };
  // A control that only shows more of what is there. Once shown, it is gone or renamed ("Show
  // less"), so a step that clicks it is skipped when it is not there.
  const EXPANDER_NAME_RE_FOR_MACRO_RULES = /^(?:\.{3}|\u2026)?\s*(?:(?:show|read|see|view)\s+)?more\s*(?:\.{3}|\u2026)?$|^expand$/i;
  // Refs at or above this come from a CDP fallback or an iframe copy, which the find step cannot reach.
  const FRAME_REF_FLOOR_FOR_MACRO_RULES = 100000;
  // The kinds a click turns on or off. A click_each step of another kind with no shared name picks
  // by kind alone, which the review screen warns about.
  const EACH_TOGGLE_ROLES_FOR_MACRO_RULES = Object.freeze(['checkbox', 'switch', 'radio']);

  function clipForMacroRules(textForClip, capForClip) {
    const text = String(textForClip == null ? '' : textForClip).replace(/\s+/g, ' ').trim();
    if (text.length <= capForClip) return text;
    return text.slice(0, capForClip - 3).trimEnd() + '...';
  }

  // Lower case, single spaces, no zero-width characters. The one comparison every name, region and
  // proof text goes through.
  function normalizeForMacroRules(textForNormalize) {
    return String(textForNormalize == null ? '' : textForNormalize)
      .replace(/[​-‍⁠﻿]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  // 'exact', 'counted' ("Inbox 12" for "Inbox") or ''. An empty wanted name matches nothing.
  function nameMatchesForMacroRules(candidateNameForMatch, wantedNameForMatch) {
    const candidate = normalizeForMacroRules(candidateNameForMatch);
    const wanted = normalizeForMacroRules(wantedNameForMatch);
    if (!candidate || !wanted) return '';
    if (candidate === wanted) return 'exact';
    if (candidate.indexOf(wanted + ' ') === 0 && COUNT_SUFFIX_RE_FOR_MACRO_RULES.test(candidate.slice(wanted.length + 1))) {
      return 'counted';
    }
    return '';
  }

  function inRegionForMacroRules(candidateForRegion, withinForRegion) {
    const regions = Array.isArray(candidateForRegion && candidateForRegion.regions) ? candidateForRegion.regions : [];
    return regions.some(function (regionName) {
      const region = normalizeForMacroRules(regionName);
      return Boolean(region) && region.indexOf(withinForRegion) !== -1;
    });
  }

  // Which candidates a target names. candidates: [{ name, role, hint, regions: [names, outermost
  // first] }]. Returns { picked: [indexes], how: 'exact' | 'counted' | '' }. The caller acts only
  // when exactly one is picked; more than one is an ambiguity to report, never to resolve here.
  function pickTargetsForMacroRules(candidatesForPick, targetForPick) {
    const candidates = Array.isArray(candidatesForPick) ? candidatesForPick : [];
    const target = targetForPick || {};
    const wantedName = normalizeForMacroRules(target.name);
    const wantedHint = normalizeForMacroRules(target.hint);
    if (!wantedName && !wantedHint) return { picked: [], how: '' };
    const wantedRole = normalizeForMacroRules(target.role);
    const wantedWithin = normalizeForMacroRules(target.within);
    const pool = [];
    candidates.forEach(function (candidate, index) {
      if (!candidate) return;
      if (wantedRole && normalizeForMacroRules(candidate.role) !== wantedRole) return;
      if (wantedWithin && !inRegionForMacroRules(candidate, wantedWithin)) return;
      pool.push(index);
    });
    const byKind = function (kind) {
      return pool.filter(function (index) {
        const candidate = candidates[index];
        if (wantedName) return nameMatchesForMacroRules(candidate.name, wantedName) === kind;
        // A hint target is an unnamed icon button, so a named control never matches it.
        return kind === 'exact' && !normalizeForMacroRules(candidate.name) && normalizeForMacroRules(candidate.hint) === wantedHint;
      });
    };
    let picked = byKind('exact');
    let how = picked.length ? 'exact' : '';
    if (!picked.length) {
      picked = byKind('counted');
      how = picked.length ? 'counted' : '';
    }
    const nth = Number(target.nth);
    if (Number.isInteger(nth) && nth >= 1) {
      picked = picked.length >= nth ? [picked[nth - 1]] : [];
    }
    return { picked: picked, how: how };
  }

  // Names on the page close to a target that was not found, for the failure message: a name that
  // holds the wanted one, or one the wanted name holds.
  function similarNamesForMacroRules(candidatesForSimilar, targetForSimilar, maxForSimilar) {
    const wanted = normalizeForMacroRules(targetForSimilar && targetForSimilar.name);
    const cap = Number.isInteger(maxForSimilar) && maxForSimilar > 0 ? maxForSimilar : 5;
    if (!wanted) return [];
    const seen = {};
    const out = [];
    (Array.isArray(candidatesForSimilar) ? candidatesForSimilar : []).forEach(function (candidate) {
      if (out.length >= cap || !candidate) return;
      const name = normalizeForMacroRules(candidate.name);
      if (!name || seen[name]) return;
      if (name.indexOf(wanted) === -1 && wanted.indexOf(name) === -1) return;
      if (name.length < 2) return;
      seen[name] = true;
      out.push(clipForMacroRules(candidate.name, 60));
    });
    return out;
  }

  // How many times needle occurs in haystack, compared normalized and without overlap. An empty
  // needle occurs nowhere: it would otherwise match at every position.
  // valueParts: a filled proof's parts (fillProof), so a value it holds is counted in any spacing.
  function countTextForMacroRules(haystackForCount, needleForCount, valueParts) {
    const needle = normalizeForMacroRules(needleForCount);
    if (!needle) return 0;
    const haystack = normalizeForMacroRules(haystackForCount);
    const pattern = valueParts ? proofPatternForMacroRules(valueParts) : null;
    if (pattern) {
      const found = haystack.match(pattern);
      return found ? found.length : 0;
    }
    let count = 0;
    let from = 0;
    while (from <= haystack.length - needle.length) {
      const at = haystack.indexOf(needle, from);
      if (at === -1) break;
      count++;
      from = at + needle.length;
    }
    return count;
  }

  // True when a control's name or icon hint reads as a step that sends, saves, pays or deletes. A
  // name over 40 characters is prose, not a button label, as in page_act's own check.
  function isCommitNameForMacroRules(nameForCommit, hintForCommit) {
    const name = String(nameForCommit == null ? '' : nameForCommit).replace(/\s+/g, ' ').trim();
    if (name && name.length <= LIMITS_FOR_MACRO_RULES.commitNameChars && COMMIT_NAME_RE_FOR_MACRO_RULES.test(name)) return true;
    const hint = String(hintForCommit == null ? '' : hintForCommit);
    if (!name && hint && (COMMIT_NAME_RE_FOR_MACRO_RULES.test(hint) || COMMIT_HINT_RE_FOR_MACRO_RULES.test(hint))) return true;
    return false;
  }

  function isActivationKeyForMacroRules(keysForActivation) {
    return /^(enter|return|space| )$/i.test(String(keysForActivation || '').trim());
  }

  // Whether a step asks before it runs: marked commit, or its live control reads as one. The second
  // part means a record edited to drop the flag still pauses.
  function stepNeedsYesForMacroRules(stepForYes, liveNameForYes, liveHintForYes) {
    const step = stepForYes || {};
    if (step.commit === true) return true;
    if (step.action === 'click') return isCommitNameForMacroRules(liveNameForYes, liveHintForYes);
    if (step.action === 'press' && isActivationKeyForMacroRules(step.keys) && step.target) {
      return isCommitNameForMacroRules(liveNameForYes, liveHintForYes);
    }
    return false;
  }

  function slugifyForMacroRules(titleForSlug) {
    const slug = String(titleForSlug == null ? '' : titleForSlug)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, LIMITS_FOR_MACRO_RULES.slugChars)
      .replace(/-+$/g, '');
    return slug || 'macro';
  }

  // '' when the slug may be used, else why not. takenForSlug: slugs other commands already use
  // (skills); a macro's own slug is not passed in when it is being edited.
  function slugProblemForMacroRules(slugForCheck, takenForSlug) {
    const slug = String(slugForCheck == null ? '' : slugForCheck).trim();
    if (!slug) return 'The command is required.';
    if (slug.length > LIMITS_FOR_MACRO_RULES.slugChars) return 'The command must be ' + LIMITS_FOR_MACRO_RULES.slugChars + ' characters or fewer.';
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) return 'The command may hold only lowercase letters, numbers and single hyphens.';
    if (RESERVED_SLUGS_FOR_MACRO_RULES.indexOf(slug) !== -1 || slug.indexOf('builtin-') === 0) return '/' + slug + ' is a built-in command. Choose another.';
    const taken = Array.isArray(takenForSlug) ? takenForSlug : [];
    if (taken.indexOf(slug) !== -1) return 'A skill already uses /' + slug + '. Choose another command.';
    return '';
  }

  function originOfForMacroRules(urlForOrigin) {
    let parsed = null;
    try { parsed = new URL(String(urlForOrigin || '')); } catch (err) { return ''; }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    return parsed.origin;
  }

  function cleanStringForMacroRules(valueForClean) {
    return typeof valueForClean === 'string' ? valueForClean.replace(/\s+/g, ' ').trim() : '';
  }

  function validateTargetForMacroRules(rawTarget, errors, where) {
    if (!rawTarget || typeof rawTarget !== 'object') {
      errors.push(where + ' needs the control to act on.');
      return null;
    }
    const target = {};
    const name = cleanStringForMacroRules(rawTarget.name);
    const hint = cleanStringForMacroRules(rawTarget.hint);
    if (!name && !hint) {
      errors.push(where + ' needs the name of the control to act on.');
      return null;
    }
    if (name) {
      if (name.length > LIMITS_FOR_MACRO_RULES.nameChars) errors.push(where + ': the control name is longer than ' + LIMITS_FOR_MACRO_RULES.nameChars + ' characters.');
      target.name = name;
    } else {
      if (hint.length > LIMITS_FOR_MACRO_RULES.hintChars) errors.push(where + ': the icon hint is longer than ' + LIMITS_FOR_MACRO_RULES.hintChars + ' characters.');
      target.hint = hint;
    }
    const role = cleanStringForMacroRules(rawTarget.role).toLowerCase();
    if (role) {
      if (role.length > LIMITS_FOR_MACRO_RULES.roleChars || !/^[a-z][a-z-]*$/.test(role)) errors.push(where + ': "' + clipForMacroRules(role, 30) + '" is not a control role.');
      else target.role = role;
    }
    const within = cleanStringForMacroRules(rawTarget.within);
    if (within) {
      if (within.length > LIMITS_FOR_MACRO_RULES.withinChars) errors.push(where + ': the "in" name is longer than ' + LIMITS_FOR_MACRO_RULES.withinChars + ' characters.');
      else target.within = within;
    }
    if (rawTarget.nth != null && rawTarget.nth !== '') {
      const nth = Number(rawTarget.nth);
      if (!Number.isInteger(nth) || nth < 1 || nth > LIMITS_FOR_MACRO_RULES.nth) errors.push(where + ': "which one" must be a whole number from 1 to ' + LIMITS_FOR_MACRO_RULES.nth + '.');
      else target.nth = nth;
    }
    return target;
  }

  // A click_each step's target: the kind of control is required, since it is what the step picks
  // by besides the row's words; a name or icon hint narrows it to one control of a row; "which
  // match" has no meaning when every match is clicked.
  function validateEachTargetForMacroRules(rawTarget, errors, where) {
    const raw = rawTarget && typeof rawTarget === 'object' ? rawTarget : {};
    const role = cleanStringForMacroRules(raw.role).toLowerCase();
    if (!role) {
      errors.push(where + ' needs the kind of control to click, such as checkbox.');
      return null;
    }
    if (role.length > LIMITS_FOR_MACRO_RULES.roleChars || !/^[a-z][a-z-]*$/.test(role)) {
      errors.push(where + ': "' + clipForMacroRules(role, 30) + '" is not a control role.');
      return null;
    }
    const target = { role: role };
    const name = cleanStringForMacroRules(raw.name);
    const hint = cleanStringForMacroRules(raw.hint);
    if (name) {
      if (name.length > LIMITS_FOR_MACRO_RULES.nameChars) errors.push(where + ': the control name is longer than ' + LIMITS_FOR_MACRO_RULES.nameChars + ' characters.');
      else target.name = name;
    } else if (hint) {
      if (hint.length > LIMITS_FOR_MACRO_RULES.hintChars) errors.push(where + ': the icon hint is longer than ' + LIMITS_FOR_MACRO_RULES.hintChars + ' characters.');
      else target.hint = hint;
    }
    const within = cleanStringForMacroRules(raw.within);
    if (within) {
      if (within.length > LIMITS_FOR_MACRO_RULES.withinChars) errors.push(where + ': the "in" name is longer than ' + LIMITS_FOR_MACRO_RULES.withinChars + ' characters.');
      else target.within = within;
    }
    return target;
  }

  // proofKeys: the macro's input keys, which a {key} in proof text may name, or null for a record
  // saved before format 6, whose braces are text. oldInputs: for that older record, the inputs
  // whose default, shown as typed in a proof, becomes {key}: the converter put the value it typed
  // there, so the proof held only on a run given the same value.
  function validateExpectForMacroRules(rawExpect, errors, where, proofKeys, oldInputs) {
    if (rawExpect == null) return null;
    if (typeof rawExpect !== 'object') {
      errors.push(where + ': the proof is not readable.');
      return null;
    }
    const expect = {};
    let kinds = 0;
    ['textAppears', 'textGone', 'urlIncludes'].forEach(function (kind) {
      if (rawExpect[kind] == null) return;
      const text = cleanStringForMacroRules(rawExpect[kind]);
      // An empty proof text is found everywhere, so it proves nothing.
      if (!text) { errors.push(where + ': the proof text is empty.'); return; }
      if (text.length > LIMITS_FOR_MACRO_RULES.expectChars) { errors.push(where + ': the proof text is longer than ' + LIMITS_FOR_MACRO_RULES.expectChars + ' characters.'); return; }
      if (oldInputs && kind !== 'urlIncludes') {
        const keyed = proofWithKeysForMacroRules(text, oldInputs);
        if (keyed !== text && keyed.length <= LIMITS_FOR_MACRO_RULES.expectChars && proofHasWordsForMacroRules(keyed)) { expect[kind] = keyed; kinds++; return; }
      }
      if (proofKeys && text.indexOf('{') !== -1) {
        let unknown = '';
        text.replace(PROOF_NAME_RE_FOR_MACRO_RULES, function (match, name) { if (!unknown && !proofKeys[name]) unknown = name; return match; });
        if (unknown) { errors.push(where + ': the proof names {' + clipForMacroRules(unknown, 40) + '}, which is not a value asked each run. Put the name of one of those values in braces.'); return; }
        // Filled with an empty value, a proof of only {keys} would be empty, and found everywhere.
        if (!proofHasWordsForMacroRules(text)) { errors.push(where + ': the proof needs some words besides the values asked each run.'); return; }
      }
      expect[kind] = text;
      kinds++;
    });
    if (rawExpect.dialogClosed === true) { expect.dialogClosed = true; kinds++; }
    if (kinds > 1) errors.push(where + ' has more than one proof. Keep one.');
    if (rawExpect.timeoutMs != null && rawExpect.timeoutMs !== '') {
      const timeout = Number(rawExpect.timeoutMs);
      if (!Number.isInteger(timeout) || timeout < LIMITS_FOR_MACRO_RULES.minTimeoutMs || timeout > LIMITS_FOR_MACRO_RULES.maxTimeoutMs) {
        errors.push(where + ': the wait must be from ' + (LIMITS_FOR_MACRO_RULES.minTimeoutMs / 1000) + ' to ' + (LIMITS_FOR_MACRO_RULES.maxTimeoutMs / 1000) + ' seconds.');
      } else if (kinds) {
        expect.timeoutMs = timeout;
      }
    }
    return kinds ? expect : null;
  }

  function noteValueKeyForMacroRules(nameForKey) {
    return String(nameForKey || '').replace(/\s+/g, ' ').trim().toLowerCase();
  }

  // The {values} a note template names: { known: [keys], unknown: [names as written] }.
  function noteValuesUsedForMacroRules(templateForUsed) {
    const known = [];
    const unknown = [];
    String(templateForUsed || '').replace(/\{([^{}\n]{0,40})\}/g, function (match, name) {
      const key = noteValueKeyForMacroRules(name);
      if (NOTE_VALUES_FOR_MACRO_RULES.indexOf(key) !== -1) { if (known.indexOf(key) === -1) known.push(key); }
      else if (unknown.indexOf(name) === -1) unknown.push(name);
      return match;
    });
    return { known: known, unknown: unknown };
  }

  // A note template with its values put in. values: { pageTitle, pageUrl, date, copied, ai }.
  function fillNoteForMacroRules(templateForFill, valuesForFill) {
    const values = valuesForFill || {};
    const byKey = {
      'page title': String(values.pageTitle || ''),
      'page url': String(values.pageUrl || ''),
      date: String(values.date || ''),
      copied: String(values.copied || ''),
      ai: String(values.ai || '')
    };
    return String(templateForFill || '').replace(/\{([^{}\n]{0,40})\}/g, function (match, name) {
      const key = noteValueKeyForMacroRules(name);
      return Object.prototype.hasOwnProperty.call(byKey, key) ? byKey[key] : match;
    });
  }

  // The user's date as YYYY-MM-DD, from the local calendar, never the UTC one.
  function localDateForMacroRules(dateForLocal) {
    const date = dateForLocal instanceof Date ? dateForLocal : new Date();
    const pad = function (number) { return (number < 10 ? '0' : '') + number; };
    return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
  }

  // A tab's title as a note's {page title}: without an unread count in front ("(39) ") or the
  // site's name after it (" - YouTube" on youtube.com). The site's name goes only when it matches the
  // address, so a title that merely contains a dash keeps all of itself.
  function pageTitleForMacroRules(rawTitleForPage, urlForPage) {
    let title = cleanStringForMacroRules(String(rawTitleForPage == null ? '' : rawTitleForPage)).replace(/^\(\d[\d,]*\+?\)\s+/, '');
    let host = '';
    try { host = new URL(String(urlForPage || '')).hostname.toLowerCase(); } catch (err) { host = ''; }
    const labels = host.split('.').filter(function (label) {
      return label.length >= 3 && ['www', 'com', 'org', 'net', 'gov', 'edu', 'app', 'dev'].indexOf(label) === -1;
    });
    const suffix = /^(.*\S)\s+[-|\u2013\u2014\u00b7]\s+([^-|\u2013\u2014\u00b7]+)$/.exec(title);
    if (suffix && labels.length) {
      const site = suffix[2].toLowerCase().replace(/[^a-z0-9]/g, '');
      const named = site.length >= 3 && labels.some(function (label) {
        const word = label.replace(/[^a-z0-9]/g, '');
        return word.length >= 3 && (site === word || site.indexOf(word) !== -1 || word.indexOf(site) !== -1);
      });
      if (named) title = suffix[1].trim();
    }
    return title;
  }

  // { ok, macro, errors }. macro is a fresh copy holding only known fields, so a record with
  // extra or tampered fields is never passed on as it is. Checked when a macro is saved and again
  // before every run.
  function validateMacroForMacroRules(rawMacro) {
    const errors = [];
    const raw = rawMacro && typeof rawMacro === 'object' ? rawMacro : {};
    const macro = { format: FORMAT_FOR_MACRO_RULES };
    if (raw.format != null && !(Number.isInteger(Number(raw.format)) && Number(raw.format) >= 1 && Number(raw.format) <= FORMAT_FOR_MACRO_RULES)) {
      errors.push('This macro was saved in a newer format this version cannot run.');
    }
    const title = cleanStringForMacroRules(raw.title);
    if (!title) errors.push('The name is required.');
    else if (title.length > LIMITS_FOR_MACRO_RULES.titleChars) errors.push('The name must be ' + LIMITS_FOR_MACRO_RULES.titleChars + ' characters or fewer.');
    macro.title = title;
    const slug = cleanStringForMacroRules(raw.slug);
    const slugProblem = slugProblemForMacroRules(slug, []);
    if (slugProblem) errors.push(slugProblem);
    macro.slug = slug;
    const origin = originOfForMacroRules(raw.origin);
    if (!origin || origin !== String(raw.origin || '')) errors.push('The site address is not a web address.');
    macro.origin = origin;
    // An empty start page means any page on the site: the macro runs on the page that is open, and
    // from another site there is nothing to open first.
    const startUrl = cleanStringForMacroRules(raw.startUrl);
    if (startUrl && originOfForMacroRules(startUrl) !== origin) errors.push('The start page must be on the macro\'s site.');
    macro.startUrl = startUrl;
    macro.askBeforeCommit = raw.askBeforeCommit !== false;

    const inputs = [];
    const inputKeys = {};
    const rawInputs = Array.isArray(raw.inputs) ? raw.inputs : [];
    if (rawInputs.length > LIMITS_FOR_MACRO_RULES.inputs) errors.push('A macro can ask for at most ' + LIMITS_FOR_MACRO_RULES.inputs + ' values.');
    rawInputs.slice(0, LIMITS_FOR_MACRO_RULES.inputs).forEach(function (rawInput, index) {
      const where = 'Value ' + (index + 1);
      const key = cleanStringForMacroRules(rawInput && rawInput.key);
      if (!/^[a-z][a-z0-9_]{0,30}$/.test(key)) { errors.push(where + ' has no usable key.'); return; }
      if (inputKeys[key]) { errors.push(where + ' repeats the key "' + key + '".'); return; }
      const label = cleanStringForMacroRules(rawInput.label);
      if (!label) { errors.push(where + ' needs a label.'); return; }
      if (label.length > LIMITS_FOR_MACRO_RULES.inputLabelChars) { errors.push(where + ': the label is longer than ' + LIMITS_FOR_MACRO_RULES.inputLabelChars + ' characters.'); return; }
      const defaultValue = typeof rawInput.default === 'string' ? rawInput.default : '';
      if (defaultValue.length > LIMITS_FOR_MACRO_RULES.valueChars) { errors.push(where + ': the default is longer than ' + LIMITS_FOR_MACRO_RULES.valueChars + ' characters.'); return; }
      inputKeys[key] = true;
      inputs.push({ key: key, label: label, default: defaultValue });
    });
    macro.inputs = inputs;
    // From format 6 a proof may name an input as {key}; in an older record, braces are text.
    const proofKeys = raw.format == null || Number(raw.format) >= 6 ? inputKeys : null;

    const steps = [];
    let copiesSoFar = 0;
    let aiSoFar = 0;
    // Copies a clip step would save: those since the last clip or note.
    let copiesSinceSave = 0;
    const rawSteps = Array.isArray(raw.steps) ? raw.steps : [];
    if (!rawSteps.length) errors.push('A macro needs at least one step.');
    if (rawSteps.length > LIMITS_FOR_MACRO_RULES.steps) errors.push('A macro can have at most ' + LIMITS_FOR_MACRO_RULES.steps + ' steps.');
    rawSteps.slice(0, LIMITS_FOR_MACRO_RULES.steps).forEach(function (rawStep, index) {
      const where = 'Step ' + (index + 1);
      const stepIn = rawStep && typeof rawStep === 'object' ? rawStep : {};
      const action = cleanStringForMacroRules(stepIn.action).toLowerCase();
      if (ACTIONS_FOR_MACRO_RULES.indexOf(action) === -1) {
        errors.push(where + ': "' + clipForMacroRules(action, 20) + '" is not an action a macro can take.');
        return;
      }
      const step = { action: action };
      if (action === 'copy') {
        const from = cleanStringForMacroRules(stepIn.from);
        if (from.length > LIMITS_FOR_MACRO_RULES.fromChars) errors.push(where + ': the section name is longer than ' + LIMITS_FOR_MACRO_RULES.fromChars + ' characters.');
        else if (from) step.from = from;
        // How long the end of a list may show no new rows before the copy takes it as the end, for a
        // site slow to load the next rows that shows no sign it is loading.
        if (stepIn.growMs != null) {
          const growMs = Number(stepIn.growMs);
          if (!Number.isInteger(growMs) || growMs < LIMITS_FOR_MACRO_RULES.minTimeoutMs || growMs > LIMITS_FOR_MACRO_RULES.maxTimeoutMs) {
            errors.push(where + ': the wait for more rows must be from ' + (LIMITS_FOR_MACRO_RULES.minTimeoutMs / 1000) + ' to ' + (LIMITS_FOR_MACRO_RULES.maxTimeoutMs / 1000) + ' seconds.');
          } else if (from) {
            step.growMs = growMs;
          }
        }
        if (stepIn.optional === true) step.optional = true;
        copiesSoFar++;
        copiesSinceSave++;
        steps.push(step);
        return;
      }
      if (action === 'images') {
        const imagesFrom = cleanStringForMacroRules(stepIn.from);
        if (imagesFrom.length > LIMITS_FOR_MACRO_RULES.fromChars) errors.push(where + ': the section name is longer than ' + LIMITS_FOR_MACRO_RULES.fromChars + ' characters.');
        else if (imagesFrom) step.from = imagesFrom;
        if (stepIn.minSize != null && stepIn.minSize !== 0) {
          const minSize = Number(stepIn.minSize);
          if (!Number.isInteger(minSize) || minSize < 1 || minSize > LIMITS_FOR_MACRO_RULES.imageMinSizeMax) {
            errors.push(where + ': the smallest size must be a whole number of pixels from 1 to ' + LIMITS_FOR_MACRO_RULES.imageMinSizeMax + '.');
          } else {
            step.minSize = minSize;
          }
        }
        if (stepIn.optional === true) step.optional = true;
        steps.push(step);
        return;
      }
      if (action === 'clip') {
        const clipTitle = cleanStringForMacroRules(stepIn.title);
        if (!clipTitle) errors.push(where + ' needs the clip\'s title.');
        else if (clipTitle.length > LIMITS_FOR_MACRO_RULES.noteTitleChars) errors.push(where + ': the clip title is longer than ' + LIMITS_FOR_MACRO_RULES.noteTitleChars + ' characters.');
        const usedInTitle = noteValuesUsedForMacroRules(clipTitle);
        usedInTitle.unknown.concat(usedInTitle.known.filter(function (key) { return CLIP_TITLE_VALUES_FOR_MACRO_RULES.indexOf(key) === -1; })).forEach(function (name) {
          errors.push(where + ': {' + clipForMacroRules(name, 30) + '} cannot go in a clip\'s title. Use {page title}, {page url} or {date}.');
        });
        if (!copiesSinceSave) errors.push(where + ' has nothing to save. Put a "Copy text" step after the last save and before this one.');
        step.title = clipTitle;
        copiesSinceSave = 0;
        steps.push(step);
        return;
      }
      if (action === 'note') {
        const noteTitle = cleanStringForMacroRules(stepIn.title);
        const noteBody = typeof stepIn.body === 'string' ? stepIn.body.replace(/\r\n?/g, '\n') : '{copied}';
        if (!noteTitle) errors.push(where + ' needs the note\'s title.');
        else if (noteTitle.length > LIMITS_FOR_MACRO_RULES.noteTitleChars) errors.push(where + ': the note title is longer than ' + LIMITS_FOR_MACRO_RULES.noteTitleChars + ' characters.');
        if (noteBody.length > LIMITS_FOR_MACRO_RULES.noteBodyChars) errors.push(where + ': the note text is longer than ' + LIMITS_FOR_MACRO_RULES.noteBodyChars + ' characters.');
        const used = noteValuesUsedForMacroRules(noteTitle + '\n' + noteBody);
        used.unknown.forEach(function (name) {
          errors.push(where + ': {' + clipForMacroRules(name, 30) + '} is not a value a note can use. Use {page title}, {page url}, {date}, {copied} or {ai}.');
        });
        if (used.known.indexOf('copied') !== -1 && !copiesSoFar) errors.push(where + ' uses {copied}, but no step before it copies text.');
        if (used.known.indexOf('ai') !== -1 && !aiSoFar) errors.push(where + ' uses {ai}, but no Ask AI step comes before it.');
        step.title = noteTitle;
        step.body = noteBody;
        copiesSinceSave = 0;
        steps.push(step);
        return;
      }
      if (action === 'ai') {
        const prompt = typeof stepIn.prompt === 'string' ? stepIn.prompt.replace(/\r\n?/g, '\n').trim() : '';
        if (!prompt) errors.push(where + ' needs the instruction for the AI.');
        else if (prompt.length > LIMITS_FOR_MACRO_RULES.aiPromptChars) errors.push(where + ': the instruction is longer than ' + LIMITS_FOR_MACRO_RULES.aiPromptChars + ' characters.');
        const usedInPrompt = noteValuesUsedForMacroRules(prompt);
        usedInPrompt.unknown.concat(usedInPrompt.known.filter(function (key) { return AI_PROMPT_VALUES_FOR_MACRO_RULES.indexOf(key) === -1; })).forEach(function (name) {
          errors.push(where + ': {' + clipForMacroRules(name, 30) + '} cannot go in the instruction. The copied text is sent with it anyway. Use {page title}, {page url} or {date}.');
        });
        if (!copiesSoFar) errors.push(where + ' has no text to work on. Put a "Copy text" step before it.');
        step.prompt = prompt;
        // The helper model unless the step asks for the chat model.
        if (stepIn.model === 'chat') step.model = 'chat';
        aiSoFar++;
        steps.push(step);
        return;
      }
      if (action === 'click_each') {
        const eachTarget = validateEachTargetForMacroRules(stepIn.target, errors, where);
        if (eachTarget) step.target = eachTarget;
        // Empty words would pick every row of that kind, more than the run that made the step chose.
        const rowHas = cleanStringForMacroRules(stepIn.rowHas);
        if (!rowHas) errors.push(where + ' needs the words every row it clicks holds.');
        else if (rowHas.length > LIMITS_FOR_MACRO_RULES.rowHasChars) errors.push(where + ': the row words are longer than ' + LIMITS_FOR_MACRO_RULES.rowHasChars + ' characters.');
        else step.rowHas = rowHas;
        if (stepIn.state != null && stepIn.state !== '') {
          if (TOGGLE_STATES_FOR_MACRO_RULES.indexOf(stepIn.state) === -1) errors.push(where + ': "' + clipForMacroRules(String(stepIn.state), 20) + '" is not a state. Use on or off.');
          else step.state = stepIn.state;
        }
        // The step asks nothing before it runs, so it may not hold a click that sends, saves, pays
        // or deletes. Ticking a box named "Delete after reading" sends nothing, so a step that says
        // which way its boxes go is not held to the name.
        if (stepIn.commit === true) errors.push(where + ' clicks many controls, and a step that sends, saves, pays or deletes clicks one. Put that click in a step of its own.');
        if (eachTarget && !step.state && isCommitNameForMacroRules(eachTarget.name, eachTarget.hint)) {
          errors.push(where + ': ' + quoteForMacroRules(eachTarget.name || eachTarget.hint, 40) + ' reads as a button that sends, saves, pays or deletes, which a step that clicks many never clicks.');
        }
        if (stepIn.whenNone === 'continue') step.whenNone = 'continue';
        if (stepIn.findTimeoutMs != null) {
          const eachTimeout = Number(stepIn.findTimeoutMs);
          if (!Number.isInteger(eachTimeout) || eachTimeout < LIMITS_FOR_MACRO_RULES.minTimeoutMs || eachTimeout > LIMITS_FOR_MACRO_RULES.maxTimeoutMs) {
            errors.push(where + ': the wait for the controls must be from ' + (LIMITS_FOR_MACRO_RULES.minTimeoutMs / 1000) + ' to ' + (LIMITS_FOR_MACRO_RULES.maxTimeoutMs / 1000) + ' seconds.');
          } else {
            step.findTimeoutMs = eachTimeout;
          }
        }
        steps.push(step);
        return;
      }
      if (action === 'press') {
        const keys = cleanStringForMacroRules(stepIn.keys);
        if (!keys) errors.push(where + ' needs the key to press.');
        else if (keys.length > LIMITS_FOR_MACRO_RULES.keysChars || !/^[A-Za-z0-9+ _-]+$/.test(keys)) errors.push(where + ': "' + clipForMacroRules(keys, 20) + '" is not a key name.');
        else step.keys = keys;
        if (stepIn.target != null) {
          const pressTarget = validateTargetForMacroRules(stepIn.target, errors, where);
          if (pressTarget) step.target = pressTarget;
        }
      } else {
        const target = validateTargetForMacroRules(stepIn.target, errors, where);
        if (target) step.target = target;
      }
      // A click that ticks a box or turns a toggle on says so, and a run finds it already that way
      // on a page an earlier run left it on (toggleAlreadySet). Without it, the click turned it off.
      if (action === 'click' && stepIn.state != null && stepIn.state !== '') {
        if (TOGGLE_STATES_FOR_MACRO_RULES.indexOf(stepIn.state) === -1) errors.push(where + ': "' + clipForMacroRules(String(stepIn.state), 20) + '" is not a state. Use on or off.');
        else step.state = stepIn.state;
      }
      if (action === 'type' || action === 'select') {
        const value = stepIn.value;
        if (value && typeof value === 'object') {
          const inputKey = cleanStringForMacroRules(value.input);
          if (!inputKeys[inputKey]) errors.push(where + ' uses a value the macro does not ask for.');
          else step.value = { input: inputKey };
        } else if (typeof value === 'string') {
          if (value.length > LIMITS_FOR_MACRO_RULES.valueChars) errors.push(where + ': the text is longer than ' + LIMITS_FOR_MACRO_RULES.valueChars + ' characters.');
          // An empty text clears a field, which is a real step. An empty option picks nothing.
          else if (action === 'select' && !value.trim()) errors.push(where + ' needs the option to choose.');
          else step.value = value;
        } else {
          errors.push(where + (action === 'type' ? ' needs the text to type.' : ' needs the option to choose.'));
        }
      }
      const expect = validateExpectForMacroRules(stepIn.expect, errors, where, proofKeys, proofKeys ? null : inputs);
      if (expect) step.expect = expect;
      // How long the find step waits for the control to appear, when a page is slow to show it.
      if (stepIn.findTimeoutMs != null && step.target) {
        const findTimeout = Number(stepIn.findTimeoutMs);
        if (!Number.isInteger(findTimeout) || findTimeout < LIMITS_FOR_MACRO_RULES.minTimeoutMs || findTimeout > LIMITS_FOR_MACRO_RULES.maxTimeoutMs) {
          errors.push(where + ': the wait for the control must be from ' + (LIMITS_FOR_MACRO_RULES.minTimeoutMs / 1000) + ' to ' + (LIMITS_FOR_MACRO_RULES.maxTimeoutMs / 1000) + ' seconds.');
        } else {
          step.findTimeoutMs = findTimeout;
        }
      }
      if (stepIn.optional === true) step.optional = true;
      if (stepIn.commit === true) {
        step.commit = true;
        if (!expect) errors.push(where + ' sends, saves, pays or deletes, so it needs proof that it worked.');
      }
      steps.push(step);
    });
    macro.steps = steps;
    return { ok: errors.length === 0, macro: macro, errors: errors };
  }

  // The text a type or select step uses, from the run's values or the input's default.
  function resolveValueForMacroRules(stepForValue, macroForValue, valuesForRun) {
    const value = stepForValue && stepForValue.value;
    if (typeof value === 'string') return value;
    if (!value || typeof value !== 'object') return '';
    const values = valuesForRun && typeof valuesForRun === 'object' ? valuesForRun : {};
    if (typeof values[value.input] === 'string') return values[value.input];
    const input = (macroForValue && Array.isArray(macroForValue.inputs) ? macroForValue.inputs : [])
      .find(function (entry) { return entry && entry.key === value.input; });
    return input ? String(input.default || '') : '';
  }

  // Why a page_act result means the step failed, or '' when it did not fail outright. A field the
  // page marked invalid fails the step too: the form refused what was typed.
  function actFailureForMacroRules(actForFailure) {
    const act = actForFailure;
    if (!act || typeof act !== 'object') return 'The page did not answer.';
    if (act.cancelled === true) return 'Stopped.';
    if (act.consent_required === true) return String(act.error || 'This step needs advanced automation, which is turned off.');
    if (act.stale_ref === true) return 'The control changed on the page before it could be used.';
    if (act.ok === false) return String(act.error || 'The action failed.');
    const fieldError = (Array.isArray(act.messages) ? act.messages : []).find(function (message) {
      return message && message.field && message.text;
    });
    if (fieldError) {
      return 'The page refused the value: "' + clipForMacroRules(fieldError.text, 120) + '"' +
        (fieldError.field ? ' (' + clipForMacroRules(fieldError.field, 40) + ')' : '') + '.';
    }
    return '';
  }

  function messagesMentionForMacroRules(actForMention, needleForMention, goneOnly, valueParts) {
    const needle = normalizeForMacroRules(needleForMention);
    if (!needle) return false;
    return (Array.isArray(actForMention && actForMention.messages) ? actForMention.messages : []).some(function (message) {
      if (!message || message.field || !message.text) return false;
      if (goneOnly && message.gone !== true) return false;
      return countTextForMacroRules(message.text, needleForMention, valueParts) > 0;
    });
  }

  function urlOfActForMacroRules(actForUrl) {
    const act = actForUrl || {};
    if (act.landed_page && act.landed_page.page && act.landed_page.page.url) return String(act.landed_page.page.url);
    if (typeof act.url === 'string' && act.navigated === true) return act.url;
    if (act.page && typeof act.page.url === 'string') return act.page.url;
    return '';
  }

  // Whether a step's proof holds. observation: { act, navigated, before: { appears, gone, dialogs },
  // now: { appears, gone, dialogs, url } | null, seenGone }. before is counted by the find step, on
  // the page as it was before the action; now by the wait step. Without now, only what the act
  // itself reported is read.
  function expectMetForMacroRules(expectForMet, observationForMet) {
    const observation = observationForMet || {};
    const act = observation.act || {};
    const before = observation.before || { appears: 0, gone: 0, dialogs: 0 };
    const now = observation.now || null;
    const navigated = observation.navigated === true || act.navigated === true;
    const expect = expectForMet || null;
    if (!expect) {
      if (navigated) return true;
      return !NO_CHANGE_RE_FOR_MACRO_RULES.test(String(act.effect || ''));
    }
    if (expect.textAppears) {
      if (messagesMentionForMacroRules(act, expect.textAppears, false, expect.valueParts)) return true;
      if (!now) return false;
      if (navigated) return now.appears > 0;
      return now.appears > (Number(before.appears) || 0);
    }
    if (expect.textGone) {
      if (!now || now.gone > 0) return false;
      return navigated || (Number(before.gone) || 0) > 0 || observation.seenGone === true
        || messagesMentionForMacroRules(act, expect.textGone, true, expect.valueParts);
    }
    if (expect.urlIncludes) {
      const url = (now && now.url) || urlOfActForMacroRules(act);
      return Boolean(url) && url.toLowerCase().indexOf(String(expect.urlIncludes).toLowerCase()) !== -1;
    }
    if (expect.dialogClosed) {
      if (act.dialogs && Array.isArray(act.dialogs.closed) && act.dialogs.closed.length) return true;
      if (navigated) return true;
      return Boolean(now) && now.dialogs < (Number(before.dialogs) || 0);
    }
    return false;
  }

  function quoteForMacroRules(textForQuote, capForQuote) {
    return '"' + clipForMacroRules(textForQuote, capForQuote || 60) + '"';
  }

  function describeTargetForMacroRules(targetForDescribe) {
    const target = targetForDescribe || {};
    let text = target.name ? quoteForMacroRules(target.name) : 'the ' + clipForMacroRules(target.hint || 'unnamed', 30) + ' icon';
    if (target.role && target.role !== 'clickable') text += ' (' + target.role + ')';
    if (target.within) text += ' in ' + quoteForMacroRules(target.within, 40);
    if (target.nth) text += ', match ' + target.nth;
    return text;
  }

  // One line for a step, as the panel and the agent hand-off show it. values: the run's input
  // values, so a hand-off names what was typed; without them an input is named by its label.
  function describeStepForMacroRules(stepForDescribe, macroForDescribe, valuesForDescribe) {
    const step = stepForDescribe || {};
    const inputs = macroForDescribe && Array.isArray(macroForDescribe.inputs) ? macroForDescribe.inputs : [];
    const valueText = function () {
      const value = step.value;
      if (value && typeof value === 'object') {
        if (valuesForDescribe && typeof valuesForDescribe[value.input] === 'string') return quoteForMacroRules(valuesForDescribe[value.input], 40);
        const input = inputs.find(function (entry) { return entry && entry.key === value.input; });
        return 'the ' + (input ? input.label : 'value') + ' you give';
      }
      if (typeof value === 'string' && !value) return 'nothing (clears the field)';
      return quoteForMacroRules(value, 40);
    };
    if (step.action === 'copy') {
      return (step.from ? 'Copy the text of ' + quoteForMacroRules(step.from) : 'Copy the whole page') + (step.optional ? ' (skipped when not there)' : '');
    }
    if (step.action === 'note') return 'Save a note titled ' + quoteForMacroRules(step.title || '', 60);
    if (step.action === 'clip') return 'Save a clip titled ' + quoteForMacroRules(step.title || '', 60);
    if (step.action === 'images') {
      return (step.from ? 'Save the images in ' + quoteForMacroRules(step.from) : 'Save the images on the page') + ' to Downloads' +
        (step.minSize ? ', skipping any under ' + step.minSize + ' px' : '') + (step.optional ? ' (skipped when not there)' : '');
    }
    if (step.action === 'ai') return 'Ask AI: ' + quoteForMacroRules(step.prompt || '', 70) + (step.model === 'chat' ? ' (chat model)' : '');
    if (step.action === 'click_each') return describeEachStepForMacroRules(step);
    let text = '';
    if (step.action === 'click' && step.state) {
      text = (step.target && step.target.role === 'radio' && step.state === 'on' ? 'Pick ' : (step.state === 'on' ? 'Turn on ' : 'Turn off ')) +
        describeTargetForMacroRules(step.target);
    } else if (step.action === 'click') text = 'Click ' + describeTargetForMacroRules(step.target);
    else if (step.action === 'type') text = 'Type ' + valueText() + ' into ' + describeTargetForMacroRules(step.target);
    else if (step.action === 'select') text = 'Choose ' + valueText() + ' in ' + describeTargetForMacroRules(step.target);
    else if (step.action === 'hover') text = 'Point at ' + describeTargetForMacroRules(step.target);
    else if (step.action === 'press') text = 'Press ' + clipForMacroRules(step.keys || '', 20) + (step.target ? ' in ' + describeTargetForMacroRules(step.target) : '');
    else text = 'Unknown step';
    const proof = describeExpectForMacroRules(step.expect, macroForDescribe, valuesForDescribe);
    if (proof) text += ', then wait for ' + proof;
    if (step.optional) text += ' (skipped when not there)';
    return text;
  }

  // macro and values: a {key} in the proof is filled with the run's value when values are given,
  // and shown as {label} when they are not.
  function describeExpectForMacroRules(expectForDescribe, macroForDescribe, valuesForDescribe) {
    let expect = expectForDescribe || null;
    if (!expect) return '';
    if (macroForDescribe && Array.isArray(macroForDescribe.inputs)) {
      if (valuesForDescribe && typeof valuesForDescribe === 'object') {
        expect = fillProofForMacroRules(expect, macroForDescribe, valuesForDescribe);
      } else {
        const named = Object.assign({}, expect);
        PROOF_KINDS_FOR_MACRO_RULES.forEach(function (kind) {
          if (typeof named[kind] === 'string') named[kind] = proofKeysToNamesForMacroRules(named[kind], macroForDescribe.inputs);
        });
        expect = named;
      }
    }
    if (expect.textAppears) return quoteForMacroRules(expect.textAppears) + ' to appear';
    if (expect.textGone) return quoteForMacroRules(expect.textGone) + ' to go away';
    if (expect.urlIncludes) return 'the address to include ' + quoteForMacroRules(expect.urlIncludes);
    if (expect.dialogClosed) return 'the dialog to close';
    return '';
  }

  // The state a click left a checkbox, radio or toggle button in, from page_act's effect, or ''.
  function toggleStateFromEffectForMacroRules(effectForToggle) {
    const match = TOGGLE_EFFECT_RE_FOR_MACRO_RULES.exec(String(effectForToggle || ''));
    if (!match) return '';
    return match[1].toLowerCase() === 'true' ? 'on' : 'off';
  }

  // Whether a click step is done before it is clicked, because its control is already as the step
  // leaves it. A click turns a checkbox or toggle button over, so a second run on a page the first
  // one left ticked unticked the box; and a radio already picked shows no change, which failed the
  // step. found is what __macro_find__ gave, with toggle ({ checked, pressed }) read from the
  // control. A radio with no state is read as on, since a click only ever picks one; a checkbox
  // with no state (a record from before format 8) is clicked, since nothing says which way it went.
  // Returns the run card's line for the step, or '' to click it.
  function toggleAlreadySetForMacroRules(stepForToggle, foundForToggle) {
    const step = stepForToggle || {};
    const found = foundForToggle || {};
    const toggle = found.toggle && typeof found.toggle === 'object' ? found.toggle : null;
    if (step.action !== 'click' || !toggle) return '';
    const now = typeof toggle.checked === 'boolean' ? toggle.checked : (typeof toggle.pressed === 'boolean' ? toggle.pressed : null);
    if (now === null) return '';
    const radio = String(found.role || '').toLowerCase() === 'radio';
    const wanted = step.state === 'on' ? true : (step.state === 'off' ? false : (radio ? true : null));
    if (wanted === null || now !== wanted) return '';
    if (radio && wanted) return 'Already picked, so it was not clicked.';
    return 'Already ' + (wanted ? 'on' : 'off') + ', so it was not clicked.';
  }

  // "Turn on every checkbox whose row has "reddit"", in the words the run card and the editor use.
  function describeEachStepForMacroRules(stepForEach) {
    const step = stepForEach || {};
    const target = step.target || {};
    const verb = step.state === 'on' ? 'Turn on every ' : (step.state === 'off' ? 'Turn off every ' : 'Click every ');
    const kind = target.role && target.role !== 'clickable' ? target.role : 'control';
    const noun = target.name ? quoteForMacroRules(target.name) + ' ' + kind
      : (target.hint ? kind + ' with the ' + clipForMacroRules(target.hint, 30) + ' icon' : kind);
    return verb + noun + (target.within ? ' in ' + quoteForMacroRules(target.within, 40) : '') +
      ' whose row has ' + quoteForMacroRules(step.rowHas || '', 60) +
      (step.whenNone === 'continue' ? ' (carries on when none is there)' : '');
  }

  // Which candidates a click_each step clicks. candidates: [{ name, role, hint, regions, row,
  // rowText }], where row is a number the tab gives each row, the same for every control in one row
  // and -1 for a control in none, and rowText is that row's text. A control matches when its kind,
  // name or icon and section match the target as a find's would, and its row's text or its own name
  // holds the step's words. Returns { picked: [indexes] }, or { picked: [], error } when the step
  // must click nothing: 'two_in_row' with that row's text, since clicking either control of the row
  // is a guess, or 'too_many' with the count, since clicking the first 50 is one too.
  function eachMatchesForMacroRules(candidatesForEach, stepForEach) {
    const step = stepForEach || {};
    const target = step.target || {};
    const words = normalizeForMacroRules(step.rowHas);
    if (!words) return { picked: [], error: 'no_words' };
    const wantedRole = normalizeForMacroRules(target.role);
    const wantedName = normalizeForMacroRules(target.name);
    const wantedHint = normalizeForMacroRules(target.hint);
    const wantedWithin = normalizeForMacroRules(target.within);
    const picked = [];
    const rowsTaken = {};
    const candidates = Array.isArray(candidatesForEach) ? candidatesForEach : [];
    for (let index = 0; index < candidates.length; index++) {
      const candidate = candidates[index];
      if (!candidate) continue;
      if (wantedRole && normalizeForMacroRules(candidate.role) !== wantedRole) continue;
      if (wantedName && !nameMatchesForMacroRules(candidate.name, wantedName)) continue;
      if (!wantedName && wantedHint && (normalizeForMacroRules(candidate.name) || normalizeForMacroRules(candidate.hint) !== wantedHint)) continue;
      if (wantedWithin && !inRegionForMacroRules(candidate, wantedWithin)) continue;
      if (normalizeForMacroRules((candidate.rowText || '') + ' ' + (candidate.name || '')).indexOf(words) === -1) continue;
      const row = Number(candidate.row);
      if (Number.isInteger(row) && row >= 0) {
        if (rowsTaken[row]) return { picked: [], error: 'two_in_row', rowText: clipForMacroRules(candidate.rowText || candidate.name || '', 80) };
        rowsTaken[row] = true;
      }
      picked.push(index);
    }
    if (picked.length > LIMITS_FOR_MACRO_RULES.eachMax) return { picked: [], error: 'too_many', count: picked.length };
    return { picked: picked };
  }

  // Which of a click_each step's matches it clicks: those not already as the step leaves them, as a
  // click step's toggleAlreadySet decides for one. matches: [{ ref, role, toggle }].
  function eachPlanForMacroRules(stepForPlan, matchesForPlan) {
    const asClick = { action: 'click', state: stepForPlan && stepForPlan.state };
    const todo = [];
    let already = 0;
    (Array.isArray(matchesForPlan) ? matchesForPlan : []).forEach(function (match) {
      if (toggleAlreadySetForMacroRules(asClick, match)) already++;
      else todo.push(match);
    });
    return { todo: todo, already: already };
  }

  // The run card's line for a click_each step that went through. rows: the row text of each control
  // it clicked, in order.
  function eachDetailForMacroRules(stepForDetail, rowsForDetail, alreadyForDetail) {
    const step = stepForDetail || {};
    const rows = Array.isArray(rowsForDetail) ? rowsForDetail : [];
    const already = Number(alreadyForDetail) || 0;
    const shown = rows.slice(0, 3).map(function (row) { return quoteForMacroRules(row, 50); });
    const verb = step.state === 'on' ? 'Turned on ' : (step.state === 'off' ? 'Turned off ' : 'Clicked ');
    let text = rows.length
      ? verb + rows.length + ': ' + shown.join(', ') + (rows.length > shown.length ? ' and ' + (rows.length - shown.length) + ' more' : '') + '.'
      : 'Nothing to click.';
    if (already) text += ' ' + already + (already === 1 ? ' was' : ' were') + ' already ' + (step.state === 'off' ? 'off' : 'on') + ', so ' + (already === 1 ? 'it was' : 'they were') + ' not clicked.';
    return text;
  }

  // The failure line when a proof did not come in time.
  function waitFailureForMacroRules(expectForWait, waitedMsForWait) {
    const seconds = Math.max(1, Math.round((Number(waitedMsForWait) || 0) / 1000));
    const proof = describeExpectForMacroRules(expectForWait);
    return proof ? 'Waited ' + seconds + ' seconds for ' + proof + '.' : 'The page did not change after this step.';
  }

  // A click step with proof waits for that proof rather than page_act's 300 ms. A page whose server
  // answers later shows nothing at first, and page_act would click again with trusted input: the
  // action is sent twice, and with advanced automation off the step waits up to a minute on the
  // permission window first. So the runner asks page_act to hold that click back.
  function clickWaitsForProofForMacroRules(stepForCheck) {
    const step = stepForCheck || {};
    return step.action === 'click' && Boolean(step.target) && Boolean(step.expect) && typeof step.expect === 'object';
  }

  // Whether the runner sends the held-back trusted click once the proof wait has run out: only when
  // page_act held one back (the control looked clickable and showed nothing), the page did not load
  // a new document, and its text never differed from the moment after the click. Any change means
  // the page took the click and is slow or said something else, and a second click sends it twice.
  function trustedClickDueForMacroRules(actForDue, waitForDue) {
    const act = actForDue || {};
    const waited = waitForDue || {};
    if (act.trusted_retry_pending !== true || !act.page_mark) return false;
    if (act.navigated === true || waited.navigated === true) return false;
    return waited.changed === false;
  }

  // A short mark of the page's text, to tell whether anything on it changed between two moments
  // without sending the text between the tab and the runner.
  function pageMarkForMacroRules(textForMark) {
    const text = String(textForMark || '');
    let hash = 5381;
    for (let i = 0; i < text.length; i++) hash = (Math.imul(hash, 33) ^ text.charCodeAt(i)) >>> 0;
    return text.length + ':' + hash.toString(36);
  }

  function parseJsonForMacroRules(textForParse) {
    if (textForParse && typeof textForParse === 'object') return textForParse;
    try { return JSON.parse(String(textForParse || '')); } catch (err) { return null; }
  }

  // The controls a page tool result names, by ref, as site notes keeps them. A pure module may not
  // read another namespace, so this is a copy of controlsOfResult in agent/siteNotesRules.js.
  function controlsOfResultForMacroRules(resultForControls) {
    const out = {};
    const result = resultForControls || {};
    const add = function (entry) {
      if (!entry || !Number.isInteger(entry.ref) || entry.ref <= 0) return;
      out[entry.ref] = {
        role: clipForMacroRules(entry.role || '', LIMITS_FOR_MACRO_RULES.roleChars),
        name: clipForMacroRules(entry.name || '', LIMITS_FOR_MACRO_RULES.nameChars),
        hint: clipForMacroRules(entry.hint || '', LIMITS_FOR_MACRO_RULES.hintChars)
      };
    };
    (Array.isArray(result.items) ? result.items : []).forEach(add);
    if (result.landed_page && Array.isArray(result.landed_page.items)) result.landed_page.items.forEach(add);
    (Array.isArray(result.matches) ? result.matches : []).forEach(function (match) {
      add(match);
      (Array.isArray(match && match.controls) ? match.controls : []).forEach(add);
    });
    return out;
  }

  function pathOfForMacroRules(urlForPath) {
    try { return new URL(String(urlForPath || '')).pathname; } catch (err) { return ''; }
  }

  // ---- Values in proof text ----
  // Proof text is matched as the page shows it, so a proof that held a value the run typed
  // ("Phone number saved as 0803 555 0199") passed only on a run given that same value. A typed
  // value the page showed becomes {key}, the key of the input that asks for it, and each run fills
  // it with that run's value (fillProof) before anything is measured, so the step waits for the
  // number typed this time. Cutting the value out instead is weaker: a status line the page
  // rewrites in place still holds "Phone number saved as" after the click, so the count never
  // rises. But a short word with no digit is cut out, never made {key}: "new" typed into a field is
  // as likely to be the "new" in "A new item was added" by chance, and as {key} that proof would
  // wait on every later run for a word the page never shows. Cut, the proof holds either way. Spaces, dashes, dots, brackets, underscores and plus signs in a value do not matter,
  // either when the converter finds it or when a run counts it, since a page often writes a number
  // its own way: typed "08035550142", shown "0803 555 0142". A value is never found inside a longer
  // word or number, and values under 2 characters are left, as in titles. Braces in a proof saved
  // before format 6 are text: validateMacro checks names only from 6 on.

  const PROOF_KEY_RE_FOR_MACRO_RULES = /\{([a-z][a-z0-9_]{0,30})\}/g;
  // Page text holds no %20, so counting leaves that one out, and each separator is one character.
  const PROOF_TEXT_SEPARATOR_FOR_MACRO_RULES = '[\\s\\-.()_+]*';
  const PROOF_NAME_RE_FOR_MACRO_RULES = /\{([^{}\n]{1,80})\}/g;
  const PROOF_SEPARATOR_FOR_MACRO_RULES = '(?:[\\s\\-.()_+]|%20)*';
  // Never braces: a piece may end on a value's {key}.
  const PROOF_EDGE_RE_FOR_MACRO_RULES = /^[\s"'`‘’“”:;,.!?()[\]\-–—]+|[\s"'`‘’“”:;,.!?()[\]\-–—]+$/g;
  const PROOF_KINDS_FOR_MACRO_RULES = ['textAppears', 'textGone', 'urlIncludes'];

  function escapeRegExpForMacroRules(textForEscape) {
    return String(textForEscape).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function squashValueForMacroRules(valueForSquash) {
    return String(valueForSquash == null ? '' : valueForSquash).replace(/[\s\-.()_+]/g, '');
  }

  // The value in any form: spaces, dashes, dots, brackets, underscores, plus signs and %20 between
  // its characters are optional. An opening bracket or plus sign right before it goes with it, as in
  // "(0803) 555 0101" or "+234 803 555 0101", or the proof keeps a stray "(" or "+" that a run
  // typing the value another way would not show. flags: 'iu', or 'giu' to replace every match.
  function looseValueReForMacroRules(valueForRe, flagsForRe) {
    const pattern = Array.from(squashValueForMacroRules(valueForRe)).map(escapeRegExpForMacroRules).join(PROOF_SEPARATOR_FOR_MACRO_RULES);
    return new RegExp('(?<![\\p{L}\\p{N}])[(+]*' + pattern + '(?![\\p{L}\\p{N}])', flagsForRe || 'iu');
  }

  // Text a proof holds besides its {keys} must name something: 3 characters with a letter in them.
  function proofHasWordsForMacroRules(textForWords) {
    const words = String(textForWords || '').replace(PROOF_KEY_RE_FOR_MACRO_RULES, ' ').replace(/\s+/g, ' ').trim();
    return words.length >= 3 && /\p{L}/u.test(words);
  }

  // The longest piece of text once every match of each pattern is cut out, without the spaces and
  // marks at its ends.
  function longestPieceForMacroRules(textForPieces, patternsForPieces) {
    let pieces = [String(textForPieces)];
    patternsForPieces.forEach(function (pattern) {
      pieces = pieces.reduce(function (all, piece) { return all.concat(piece.split(pattern)); }, []);
    });
    let best = '';
    pieces.forEach(function (piece) {
      const trimmed = piece.replace(PROOF_EDGE_RE_FOR_MACRO_RULES, '');
      if (trimmed.length > best.length) best = trimmed;
    });
    return best;
  }

  // The inputs whose default is a value worth looking for, longest first, so "0803 555 0199" is
  // matched before a "0803" another field took.
  function proofInputsForMacroRules(inputsForProof) {
    return (Array.isArray(inputsForProof) ? inputsForProof : [])
      .filter(function (input) { return input && input.key && squashValueForMacroRules(input.default).length >= 2; })
      .slice().sort(function (a, b) { return squashValueForMacroRules(b.default).length - squashValueForMacroRules(a.default).length; });
  }

  // A value unlikely to be in a page's own words: one with a digit, or of at least 4 characters
  // besides spaces and dashes. Anything shorter ("new", "red", "Ada") turns up by chance.
  function valueIsDistinctiveForMacroRules(valueForDistinct) {
    const squashed = squashValueForMacroRules(valueForDistinct);
    return /\p{N}/u.test(squashed) || Array.from(squashed).length >= 4;
  }

  // Proof text with each distinctive value the page showed, in any form, turned into {key}.
  // inputs: [{ key, default }].
  function proofWithKeysForMacroRules(textForKeys, inputsForKeys) {
    let out = String(textForKeys == null ? '' : textForKeys);
    proofInputsForMacroRules(inputsForKeys).forEach(function (input) {
      if (valueIsDistinctiveForMacroRules(input.default)) out = out.replace(looseValueReForMacroRules(input.default, 'giu'), '{' + input.key + '}');
    });
    return out;
  }

  // Proof text with the values typed so far taken out: a distinctive one as {key}, a short one cut
  // out, keeping the longest part of the text around it. inputs: [{ key, default }], the default
  // being what was typed. Returns the text unchanged when it holds no value, and '' when what is
  // left besides the values names nothing.
  function proofFromTextForMacroRules(textForProof, inputsForProof) {
    const text = String(textForProof == null ? '' : textForProof);
    let out = proofWithKeysForMacroRules(text, inputsForProof);
    const short = proofInputsForMacroRules(inputsForProof).filter(function (input) { return !valueIsDistinctiveForMacroRules(input.default); })
      .map(function (input) { return looseValueReForMacroRules(input.default); });
    if (short.some(function (pattern) { return pattern.test(out); })) out = longestPieceForMacroRules(out, short);
    if (out === text) return text;
    return proofHasWordsForMacroRules(out) ? out.replace(/\s+/g, ' ').trim() : '';
  }

  // An address proof cannot be filled in, since an address spells a value its own way, so a value
  // in it is only cut out.
  function proofPathForMacroRules(pathForProof, inputsForProof) {
    const loose = proofInputsForMacroRules(inputsForProof).map(function (input) { return looseValueReForMacroRules(input.default); });
    if (!loose.some(function (pattern) { return pattern.test(pathForProof); })) return pathForProof;
    const kept = longestPieceForMacroRules(pathForProof, loose);
    return proofHasWordsForMacroRules(kept) ? kept : '';
  }

  // A proof cut to capForClip characters at a word break, with no "..." added: the page never shows
  // the dots, so a proof that ended with them could never pass. A {key} is never cut in two.
  function clipProofForMacroRules(textForClip, capForClip) {
    const text = String(textForClip == null ? '' : textForClip).replace(/\s+/g, ' ').trim();
    if (text.length <= capForClip) return text;
    let cut = text.slice(0, capForClip);
    const space = cut.lastIndexOf(' ');
    if (space >= capForClip / 2) cut = cut.slice(0, space);
    if (cut.lastIndexOf('{') > cut.lastIndexOf('}')) cut = cut.slice(0, cut.lastIndexOf('{'));
    return cut.trim();
  }

  // A step's proof with each {key} filled with the run's value, or the input's default when the run
  // gave none, as a type step's text is. A value left empty takes its {key} out. A name that is not
  // an input's key stays as written. A text proof that took a value also gets valueParts: the text
  // split into what was written and the values filled in, alternately, starting with written text,
  // which countText and expectMet use so a value's spacing and dashes do not matter. An address
  // proof is matched as written.
  function fillProofForMacroRules(expectForFill, macroForFill, valuesForFill) {
    if (!expectForFill || typeof expectForFill !== 'object') return expectForFill || null;
    const inputs = macroForFill && Array.isArray(macroForFill.inputs) ? macroForFill.inputs : [];
    const values = valuesForFill && typeof valuesForFill === 'object' ? valuesForFill : {};
    const filled = Object.assign({}, expectForFill);
    delete filled.valueParts;
    const splitKeys = new RegExp(PROOF_KEY_RE_FOR_MACRO_RULES.source);
    PROOF_KINDS_FOR_MACRO_RULES.forEach(function (kind) {
      if (typeof filled[kind] !== 'string' || filled[kind].indexOf('{') === -1) return;
      // With a capture group, split alternates written text and keys: [text, key, text, ...].
      const pieces = filled[kind].split(splitKeys);
      const parts = [''];
      pieces.forEach(function (piece, index) {
        if (index % 2 === 0) { parts[parts.length - 1] += piece; return; }
        const input = inputs.find(function (entry) { return entry && entry.key === piece; });
        if (!input) { parts[parts.length - 1] += '{' + piece + '}'; return; }
        const value = String(typeof values[piece] === 'string' ? values[piece] : (input.default || '')).replace(/\s+/g, ' ').trim();
        // A value of nothing but spaces and dashes has nothing to match loosely.
        if (!squashValueForMacroRules(value)) { parts[parts.length - 1] += value; return; }
        parts.push(value, '');
      });
      filled[kind] = parts.join('').replace(/\s+/g, ' ').trim();
      if (parts.length > 1 && kind !== 'urlIncludes') filled.valueParts = parts;
    });
    return filled;
  }

  // The pattern countText matches for a proof's valueParts, in text normalizeForMacroRules has
  // made: written text as written, each value with spaces, dashes, dots, brackets, underscores and
  // plus signs optional between and around its characters. null when there is nothing to make it
  // from, or when it could match nothing at all, which would count forever.
  function proofPatternForMacroRules(partsForPattern) {
    const parts = Array.isArray(partsForPattern) ? partsForPattern : null;
    if (!parts || parts.length < 3 || parts.length % 2 === 0) return null;
    let source = '';
    for (let index = 0; index < parts.length; index++) {
      let piece = String(parts[index] == null ? '' : parts[index]).replace(/[\u200b-\u200d\u2060\ufeff]/g, '').replace(/\s+/g, ' ').toLowerCase();
      if (index === 0) piece = piece.replace(/^ /, '');
      if (index === parts.length - 1) piece = piece.replace(/ $/, '');
      if (index % 2 === 0) { source += escapeRegExpForMacroRules(piece); continue; }
      const chars = Array.from(squashValueForMacroRules(piece));
      if (!chars.length) return null;
      source += PROOF_TEXT_SEPARATOR_FOR_MACRO_RULES + chars.map(escapeRegExpForMacroRules).join(PROOF_TEXT_SEPARATOR_FOR_MACRO_RULES) + PROOF_TEXT_SEPARATOR_FOR_MACRO_RULES;
    }
    let pattern;
    try { pattern = new RegExp(source, 'u'); } catch (err) { return null; }
    if (pattern.test('')) return null;
    return new RegExp(source, 'gu');
  }

  // Proof text as the editor shows it: each {key} as {label}, the name of the value asked each run.
  // A key whose label another input shares stays a key, so it reads back to the same input.
  function proofKeysToNamesForMacroRules(textForNames, inputsForNames) {
    const inputs = Array.isArray(inputsForNames) ? inputsForNames : [];
    return String(textForNames == null ? '' : textForNames).replace(PROOF_KEY_RE_FOR_MACRO_RULES, function (match, key) {
      const input = inputs.find(function (entry) { return entry && entry.key === key; });
      const label = input ? cleanStringForMacroRules(input.label) : '';
      if (!label || label.indexOf('{') !== -1 || label.indexOf('}') !== -1) return match;
      const sameLabel = inputs.filter(function (entry) { return entry && normalizeForMacroRules(entry.label) === normalizeForMacroRules(label); });
      return sameLabel.length === 1 ? '{' + label + '}' : match;
    });
  }

  // The editor's proof text back in keys: a {name} that one input is called becomes its {key}.
  // inputs may hold an input twice, under its label before and after an edit, so a proof shown
  // with the old name still reads back. A name no input or several inputs have stays as written,
  // and validateMacro names it.
  function proofNamesToKeysForMacroRules(textForKeys, inputsForKeys) {
    const inputs = Array.isArray(inputsForKeys) ? inputsForKeys : [];
    return String(textForKeys == null ? '' : textForKeys).replace(PROOF_NAME_RE_FOR_MACRO_RULES, function (match, name) {
      const wanted = normalizeForMacroRules(name);
      const keys = [];
      inputs.forEach(function (input) {
        if (!input || !input.key) return;
        if ((input.key === name || normalizeForMacroRules(input.label) === wanted) && keys.indexOf(input.key) === -1) keys.push(input.key);
      });
      return keys.length === 1 ? '{' + keys[0] + '}' : match;
    });
  }

  // The inputs a step types or chooses, as { key: true }.
  function inputsTypedForMacroRules(stepsForUsed) {
    const used = {};
    (Array.isArray(stepsForUsed) ? stepsForUsed : []).forEach(function (step) {
      if (step && step.value && typeof step.value === 'object') used[step.value.input] = true;
    });
    return used;
  }

  // A step's proof with each {key} renamed by renameKey(key), which returns the new key, { text }
  // to put fixed text in its place, or '' to take the value out of the proof. A proof left naming
  // nothing is removed.
  function renameProofKeysForMacroRules(stepForRename, renameKey) {
    const expect = stepForRename && stepForRename.expect;
    if (!expect) return stepForRename;
    let changed = false;
    const renamed = Object.assign({}, expect);
    PROOF_KINDS_FOR_MACRO_RULES.forEach(function (kind) {
      if (typeof renamed[kind] !== 'string' || renamed[kind].indexOf('{') === -1) return;
      const text = renamed[kind].replace(PROOF_KEY_RE_FOR_MACRO_RULES, function (match, key) {
        const next = renameKey(key);
        if (next === key || next == null) return match;
        changed = true;
        if (next && typeof next === 'object') return String(next.text == null ? '' : next.text);
        return next ? '{' + next + '}' : ' ';
      }).replace(/\s+/g, ' ').trim();
      if (text === renamed[kind]) return;
      const kept = text.replace(PROOF_EDGE_RE_FOR_MACRO_RULES, '');
      if (proofHasWordsForMacroRules(kept)) renamed[kind] = kept;
      else delete renamed[kind];
    });
    if (!changed) return stepForRename;
    const step = Object.assign({}, stepForRename);
    const hasProof = PROOF_KINDS_FOR_MACRO_RULES.some(function (kind) { return typeof renamed[kind] === 'string'; }) || renamed.dialogClosed === true;
    if (hasProof) step.expect = renamed;
    else delete step.expect;
    return step;
  }

  // Steps whose proofs name only inputs a step types: a {key} for any other input is taken out,
  // since nothing in the run would put that value on the page.
  function proofsForTypedInputsForMacroRules(stepsForProofs) {
    const typed = inputsTypedForMacroRules(stepsForProofs);
    return stepsForProofs.map(function (step) {
      return renameProofKeysForMacroRules(step, function (key) { return typed[key] ? key : ''; });
    });
  }

  // A proof that the page went to landedUrl: its path, or its host and path when the address it
  // left already held the path. urlIncludes passes on any address holding the text, so "/post",
  // landed on from "/forms/post", passed with the page never moving. null when even the host and
  // path were in the old address. keptPath: the landed path with any typed value taken out.
  function addressProofForMacroRules(landedUrlForProof, keptPathForProof, beforeUrlForProof) {
    if (!keptPathForProof || keptPathForProof === '/') return null;
    const cap = LIMITS_FOR_MACRO_RULES.expectChars;
    const beforeText = String(beforeUrlForProof || '').toLowerCase();
    const pathProof = clipProofForMacroRules(keptPathForProof, cap);
    if (pathProof && beforeText.indexOf(pathProof.toLowerCase()) === -1) return { urlIncludes: pathProof };
    let host = '';
    try { host = new URL(String(landedUrlForProof || '')).host; } catch (err) { host = ''; }
    const hostProof = host ? clipProofForMacroRules(host + keptPathForProof, cap) : '';
    if (hostProof && beforeText.indexOf(hostProof.toLowerCase()) === -1) return { urlIncludes: hostProof };
    return null;
  }

  // The proof a finished page_act shows, as an expect, or null when it shows nothing specific.
  // inputs: the values typed so far, [{ key, default }], taken out of the proof
  // (proofFromText), so it holds on a run given other values.
  // The first message of a page_act result that holds a number, or ''.
  function countedMessageForMacroRules(actForCount) {
    const said = (actForCount && Array.isArray(actForCount.messages) ? actForCount.messages : []).find(function (message) {
      return message && !message.field && message.text && /\d/.test(String(message.text));
    });
    return said ? cleanStringForMacroRules(said.text) : '';
  }

  // optionsForExpect.noCounts: leave out a message holding a number, which after a step that clicks
  // many counts what it clicked ("3 conversations archived.") and differs on the next run.
  function expectFromActForMacroRules(actForExpect, beforeUrlForExpect, inputsForExpect, optionsForExpect) {
    const act = actForExpect || {};
    const noCounts = Boolean(optionsForExpect && optionsForExpect.noCounts);
    const inputs = Array.isArray(inputsForExpect) ? inputsForExpect : [];
    if (act.navigated === true) {
      const landedUrl = urlOfActForMacroRules(act);
      const landedPath = pathOfForMacroRules(landedUrl);
      const beforePath = pathOfForMacroRules(beforeUrlForExpect);
      if (landedPath && landedPath !== '/' && landedPath !== beforePath) {
        // With the value gone, a part of the address the page was already on proves nothing.
        return addressProofForMacroRules(landedUrl, proofPathForMacroRules(landedPath, inputs), beforeUrlForExpect);
      }
      return null;
    }
    const said = (Array.isArray(act.messages) ? act.messages : []).filter(function (message) {
      return message && !message.field && message.text && !(noCounts && /\d/.test(String(message.text)));
    });
    for (let s = 0; s < said.length; s++) {
      const kept = proofFromTextForMacroRules(said[s].text, inputs);
      if (kept) return { textAppears: clipProofForMacroRules(kept, 80) };
    }
    const dialogs = act.dialogs || {};
    const opened = Array.isArray(dialogs.opened) && dialogs.opened.length ? dialogs.opened[0] : null;
    const openedName = opened ? proofFromTextForMacroRules(cleanStringForMacroRules(opened.label || opened.name || ''), inputs) : '';
    if (openedName) return { textAppears: clipProofForMacroRules(openedName, 80) };
    if (Array.isArray(dialogs.closed) && dialogs.closed.length) return { dialogClosed: true };
    return null;
  }

  // Words that lead into a value ("to 0803...", "for \"red shoes\"") or are left hanging at the end
  // once it is gone.
  const TITLE_JOINER_RE_FOR_MACRO_RULES = /^(?:to|as|with|for|into|in|on|at|of|and|the|a|an|=|:|-)$/i;
  const TITLE_QUOTES_FOR_MACRO_RULES = '"\'\u201c\u201d\u2018\u2019`';

  // The first line of the request, without the values the run typed. Those values become questions
  // asked each run, so a title that kept them would name one run's answer. A value is matched as
  // whole words, with spaces, dashes, dots and brackets between its parts optional, so a number
  // typed as 08035550177 still comes out of "to 0803-555-0177". Values under 2 characters are left.
  function titleWithoutValuesForMacroRules(lineForTitle, valuesForTitle) {
    let words = cleanStringForMacroRules(lineForTitle).split(' ').filter(Boolean);
    const values = (Array.isArray(valuesForTitle) ? valuesForTitle : [])
      .map(function (value) { return cleanStringForMacroRules(value); })
      .filter(function (value) { return value.replace(/[\s\-.()]/g, '').length >= 2; })
      .sort(function (a, b) { return b.length - a.length; });
    const bare = function (word) {
      let text = String(word || '');
      while (text && TITLE_QUOTES_FOR_MACRO_RULES.indexOf(text.charAt(0)) !== -1) text = text.slice(1);
      while (text && (TITLE_QUOTES_FOR_MACRO_RULES + '.,;:!?)').indexOf(text.charAt(text.length - 1)) !== -1) text = text.slice(0, -1);
      return text.toLowerCase();
    };
    const squash = function (text) { return String(text || '').toLowerCase().replace(/[\s\-.()]/g, ''); };
    values.forEach(function (value) {
      const wanted = squash(value);
      // Find the shortest run of whole words that squashes to the value.
      for (let start = 0; start < words.length; start++) {
        let joined = '';
        for (let end = start; end < words.length; end++) {
          joined += squash(bare(words[end]));
          if (joined === wanted) {
            let cutFrom = start;
            if (cutFrom > 0 && TITLE_JOINER_RE_FOR_MACRO_RULES.test(bare(words[cutFrom - 1]))) cutFrom--;
            words = words.slice(0, cutFrom).concat(words.slice(end + 1));
            start = words.length;
            break;
          }
          if (wanted.indexOf(joined) !== 0) break;
        }
      }
    });
    while (words.length && (TITLE_JOINER_RE_FOR_MACRO_RULES.test(bare(words[words.length - 1])) || !bare(words[words.length - 1]))) words.pop();
    const title = words.join(' ').replace(/[\s,;:.!?\-]+$/, '').trim();
    return title.length >= 3 ? title : '';
  }

  // Text compared between a note and the page it came from: lower case, one kind of quote mark,
  // single spaces.
  function foldForMacroRules(textForFold) {
    return String(textForFold == null ? '' : textForFold)
      .replace(/[\u2018\u2019\u02bc]/g, "'")
      .replace(/[\u201c\u201d]/g, '"')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  function decodeEntitiesForMacroRules(textForDecode) {
    return String(textForDecode || '').replace(/&(amp|lt|gt|quot|#39|nbsp);/g, function (match, name) {
      return { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' }[name];
    });
  }

  // page_read's content text as plain text, with where each heading starts in it. The text is the
  // page flattened to simple HTML between a header and an end marker.
  function readTextOutlineForMacroRules(readTextForOutline) {
    let text = String(readTextForOutline || '');
    ['[Additional text gathered while scrolling', '[END EXTERNAL CONTENT]'].forEach(function (marker) {
      const at = text.indexOf(marker);
      if (at !== -1) text = text.slice(0, at);
    });
    const parts = [];
    const headings = [];
    let length = 0;
    let open = null;
    const re = /<(\/?)([a-zA-Z][a-zA-Z0-9_]*)[^>]*>|([^<]+)/g;
    let match;
    let guard = 0;
    while ((match = re.exec(text)) && guard++ < 500000) {
      if (match[3] != null) {
        const raw = decodeEntitiesForMacroRules(match[3]).replace(/\s+/g, ' ').trim();
        if (!raw) continue;
        if (open) open.name += ' ' + raw;
        const folded = foldForMacroRules(raw);
        parts.push(folded);
        length += folded.length + 1;
        continue;
      }
      const level = /^h([1-6])$/i.exec(match[2]);
      if (!level) continue;
      if (!match[1]) open = { level: Number(level[1]), name: '', at: length };
      else if (open) {
        open.name = open.name.trim();
        if (open.name) headings.push(open);
        open = null;
      }
    }
    return { plain: parts.join(' '), headings: headings };
  }

  // Which part of a page a note was copied from. Lines of the note are looked for in what page_read
  // returned, and the section is the smallest one under a heading that holds them all. Returns
  // { from, share }: from is the heading ('' for the whole page), share how much of the note was
  // found on the page at all. A low share means the AI wrote the note, as a summary.
  function copySourceForMacroRules(readTextForSource, noteBodyForSource) {
    const outline = readTextOutlineForMacroRules(readTextForSource);
    const lines = String(noteBodyForSource || '').split('\n').map(function (line) {
      return foldForMacroRules(line
        .replace(/^\s*(#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s*)/, '')
        .replace(/^\[[^\]]{0,12}\]\s*/, '')
        .replace(/[*_`]/g, ''));
    }).filter(function (line) { return line.split(' ').length >= 6; });
    const sample = [];
    const step = Math.max(1, Math.floor(lines.length / 40));
    for (let index = 0; index < lines.length && sample.length < 40; index += step) sample.push(lines[index]);
    const found = [];
    sample.forEach(function (line) {
      const words = line.split(' ');
      const tries = [words.slice(0, 5).join(' '), words.slice(-5).join(' ')];
      for (let t = 0; t < tries.length; t++) {
        const at = outline.plain.indexOf(tries[t]);
        if (at !== -1) { found.push(at); break; }
      }
    });
    const share = sample.length ? found.length / sample.length : 0;
    if (found.length < 3) return { from: '', share: share };
    // The section must span the note from its first line to its last. A line can also match
    // somewhere else on the page (a description quoting the video), so with enough lines a tenth
    // at each end is set aside.
    found.sort(function (a, b) { return a - b; });
    const trim = found.length >= 10 ? Math.floor(found.length / 10) : 0;
    const first = found[trim];
    const last = found[found.length - 1 - trim];
    let best = null;
    outline.headings.forEach(function (heading, index) {
      let end = outline.plain.length;
      for (let next = index + 1; next < outline.headings.length; next++) {
        if (outline.headings[next].level <= heading.level) { end = outline.headings[next].at; break; }
      }
      if (first < heading.at || last >= end) return;
      if (!best || end - heading.at < best.span) best = { span: end - heading.at, name: heading.name };
    });
    return { from: best ? clipForMacroRules(best.name, LIMITS_FOR_MACRO_RULES.fromChars) : '', share: share };
  }

  // The title of a note the AI saved, as a template: the page's title in it becomes {page title},
  // so each run names its note after the page it copied.
  function noteTitleTemplateForMacroRules(noteTitleForTemplate, pageTitleForTemplate, pageUrlForTemplate) {
    const title = cleanStringForMacroRules(String(noteTitleForTemplate == null ? '' : noteTitleForTemplate));
    const page = pageTitleForMacroRules(pageTitleForTemplate, pageUrlForTemplate);
    if (page.length >= 4) {
      const fold = function (text) { return text.replace(/[\u2018\u2019\u02bc]/g, "'").replace(/[\u201c\u201d]/g, '"').toLowerCase(); };
      const hay = fold(title);
      const needle = fold(page);
      const at = hay.length === title.length ? hay.indexOf(needle) : -1;
      if (at !== -1) return title.slice(0, at) + '{page title}' + title.slice(at + needle.length);
    }
    return title;
  }

  function readPageOfResultForMacroRules(textForPage) {
    const text = String(textForPage || '');
    const title = /^Page Title: (.*)$/m.exec(text);
    const url = /^Page URL: (.*)$/m.exec(text);
    return { title: title ? title[1].trim() : '', url: url ? url[1].trim() : '' };
  }

  function isRealUserMessageForMacroRules(messageForCheck) {
    return Boolean(messageForCheck) && messageForCheck.role === 'user' && !messageForCheck.isHidden
      && !messageForCheck.displayOnly && !messageForCheck.systemNotice;
  }

  function userTextForMacroRules(messageForText) {
    const content = messageForText && (messageForText.md || messageForText.content);
    if (Array.isArray(content)) {
      return content.map(function (part) { return part && typeof part.text === 'string' ? part.text : ''; }).join(' ');
    }
    return String(content == null ? '' : content);
  }

  // Whether the run answering the latest user message must ask before a click that sends, saves,
  // pays or deletes. It must when the request names a macro: the user may want only the macro, not
  // the order or the post, and a model told so in draft_macro's result still submitted. The loop
  // marks the run's page_act calls, and the tab refuses such a click whatever confirm says. Not
  // for a hand-off ("Let the agent finish", which carries macroRepair), whose macro asked before
  // its own commits, and not for the user's answer: a turn the tab stopped holds a page_act result
  // with macro_ask_first, and the message after it is the answer, even one that names the macro.
  function askFirstForMacroRequestForMacroRules(messagesForAsk) {
    const messages = Array.isArray(messagesForAsk) ? messagesForAsk : [];
    let latest = -1;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (isRealUserMessageForMacroRules(messages[i])) { latest = i; break; }
    }
    if (latest === -1) return false;
    const request = messages[latest];
    if (request.macroRepair) return false;
    if (!/\bmacros?\b/i.test(userTextForMacroRules(request))) return false;
    for (let i = latest - 1; i >= 0; i--) {
      const message = messages[i];
      if (isRealUserMessageForMacroRules(message)) break;
      if (message && message.role === 'tool' && /"macro_ask_first"\s*:\s*true/.test(String(message.content || ''))) return false;
    }
    return true;
  }

  // The instruction an ai step gets when the converter makes one: the user's request, which named
  // what the note should be ("save a summary of the transcript as a note").
  function aiPromptFromRequestForMacroRules(requestForPrompt) {
    const request = clipForMacroRules(requestForPrompt, LIMITS_FOR_MACRO_RULES.aiPromptChars - 80);
    return request
      ? 'Write the note this request asked for, from the copied text: "' + request + '"'
      : 'Write a short summary of the copied text as a note.';
  }

  // Where Save as macro can start a reply's steps: the real user messages before the reply, newest
  // first, and the one it starts from unless the user picks another. The guess steps back over a
  // short answer to a question the agent asked after acting on the page ("Shall I save it?" "yes"),
  // one turn at a time, so a task the agent paused to ask about is read whole, and the macro is
  // named after the request rather than after "yes". Each step back needs all three: the answer is
  // one line of at most shortAnswerChars, the turn before ended on a question, and that turn called
  // page_act or page_read. Not "has steps on its own": a turn's clicks often use controls an earlier
  // turn named, which the converter cannot place when it reads that turn alone. Returns { starts: [{ id, text }], guess } with guess null and no starts
  // when the reply has no user message before it.
  function turnStartsForMacroRules(messagesForStarts, replyIdForStarts) {
    const messages = Array.isArray(messagesForStarts) ? messagesForStarts : [];
    const out = { starts: [], guess: null };
    let replyIndex = -1;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i] && Number(messages[i].id) === Number(replyIdForStarts)) { replyIndex = i; break; }
    }
    if (replyIndex === -1) return out;
    const userIndexes = [];
    for (let j = replyIndex - 1; j >= 0 && userIndexes.length < LIMITS_FOR_MACRO_RULES.startChoices; j--) {
      if (isRealUserMessageForMacroRules(messages[j])) userIndexes.push(j);
    }
    if (!userIndexes.length) return out;
    out.starts = userIndexes.map(function (index) {
      const message = messages[index];
      return { id: Number(message.id), text: clipForMacroRules(String(message.content || message.md || '').split('\n')[0], 80) };
    });
    let pick = 0;
    while (pick + 1 < userIndexes.length) {
      const answer = messages[userIndexes[pick]];
      const answerText = String(answer.content || answer.md || '').trim();
      if (!answerText || answerText.indexOf('\n') !== -1 || answerText.length > LIMITS_FOR_MACRO_RULES.shortAnswerChars) break;
      let lastText = '';
      let actedOnPage = false;
      for (let k = userIndexes[pick] - 1; k > userIndexes[pick + 1]; k--) {
        const message = messages[k];
        if (!message || message.role !== 'assistant') continue;
        const text = String(message.content || message.md || '').trim();
        if (text && !lastText) lastText = text;
        (Array.isArray(message.tool_calls) ? message.tool_calls : []).forEach(function (toolCall) {
          const name = toolCall && toolCall.function ? toolCall.function.name : '';
          if (name === 'page_act' || name === 'page_read' || name === 'page_save' || name === 'page_download') actedOnPage = true;
        });
      }
      // A question mark at the end, before any closing quote, bracket or Markdown emphasis.
      if (!/\?["'\u201d\u2019)*_\s]*$/.test(lastText) || !actedOnPage) break;
      pick++;
    }
    out.guess = out.starts[pick].id;
    return out;
  }

  // The steps of the run behind a reply, built from the chat's saved messages with no model call.
  // messages: the chat's messages in order. replyMessageId: any assistant message of the turn; the
  // turn is everything from the user message before it to the next user message.
  // options.startAt: the id of an earlier user message to start from instead, so a task that took
  // several turns (the agent asked before saving, and the user said yes) is read whole.
  // options.endBeforeReply: stop at the message before replyMessageId, leaving that message's own
  // calls out. The agent's draft_macro uses it with the message that holds its call.
  // Returns { steps, inputs, problems, startUrl, origin, suggestedTitle }. problems: [{ step?, text,
  // own? }] naming what was left out and why, for the review screen. own marks a problem about the
  // step at its number, rather than about something left out just before it.
  function stepsFromRunForMacroRules(messagesForRun, replyMessageIdForRun, optionsForRun) {
    const messages = Array.isArray(messagesForRun) ? messagesForRun : [];
    const startAt = optionsForRun && optionsForRun.startAt != null ? Number(optionsForRun.startAt) : null;
    const endBeforeReply = Boolean(optionsForRun && optionsForRun.endBeforeReply === true);
    const out = { steps: [], inputs: [], problems: [], startUrl: '', origin: '', suggestedTitle: '' };
    let replyIndex = -1;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i] && Number(messages[i].id) === Number(replyMessageIdForRun)) { replyIndex = i; break; }
    }
    if (replyIndex === -1) return out;
    let userIndex = -1;
    for (let j = replyIndex - 1; j >= 0; j--) {
      if (startAt != null ? (messages[j] && Number(messages[j].id) === startAt) : isRealUserMessageForMacroRules(messages[j])) { userIndex = j; break; }
    }
    if (startAt != null && userIndex === -1) return out;
    const requestText = userIndex === -1 ? '' : String(messages[userIndex].content || messages[userIndex].md || '');
    // Capped before the values are matched in it; the title keeps 60 characters at most anyway.
    const requestLine = requestText.split('\n')[0].slice(0, 400);
    // The turn runs to the next user message, so steps saved after the reply's last text (a run
    // stopped mid-way) are read too.
    let endIndex = messages.length - 1;
    if (endBeforeReply) {
      endIndex = replyIndex - 1;
    } else {
      for (let n = replyIndex + 1; n < messages.length; n++) {
        if (isRealUserMessageForMacroRules(messages[n])) { endIndex = n - 1; break; }
      }
    }
    const resultsById = {};
    for (let k = userIndex + 1; k <= endIndex; k++) {
      const message = messages[k];
      if (message && message.role === 'tool' && message.tool_call_id != null) {
        resultsById[String(message.tool_call_id)] = parseJsonForMacroRules(message.content);
      }
    }
    let controls = {};
    let pageUrl = '';
    let stopped = false;
    let typedCount = 0;
    // The latest page_read: its text, its page, and where its copy step goes if a note follows.
    let lastRead = null;
    let copied = false;
    // stepNumber: the step a problem is about, when it is not the next one to be added.
    const addProblem = function (text, own, stepNumber) {
      if (out.problems.some(function (problem) { return problem.text === text; })) return;
      const problem = { step: Number.isInteger(stepNumber) ? stepNumber : out.steps.length + 1, text: text };
      if (own === true) problem.own = true;
      out.problems.push(problem);
    };
    // Takes a step out, with its own problem, and moves later problems up one, as leave_out does.
    const removeStep = function (stepForRemove) {
      const index = out.steps.indexOf(stepForRemove);
      if (index === -1) return;
      const number = index + 1;
      out.steps.splice(index, 1);
      out.problems = out.problems.filter(function (problem) { return !(problem.own && problem.step === number); }).map(function (problem) {
        return problem.step > number ? Object.assign({}, problem, { step: problem.step - 1 }) : problem;
      });
      if (lastRead && lastRead.at > index) lastRead.at--;
    };
    // The search that listed each control last: the find_text query or the page_observe name_filter,
    // with that result's rows, so a bulk click becomes "every row with these words" and the review
    // screen can say when the run clicked fewer rows than the words pick. Forgotten after a
    // navigation, like the controls.
    let listedBy = {};
    const noteListing = function (wordsForListing, rowsForListing) {
      const words = cleanStringForMacroRules(wordsForListing);
      if (!words) return;
      const listing = { words: words, rows: rowsForListing };
      rowsForListing.forEach(function (row) { row.forEach(function (entry) { listedBy[entry.ref] = listing; }); });
    };
    const validEntry = function (entry) { return entry && Number.isInteger(entry.ref) && entry.ref > 0; };
    // The last two single clicks with no other action on the page since, which a bulk click after
    // them copies, as page_act's own proof does. bulkOfProofs: the step a bulk click made of them,
    // which a later bulk click on the same proofs (the rest of a batch whose time ran out) joins.
    let proofClicks = [];
    let bulkOfProofs = null;
    const isAlreadyEntry = function (entryForState, stateForEntry) {
      const toggle = entryForState && entryForState.state;
      if (!toggle || typeof toggle !== 'object') return false;
      const now = typeof toggle.checked === 'boolean' ? toggle.checked : (typeof toggle.pressed === 'boolean' ? toggle.pressed : null);
      return now !== null && now === (stateForEntry === 'on');
    };
    // A click_each step from the two single clicks before a bulk click and the refs it clicked or
    // skipped. Returns { step, problems, proofSteps }, or { problem } when no one rule picks them.
    const bulkStepFromRun = function (proofsForBulk, bulkRefsForBulk) {
      const after = ' It and the steps after it were left out, since they may act on what it clicked.';
      if (proofsForBulk.length < 2) return { problem: 'A step clicked many controls at once without the two single clicks a bulk click copies, so a macro has no rule for it.' + after };
      const refs = proofsForBulk.map(function (proof) { return proof.ref; }).concat(bulkRefsForBulk);
      const infos = refs.map(function (ref) { return controls[ref] || null; });
      if (infos.some(function (info) { return !info; })) return { problem: 'A step clicked many controls at once, some of them ones the run never named.' + after };
      const role = normalizeForMacroRules(infos[0].role);
      if (!role || infos.some(function (info) { return normalizeForMacroRules(info.role) !== role; })) {
        return { problem: 'A step clicked controls of different kinds at once, which one macro step cannot pick by one rule.' + after };
      }
      const target = { role: role };
      const names = infos.map(function (info) { return cleanStringForMacroRules(info.name); });
      const hints = infos.map(function (info) { return cleanStringForMacroRules(info.hint); });
      if (names[0] && names.every(function (name) { return normalizeForMacroRules(name) === normalizeForMacroRules(names[0]); })) {
        target.name = clipForMacroRules(names[0], LIMITS_FOR_MACRO_RULES.nameChars);
      } else if (!names.some(Boolean) && hints[0] && hints.every(function (hint) { return normalizeForMacroRules(hint) === normalizeForMacroRules(hints[0]); })) {
        target.hint = clipForMacroRules(hints[0], LIMITS_FOR_MACRO_RULES.hintChars);
      }
      const step = { action: 'click_each', target: target };
      const state = proofsForBulk[0].step.state && proofsForBulk[0].step.state === proofsForBulk[1].step.state ? proofsForBulk[0].step.state : '';
      const problems = [];
      const listings = refs.map(function (ref) { return listedBy[ref] || null; });
      const first = listings[0];
      let listing = null;
      if (first && listings.every(function (entry) { return entry && normalizeForMacroRules(entry.words) === normalizeForMacroRules(first.words); })) {
        step.rowHas = clipForMacroRules(first.words, LIMITS_FOR_MACRO_RULES.rowHasChars);
        listing = first;
      } else {
        problems.push('The run picked these controls by reading the page, not by a search, so this step has no words to pick rows by. Type the words every row it should click holds.');
      }
      if (!target.name && !target.hint && EACH_TOGGLE_ROLES_FOR_MACRO_RULES.indexOf(role) === -1) {
        problems.push('These controls have different names, so the step picks them by their kind alone, and a row with two of that kind stops the run. Type the name they share to narrow it.');
      }
      if (state) step.state = state;
      return { step: step, problems: problems, proofSteps: proofsForBulk.map(function (proof) { return proof.step; }), refs: refs, listing: listing };
    };
    // Each bulk step made, with every ref its batches clicked or skipped and the search its words
    // came from. Checked once the run is read, since the rest of a batch can come in a later call.
    const bulkSteps = [];
    // The rows the search listed that hold a control like the step's, and how many the run left
    // alone. Each run clicks them all, so a run that chose fewer is named.
    const leftAloneProblem = function (bulk) {
      if (!bulk.listing) return '';
      const target = bulk.step.target || {};
      const role = normalizeForMacroRules(target.role);
      const clicked = {};
      bulk.refs.forEach(function (ref) { clicked[ref] = true; });
      let rowsOfKind = 0;
      let leftAlone = 0;
      bulk.listing.rows.forEach(function (row) {
        const ofKind = row.filter(function (entry) {
          if (normalizeForMacroRules(entry.role) !== role) return false;
          if (target.name) return Boolean(nameMatchesForMacroRules(entry.name, target.name));
          if (target.hint) return normalizeForMacroRules(entry.hint) === normalizeForMacroRules(target.hint);
          return true;
        });
        if (!ofKind.length) return;
        rowsOfKind++;
        if (ofKind.some(function (entry) { return clicked[entry.ref]; })) return;
        if (bulk.step.state && ofKind.some(function (entry) { return isAlreadyEntry(entry, bulk.step.state); })) return;
        leftAlone++;
      });
      if (!leftAlone) return '';
      const words = quoteForMacroRules(bulk.listing.words, 40);
      return 'The search for ' + words + ' listed ' + rowsOfKind + ' rows with a control like these, and the run clicked ' +
        (rowsOfKind - leftAlone) + '. Each run clicks every row with ' + words + ', so check the words.';
    };
    const targetOf = function (refForTarget) {
      const ref = Number(refForTarget);
      if (!Number.isInteger(ref) || ref <= 0) return { none: true };
      if (ref >= FRAME_REF_FLOOR_FOR_MACRO_RULES) return { problem: 'A step acted inside an embedded frame, which macros cannot reach yet. It was left out.' };
      const control = controls[ref];
      if (!control || (!control.name && !control.hint)) return { problem: 'A step acted on a control the run never named, so it was left out.' };
      const target = control.name ? { name: control.name } : { hint: control.hint };
      if (control.role) target.role = control.role;
      return { target: target, control: control };
    };
    const addTyped = function (controlForTyped, textForTyped) {
      typedCount++;
      const key = 'text' + typedCount;
      out.inputs.push({
        key: key,
        // A form's label often ends in a colon ("Customer name:"), which reads badly as a question.
        label: clipForMacroRules(String((controlForTyped && controlForTyped.name) || '').replace(/\s*[:：]\s*$/, '') || ('Text ' + typedCount), LIMITS_FOR_MACRO_RULES.inputLabelChars),
        default: String(textForTyped == null ? '' : textForTyped).slice(0, LIMITS_FOR_MACRO_RULES.valueChars)
      });
      return { input: key };
    };
    // Clicks and keys the tab held back because the request named a macro (macro_ask_first). Each
    // is kept as a step until the same action is done for real on the same control, after the
    // user's yes, which takes its place. Forgotten after a navigation, like the controls.
    let heldBackSteps = [];
    const sameActionForHeldBack = function (heldStep, doneStep) {
      if (heldStep.action !== doneStep.action || String(heldStep.keys || '') !== String(doneStep.keys || '')) return false;
      const held = heldStep.target || {};
      const done = doneStep.target || {};
      return String(held.name || '') === String(done.name || '') && String(held.hint || '') === String(done.hint || '')
        && String(held.role || '') === String(done.role || '');
    };
    const dropHeldBackLike = function (doneStep) {
      for (let h = heldBackSteps.length - 1; h >= 0; h--) {
        if (!sameActionForHeldBack(heldBackSteps[h], doneStep)) continue;
        const heldStep = heldBackSteps[h];
        heldBackSteps.splice(h, 1);
        removeStep(heldStep);
        return;
      }
    };
    for (let m = userIndex + 1; m <= endIndex; m++) {
      const message = messages[m];
      if (!message || message.role !== 'assistant' || !Array.isArray(message.tool_calls)) continue;
      for (let c = 0; c < message.tool_calls.length; c++) {
        const call = message.tool_calls[c] || {};
        const fn = call.function || {};
        const toolName = String(fn.name || '');
        const args = parseJsonForMacroRules(fn.arguments) || {};
        const result = resultsById[String(call.id)] || null;
        if (stopped) continue;
        if (TAB_TOOLS_FOR_MACRO_RULES[toolName]) {
          if (out.steps.length) {
            addProblem('The run moved to another tab here, and a macro works in one tab. The steps after this were left out.');
            stopped = true;
          } else {
            controls = {};
            listedBy = {};
            pageUrl = '';
          }
          continue;
        }
        if (!result || typeof result !== 'object') continue;
        const beforeUrl = pageUrl;
        if (toolName === 'page_read') {
          // A find_text lists controls the run then clicks by ref, and its words are what a bulk
          // click picked its rows by. Left unread, a click on one of its controls was left out as a
          // control the run never named.
          if (result.ok !== false && Array.isArray(result.matches)) {
            const foundByText = controlsOfResultForMacroRules(result);
            Object.keys(foundByText).forEach(function (ref) { controls[ref] = foundByText[ref]; });
            if (String(args.mode || '') === 'find_text') {
              noteListing(args.query, result.matches.map(function (match) {
                return [match].concat(Array.isArray(match && match.controls) ? match.controls : []).filter(validEntry);
              }));
            }
          }
          if (result.ok !== false && typeof result.text === 'string' && result.text) {
            const readPage = readPageOfResultForMacroRules(result.text);
            lastRead = { text: result.text, title: readPage.title, url: readPage.url || pageUrl, at: out.steps.length, used: false };
            if (!pageUrl && readPage.url) pageUrl = readPage.url;
          }
          continue;
        }
        if (toolName === 'page_save') {
          // The agent saved straight from the page, naming the section, so the copy step needs no
          // guess from the note's lines, and the content is the page's text, never an Ask AI answer.
          if (result.ok === false) continue;
          const savedPage = result.page && typeof result.page === 'object' ? result.page : {};
          const savedUrl = String(savedPage.url || '') || pageUrl;
          if (!pageUrl && savedUrl) pageUrl = savedUrl;
          const copyStepForSave = { action: 'copy' };
          const sectionForSave = cleanStringForMacroRules(args.section);
          if (sectionForSave) copyStepForSave.from = clipForMacroRules(sectionForSave, LIMITS_FOR_MACRO_RULES.fromChars);
          out.steps.push(copyStepForSave);
          copied = true;
          const savedAsNote = String(args.save_as || '').toLowerCase() === 'note';
          const savedTitle = clipForMacroRules(noteTitleTemplateForMacroRules(args.title, savedPage.title, savedUrl), LIMITS_FOR_MACRO_RULES.noteTitleChars) || '{page title}';
          if (savedTitle.indexOf('{page title}') === -1) {
            addProblem(savedAsNote
              ? 'The note\'s title is the same on every run. Put {page title} in it to name each note after its page.'
              : 'The clip\'s title is the same on every run. Put {page title} in it to name each clip after its page.');
          }
          out.steps.push(savedAsNote ? { action: 'note', title: savedTitle, body: '{copied}' } : { action: 'clip', title: savedTitle });
          continue;
        }
        if (toolName === 'page_download') {
          // The agent saved the page's images, by section or all of them, which a Save images step
          // repeats with nothing to guess. Numbers from page_view change with every visit, so a call
          // that named items becomes a step for the whole page, with a problem saying so.
          if (result.ok === false) continue;
          const downloadPage = result.page && typeof result.page === 'object' ? result.page : {};
          if (!pageUrl && downloadPage.url) pageUrl = String(downloadPage.url);
          const imagesStep = { action: 'images' };
          const sectionForImages = cleanStringForMacroRules(args.section);
          if (sectionForImages) imagesStep.from = clipForMacroRules(sectionForImages, LIMITS_FOR_MACRO_RULES.fromChars);
          const minSizeForImages = Number(args.min_size);
          if (Number.isInteger(minSizeForImages) && minSizeForImages >= 1 && minSizeForImages <= LIMITS_FOR_MACRO_RULES.imageMinSizeMax) imagesStep.minSize = minSizeForImages;
          const pickedByNumber = Array.isArray(args.items) ? args.items.length > 0 : (typeof args.items === 'string' && args.items.trim() !== '');
          if (pickedByNumber) {
            addProblem('The run picked these images by their numbers on the page, which change from one visit to the next. This step saves every image on the page instead; name a section, or set a smallest size, to narrow it.', true);
          }
          out.steps.push(imagesStep);
          continue;
        }
        if (toolName === 'write') {
          if (result.ok === false) continue;
          const writeType = String(args.type || '').toLowerCase();
          if (writeType !== 'note') { addProblem('The run saved a ' + (writeType || 'item') + ' here, which a macro cannot do. It was left out.'); continue; }
          if (args.id != null && args.id !== '') { addProblem('The run changed an existing note here. A macro only makes new notes, so this was left out.'); continue; }
          if (!lastRead) { addProblem('The run saved a note it wrote without reading the page first, so a macro has no copied text to give an Ask AI step. The note was left out.'); continue; }
          const source = copySourceForMacroRules(lastRead.text, args.content);
          const copyStep = { action: 'copy' };
          if (source.from) copyStep.from = source.from;
          if (lastRead.used) {
            out.steps.push(copyStep);
          } else {
            // The copy goes where the run read the page, before any step that came after.
            out.steps.splice(lastRead.at, 0, copyStep);
            out.problems.forEach(function (problem) { if (problem.step > lastRead.at) problem.step++; });
            lastRead.used = true;
          }
          copied = true;
          const readUrl = lastRead.url || pageUrl;
          // Little of the note is on the page: the AI wrote it from the page, as a summary. The
          // macro does the same with an ai step, and its note holds the answer.
          const written = source.share < 0.3;
          const noteText = written ? '{ai}' : '{copied}';
          const noteStep = {
            action: 'note',
            title: clipForMacroRules(noteTitleTemplateForMacroRules(args.title, lastRead.title, readUrl), LIMITS_FOR_MACRO_RULES.noteTitleChars) || '{page title}',
            body: readUrl && String(args.content || '').indexOf(readUrl) !== -1 ? 'Source: {page url}\n\n' + noteText : noteText
          };
          if (written) {
            addProblem('The AI wrote this note from the page, as a summary. The macro does the same with an Ask AI step, which sends the copied text to your helper model on every run. Check its instruction.');
            out.steps.push({ action: 'ai', prompt: aiPromptFromRequestForMacroRules(requestText) });
          }
          if (noteStep.title.indexOf('{page title}') === -1) addProblem('The note\'s title is the same on every run. Put {page title} in it to name each note after its page.');
          out.steps.push(noteStep);
          continue;
        }
        if (toolName === 'video' && VIDEO_READ_OPERATIONS_FOR_MACRO_RULES[String(args.operation || '')]) continue;
        if (LEFT_OUT_TOOLS_FOR_MACRO_RULES[toolName] && result.ok !== false) {
          addProblem('The run ' + LEFT_OUT_TOOLS_FOR_MACRO_RULES[toolName] + ' here, which a macro cannot do. It was left out.');
          continue;
        }
        if (toolName === 'page_act') {
          const action = String(args.action || '').toLowerCase();
          // Held back, nothing was sent, but it is the step the user asked the macro to take, often
          // its last ("...and submits the order"). Dropped as a failure, the macro stopped short of it.
          const heldBack = result.macro_ask_first === true && (action === 'click' || action === 'press');
          // A bulk click that stopped part way has ok: false but still clicked what it lists.
          const clickedInBulk = action === 'click_each' && Array.isArray(result.clicked) ? result.clicked.length : 0;
          const dead = !heldBack && !clickedInBulk && (result.ok === false || result.cancelled === true || result.consent_required === true
            || result.stale_ref === true || result.skipped === true
            || (NO_CHANGE_RE_FOR_MACRO_RULES.test(String(result.effect || '')) && result.navigated !== true
              && !(Array.isArray(result.opened_tabs) && result.opened_tabs.length)));
          if (!dead && action !== 'scroll') {
            if (!out.startUrl && beforeUrl) out.startUrl = beforeUrl;
            // Any other action on the page ends what a bulk click could copy, as it does in the tab.
            if (action !== 'click' && action !== 'click_each') proofClicks = [];
            if (action === 'drag') {
              addProblem('A step dragged one control onto another, which macros cannot do yet. It was left out.');
            } else if (action === 'click_each') {
              const bulkRefs = (Array.isArray(result.clicked) ? result.clicked : [])
                .concat((Array.isArray(result.skipped) ? result.skipped : []).map(function (skip) { return skip && skip.ref; }))
                .map(Number).filter(function (ref) { return Number.isInteger(ref) && ref > 0; });
              const stoppedAt = result.stopped_at && result.stopped_at.reason ? String(result.stopped_at.reason) : '';
              if (bulkRefs.length && bulkOfProofs && bulkOfProofs.proofs === proofClicks) {
                // The rest of a batch sent again, on the same two single clicks: the step already
                // made picks them when the same words listed them.
                const bulkNumber = out.steps.indexOf(bulkOfProofs.step) + 1;
                const words = normalizeForMacroRules(bulkOfProofs.step.rowHas || '');
                const fits = bulkRefs.every(function (ref) { return listedBy[ref] && normalizeForMacroRules(listedBy[ref].words) === words; });
                if (bulkNumber && words && !fits) addProblem('A later bulk click picked controls this step\'s words do not pick, so this step may click fewer on each run. Check the words.', true, bulkNumber);
                bulkOfProofs.bulk.refs = bulkOfProofs.bulk.refs.concat(bulkRefs);
                if (bulkNumber && stoppedAt) addProblem('The bulk click stopped at a control that ' + clipForMacroRules(stoppedAt, 120) + '. Each run stops the same way at such a control, so watch the first run.', true, bulkNumber);
              } else if (bulkRefs.length) {
                // The steps after a bulk click often act on what it ticked ("Archive selected"), so
                // when no rule picks what it clicked they are dropped with it, rather than run with
                // nothing ticked.
                const made = bulkStepFromRun(proofClicks, bulkRefs);
                if (made.problem) {
                  addProblem(made.problem);
                  stopped = true;
                } else {
                  made.proofSteps.forEach(removeStep);
                  made.problems.forEach(function (text) { addProblem(text, true); });
                  if (stoppedAt) addProblem('The bulk click stopped at a control that ' + clipForMacroRules(stoppedAt, 120) + '. Each run stops the same way at such a control, so watch the first run.', true);
                  out.steps.push(made.step);
                  const bulk = { step: made.step, refs: made.refs, listing: made.listing };
                  bulkSteps.push(bulk);
                  bulkOfProofs = { step: made.step, proofs: proofClicks, bulk: bulk };
                }
              }
            } else if (action === 'fill') {
              (Array.isArray(args.fields) ? args.fields : []).forEach(function (field) {
                const found = targetOf(field && field.ref);
                if (found.problem) { addProblem(found.problem); return; }
                if (found.none) return;
                if (field && typeof field.option === 'string' && field.option) {
                  out.steps.push({ action: 'select', target: found.target, value: field.option });
                } else {
                  out.steps.push({ action: 'type', target: found.target, value: addTyped(found.control, field && field.text) });
                }
              });
            } else if (PAGE_ACTIONS_FOR_MACRO_RULES.indexOf(action) !== -1) {
              const found = targetOf(args.ref);
              // A click the draft cannot name is no proof a bulk click can copy.
              if (found.problem || found.none) proofClicks = [];
              if (found.problem) {
                addProblem(found.problem);
              } else if (found.none && action !== 'press') {
                addProblem('A step had no control to act on, so it was left out.');
              } else {
                const step = { action: action };
                if (found.target) step.target = found.target;
                if (action === 'type') step.value = addTyped(found.control, args.text);
                if (action === 'select') step.value = String(args.option || '');
                if (action === 'press') step.keys = String(args.keys || '');
                const control = found.control || {};
                if (heldBack && heldBackSteps.some(function (held) { return sameActionForHeldBack(held, step); })) {
                  // The agent tried the same click again and was held back again: one step.
                } else if (heldBack) {
                  // It asks before it on every run, whatever its control reads as later. The page never
                  // showed what it does, so its only proof is the address a form says it sends to
                  // (form_goes_to, from the tab). Without one, Save refuses it until the user adds
                  // one: a step that sends with no proof is clicked again on a slow page.
                  step.commit = true;
                  const formProof = typeof result.form_goes_to === 'string' && result.form_goes_to
                    ? expectFromActForMacroRules({ navigated: true, url: result.form_goes_to }, beforeUrl, out.inputs)
                    : null;
                  if (formProof) step.expect = formProof;
                  const controlName = control.name || control.hint || '';
                  const subject = action === 'press'
                    ? 'pressing ' + clipForMacroRules(step.keys, 20) + (controlName ? ' in ' + quoteForMacroRules(controlName, 40) : '')
                    : (controlName ? quoteForMacroRules(controlName, 40) : 'this click');
                  addProblem('Not done while the macro was made, since ' + subject + ' sends, saves, pays or deletes. ' + (formProof
                    ? 'Its proof is the page going to the address the form sends to. Nobody has seen this step work yet, so watch the first run.'
                    : 'It has no proof of what the page shows after it, and a step that sends needs one before the macro can be saved. Add one here, or ask the agent to do it once for real.'), true);
                  out.steps.push(step);
                  heldBackSteps.push(step);
                } else {
                  dropHeldBackLike(step);
                  if (action === 'click') {
                    const toggleTo = toggleStateFromEffectForMacroRules(result.effect);
                    if (toggleTo) step.state = toggleTo;
                  }
                  const expect = expectFromActForMacroRules(result, beforeUrl, out.inputs, { noCounts: bulkSteps.length > 0 });
                  if (expect) step.expect = expect;
                  const countedText = bulkSteps.length && !expect ? countedMessageForMacroRules(result) : '';
                  if (countedText) {
                    addProblem('The page said ' + quoteForMacroRules(countedText, 60) + ' after this step, which counts what the step that clicks many did, and the count changes from run to run, so it is not the proof. Add a proof that reads the same on every run.', true);
                  }
                  if (action === 'click' && control.name && EXPANDER_NAME_RE_FOR_MACRO_RULES.test(control.name.trim())) step.optional = true;
                  if (stepNeedsYesForMacroRules(step, control.name, control.hint)) {
                    step.commit = true;
                    if (!expect) addProblem('This step sends, saves, pays or deletes. Add the proof that it worked before saving.', true);
                  }
                  if (action !== 'select' || step.value) out.steps.push(step);
                  // A single left click is what a bulk click after it copies; page_act keeps the last two.
                  if (action === 'click' && args.confirm !== true && (!args.button || args.button === 'left')) {
                    proofClicks = proofClicks.concat([{ step: step, ref: Number(args.ref) }]).slice(-2);
                  } else if (action === 'click') {
                    proofClicks = [];
                  }
                }
              }
            }
            if (Array.isArray(result.opened_tabs) && result.opened_tabs.length) {
              addProblem('A step opened a new tab, and a macro works in one tab. The steps after it were left out.');
              stopped = true;
            }
          }
        }
        if (result.navigated === true) { controls = {}; heldBackSteps = []; listedBy = {}; proofClicks = []; bulkOfProofs = null; }
        const found = controlsOfResultForMacroRules(result);
        Object.keys(found).forEach(function (ref) { controls[ref] = found[ref]; });
        // A name_filter lists the controls whose names hold its words, each its own row.
        if (toolName === 'page_observe' && result.ok !== false && Array.isArray(result.items)) {
          noteListing(args.name_filter, result.items.filter(validEntry).map(function (item) { return [item]; }));
        }
        const urlNow = urlOfActForMacroRules(result);
        if (urlNow) pageUrl = urlNow;
      }
    }
    let bulkProblems = 0;
    bulkSteps.forEach(function (bulk) {
      const number = out.steps.indexOf(bulk.step) + 1;
      const text = number ? leftAloneProblem(bulk) : '';
      if (!text) return;
      addProblem(text, true, number);
      bulkProblems++;
    });
    // Problems are read in step order; those added last belong to earlier steps.
    if (bulkProblems) out.problems.sort(function (a, b) { return a.step - b.step; });
    if (!out.startUrl) out.startUrl = pageUrl;
    out.origin = originOfForMacroRules(out.startUrl);
    // A macro that copies works on whichever page is open: the page is the user's choice each run.
    if (copied) out.startUrl = '';
    out.suggestedTitle = clipForMacroRules(titleWithoutValuesForMacroRules(requestLine, out.inputs.map(function (input) { return input.default; })), 60);
    return out;
  }

  // ---- The agent's draft_macro ----

  // The quote the agent gives of the message where a task started, folded so a curly quote, a case
  // change, extra spaces or a trailing "..." it added still match the message.
  function foldQuoteForMacroRules(textForFold) {
    return String(textForFold == null ? '' : textForFold)
      .replace(/[‘’ʼ]/g, "'").replace(/[“”]/g, '"')
      .replace(/\s+/g, ' ').trim().toLowerCase()
      .replace(/^["'`]+|["'`]+$/g, '').replace(/(?:\.{3}|…)$/, '').trim();
  }

  // A draft from the page steps the chat already took. The agent never writes a step: the steps
  // come from stepsFromRun, as Save as macro builds them, from the message where the task started to
  // the assistant message that holds the draft_macro call. That message's own calls are not read:
  // they ran beside the draft, so their results were not saved yet. The loop builds the draft when
  // the call runs, and the panel builds it again from the call's arguments for the review screen,
  // so both must read the same messages the same way.
  // request: { startsAt, startAtId, leaveOut, title }. startsAt is the agent's quote of the start of
  // the message where the task started; without it the start is turnStarts' guess. startAtId, the
  // panel's "Steps from", wins over both. leaveOut: step numbers of this draft to drop, page steps
  // only, for clicks the agent made by mistake.
  // Returns { ok, reason, error, steps, inputs, problems, leftOut: [{ text }], startAt, startText,
  // starts, startUrl, origin, title, suggestedTitle }. reason is '' on success, or 'no-start',
  // 'start-not-found', 'bad-leave-out' or 'no-steps'.
  function draftFromChatForMacroRules(messagesForDraft, draftMessageIdForDraft, requestForDraft) {
    const messages = Array.isArray(messagesForDraft) ? messagesForDraft : [];
    const request = requestForDraft && typeof requestForDraft === 'object' ? requestForDraft : {};
    const out = {
      ok: false, reason: '', error: '', steps: [], inputs: [], problems: [], leftOut: [],
      startAt: null, startText: '', starts: [], startUrl: '', origin: '', title: '', suggestedTitle: ''
    };
    const startInfo = turnStartsForMacroRules(messages, draftMessageIdForDraft);
    out.starts = startInfo.starts;
    if (!startInfo.starts.length) {
      out.reason = 'no-start';
      out.error = 'There is no request before this point in the chat to build a macro from.';
      return out;
    }
    const byId = {};
    messages.forEach(function (message) { if (message && message.id != null) byId[Number(message.id)] = message; });
    const fullTextOf = function (start) {
      const message = byId[start.id] || {};
      return String(message.content || message.md || '');
    };
    let startAt = null;
    if (request.startAtId != null && Number.isFinite(Number(request.startAtId))) {
      const wanted = Number(request.startAtId);
      startAt = startInfo.starts.some(function (start) { return start.id === wanted; }) ? wanted : null;
      if (startAt == null) {
        out.reason = 'start-not-found';
        out.error = 'That message is not one of the last ' + LIMITS_FOR_MACRO_RULES.startChoices + ' requests in this chat.';
        return out;
      }
    } else {
      const quote = foldQuoteForMacroRules(request.startsAt);
      if (quote) {
        const folded = startInfo.starts.map(function (start) { return foldQuoteForMacroRules(fullTextOf(start)); });
        let index = folded.findIndex(function (text) { return text.indexOf(quote) === 0; });
        if (index === -1) index = folded.findIndex(function (text) { return text.indexOf(quote) !== -1; });
        if (index === -1) {
          out.reason = 'start-not-found';
          out.error = 'None of the last ' + startInfo.starts.length + ' requests in this chat begins with ' + quoteForMacroRules(request.startsAt, 60) +
            '. The latest begin: ' + startInfo.starts.slice(0, 5).map(function (start) { return quoteForMacroRules(start.text, 60); }).join(', ') + '.';
          return out;
        }
        startAt = startInfo.starts[index].id;
      } else {
        startAt = startInfo.guess;
      }
    }
    out.startAt = startAt;
    const startEntry = startInfo.starts.find(function (start) { return start.id === startAt; });
    out.startText = startEntry ? startEntry.text : '';
    const built = stepsFromRunForMacroRules(messages, draftMessageIdForDraft, { startAt: startAt, endBeforeReply: true });
    let steps = built.steps.slice();
    let problems = built.problems.slice();

    const wantedOut = [];
    (Array.isArray(request.leaveOut) ? request.leaveOut : []).forEach(function (value) {
      const number = Number(value);
      if (wantedOut.indexOf(number) === -1) wantedOut.push(number);
    });
    for (let w = 0; w < wantedOut.length; w++) {
      const number = wantedOut[w];
      if (!Number.isInteger(number) || number < 1 || number > steps.length) {
        out.reason = 'bad-leave-out';
        out.error = 'leave_out names step ' + String(wantedOut[w]) + ', but this draft has ' + steps.length + ' step' + (steps.length === 1 ? '' : 's') + '.';
        return out;
      }
      const stepForCheck = steps[number - 1];
      if (PAGE_ACTIONS_FOR_MACRO_RULES.indexOf(stepForCheck.action) === -1 && stepForCheck.action !== 'click_each') {
        out.reason = 'bad-leave-out';
        out.error = 'Step ' + number + ' (' + describeStepForMacroRules(stepForCheck, built) + ') is not a click, typing, choice, key press or pointing step, so it cannot be left out.';
        return out;
      }
    }
    // From the last number down, so each one still names the step it named in the draft.
    wantedOut.slice().sort(function (a, b) { return b - a; }).forEach(function (number) {
      out.leftOut.unshift({ text: describeStepForMacroRules(steps[number - 1], built) });
      steps.splice(number - 1, 1);
      problems = problems.filter(function (problem) { return !(problem.own && problem.step === number); }).map(function (problem) {
        return problem.step > number ? Object.assign({}, problem, { step: problem.step - 1 }) : problem;
      });
    });
    const used = inputsTypedForMacroRules(steps);

    out.steps = proofsForTypedInputsForMacroRules(steps);
    out.inputs = built.inputs.filter(function (input) { return used[input.key]; });
    out.problems = problems.map(function (problem) { return { step: problem.step, text: problem.text }; });
    out.startUrl = built.startUrl;
    out.origin = built.origin;
    // The agent's name for it, with any value it typed taken out, since those are asked each run.
    const agentTitle = clipForMacroRules(titleWithoutValuesForMacroRules(cleanStringForMacroRules(request.title), out.inputs.map(function (input) { return input.default; })), LIMITS_FOR_MACRO_RULES.titleChars);
    out.title = agentTitle || built.suggestedTitle;
    out.suggestedTitle = out.title;
    if (!steps.length) {
      out.reason = 'no-steps';
      out.error = 'There are no page steps a macro can repeat from that message up to this point.';
      return out;
    }
    out.ok = true;
    return out;
  }

  // The agent's draft_macro call in the message messageId, with its arguments, when its result says
  // it drafted. Returns { callId, args } or null.
  function draftCallForMacroRules(messagesForCall, messageIdForCall) {
    const messages = Array.isArray(messagesForCall) ? messagesForCall : [];
    const message = messages.find(function (entry) { return entry && Number(entry.id) === Number(messageIdForCall); });
    if (!message || message.role !== 'assistant' || !Array.isArray(message.tool_calls)) return null;
    const call = message.tool_calls.find(function (entry) { return entry && entry.function && entry.function.name === 'draft_macro'; });
    if (!call) return null;
    const resultMessage = messages.find(function (entry) { return entry && entry.role === 'tool' && String(entry.tool_call_id) === String(call.id); });
    const result = resultMessage ? parseJsonForMacroRules(resultMessage.content) : null;
    if (!result || result.drafted !== true) return null;
    return { callId: String(call.id), args: parseJsonForMacroRules(call.function.arguments) || {} };
  }

  const DRAFT_NEXT_FOR_MACRO_RULES = 'The user checks this draft and saves it on the review screen, which opens when your reply ends; you cannot save it. ' +
    'In your reply, say in plain words what the macro will do, and anything a problem names. ' +
    'If the task is not complete in these steps, do only the missing part on the page now, never repeating a step that already changed something, then call draft_macro again with the same starts_at. ' +
    'If the user asked only for a macro and not for the task itself, ask them before a click that sends, posts, pays or deletes, and end your turn. ' +
    'Use leave_out for a step that was a mistake. A problem that says macros cannot do something will not go away by trying again.';
  const DRAFT_NO_STEPS_NEXT_FOR_MACRO_RULES = 'If the task was done earlier in this chat, call draft_macro again with starts_at set to the first words of the user message that asked for it. ' +
    'Otherwise do the task now with the page tools, then call draft_macro again. ' +
    'If the user asked only for a macro and not for the task itself, ask them before a click that sends, posts, pays or deletes, and end your turn.';

  // What draft_macro returns to the agent. A draft with no steps is not an error: the agent is told
  // to call it first, and this result says what to do next. It holds no page, url or items field,
  // so a later draft's converter reads nothing from it.
  function draftReportForMacroRules(draftForReport) {
    const draft = draftForReport || {};
    if (!draft.ok && draft.reason !== 'no-steps') return { ok: false, error: draft.error || 'The macro could not be drafted.' };
    const problems = (Array.isArray(draft.problems) ? draft.problems : []).map(function (problem) {
      return (problem.step ? 'Near step ' + problem.step + ': ' : '') + problem.text;
    });
    const report = { ok: true, drafted: Boolean(draft.ok), starts_at: quoteForMacroRules(draft.startText, 80) };
    if (!draft.ok) {
      report.notice = draft.error;
      if (problems.length) report.problems = problems;
      report.next = DRAFT_NO_STEPS_NEXT_FOR_MACRO_RULES;
      return report;
    }
    const macro = { inputs: draft.inputs };
    report.title = draft.title;
    report.steps = draft.steps.map(function (step, index) { return (index + 1) + '. ' + describeStepForMacroRules(step, macro); });
    if (draft.inputs.length) {
      report.asked_each_run = draft.inputs.map(function (input) { return input.label + ' (this time ' + quoteForMacroRules(input.default, 40) + ')'; });
    }
    if (problems.length) report.problems = problems;
    if (draft.leftOut.length) report.left_out = draft.leftOut.map(function (entry) { return entry.text; });
    report.next = DRAFT_NEXT_FOR_MACRO_RULES;
    return report;
  }

  // ---- Updating a macro the agent finished ----

  // A short hash of what a macro does (its steps and inputs), so an update can tell whether the
  // macro changed since the run the agent finished. Not updatedAt: recording a run moves that.
  function fingerprintForMacroRules(macroForPrint) {
    const checked = validateMacroForMacroRules(macroForPrint);
    const text = JSON.stringify({ steps: checked.macro.steps, inputs: checked.macro.inputs });
    let hash = 0x811c9dc5;
    for (let index = 0; index < text.length; index++) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return ('0000000' + hash.toString(16)).slice(-8) + '-' + text.length.toString(36);
  }

  // The macroRepair record a hand-off message carries, as both message copiers keep it, or null.
  // values: the run's input values, so a value the agent typed again maps back to its question.
  function normalizeRepairLinkForMacroRules(valueForLink) {
    if (!valueForLink || typeof valueForLink !== 'object') return null;
    const macroId = Number(valueForLink.macroId);
    const failedIndex = Number(valueForLink.failedIndex);
    if (!Number.isInteger(macroId) || macroId <= 0 || !Number.isInteger(failedIndex) || failedIndex < 0 || failedIndex >= LIMITS_FOR_MACRO_RULES.steps) return null;
    const values = {};
    const rawValues = valueForLink.values && typeof valueForLink.values === 'object' ? valueForLink.values : {};
    Object.keys(rawValues).slice(0, LIMITS_FOR_MACRO_RULES.inputs).forEach(function (key) {
      if (/^[a-z][a-z0-9_]{0,30}$/.test(key) && typeof rawValues[key] === 'string') values[key] = rawValues[key].slice(0, LIMITS_FOR_MACRO_RULES.valueChars);
    });
    const kind = String(valueForLink.failedKind || '');
    return {
      macroId: macroId,
      failedIndex: failedIndex,
      failedKind: /^[a-z_]{0,20}$/.test(kind) ? kind : '',
      macroFingerprint: /^[0-9a-f]{8}-[0-9a-z]{1,12}$/.test(String(valueForLink.macroFingerprint || '')) ? String(valueForLink.macroFingerprint) : '',
      values: values
    };
  }

  // Whether two steps do the same thing on the same control or section, whatever else they set.
  function sameStepTargetForMacroRules(oldStep, newStep) {
    if (!oldStep || !newStep || oldStep.action !== newStep.action) return false;
    if (oldStep.action === 'copy' || oldStep.action === 'images') return normalizeForMacroRules(oldStep.from || '') === normalizeForMacroRules(newStep.from || '');
    if (oldStep.action === 'note' || oldStep.action === 'clip' || oldStep.action === 'ai') return true;
    if (oldStep.action === 'click_each') {
      const oldEach = oldStep.target || {};
      const newEach = newStep.target || {};
      return normalizeForMacroRules(oldEach.role) === normalizeForMacroRules(newEach.role)
        && normalizeForMacroRules(oldEach.name || oldEach.hint || '') === normalizeForMacroRules(newEach.name || newEach.hint || '')
        && normalizeForMacroRules(oldStep.rowHas) === normalizeForMacroRules(newStep.rowHas);
    }
    const oldTarget = oldStep.target || null;
    const newTarget = newStep.target || null;
    if (!oldTarget || !newTarget) return !oldTarget && !newTarget && normalizeForMacroRules(oldStep.keys || '') === normalizeForMacroRules(newStep.keys || '');
    const oldName = normalizeForMacroRules(oldTarget.name || oldTarget.hint || '');
    if (!oldName || oldName !== normalizeForMacroRules(newTarget.name || newTarget.hint || '')) return false;
    return !oldTarget.role || !newTarget.role || oldTarget.role === newTarget.role;
  }

  function cloneStepForMacroRules(stepForClone) {
    return JSON.parse(JSON.stringify(stepForClone));
  }

  // An agent's step for a control an old step also used: the agent's step, with what the old one set
  // by hand kept (skip when absent, the send-or-save mark, the section it sits in, which match, its
  // waits, the value it asks for). A copy, note, clip, ai or images step keeps the old one whole:
  // its section, templates and instruction were the user's, and the converter's guesses are rougher.
  function carryOverForMacroRules(oldStep, newStep, inputKeyFor) {
    if (oldStep.action === 'copy' || oldStep.action === 'note' || oldStep.action === 'clip' || oldStep.action === 'ai' || oldStep.action === 'images') return cloneStepForMacroRules(oldStep);
    // A bulk step keeps the section, the wait and what to do when none matches, which the user set.
    if (oldStep.action === 'click_each') {
      const eachStep = cloneStepForMacroRules(newStep);
      if (eachStep.target && oldStep.target && oldStep.target.within && !eachStep.target.within) eachStep.target.within = oldStep.target.within;
      if (oldStep.whenNone) eachStep.whenNone = oldStep.whenNone;
      if (oldStep.findTimeoutMs) eachStep.findTimeoutMs = oldStep.findTimeoutMs;
      return eachStep;
    }
    const step = cloneStepForMacroRules(newStep);
    if (step.target && oldStep.target) {
      if (!step.target.role && oldStep.target.role) step.target.role = oldStep.target.role;
      if (!step.target.within && oldStep.target.within) step.target.within = oldStep.target.within;
      if (!step.target.nth && oldStep.target.nth) step.target.nth = oldStep.target.nth;
    }
    if (oldStep.optional) step.optional = true;
    if (oldStep.commit) step.commit = true;
    if (!step.expect && oldStep.expect) step.expect = cloneStepForMacroRules(oldStep.expect);
    else if (step.expect && oldStep.expect && oldStep.expect.timeoutMs && !step.expect.timeoutMs) step.expect.timeoutMs = oldStep.expect.timeoutMs;
    if (oldStep.findTimeoutMs) step.findTimeoutMs = oldStep.findTimeoutMs;
    if (step.value && typeof step.value === 'object') {
      if (oldStep.value && typeof oldStep.value === 'object') {
        const kept = inputKeyFor(oldStep.value.input, step.value.input);
        if (kept) step.value = { input: kept };
      } else if (typeof oldStep.value === 'string' && inputKeyFor.textOf(step.value.input) === oldStep.value.trim()) {
        // The agent typed the step's fixed text, so it stays fixed rather than becoming a question.
        step.value = oldStep.value;
      }
    }
    return step;
  }

  // The agent did what the rest of the macro does, step for step, on the same controls with the
  // same text (an optional step it found no need for aside), so nothing on the page changed: the
  // page was slow. textOf(step, isOld): the text a type or select step enters.
  function sameStepsForMacroRules(restForSame, builtForSame, textOf) {
    const same = function (oldStep, newStep) {
      if (!sameStepTargetForMacroRules(oldStep, newStep)) return false;
      if (oldStep.action !== 'type' && oldStep.action !== 'select') return true;
      return textOf(oldStep, true) === textOf(newStep, false);
    };
    if (!builtForSame.length || !same(restForSame[0], builtForSame[0])) return false;
    let i = 0;
    let j = 0;
    while (i < restForSame.length && j < builtForSame.length) {
      if (same(restForSame[i], builtForSame[j])) { i++; j++; continue; }
      if (restForSame[i].optional) { i++; continue; }
      return false;
    }
    if (j < builtForSame.length) return false;
    for (; i < restForSame.length; i++) if (!restForSame[i].optional) return false;
    return true;
  }

  function longerWaitForMacroRules(currentMs) {
    return Math.min(LIMITS_FOR_MACRO_RULES.maxTimeoutMs, Math.max(30000, (Number(currentMs) || LIMITS_FOR_MACRO_RULES.findTimeoutMs) * 2));
  }

  // A macro that failed and that the agent then finished, updated from that chat. macro: the saved
  // record. messages: the chat's messages. replyMessageId: the reply the user picked. link: the
  // hand-off message's macroRepair record, { macroId, failedIndex, failedKind, macroFingerprint, values }, and
  // handoffMessageId the id of that message, where the agent's work starts.
  // Returns { error } or { macro, changes, removed, problems, slow, unchanged }:
  // - macro: the updated record, not yet saved. The steps before the failed one stay as they were;
  //   the agent's steps, from stepsFromRun over every turn since the hand-off, replace the failed
  //   step and the ones after it.
  // - changes: one entry per step, 'kept' (before the failure), 'same', 'changed' or 'new'.
  // - removed: the lines of old steps the agent's steps did not cover.
  // - slow: { index, seconds } when the agent did the same steps the macro has and the step failed
  //   on a wait. The update is then only a longer wait for that step.
  // - unchanged: the agent did the same steps and the failure was not a wait. Nothing to update.
  function repairFromRunForMacroRules(macroForRepair, messagesForRepair, replyMessageIdForRepair, handoffMessageIdForRepair, linkForRepair) {
    const checked = validateMacroForMacroRules(macroForRepair);
    if (!checked.ok) return { error: 'The macro does not pass its checks, so it cannot be updated: ' + checked.errors[0] };
    const old = checked.macro;
    const link = linkForRepair && typeof linkForRepair === 'object' ? linkForRepair : {};
    const failedIndex = Number(link.failedIndex);
    const changedSince = link.macroFingerprint && link.macroFingerprint !== fingerprintForMacroRules(old);
    if (changedSince || !Number.isInteger(failedIndex) || failedIndex < 0 || failedIndex >= old.steps.length) {
      return { error: 'The macro was changed after it failed, so the agent\'s steps may not line up with it. Run it again, and if it fails, hand it to the agent again.' };
    }
    const built = stepsFromRunForMacroRules(messagesForRepair, replyMessageIdForRepair, { startAt: handoffMessageIdForRepair });
    if (!built.steps.length) {
      return { error: built.problems.length ? built.problems[0].text : 'The agent did no page steps a macro can repeat, so there is nothing to put in the macro.' };
    }
    const kept = old.steps.slice(0, failedIndex);
    const rest = old.steps.slice(failedIndex);
    const values = link.values && typeof link.values === 'object' ? link.values : {};

    const builtDefaults = {};
    built.inputs.forEach(function (input) { builtDefaults[input.key] = input.default; });
    const textOf = function (step, isOld) {
      if (isOld) return String(resolveValueForMacroRules(step, old, values)).trim();
      return String(typeof step.value === 'string' ? step.value : (step.value ? builtDefaults[step.value.input] : '') || '').trim();
    };
    if (sameStepsForMacroRules(rest, built.steps, textOf)) {
      const kind = String(link.failedKind || '');
      if (kind !== 'not_found' && kind !== 'proof') return { unchanged: true };
      const steps = old.steps.map(cloneStepForMacroRules);
      const failed = steps[failedIndex];
      let waitMs;
      if (kind === 'not_found' && failed.target) {
        waitMs = longerWaitForMacroRules(failed.findTimeoutMs);
        failed.findTimeoutMs = waitMs;
      } else if (kind === 'proof' && failed.expect) {
        waitMs = longerWaitForMacroRules(failed.expect.timeoutMs);
        failed.expect.timeoutMs = waitMs;
      } else {
        return { unchanged: true };
      }
      return {
        macro: Object.assign({}, old, { steps: steps }),
        changes: steps.map(function (step, index) { return index === failedIndex ? 'changed' : 'kept'; }),
        removed: [],
        problems: [],
        slow: { index: failedIndex, seconds: Math.round(waitMs / 1000) },
        unchanged: false
      };
    }

    // The agent's typed values become inputs. First each gets a key no old input has, so a key never
    // means two things. Then one whose text is what the user gave an old input this run goes back to
    // that input, so the next run asks the same question.
    const oldInputs = {};
    old.inputs.forEach(function (input) { oldInputs[input.key] = input; });
    const builtInputs = {};
    const freshKeyOf = {};
    let next = 1;
    built.inputs.forEach(function (input) {
      while (oldInputs['text' + next] || builtInputs['text' + next]) next++;
      const key = oldInputs[input.key] || builtInputs[input.key] ? 'text' + next : input.key;
      freshKeyOf[input.key] = key;
      builtInputs[key] = { key: key, label: input.label, default: input.default };
    });
    const builtSteps = built.steps.map(function (step) {
      const copy = renameProofKeysForMacroRules(cloneStepForMacroRules(step), function (key) { return freshKeyOf[key] || key; });
      if (copy.value && typeof copy.value === 'object' && freshKeyOf[copy.value.input]) copy.value = { input: freshKeyOf[copy.value.input] };
      return copy;
    });
    const inputKeyFor = function (oldKey, newKey) {
      const oldInput = oldInputs[oldKey];
      const newInput = builtInputs[newKey];
      if (!oldInput || !newInput) return '';
      const given = typeof values[oldKey] === 'string' ? values[oldKey] : oldInput.default;
      return String(newInput.default || '').trim() === String(given || '').trim() ? oldKey : '';
    };
    inputKeyFor.textOf = function (newKey) { return builtInputs[newKey] ? String(builtInputs[newKey].default || '').trim() : null; };
    const used = rest.map(function () { return false; });
    const changes = kept.map(function () { return 'kept'; });
    // A typed value that went back to an old question, or to the old step's fixed text, is named
    // the same way in the proofs from there on.
    const backTo = {};
    const renameBack = function (key) { return backTo[key] || key; };
    const newSteps = builtSteps.map(function (builtStep) {
      const step = renameProofKeysForMacroRules(builtStep, renameBack);
      let at = -1;
      for (let r = 0; r < rest.length; r++) {
        if (!used[r] && sameStepTargetForMacroRules(rest[r], step)) { at = r; break; }
      }
      if (at === -1) { changes.push('new'); return step; }
      used[at] = true;
      let merged = carryOverForMacroRules(rest[at], step, inputKeyFor);
      const builtKey = builtStep.value && typeof builtStep.value === 'object' ? builtStep.value.input : '';
      if (builtKey && merged.value !== builtStep.value) {
        backTo[builtKey] = typeof merged.value === 'string' ? { text: merged.value } : (merged.value && typeof merged.value === 'object' ? merged.value.input : '');
        merged = renameProofKeysForMacroRules(merged, renameBack);
      }
      changes.push(JSON.stringify(merged) === JSON.stringify(rest[at]) ? 'same' : 'changed');
      return merged;
    });
    const steps = proofsForTypedInputsForMacroRules(kept.map(cloneStepForMacroRules).concat(newSteps));
    // Only the inputs a step still asks for: the old ones first, in their order, then the new ones.
    const referenced = inputsTypedForMacroRules(steps);
    const inputs = old.inputs.filter(function (input) { return referenced[input.key]; }).map(function (input) { return Object.assign({}, input); })
      .concat(Object.keys(builtInputs).filter(function (key) { return referenced[key]; }).map(function (key) { return builtInputs[key]; }));
    const removed = rest.filter(function (step, index) { return !used[index]; }).map(function (step) { return describeStepForMacroRules(step, old, values); });
    const problems = built.problems.map(function (problem) {
      return { step: problem.step ? problem.step + failedIndex : problem.step, text: problem.text };
    });
    return {
      macro: Object.assign({}, old, { inputs: inputs, steps: steps }),
      changes: changes,
      removed: removed,
      problems: problems,
      slow: null,
      unchanged: false
    };
  }

  // The message "Let the agent finish" puts in the chat box. run: { failedIndex, reason, values,
  // statuses: ['ok' | 'skipped' | 'failed' | ...] }.
  function handoffTextForMacroRules(macroForHandoff, runForHandoff) {
    const macro = macroForHandoff || {};
    const run = runForHandoff || {};
    const steps = Array.isArray(macro.steps) ? macro.steps : [];
    const failedIndex = Number.isInteger(run.failedIndex) ? run.failedIndex : -1;
    const values = run.values || {};
    const lines = [];
    lines.push('I ran my macro ' + quoteForMacroRules(macro.title || 'Untitled', 80) + ' on this page, and it stopped at step ' +
      (failedIndex + 1) + ' of ' + steps.length + '.');
    const done = steps.slice(0, Math.max(0, failedIndex));
    if (done.length) {
      lines.push('');
      lines.push('Steps that worked:');
      done.forEach(function (step, index) {
        const status = Array.isArray(run.statuses) ? run.statuses[index] : '';
        lines.push((index + 1) + '. ' + describeStepForMacroRules(step, macro, values) + (status === 'skipped' ? ' (skipped, not on the page)' : ''));
      });
    }
    if (failedIndex >= 0 && steps[failedIndex]) {
      lines.push('');
      lines.push('The step that failed:');
      lines.push((failedIndex + 1) + '. ' + describeStepForMacroRules(steps[failedIndex], macro, values));
      if (run.reason) lines.push('What happened, as the page showed it: ' + clipForMacroRules(run.reason, 300));
    }
    const left = steps.slice(failedIndex + 1);
    if (left.length) {
      lines.push('');
      lines.push('Steps still to do:');
      left.forEach(function (step, index) {
        lines.push((failedIndex + 2 + index) + '. ' + describeStepForMacroRules(step, macro, values));
      });
    }
    lines.push('');
    lines.push('Please finish the task from where it stopped. Check the page first, since it may have changed. Ask me before anything that sends, saves, pays or deletes.');
    return lines.join('\n');
  }

  // The kind a clip step saves, from the sections its copies named ('' for a whole page). The clip
  // holds a whole page when any of its copies took one, so the label never calls it an element.
  function clipKindForMacroRules(sectionsForKind) {
    var listForKind = Array.isArray(sectionsForKind) ? sectionsForKind : [];
    var anyWholePage = !listForKind.length || listForKind.some(function (sectionForKind) { return !String(sectionForKind || '').trim(); });
    return anyWholePage ? CLIP_KIND_WHOLE_PAGE_FOR_MACRO_RULES : CLIP_KIND_SECTION_FOR_MACRO_RULES;
  }

  nsForMacroRules.macroRules = {
    FORMAT: FORMAT_FOR_MACRO_RULES,
    LIMITS: LIMITS_FOR_MACRO_RULES,
    ACTIONS: ACTIONS_FOR_MACRO_RULES,
    EXPECT_KINDS: EXPECT_KINDS_FOR_MACRO_RULES,
    RESERVED_SLUGS: RESERVED_SLUGS_FOR_MACRO_RULES,
    NOTE_VALUES: NOTE_VALUES_FOR_MACRO_RULES,
    normalize: normalizeForMacroRules,
    nameMatches: nameMatchesForMacroRules,
    pickTargets: pickTargetsForMacroRules,
    similarNames: similarNamesForMacroRules,
    countText: countTextForMacroRules,
    isCommitName: isCommitNameForMacroRules,
    stepNeedsYes: stepNeedsYesForMacroRules,
    slugify: slugifyForMacroRules,
    slugProblem: slugProblemForMacroRules,
    originOf: originOfForMacroRules,
    validateMacro: validateMacroForMacroRules,
    resolveValue: resolveValueForMacroRules,
    actFailure: actFailureForMacroRules,
    expectMet: expectMetForMacroRules,
    describeStep: describeStepForMacroRules,
    describeExpect: describeExpectForMacroRules,
    waitFailure: waitFailureForMacroRules,
    clickWaitsForProof: clickWaitsForProofForMacroRules,
    toggleStateFromEffect: toggleStateFromEffectForMacroRules,
    toggleAlreadySet: toggleAlreadySetForMacroRules,
    eachMatches: eachMatchesForMacroRules,
    eachPlan: eachPlanForMacroRules,
    eachDetail: eachDetailForMacroRules,
    TOGGLE_STATES: TOGGLE_STATES_FOR_MACRO_RULES,
    trustedClickDue: trustedClickDueForMacroRules,
    pageMark: pageMarkForMacroRules,
    controlsOfResult: controlsOfResultForMacroRules,
    expectFromAct: expectFromActForMacroRules,
    stepsFromRun: stepsFromRunForMacroRules,
    turnStarts: turnStartsForMacroRules,
    handoffText: handoffTextForMacroRules,
    repairFromRun: repairFromRunForMacroRules,
    normalizeRepairLink: normalizeRepairLinkForMacroRules,
    fingerprint: fingerprintForMacroRules,
    AI_PROMPT_VALUES: AI_PROMPT_VALUES_FOR_MACRO_RULES,
    CLIP_TITLE_VALUES: CLIP_TITLE_VALUES_FOR_MACRO_RULES,
    fillNote: fillNoteForMacroRules,
    noteValuesUsed: noteValuesUsedForMacroRules,
    pageTitle: pageTitleForMacroRules,
    localDate: localDateForMacroRules,
    copySource: copySourceForMacroRules,
    clipKind: clipKindForMacroRules,
    proofFromText: proofFromTextForMacroRules,
    fillProof: fillProofForMacroRules,
    proofKeysToNames: proofKeysToNamesForMacroRules,
    proofNamesToKeys: proofNamesToKeysForMacroRules,
    askFirstForMacroRequest: askFirstForMacroRequestForMacroRules,
    draftFromChat: draftFromChatForMacroRules,
    draftCall: draftCallForMacroRules,
    draftReport: draftReportForMacroRules
  };
  globalScopeForMacroRules.ABChatAgent = nsForMacroRules;

  if (typeof module === 'object' && module && module.exports) {
    module.exports = nsForMacroRules.macroRules;
  }
})();
