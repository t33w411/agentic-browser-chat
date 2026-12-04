// web_fetch's decisions about a page it could not read: when it counts as not read, and when the
// tool loads it once more in a background tab with its scripts run.
//
// - A fetched page runs no scripts, so a page its scripts build (a single-page app shell) comes back
//   with almost no text. So does a sign-in or bot wall and a redirect page. Under THIN_PAGE_TEXT_CHARS
//   of text the page was not read, and the tool says so with an error instead of an empty success,
//   which the model reads as "the page does not say this". The research floor and the Sources list
//   count only successful reads, so a page like that no longer counts as read.
// - A thin page, and a 401, 403, 429 or 503, is loaded once in a background tab, which runs its
//   scripts with the user's cookies and sign-ins. That is only done for a URL the user typed (or the
//   page they were on when they sent it) or one a web_search returned. A URL that appeared only in
//   page text the agent read could have been planted there, so it gets a note saying how to open it
//   on purpose instead.
// - Only a plain GET is retried. A tab cannot send a body or custom headers, and a content that
//   already came from a tab would come back the same.
// - A page read in a tab has already been through the live page's flattener and is used as it is,
//   with its links made absolute (absoluteLinks). The site's frame (header, navigation, footer,
//   sidebars) is left out of the count, which the fetch flattener drops and a tab's text keeps.
//
// Pure: no DOM, no chrome.*. Loaded by the offscreen document before agent/toolExec.js, and required
// by tests/webFetchRules.test.js.
(function () {
  const globalScopeForWebFetchRules = globalThis;
  const nsForWebFetchRules = globalScopeForWebFetchRules.ABChatAgent || {};

  const THIN_PAGE_TEXT_CHARS_FOR_WEB_FETCH_RULES = 200;
  // A bot check, a rate limit, and a page that needs the user's sign-in, which a real browser often
  // gets past. 404 and 410 mean the page is not there, so a tab would show the same.
  const TAB_RETRY_STATUSES_FOR_WEB_FETCH_RULES = [401, 403, 429, 503];

  // A nav, header, footer or aside holding no other of its kind, so nested ones go innermost first.
  const FRAME_BLOCK_PATTERN_FOR_WEB_FETCH_RULES = /<(nav|header|footer|aside)\b[^>]*>(?:(?!<\1\b)[\s\S])*?<\/\1>/gi;
  const FRAME_BLOCK_MAX_PASSES_FOR_WEB_FETCH_RULES = 20;

  function withoutFrameBlocksForWebFetchRules(textForFrame) {
    let outForFrame = textForFrame;
    for (let passForFrame = 0; passForFrame < FRAME_BLOCK_MAX_PASSES_FOR_WEB_FETCH_RULES; passForFrame++) {
      const nextForFrame = outForFrame.replace(FRAME_BLOCK_PATTERN_FOR_WEB_FETCH_RULES, ' ');
      if (nextForFrame === outForFrame) break;
      outForFrame = nextForFrame;
    }
    return outForFrame;
  }

  // The text a flattened page holds, in characters: the part after its "Page URL:" header, without
  // tags, comments or runs of whitespace, an entity counted as one character. An image's alt text
  // counts, so a page of described pictures is not taken for an empty one. The site's frame does not
  // count: a tab whose page drew only its header and footer (the content failed to load, or sits
  // behind a sign-in) was not read, though the frame alone can hold hundreds of characters of links.
  function pageTextCharsForWebFetchRules(flattenedForChars) {
    let textForChars = String(flattenedForChars == null ? '' : flattenedForChars);
    const urlLineAtForChars = textForChars.indexOf('\nPage URL: ');
    if (urlLineAtForChars !== -1) {
      const bodyAtForChars = textForChars.indexOf('\n\n', urlLineAtForChars);
      textForChars = bodyAtForChars === -1 ? '' : textForChars.slice(bodyAtForChars + 2);
    }
    return withoutFrameBlocksForWebFetchRules(textForChars)
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<img_\w+\b[^>]*?\balt="([^"]*)"[^>]*>/gi, ' $1 ')
      .replace(/<[^>]*>/g, ' ')
      .replace(/&(?:#\d+|#x[0-9a-f]+|[a-z][a-z0-9]*);/gi, 'x')
      .replace(/\s+/g, ' ')
      .trim()
      .length;
  }

  function decodeAttrForWebFetchRules(valueForDecode) {
    return valueForDecode.replace(/&quot;/g, '"').replace(/&#39;/g, '\'').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  }

  // A page read in a tab keeps its links as the page wrote them, and a link to its own site as a
  // path. The fetch flattener makes every link absolute, and only an absolute one is any use to the
  // summarizer or the model, so each href and action is resolved against the text's "Page URL:" line,
  // or fallbackUrl without one. Only attributes inside tags change: a code sample's "&lt;a href=" is
  // text. An anchor (#...) and a link with a scheme (mailto:, javascript:) stay as they are.
  function absoluteLinksForWebFetchRules(flattenedForLinks, fallbackUrlForLinks) {
    const textForLinks = String(flattenedForLinks == null ? '' : flattenedForLinks);
    const urlLineForLinks = textForLinks.match(/\nPage URL: ([^\n]*)/);
    const baseForLinks = (urlLineForLinks && urlLineForLinks[1].trim()) || String(fallbackUrlForLinks || '');
    try {
      new URL(baseForLinks);
    } catch (errForBase) {
      return textForLinks;
    }
    return textForLinks.replace(/<[a-z][a-z0-9_-]*\s[^<>]*>/gi, function (tagForLinks) {
      return tagForLinks.replace(/(\s(?:href|action)=")([^"]*)"/gi, function (wholeForLink, beforeForLink, valueForLink) {
        const rawForLink = decodeAttrForWebFetchRules(valueForLink);
        if (!rawForLink || rawForLink.charAt(0) === '#' || /^[a-z][a-z0-9+.-]*:/i.test(rawForLink)) return wholeForLink;
        let resolvedForLink;
        try {
          resolvedForLink = new URL(rawForLink, baseForLinks).href;
        } catch (errForLink) {
          return wholeForLink;
        }
        return beforeForLink + resolvedForLink.replace(/&/g, '&amp;').replace(/"/g, '&quot;') + '"';
      });
    });
  }

  function isThinForWebFetchRules(textCharsForThin) {
    return Number(textCharsForThin) < THIN_PAGE_TEXT_CHARS_FOR_WEB_FETCH_RULES;
  }

  // Why a fetch is worth loading in a background tab: 'status' for a refusal a browser may get past,
  // 'thin' for a page that gave almost no text, or '' for neither.
  function tabRetryReasonForWebFetchRules(fetchForReason) {
    const fetchedForReason = fetchForReason || {};
    if (String(fetchedForReason.method || 'GET').toUpperCase() !== 'GET') return '';
    if (fetchedForReason.hasHeaders || fetchedForReason.fromTab) return '';
    if (fetchedForReason.ok === false) {
      return TAB_RETRY_STATUSES_FOR_WEB_FETCH_RULES.indexOf(Number(fetchedForReason.status)) !== -1 ? 'status' : '';
    }
    if (!fetchedForReason.isHtml) return '';
    return isThinForWebFetchRules(fetchedForReason.textChars) ? 'thin' : '';
  }

  function textOfContentForWebFetchRules(contentForText) {
    if (typeof contentForText === 'string') return contentForText;
    if (!Array.isArray(contentForText)) return '';
    return contentForText
      .map(function (partForText) { return partForText && typeof partForText.text === 'string' ? partForText.text : ''; })
      .join('\n');
  }

  function decodeXmlAttrForWebFetchRules(valueForDecode) {
    return valueForDecode
      .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&apos;/g, "'")
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  }

  // The parts of a user turn the user wrote or was looking at: the typed message, and the address in
  // its <current_page> element. Attached context (a picked page part, a tab, a file, a note) is page
  // or file content, so a link inside it is not the user's. agent/contextBuilder.js puts the typed
  // text in <user_message> when anything else is in the turn, and sends it bare otherwise. A
  // compaction summary is a user message too, written by a model from the whole chat, so it is not.
  function userWrittenTextForWebFetchRules(contentForUser) {
    const textForUser = textOfContentForWebFetchRules(contentForUser);
    if (!textForUser || /^\s*<conversation_summary>/.test(textForUser)) return '';
    const partsForUser = [];
    const currentPageForUser = textForUser.match(/^\s*<current_page\b[^>]*\/>/);
    if (currentPageForUser) partsForUser.push(decodeXmlAttrForWebFetchRules(currentPageForUser[0]));
    const openAtForUser = textForUser.indexOf('<user_message>');
    if (openAtForUser !== -1) {
      const closeAtForUser = textForUser.lastIndexOf('</user_message>');
      partsForUser.push(textForUser.slice(openAtForUser + '<user_message>'.length, closeAtForUser > openAtForUser ? closeAtForUser : textForUser.length));
    } else if (textForUser.indexOf('<attached_context>') === -1) {
      partsForUser.push(currentPageForUser ? textForUser.slice(currentPageForUser.index + currentPageForUser[0].length) : textForUser);
    }
    return partsForUser.join('\n');
  }

  function escapeRegExpForWebFetchRules(valueForEscape) {
    return valueForEscape.replace(/[.*+?^${}()|[\]\\\/]/g, '\\$&');
  }

  // Patterns that find the URL as a whole address in text: as given, without its fragment, over
  // http, and without its scheme (as a user often types it). A longer address that starts with this
  // one is a different page, so the match must not run on into more of a path or a query.
  function urlPatternsForWebFetchRules(urlForPatterns) {
    const rawForPatterns = String(urlForPatterns || '').trim();
    if (!/^https?:\/\/[^\s]+$/i.test(rawForPatterns)) return [];
    const withoutHashForPatterns = rawForPatterns.replace(/#.*$/, '');
    const httpsForPatterns = withoutHashForPatterns.replace(/^http:\/\//i, 'https://');
    const variantsForPatterns = [
      rawForPatterns,
      withoutHashForPatterns,
      httpsForPatterns,
      'http://' + httpsForPatterns.slice('https://'.length),
      httpsForPatterns.slice('https://'.length)
    ];
    const seenForPatterns = {};
    return variantsForPatterns
      .filter(function (variantForPatterns) {
        if (!variantForPatterns || seenForPatterns[variantForPatterns]) return false;
        seenForPatterns[variantForPatterns] = true;
        return true;
      })
      .map(function (variantForPatterns) {
        return new RegExp('(?:^|[^A-Za-z0-9.\\-/])' + escapeRegExpForWebFetchRules(variantForPatterns) + '(?![A-Za-z0-9/?#&=%_~+\\-])', 'i');
      });
  }

  // Where the URL came from: 'user' when the user typed it or was on it, 'search' when a web_search
  // result holds it, '' otherwise. messages are the request's messages, as the tool context holds
  // them: assistant tool calls, tool results by tool_call_id, and the built user turns.
  function urlOriginForWebFetchRules(urlForOrigin, messagesForOrigin) {
    if (!Array.isArray(messagesForOrigin)) return '';
    const patternsForOrigin = urlPatternsForWebFetchRules(urlForOrigin);
    if (!patternsForOrigin.length) return '';
    const holdsUrlForOrigin = function (textForHolds) {
      if (!textForHolds) return false;
      return patternsForOrigin.some(function (patternForHolds) { return patternForHolds.test(textForHolds); });
    };
    const searchCallIdsForOrigin = {};
    let isFromUserForOrigin = false;
    messagesForOrigin.forEach(function (messageForOrigin) {
      if (!messageForOrigin) return;
      if (messageForOrigin.role === 'assistant' && Array.isArray(messageForOrigin.tool_calls)) {
        messageForOrigin.tool_calls.forEach(function (callForOrigin) {
          if (callForOrigin && callForOrigin.function && callForOrigin.function.name === 'web_search' && callForOrigin.id != null) {
            searchCallIdsForOrigin[String(callForOrigin.id)] = true;
          }
        });
      }
      if (!isFromUserForOrigin && messageForOrigin.role === 'user' && holdsUrlForOrigin(userWrittenTextForWebFetchRules(messageForOrigin.content))) {
        isFromUserForOrigin = true;
      }
    });
    if (isFromUserForOrigin) return 'user';
    const isFromSearchForOrigin = messagesForOrigin.some(function (messageForOrigin) {
      return Boolean(messageForOrigin) && messageForOrigin.role === 'tool'
        && searchCallIdsForOrigin[String(messageForOrigin.tool_call_id)] === true
        && holdsUrlForOrigin(textOfContentForWebFetchRules(messageForOrigin.content));
    });
    return isFromSearchForOrigin ? 'search' : '';
  }

  nsForWebFetchRules.webFetchRules = {
    THIN_PAGE_TEXT_CHARS: THIN_PAGE_TEXT_CHARS_FOR_WEB_FETCH_RULES,
    TAB_RETRY_STATUSES: TAB_RETRY_STATUSES_FOR_WEB_FETCH_RULES.slice(),
    pageTextChars: pageTextCharsForWebFetchRules,
    absoluteLinks: absoluteLinksForWebFetchRules,
    isThin: isThinForWebFetchRules,
    tabRetryReason: tabRetryReasonForWebFetchRules,
    userWrittenText: userWrittenTextForWebFetchRules,
    urlOrigin: urlOriginForWebFetchRules
  };
  globalScopeForWebFetchRules.ABChatAgent = nsForWebFetchRules;

  if (typeof module === 'object' && module && module.exports) {
    module.exports = nsForWebFetchRules.webFetchRules;
  }
})();
