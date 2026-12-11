// The rules behind page_act's click_each: up to 50 controls of one kind clicked in one call, once
// two single clicks have shown how a control of that kind behaves on this page. Ticking 30 emails
// otherwise took 30 model turns, and a run stops at 60 tool calls.
//
// The two single clicks are the proof. They must be on two controls of the same kind in different
// rows, and both must have gone the same way: the page reacted, nothing opened, the address stayed,
// the row stayed, and a toggle went from the same state to the same state. Every ref in the batch
// must be the same kind of control, and each click must go the same way as the two, or the batch
// stops there.
//
// The tab reads the page (agent/toolExec.js) and hands plain values here, so these rules can be
// tested in Node. Nothing here touches the DOM or chrome.*. Elements pass through as opaque values
// and are only compared with ===. The CommonJS tail is inert in the browser.
(function () {
  const globalScopeForClickEach = globalThis;
  const nsForClickEach = globalScopeForClickEach.ABChatAgent || {};

  // timeBudgetMs stays well under the agent loop's 90 s limit for one tool call. A call that runs
  // past that limit stops the whole run, and one click can take up to 3 s on a slow page.
  const LIMITS_FOR_CLICK_EACH = Object.freeze({ maxRefs: 50, timeBudgetMs: 60000, nameChars: 60 });

  const NO_CHANGE_RE_FOR_CLICK_EACH = /no observable change|no change yet/i;

  const START_HINT_FOR_CLICK_EACH = 'Click two of these controls one at a time first, with action click, on two different rows, ' +
    'and check that each did what you wanted. When the second goes the same way as the first, its result has ' +
    'click_each_ready: true, and click_each can then click the rest.';

  function normalizeNameForClickEach(textForNormalize) {
    return String(textForNormalize == null ? '' : textForNormalize).replace(/\s+/g, ' ').trim().toLowerCase();
  }

  function clipForClickEach(textForClip) {
    const text = String(textForClip == null ? '' : textForClip).replace(/\s+/g, ' ').trim();
    return text.length > LIMITS_FOR_CLICK_EACH.nameChars ? text.slice(0, LIMITS_FOR_CLICK_EACH.nameChars - 1) + '…' : text;
  }

  // refs from the model are 1 to 50 distinct positive integers. A ref of 0 means "none" elsewhere in
  // page_act, so it is refused here rather than read as a control.
  function checkRefsForClickEach(refsForCheck) {
    if (!Array.isArray(refsForCheck)) {
      return { ok: false, error: 'click_each needs refs, an array of the refs to click from your latest snapshot.' };
    }
    if (!refsForCheck.length) return { ok: false, error: 'click_each needs at least one ref in refs.' };
    if (refsForCheck.length > LIMITS_FOR_CLICK_EACH.maxRefs) {
      return {
        ok: false,
        error: 'click_each takes at most ' + LIMITS_FOR_CLICK_EACH.maxRefs + ' refs per call, and this one had ' +
          refsForCheck.length + '. Nothing was clicked. Send the first ' + LIMITS_FOR_CLICK_EACH.maxRefs + ', then the rest in another call.'
      };
    }
    const seen = {};
    const refs = [];
    for (let index = 0; index < refsForCheck.length; index++) {
      const ref = Number(refsForCheck[index]);
      if (!Number.isInteger(ref) || ref <= 0) {
        return { ok: false, error: 'click_each refs must be positive integers from your latest snapshot; entry ' + (index + 1) + ' is not. Nothing was clicked.' };
      }
      if (seen[ref]) return { ok: false, error: 'click_each lists ref ' + ref + ' twice, and clicking a control twice can undo the first click. Nothing was clicked.' };
      seen[ref] = true;
      refs.push(ref);
    }
    return { ok: true, refs: refs };
  }

  // The first pressed or checked state that differs between before and after, as
  // { key, from, to }. null when either side is unknown or nothing changed.
  function toggleChangeForClickEach(beforeForChange, afterForChange) {
    if (!beforeForChange || !afterForChange) return null;
    const keys = ['pressed', 'checked'];
    for (let index = 0; index < keys.length; index++) {
      const key = keys[index];
      if (!(key in beforeForChange) || !(key in afterForChange)) continue;
      if (beforeForChange[key] === afterForChange[key]) continue;
      return { key: key, from: beforeForChange[key], to: afterForChange[key] };
    }
    return null;
  }

  function sameToggleChangeForClickEach(changeA, changeB) {
    if (!changeA || !changeB) return !changeA && !changeB;
    return changeA.key === changeB.key && changeA.from === changeB.from && changeA.to === changeB.to;
  }

  // Why a single click cannot be one of the two proofs, or ''. result: { ok, effect, urlChanged,
  // opened, rowRemoved, pending }. A click that changed nothing, opened something, left the page
  // or took its row away needs a decision after it, so a batch of them is never safe.
  function proofProblemForClickEach(resultForProof) {
    const result = resultForProof || {};
    if (result.ok === false) return 'it failed';
    if (result.pending === true || NO_CHANGE_RE_FOR_CLICK_EACH.test(String(result.effect || ''))) return 'the page showed no change';
    if (result.urlChanged) return 'the page address changed';
    if (result.opened) return 'it opened a menu or dialog';
    if (result.rowRemoved) return 'its row left the page';
    return '';
  }

  function sameShapeForClickEach(shapeA, shapeB) {
    const a = shapeA || {};
    const b = shapeB || {};
    const fields = ['tag', 'type', 'role', 'hint', 'toggleKey', 'rowKind', 'listKey', 'slot'];
    for (let index = 0; index < fields.length; index++) {
      if (String(a[fields[index]] || '') !== String(b[fields[index]] || '')) return false;
    }
    return true;
  }

  // Two rows are different when both controls sit in rows and the rows differ, or when neither
  // sits in a row and the controls differ.
  function differentRowsForClickEach(clickA, clickB) {
    if (!clickA || !clickB || clickA.el === clickB.el) return false;
    if (clickA.rowEl || clickB.rowEl) return clickA.rowEl !== clickB.rowEl;
    return true;
  }

  // Adds a single click to the proof state and returns { state, ready }. state is null when the
  // click cannot be a proof; ready is true when this click made the second of two matching proofs.
  // click: { key, url, el, rowEl, shape, result: { ok, effect, urlChanged, opened, rowRemoved,
  // pending, path, toggle } }. Only the last two clicks are kept: a third matching click keeps the
  // pattern and drops the oldest.
  function recordClickForClickEach(stateForRecord, clickForRecord) {
    const click = clickForRecord || {};
    if (proofProblemForClickEach(click.result)) return { state: null, ready: false };
    const entry = {
      el: click.el,
      rowEl: click.rowEl || null,
      shape: click.shape || {},
      outcome: {
        path: click.result && click.result.path === 'trusted' ? 'trusted' : 'synthetic',
        toggle: (click.result && click.result.toggle) || null
      }
    };
    const fresh = { key: String(click.key || ''), url: String(click.url || ''), clicks: [entry], done: [entry.el] };
    const state = stateForRecord;
    if (!state || state.key !== fresh.key || state.url !== fresh.url || !state.clicks || !state.clicks.length) {
      return { state: fresh, ready: false };
    }
    const last = state.clicks[state.clicks.length - 1];
    const matches = differentRowsForClickEach(last, entry) &&
      sameShapeForClickEach(last.shape, entry.shape) &&
      last.outcome.path === entry.outcome.path &&
      sameToggleChangeForClickEach(last.outcome.toggle, entry.outcome.toggle);
    if (!matches) return { state: fresh, ready: false };
    const done = state.done.indexOf(entry.el) === -1 ? state.done.concat([entry.el]) : state.done.slice();
    return { state: { key: state.key, url: state.url, clicks: [last, entry], done: done }, ready: true };
  }

  // The words two names share at their start. Names of row controls often differ per row
  // ("Select Kite", "Select Hawk"), so the shared start is what a third one must have too.
  function namePatternForClickEach(nameA, nameB) {
    const a = normalizeNameForClickEach(nameA);
    const b = normalizeNameForClickEach(nameB);
    if (a === b) return { exact: a };
    const wordsA = a ? a.split(' ') : [];
    const wordsB = b ? b.split(' ') : [];
    const shared = [];
    for (let index = 0; index < wordsA.length && index < wordsB.length; index++) {
      if (wordsA[index] !== wordsB[index]) break;
      shared.push(wordsA[index]);
    }
    return shared.length ? { prefix: shared.join(' ') } : { any: true };
  }

  function nameFitsForClickEach(patternForName, nameForFit) {
    const name = normalizeNameForClickEach(nameForFit);
    if (!patternForName || patternForName.any) return true;
    if (typeof patternForName.exact === 'string') return name === patternForName.exact;
    return name === patternForName.prefix || name.indexOf(patternForName.prefix + ' ') === 0;
  }

  // The pattern a batch is checked against, or the reason there is none yet. key is the run, url
  // the page's address now.
  function patternOfForClickEach(stateForPattern, keyForPattern, urlForPattern) {
    const state = stateForPattern;
    if (!state || !state.clicks || !state.clicks.length || state.key !== String(keyForPattern || '')) {
      return { ok: false, error: 'No bulk click is allowed yet, and nothing was clicked. ' + START_HINT_FOR_CLICK_EACH };
    }
    if (state.url !== String(urlForPattern || '')) {
      return { ok: false, error: 'The page address changed since your single clicks, so they no longer show how these controls behave. Nothing was clicked. ' + START_HINT_FOR_CLICK_EACH };
    }
    if (state.clicks.length < 2) {
      return {
        ok: false,
        error: 'Only one single click shows how these controls behave so far, and a bulk click needs two. Nothing was clicked. ' +
          'Click one more of them with action click, on another row, then send the rest with click_each.'
      };
    }
    const first = state.clicks[0];
    const second = state.clicks[1];
    return {
      ok: true,
      pattern: {
        shape: second.shape,
        name: namePatternForClickEach(first.shape.name, second.shape.name),
        outcome: second.outcome,
        done: state.done
      }
    };
  }

  function kindOfShapeForClickEach(shapeForKind) {
    const shape = shapeForKind || {};
    if (shape.role) return shape.role;
    const tag = String(shape.tag || '').toLowerCase();
    return shape.type ? tag + ' ' + shape.type : (tag || 'control');
  }

  // Why a target is not the same kind of control as the two proofs, or ''. The returned text
  // follows "Ref N ".
  function targetProblemForClickEach(patternForTarget, shapeForTarget) {
    const pattern = patternForTarget || {};
    const want = pattern.shape || {};
    const have = shapeForTarget || {};
    const kindWant = kindOfShapeForClickEach(want);
    const kindHave = kindOfShapeForClickEach(have);
    if (kindWant !== kindHave) return 'is a ' + kindHave + ', not a ' + kindWant + ' like the two you clicked';
    if (String(want.tag || '') !== String(have.tag || '') || String(want.type || '') !== String(have.type || '')) {
      return 'is built differently from the two you clicked';
    }
    if (String(want.hint || '') !== String(have.hint || '')) {
      return 'has the icon "' + clipForClickEach(have.hint || 'none') + '", not "' + clipForClickEach(want.hint || 'none') + '" like the two you clicked';
    }
    if (String(want.toggleKey || '') !== String(have.toggleKey || '')) return 'does not turn on and off the way the two you clicked do';
    if (String(want.rowKind || '') !== String(have.rowKind || '') || String(want.listKey || '') !== String(have.listKey || '') ||
        String(want.slot || '') !== String(have.slot || '')) {
      return 'sits in a different place in its row, or in another list, than the two you clicked';
    }
    // A checkbox's or star's name describes its row ("unread, Reddit, ..." in Gmail, where a read
    // email drops "unread"), and each click's on/off change is checked against the two anyway, so
    // names are compared only for controls the two clicks did not turn on or off. Gmail's read
    // Reddit rows were refused by the shared start "unread, reddit," before this.
    const nameDecides = !(pattern.outcome && pattern.outcome.toggle);
    if (nameDecides && !nameFitsForClickEach(pattern.name, have.name)) {
      const shown = clipForClickEach(have.name) || '(no name)';
      if (pattern.name && typeof pattern.name.exact === 'string') {
        return 'is named "' + shown + '", not "' + (clipForClickEach(pattern.name.exact) || '(no name)') + '" like the two you clicked';
      }
      return 'is named "' + shown + '", which does not start with "' + clipForClickEach(pattern.name.prefix) + '" like the two you clicked';
    }
    return '';
  }

  function stateWordForClickEach(valueForWord) {
    return valueForWord === 'mixed' ? 'partly on' : (valueForWord ? 'on' : 'off');
  }

  // Whether a target is clicked, skipped as already done, or refused. toggleNow is the target's
  // readToggleState before its click. { action: 'click' | 'skip' | 'refuse', reason }.
  function toggleDecisionForClickEach(patternForDecision, toggleNowForDecision) {
    const change = patternForDecision && patternForDecision.outcome ? patternForDecision.outcome.toggle : null;
    if (!change) return { action: 'click', reason: '' };
    const now = toggleNowForDecision && (change.key in toggleNowForDecision) ? toggleNowForDecision[change.key] : undefined;
    if (now === change.to) return { action: 'skip', reason: 'already ' + stateWordForClickEach(change.to) };
    if (now === change.from) return { action: 'click', reason: '' };
    return {
      action: 'refuse',
      reason: now === undefined
        ? 'has no ' + change.key + ' state to read, unlike the two you clicked'
        : 'is ' + stateWordForClickEach(now) + ', and the two you clicked went from ' + stateWordForClickEach(change.from) + ' to ' + stateWordForClickEach(change.to)
    };
  }

  // Why one click in a batch did not go the way the two proofs went, or ''. The text follows
  // "ref N ". outcome: { failed, consent, noChange, urlChanged, opened, rowRemoved, toggle }.
  function batchClickProblemForClickEach(patternForBatch, outcomeForBatch) {
    const outcome = outcomeForBatch || {};
    const want = patternForBatch && patternForBatch.outcome ? patternForBatch.outcome.toggle : null;
    if (outcome.consent) return 'needed trusted input, and advanced automation is off, so it was not clicked';
    if (outcome.failed) return 'could not be clicked: ' + String(outcome.failed);
    if (outcome.urlChanged) return 'was clicked, and the page address changed';
    if (outcome.opened) return 'was clicked, and it opened a menu or dialog';
    if (outcome.rowRemoved) return 'was clicked, and its row left the page';
    if (outcome.noChange) return 'was clicked and showed no observable change, unlike the two you clicked';
    const got = outcome.toggle || null;
    if (want && !got) {
      return 'was clicked, but its ' + want.key + ' state did not turn ' + stateWordForClickEach(want.to) + ' as it did for the two you clicked';
    }
    if (!want && got) {
      return 'was clicked, and it turned ' + stateWordForClickEach(got.to) + ', which the two you clicked did not do';
    }
    if (want && !sameToggleChangeForClickEach(want, got)) {
      return 'was clicked, and its ' + got.key + ' state went from ' + stateWordForClickEach(got.from) + ' to ' + stateWordForClickEach(got.to) +
        ', not from ' + stateWordForClickEach(want.from) + ' to ' + stateWordForClickEach(want.to) + ' as for the two you clicked';
    }
    return '';
  }

  // The effect line and flags of a batch result. input: { total, clicked: [ref], skipped:
  // [{ ref, reason }], stopped: { ref, reason } | null, notClicked: [ref], timeUp }.
  function summarizeForClickEach(inputForSummary) {
    const input = inputForSummary || {};
    const clicked = Array.isArray(input.clicked) ? input.clicked : [];
    const skipped = Array.isArray(input.skipped) ? input.skipped : [];
    const notClicked = Array.isArray(input.notClicked) ? input.notClicked : [];
    const total = Number(input.total) || clicked.length + skipped.length + notClicked.length + (input.stopped ? 1 : 0);
    let effect = 'clicked ' + clicked.length + ' of ' + total;
    if (skipped.length) {
      const reasons = [];
      skipped.forEach(function (entry) { if (entry && entry.reason && reasons.indexOf(entry.reason) === -1) reasons.push(entry.reason); });
      effect += '; skipped ' + skipped.length + (reasons.length ? ' (' + reasons.join(', ') + ')' : '');
    }
    if (input.stopped) {
      effect += '. Stopped at ref ' + input.stopped.ref + ', which ' + input.stopped.reason + ', so the batch went no further';
      if (notClicked.length) effect += ', and the other ' + notClicked.length + ' were not clicked';
      effect += '. Look at the page before going on. Click any more of these one at a time, since a bulk click now needs two new single clicks.';
      return { ok: false, partial: clicked.length > 0, effect: effect };
    }
    if (input.timeUp && notClicked.length) {
      effect += '. The ' + Math.round(LIMITS_FOR_CLICK_EACH.timeBudgetMs / 1000) + ' s limit for one call ran out, so the other ' +
        notClicked.length + ' were not clicked. Send the refs in not_clicked with click_each again.';
      return { ok: true, partial: false, effect: effect };
    }
    effect += clicked.length ? ', each the way the two you clicked first went.' : '.';
    return { ok: true, partial: false, effect: effect };
  }

  nsForClickEach.clickEachRules = {
    LIMITS: LIMITS_FOR_CLICK_EACH,
    NO_CHANGE_RE: NO_CHANGE_RE_FOR_CLICK_EACH,
    checkRefs: checkRefsForClickEach,
    toggleChange: toggleChangeForClickEach,
    proofProblem: proofProblemForClickEach,
    recordClick: recordClickForClickEach,
    namePattern: namePatternForClickEach,
    patternOf: patternOfForClickEach,
    targetProblem: targetProblemForClickEach,
    toggleDecision: toggleDecisionForClickEach,
    batchClickProblem: batchClickProblemForClickEach,
    summarize: summarizeForClickEach
  };
  globalScopeForClickEach.ABChatAgent = nsForClickEach;

  if (typeof module === 'object' && module && module.exports) {
    module.exports = nsForClickEach.clickEachRules;
  }
})();
