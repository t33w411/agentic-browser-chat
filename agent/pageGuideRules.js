// What a guided step leaves behind. page_guide shows the user one step to do on the page (a ring
// around a control and a card with the agent's instruction) and ends the agent's turn. When the
// step ends, by the card's Done button, by a click on the control it points at, by a message the
// user sends while it shows, or by the page loading a new document, the tab compares the page then with the page when the agent pointed, and
// the result is saved on the user's reply as `guideStep`. The agent loop turns that record into a
// note on the reply, so the next run knows what changed without reading the page first.
//
// The tab reads the page (agent/toolExec.js, tools/pageGuide.js) and hands plain values here, so
// the record, its storage shape and the note can be tested in Node. Nothing here touches the DOM or
// chrome.*, and the CommonJS tail is inert in the browser.
//
// The note is built from the saved record alone, so the same message reads the same in every later
// request of the chat and the provider's prompt cache keeps matching it.
(function () {
  const globalScopeForPageGuideRules = globalThis;
  const nsForPageGuideRules = globalScopeForPageGuideRules.ABChatAgent || {};

  const LIMITS_FOR_PAGE_GUIDE_RULES = Object.freeze({
    // One step. A longer instruction is almost always several steps, which the user cannot tick
    // off with one Done.
    instruction: 300,
    target: 120,
    url: 500,
    title: 120,
    dialog: 80,
    // Dialog names kept per side of the comparison.
    dialogs: 3,
    // Controls the user clicked during a step with no control to point at, the latest kept, and the
    // length of each one's label.
    clicks: 3,
    clickLabel: 60,
    // A step left on screen for a day is reported as a day.
    seconds: 86400
  });

  // How a step ended: Done on the card, a click on the control it pointed at, a message the user
  // sent while it showed, or a page load (in the tab, or in a tab the step's click opened).
  const HOW_VALUES_FOR_PAGE_GUIDE_RULES = { done: true, clicked: true, message: true, navigated: true };
  // What became of the control the agent pointed at. none: the step pointed at no control.
  const TARGET_NOW_VALUES_FOR_PAGE_GUIDE_RULES = { none: true, same: true, changed: true, gone: true, hidden: true };
  // A field's state, never its value. '' for a control that holds no value.
  const FIELD_NOW_VALUES_FOR_PAGE_GUIDE_RULES = { '': true, filled: true, empty: true, checked: true, unchecked: true };

  function clipForPageGuideRules(valueForClip, maxForClip) {
    const textForClip = String(valueForClip == null ? '' : valueForClip).replace(/\s+/g, ' ').trim();
    if (textForClip.length <= maxForClip) return textForClip;
    return textForClip.slice(0, Math.max(0, maxForClip - 1)).trimEnd() + '…';
  }

  // An address is kept as written, only cut to length. Whitespace is not collapsed, since it is
  // never part of a real one.
  function clipUrlForPageGuideRules(valueForUrl) {
    const textForUrl = String(valueForUrl == null ? '' : valueForUrl).trim();
    return textForUrl.length <= LIMITS_FOR_PAGE_GUIDE_RULES.url ? textForUrl : textForUrl.slice(0, LIMITS_FOR_PAGE_GUIDE_RULES.url);
  }

  // The instruction as the card and the chat show it, or an error the model can act on. An empty
  // one is refused rather than shown as a blank card.
  function normalizeInstructionForPageGuideRules(rawForInstruction) {
    if (typeof rawForInstruction !== 'string') {
      return { text: '', error: 'page_guide needs instruction: the one thing the user should do, naming the control by the label they see.' };
    }
    const textForInstruction = rawForInstruction.replace(/\s+/g, ' ').trim();
    if (!textForInstruction) {
      return { text: '', error: 'page_guide needs instruction: the one thing the user should do, naming the control by the label they see.' };
    }
    if (textForInstruction.length > LIMITS_FOR_PAGE_GUIDE_RULES.instruction) {
      return {
        text: '',
        error: 'instruction is ' + textForInstruction.length + ' characters, over the ' + LIMITS_FOR_PAGE_GUIDE_RULES.instruction +
          ' allowed. Give one step per call; the user ticks each one off with Done.'
      };
    }
    return { text: textForInstruction, error: '' };
  }

  // 'textbox "Password"', 'button', or '' when there is nothing to name.
  function targetLabelForPageGuideRules(roleForLabel, nameForLabel) {
    const roleTextForLabel = clipForPageGuideRules(roleForLabel, 30);
    const nameTextForLabel = clipForPageGuideRules(nameForLabel, 80);
    if (!roleTextForLabel && !nameTextForLabel) return '';
    if (!nameTextForLabel) return roleTextForLabel;
    return clipForPageGuideRules((roleTextForLabel || 'control') + ' "' + nameTextForLabel + '"', LIMITS_FOR_PAGE_GUIDE_RULES.target);
  }

  // A page reading: { url, title, dialogs: [name] }.
  function normalizeVitalsForPageGuideRules(rawForVitals) {
    const safeForVitals = rawForVitals && typeof rawForVitals === 'object' ? rawForVitals : {};
    const dialogsForVitals = Array.isArray(safeForVitals.dialogs) ? safeForVitals.dialogs : [];
    return {
      url: clipUrlForPageGuideRules(safeForVitals.url),
      title: clipForPageGuideRules(safeForVitals.title, LIMITS_FOR_PAGE_GUIDE_RULES.title),
      dialogs: dialogsForVitals
        .map(function (dialogForVitals) { return clipForPageGuideRules(dialogForVitals, LIMITS_FOR_PAGE_GUIDE_RULES.dialog); })
        .filter(Boolean)
        .slice(0, 10)
    };
  }

  // The names in `from` that `minus` does not account for, counting repeats: two open dialogs named
  // "Confirm" against one before is one opened.
  function multisetMinusForPageGuideRules(fromForMinus, minusForMinus) {
    const remainingForMinus = minusForMinus.slice();
    const outForMinus = [];
    fromForMinus.forEach(function (nameForMinus) {
      const indexForMinus = remainingForMinus.indexOf(nameForMinus);
      if (indexForMinus !== -1) remainingForMinus.splice(indexForMinus, 1);
      else outForMinus.push(nameForMinus);
    });
    return outForMinus;
  }

  function normalizeNameListForPageGuideRules(rawForList) {
    return (Array.isArray(rawForList) ? rawForList : [])
      .map(function (nameForList) { return clipForPageGuideRules(nameForList, LIMITS_FOR_PAGE_GUIDE_RULES.dialog); })
      .filter(Boolean)
      .slice(0, LIMITS_FOR_PAGE_GUIDE_RULES.dialogs);
  }

  // [{ role, label }], at most the last LIMITS.clicks. A control's role and visible label only: the
  // tab never reads a field's value or a text area's content for a label.
  function normalizeClicksForPageGuideRules(rawForClicks) {
    return (Array.isArray(rawForClicks) ? rawForClicks : [])
      .map(function (clickForNormalize) {
        const safeForClick = clickForNormalize && typeof clickForNormalize === 'object' ? clickForNormalize : {};
        return {
          role: clipForPageGuideRules(safeForClick.role, 30),
          label: clipForPageGuideRules(safeForClick.label, LIMITS_FOR_PAGE_GUIDE_RULES.clickLabel)
        };
      })
      .filter(function (clickForFilter) { return clickForFilter.role || clickForFilter.label; })
      .slice(-LIMITS_FOR_PAGE_GUIDE_RULES.clicks);
  }

  // The stored shape, or null when raw is not a guided step's record. Every writer and both
  // message copiers go through this, so a record reads the same wherever it was loaded.
  function normalizeGuideStepForPageGuideRules(rawForStep) {
    if (!rawForStep || typeof rawForStep !== 'object' || Array.isArray(rawForStep)) return null;
    const howForStep = String(rawForStep.how || '');
    if (!HOW_VALUES_FOR_PAGE_GUIDE_RULES[howForStep]) return null;
    const targetNowRawForStep = String(rawForStep.targetNow || 'none');
    const fieldNowRawForStep = String(rawForStep.fieldNow || '');
    const secondsRawForStep = Math.round(Number(rawForStep.seconds));
    return {
      how: howForStep,
      instruction: clipForPageGuideRules(rawForStep.instruction, LIMITS_FOR_PAGE_GUIDE_RULES.instruction),
      target: clipForPageGuideRules(rawForStep.target, LIMITS_FOR_PAGE_GUIDE_RULES.target),
      seconds: Number.isFinite(secondsRawForStep) ? Math.min(Math.max(secondsRawForStep, 0), LIMITS_FOR_PAGE_GUIDE_RULES.seconds) : 0,
      urlBefore: clipUrlForPageGuideRules(rawForStep.urlBefore),
      urlAfter: clipUrlForPageGuideRules(rawForStep.urlAfter),
      titleBefore: clipForPageGuideRules(rawForStep.titleBefore, LIMITS_FOR_PAGE_GUIDE_RULES.title),
      titleAfter: clipForPageGuideRules(rawForStep.titleAfter, LIMITS_FOR_PAGE_GUIDE_RULES.title),
      targetNow: TARGET_NOW_VALUES_FOR_PAGE_GUIDE_RULES[targetNowRawForStep] ? targetNowRawForStep : 'none',
      fieldNow: FIELD_NOW_VALUES_FOR_PAGE_GUIDE_RULES[fieldNowRawForStep] ? fieldNowRawForStep : '',
      dialogsOpened: normalizeNameListForPageGuideRules(rawForStep.dialogsOpened),
      dialogsClosed: normalizeNameListForPageGuideRules(rawForStep.dialogsClosed),
      // The page that ended the step is in a tab the step's click opened, not the tab it showed in.
      newTab: howForStep === 'navigated' && rawForStep.newTab === true,
      // What the user clicked while a step with no control to point at showed, oldest first.
      clicks: normalizeClicksForPageGuideRules(rawForStep.clicks)
    };
  }

  // input: { how, instruction, target, before, after, targetNow, fieldNow, startedAt, endedAt,
  // newTab, clicks }, before and after being page readings. Returns the stored record, or null for an unknown how.
  function buildGuideStepForPageGuideRules(inputForBuild) {
    const safeForBuild = inputForBuild && typeof inputForBuild === 'object' ? inputForBuild : {};
    const beforeForBuild = normalizeVitalsForPageGuideRules(safeForBuild.before);
    const afterForBuild = normalizeVitalsForPageGuideRules(safeForBuild.after);
    const startedAtForBuild = Number(safeForBuild.startedAt);
    const endedAtForBuild = Number(safeForBuild.endedAt);
    const secondsForBuild = Number.isFinite(startedAtForBuild) && Number.isFinite(endedAtForBuild)
      ? (endedAtForBuild - startedAtForBuild) / 1000
      : 0;
    return normalizeGuideStepForPageGuideRules({
      how: safeForBuild.how,
      instruction: safeForBuild.instruction,
      target: safeForBuild.target,
      seconds: secondsForBuild,
      urlBefore: beforeForBuild.url,
      urlAfter: afterForBuild.url,
      titleBefore: beforeForBuild.title,
      titleAfter: afterForBuild.title,
      targetNow: safeForBuild.targetNow,
      fieldNow: safeForBuild.fieldNow,
      dialogsOpened: multisetMinusForPageGuideRules(afterForBuild.dialogs, beforeForBuild.dialogs),
      dialogsClosed: multisetMinusForPageGuideRules(beforeForBuild.dialogs, afterForBuild.dialogs),
      newTab: safeForBuild.newTab === true,
      clicks: safeForBuild.clicks
    });
  }

  // The address without its query and fragment, which can carry a sign-in code or a session token
  // straight after a login. Whether they changed is still reported, just not what they hold.
  function addressWithoutQueryForPageGuideRules(urlForAddress) {
    const textForAddress = String(urlForAddress || '');
    const cutForAddress = textForAddress.search(/[?#]/);
    return cutForAddress === -1 ? textForAddress : textForAddress.slice(0, cutForAddress);
  }

  function quotedForPageGuideRules(textForQuote) {
    return '"' + String(textForQuote).replace(/"/g, '”') + '"';
  }

  function secondsTextForPageGuideRules(secondsForText) {
    if (secondsForText < 90) return secondsForText + (secondsForText === 1 ? ' second' : ' seconds');
    const minutesForText = Math.round(secondsForText / 60);
    return minutesForText + (minutesForText === 1 ? ' minute' : ' minutes');
  }

  // 'button "Menu"', or the role alone for a control with no label.
  function clickTextForPageGuideRules(clickForText) {
    if (!clickForText.label) return clickForText.role;
    return (clickForText.role || 'control') + ' ' + quotedForPageGuideRules(clickForText.label);
  }

  function fieldNowTextForPageGuideRules(fieldNowForText) {
    if (fieldNowForText === 'filled') return ', now filled in';
    if (fieldNowForText === 'empty') return ', now empty';
    if (fieldNowForText === 'checked') return ', now checked';
    if (fieldNowForText === 'unchecked') return ', now not checked';
    return '';
  }

  // The note the agent loop appends to the reply that ended a step. '' when the message carries no
  // step. Deterministic: the same record always gives the same text.
  function noteForGuideStepForPageGuideRules(rawForNote) {
    const stepForNote = normalizeGuideStepForPageGuideRules(rawForNote);
    if (!stepForNote) return '';
    const linesForNote = [];
    if (stepForNote.instruction) linesForNote.push('You asked the user to: ' + stepForNote.instruction);
    const durationForNote = secondsTextForPageGuideRules(stepForNote.seconds);
    if (stepForNote.how === 'done') {
      linesForNote.push('The step ended when they pressed Done on the page, after ' + durationForNote + '.');
    } else if (stepForNote.how === 'clicked') {
      linesForNote.push('The step ended when they clicked the control you pointed at, ' + durationForNote + ' after it appeared.');
    } else if (stepForNote.how === 'message') {
      linesForNote.push('The step ended when they sent the message above, ' + durationForNote + ' after it appeared.');
    } else if (stepForNote.newTab) {
      linesForNote.push('The step ended when their click opened a page in a new tab, ' + durationForNote + ' after it appeared. That tab is the one your page tools act on now.');
    } else {
      linesForNote.push('The step ended when the page loaded a new document, ' + durationForNote + ' after it appeared. They did not press Done.');
    }

    const beforeAddressForNote = addressWithoutQueryForPageGuideRules(stepForNote.urlBefore);
    const afterAddressForNote = addressWithoutQueryForPageGuideRules(stepForNote.urlAfter);
    if (stepForNote.urlBefore === stepForNote.urlAfter) {
      if (afterAddressForNote) linesForNote.push('Address: unchanged (' + afterAddressForNote + ').');
    } else if (beforeAddressForNote === afterAddressForNote) {
      linesForNote.push('Address: same page (' + afterAddressForNote + '), with a different query or fragment.');
    } else {
      linesForNote.push('Address: changed from ' + (beforeAddressForNote || 'unknown') + ' to ' + (afterAddressForNote || 'unknown') + '.');
    }
    if (stepForNote.titleBefore !== stepForNote.titleAfter) {
      linesForNote.push('Title: changed from ' + quotedForPageGuideRules(stepForNote.titleBefore) + ' to ' + quotedForPageGuideRules(stepForNote.titleAfter) + '.');
    }

    if (stepForNote.target) {
      const targetLeadForNote = 'The control you pointed at (' + stepForNote.target + '): ';
      if (stepForNote.how === 'navigated') {
        linesForNote.push(targetLeadForNote + 'left with the old page.');
      } else if (stepForNote.targetNow === 'gone') {
        linesForNote.push(targetLeadForNote + 'no longer on the page.');
      } else if (stepForNote.targetNow === 'hidden') {
        linesForNote.push(targetLeadForNote + 'still in the page but hidden.');
      } else if (stepForNote.targetNow === 'changed') {
        linesForNote.push(targetLeadForNote + 'still there and changed' + fieldNowTextForPageGuideRules(stepForNote.fieldNow) + '.');
      } else if (stepForNote.targetNow === 'same') {
        linesForNote.push(targetLeadForNote + 'still there, unchanged' + fieldNowTextForPageGuideRules(stepForNote.fieldNow) + '.');
      }
    }
    if (stepForNote.dialogsOpened.length) {
      linesForNote.push('Opened since you pointed: ' + stepForNote.dialogsOpened.map(quotedForPageGuideRules).join(', ') + '.');
    }
    if (stepForNote.dialogsClosed.length) {
      linesForNote.push('Closed since you pointed: ' + stepForNote.dialogsClosed.map(quotedForPageGuideRules).join(', ') + '.');
    }
    if (stepForNote.clicks.length) {
      linesForNote.push('Controls they clicked while the step showed (at most the last ' + LIMITS_FOR_PAGE_GUIDE_RULES.clicks + ', oldest first): ' +
        stepForNote.clicks.map(clickTextForPageGuideRules).join(', ') + '.');
      linesForNote.push('This compares the page when you pointed with the page when the step ended, and names what they clicked but not what they typed, so check the page before you go on.');
    } else {
      // Unchanged from before clicks were recorded, so a record without them reads as it always did.
      linesForNote.push('This compares the page when you pointed with the page when the step ended. It does not show what the user did, so check the page before you go on.');
    }
    return '<guide_step_result how="' + stepForNote.how + '">\n' + linesForNote.join('\n') + '\n</guide_step_result>';
  }

  // The reply the loop saves when page_guide ends a run: the instruction, then how to answer. It is
  // a model turn in every later request, so it is built from the call and the run's mode alone. With
  // Guide me on, a walkthrough is many steps and the card says how to answer, so the reply is the
  // instruction alone.
  function closingReplyForPageGuideRules(instructionForReply, optionsForReply) {
    const textForReply = clipForPageGuideRules(instructionForReply, LIMITS_FOR_PAGE_GUIDE_RULES.instruction);
    if (optionsForReply && optionsForReply.guideMe === true) return textForReply;
    return textForReply + '\n\nPress **Done** on the page when you have finished. If something looks different or you get stuck, tell me here.';
  }

  // Added to every user message saved with Guide me on (the chat's switch), in every request, like
  // the Deep research instructions. A hook refuses page and tab actions in such a run, so this says
  // how to teach rather than what is allowed.
  const GUIDE_ME_NOTE_FOR_PAGE_GUIDE_RULES = '<guide_me>\n' +
    'The user turned on Guide me. They want to learn to do this themselves, so do not act on the page or change tabs; those calls are refused.\n' +
    'Show one step at a time with page_guide. Name the control as the user sees it, then add one short sentence on what it is for.\n' +
    'A click on the control you point at ends the step by itself. For a field, the user types and presses Done.\n' +
    'Before each step, read how the last one ended, and look at the page only as far as you need (page_observe with name_filter or within).\n' +
    'If two looks have not found the control for certain, show the step without a ref and say what to look for and where. The user finds it faster than more searching, and the result names what they clicked. Never point at a control you are unsure of.\n' +
    'When the task is done, say so and recap the path in a few lines. If the user asks you to do it for them, tell them to turn off Guide me in the + menu first.\n' +
    '</guide_me>';

  function guideMeNoteForPageGuideRules() {
    return GUIDE_ME_NOTE_FOR_PAGE_GUIDE_RULES;
  }

  nsForPageGuideRules.pageGuideRules = {
    LIMITS: LIMITS_FOR_PAGE_GUIDE_RULES,
    normalizeInstruction: normalizeInstructionForPageGuideRules,
    targetLabel: targetLabelForPageGuideRules,
    normalizeVitals: normalizeVitalsForPageGuideRules,
    normalizeClicks: normalizeClicksForPageGuideRules,
    buildGuideStep: buildGuideStepForPageGuideRules,
    normalizeGuideStep: normalizeGuideStepForPageGuideRules,
    noteForGuideStep: noteForGuideStepForPageGuideRules,
    closingReply: closingReplyForPageGuideRules,
    guideMeNote: guideMeNoteForPageGuideRules
  };
  globalScopeForPageGuideRules.ABChatAgent = nsForPageGuideRules;

  if (typeof module === 'object' && module && module.exports) {
    module.exports = nsForPageGuideRules.pageGuideRules;
  }
})();
