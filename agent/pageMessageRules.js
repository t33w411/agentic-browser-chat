// What page_act tells the model the page said after an action: text that appeared and is not a
// control. The action's result lists controls, dialogs and what became of the acted control, and
// until this module it said nothing about a "Saved" toast, an "Enter a valid email" line under a
// field, or a "No results" line after a search. The code had already read some of that text, to
// decide that "the page reacted", and dropped it. A person sees those lines at once; the model was
// told only that something changed.
//
// The tab reads the page (agent/toolExec.js) and hands plain text here, so the rules that decide
// what counts as new, what is a duplicate and how much is sent can be tested in Node. Nothing here
// touches the DOM or chrome.*, and the CommonJS tail is inert in the browser.
(function () {
  const globalScopeForPageMessages = globalThis;
  const nsForPageMessages = globalScopeForPageMessages.ABChatAgent || {};

  // Elements whose text is a message from the page rather than content: live regions, alerts and
  // the class names sites give toasts, inline errors and empty states. "message" and "banner" are
  // left out on purpose: a chat page's every message bubble and a site's permanent banner match
  // them, and the before/after comparison would still report each new bubble.
  const MESSAGE_SELECTOR_FOR_PAGE_MESSAGES = [
    '[role="alert"]', '[role="status"]',
    '[aria-live="assertive"]', '[aria-live="polite"]', 'output',
    '[class*="toast" i]', '[class*="snackbar" i]', '[class*="notification" i]', '[class*="flash" i]',
    '[class*="error" i]', '[class*="invalid" i]', '[class*="alert" i]', '[class*="feedback" i]',
    '[class*="helper-text" i]', '[class*="helpertext" i]', '[class*="empty-state" i]', '[class*="emptystate" i]',
    '[class*="no-results" i]', '[class*="noresults" i]', '[class*="no-result" i]'
  ].join(',');

  const LIMITS_FOR_PAGE_MESSAGES = Object.freeze({
    // Elements read per scan, so a page with thousands of matching nodes costs a bounded amount.
    scanNodes: 300,
    // Text longer than this is a container (a whole form marked has-error), not a message.
    maxNodeChars: 300,
    textChars: 200,
    // Messages sent with one result, field errors first.
    messages: 6,
    fieldErrors: 6,
    // Fields marked invalid that one scan reads.
    invalidFields: 50,
    // Elements the watch that runs during the action records.
    watched: 30
  });

  function normalizeTextForPageMessages(rawForNormalize) {
    const text = String(rawForNormalize == null ? '' : rawForNormalize).replace(/\s+/g, ' ').trim();
    if (text.length <= LIMITS_FOR_PAGE_MESSAGES.textChars) return text;
    return text.slice(0, LIMITS_FOR_PAGE_MESSAGES.textChars - 3).trimEnd() + '...';
  }

  function keyForPageMessages(textForKey) {
    return String(textForKey || '').toLowerCase();
  }

  // Keeps the longer of two texts when one holds the other: a toast and the span inside it both
  // match the selector, and the model needs the line once.
  function dropContainedForPageMessages(entriesForDrop) {
    const kept = [];
    entriesForDrop.forEach(function (entry) {
      const key = keyForPageMessages(entry.text);
      for (let i = 0; i < kept.length; i++) {
        const keptKey = keyForPageMessages(kept[i].text);
        if (keptKey.indexOf(key) !== -1) return;
        if (key.indexOf(keptKey) !== -1) {
          kept[i] = entry;
          return;
        }
      }
      kept.push(entry);
    });
    // A longer text can replace two shorter ones that each matched it.
    return kept.filter(function (entry, index) {
      return kept.findIndex(function (other) { return keyForPageMessages(other.text) === keyForPageMessages(entry.text); }) === index;
    });
  }

  // Message texts present after the action, or seen while it ran, that were not there before.
  // before and after are the texts one scan read; seen is what the watch recorded as it appeared,
  // which catches a toast that came and went inside the settle window. A text seen but gone by the
  // end is marked gone, since the model can no longer find it on the page. Counting is by
  // occurrence, so a second identical toast after the action is still new.
  function appearedForPageMessages(beforeForAppeared, afterForAppeared, seenForAppeared) {
    const remaining = Object.create(null);
    (Array.isArray(beforeForAppeared) ? beforeForAppeared : []).forEach(function (raw) {
      const text = normalizeTextForPageMessages(raw);
      if (!text) return;
      const key = keyForPageMessages(text);
      remaining[key] = (remaining[key] || 0) + 1;
    });
    const out = [];
    const afterKeys = Object.create(null);
    (Array.isArray(afterForAppeared) ? afterForAppeared : []).forEach(function (raw) {
      const text = normalizeTextForPageMessages(raw);
      if (!text) return;
      const key = keyForPageMessages(text);
      afterKeys[key] = true;
      if (remaining[key] > 0) {
        remaining[key] -= 1;
        return;
      }
      out.push({ text: text });
    });
    (Array.isArray(seenForAppeared) ? seenForAppeared : []).forEach(function (raw) {
      const text = normalizeTextForPageMessages(raw);
      if (!text) return;
      const key = keyForPageMessages(text);
      if (afterKeys[key]) return;
      if (remaining[key] > 0) return;
      afterKeys[key] = true;
      out.push({ text: text, gone: true });
    });
    return dropPastCountsForPageMessages(dropContainedForPageMessages(out));
  }

  // A gone text that differs from one still shown only in its numbers ("3 selected" against
  // "9 selected", "Uploading 40%" against "Uploading 100%") is an earlier state of that line, and
  // is dropped. A click_each on Gmail listed "3 selected" to "6 selected" as gone, five entries
  // for one counter. Gone texts with no shown counterpart all stay, since two "Order 12 saved"
  // and "Order 13 saved" toasts can be two separate messages.
  function countTemplateForPageMessages(textForTemplate) {
    const key = keyForPageMessages(textForTemplate);
    const template = key.replace(/\d+(?:[.,:]\d+)*/g, '#');
    return template === key ? '' : template;
  }

  function dropPastCountsForPageMessages(entriesForCounts) {
    const shownTemplates = Object.create(null);
    entriesForCounts.forEach(function (entry) {
      if (entry.gone) return;
      const template = countTemplateForPageMessages(entry.text);
      if (template) shownTemplates[template] = true;
    });
    return entriesForCounts.filter(function (entry) {
      if (!entry.gone) return true;
      const template = countTemplateForPageMessages(entry.text);
      return !(template && shownTemplates[template]);
    });
  }

  // Fields whose error is new or has changed. before and after: [{ id, field, ref, message }],
  // where id is the tab's own number for the element. A field that was already showing the same
  // error before the action is left out, so a form that loads with errors does not repeat them on
  // every click.
  function fieldErrorsForPageMessages(beforeForErrors, afterForErrors) {
    const previous = Object.create(null);
    (Array.isArray(beforeForErrors) ? beforeForErrors : []).forEach(function (entry) {
      if (entry && entry.id != null) previous[String(entry.id)] = normalizeTextForPageMessages(entry.message);
    });
    const out = [];
    (Array.isArray(afterForErrors) ? afterForErrors : []).forEach(function (entry) {
      if (!entry || entry.id == null) return;
      const message = normalizeTextForPageMessages(entry.message);
      const key = String(entry.id);
      if (key in previous && previous[key] === message) return;
      const item = { text: message || 'This field is marked invalid.' };
      const field = normalizeTextForPageMessages(entry.field);
      if (field) item.field = field;
      if (Number.isInteger(entry.ref) && entry.ref > 0) item.ref = entry.ref;
      if (entry.browser === true) item.browser = true;
      out.push(item);
    });
    return out.slice(0, LIMITS_FOR_PAGE_MESSAGES.fieldErrors);
  }

  // A click on a form's submit control, or Enter or Space pressed in a form. When the browser
  // refuses such a submit, its own bubble names the first bad field, and the bubble is not in the
  // DOM, so only then are the form's invalid fields read and reported.
  function isSubmitAttemptForPageMessages(attemptForCheck) {
    const attempt = attemptForCheck || {};
    if (!attempt.inForm || attempt.formNoValidate) return false;
    if (attempt.action === 'click') return attempt.isSubmitControl === true;
    if (attempt.action === 'press') {
      const parts = String(attempt.keys || '').split('+').map(function (part) { return part.trim().toLowerCase(); }).filter(Boolean);
      return parts.length > 0 && parts[parts.length - 1] === 'enter';
    }
    return false;
  }

  // The result's messages field: field errors first, since they say what to fix, then the rest.
  // A message that repeats a field error's text is dropped. Returns null when there is nothing.
  function messagesForPageMessages(appearedForMerge, fieldErrorsForMerge) {
    const errors = Array.isArray(fieldErrorsForMerge) ? fieldErrorsForMerge : [];
    const errorKeys = errors.map(function (entry) { return keyForPageMessages(entry.text); });
    const rest = (Array.isArray(appearedForMerge) ? appearedForMerge : []).filter(function (entry) {
      const key = keyForPageMessages(entry.text);
      return !errorKeys.some(function (errorKey) { return errorKey && key.indexOf(errorKey) !== -1 && key.length <= errorKey.length + 40; });
    });
    const merged = errors.concat(rest).slice(0, LIMITS_FOR_PAGE_MESSAGES.messages);
    return merged.length ? merged : null;
  }

  nsForPageMessages.pageMessageRules = {
    SELECTOR: MESSAGE_SELECTOR_FOR_PAGE_MESSAGES,
    LIMITS: LIMITS_FOR_PAGE_MESSAGES,
    normalize: normalizeTextForPageMessages,
    appeared: appearedForPageMessages,
    fieldErrors: fieldErrorsForPageMessages,
    isSubmitAttempt: isSubmitAttemptForPageMessages,
    messages: messagesForPageMessages
  };
  globalScopeForPageMessages.ABChatAgent = nsForPageMessages;

  if (typeof module === 'object' && module && module.exports) {
    module.exports = nsForPageMessages.pageMessageRules;
  }
})();
