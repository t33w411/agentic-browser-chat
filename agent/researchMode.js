// Deep research. The user turns it on for one message from the composer, and that user message is
// saved with research: true. The agent loop reads the flag from the latest user message rather
// than from the run's start parameters, so an edited and resent message keeps it.
//
// A research run differs from a normal one in four ways, all applied by offscreen/agentRun.js:
// the instructions below are added to each user message saved with research on, in every request
// (never saved, and never moved, so the prompt cache keeps matching older messages); the model may make
// several tool calls per step; web_search runs on the helper model from Settings
// (shared/secondaryModels.js), since a run makes several searches and each one is a model call;
// and until the run has made enough successful searches and page reads, each request sends
// tool_choice "required", so the model cannot write its final answer early. A Stop hook could only
// send the model back after its early answer had been saved and shown, which would leave two
// answers in the chat.
//
// Before its first search the model may ask the user a few questions with ask_research_questions,
// once per request. The call ends the run, and the reply that lists the questions is saved with
// researchQuestions: true. The loop then saves the user's next message with research: true and
// researchAnswer: true, so the answer runs the research, and its instructions say not to ask again.
// The first step stays forced, so asking is a tool call and the model still cannot answer early.
//
// Pure: no DOM and no chrome.*, so tests/researchMode.test.js requires it from Node.
(function () {
  const globalScopeForResearchMode = globalThis;
  const nsForResearchMode = globalScopeForResearchMode.ABChatAgent || {};

  // The floor the loop holds a research run to. The instructions ask for more than this; the floor
  // only stops a model that ignores them from answering after a few searches. The pages read must
  // come from at least MIN_READ_SITES sites, so more reads means more sources.
  const MIN_SEARCHES_FOR_RESEARCH_MODE = 6;
  const MIN_PAGE_READS_FOR_RESEARCH_MODE = 8;
  const MIN_READ_SITES_FOR_RESEARCH_MODE = 5;
  // Required rounds stop after this many, so a topic with few readable sources cannot hold the
  // run in a loop of failing calls. It is above the floor's 14 calls, so a model that makes one
  // call per step can still reach the floor.
  const MAX_REQUIRED_ROUNDS_FOR_RESEARCH_MODE = 20;
  // With this many failed searches and none that worked, searching is treated as broken (the free
  // model, no credit, an outage) and the model is no longer made to call tools.
  const BROKEN_SEARCH_FAILURES_FOR_RESEARCH_MODE = 2;
  // ask_research_questions takes at most this many questions, each at most this long.
  const MAX_QUESTIONS_FOR_RESEARCH_MODE = 4;
  const QUESTION_MAX_CHARS_FOR_RESEARCH_MODE = 300;

  function latestUserMessageIndexForResearchMode(messagesForIndex) {
    const listForIndex = Array.isArray(messagesForIndex) ? messagesForIndex : [];
    for (let iForIndex = listForIndex.length - 1; iForIndex >= 0; iForIndex--) {
      const messageForIndex = listForIndex[iForIndex];
      if (messageForIndex && messageForIndex.role === 'user' && !messageForIndex.systemNotice) return iForIndex;
    }
    return -1;
  }

  function isResearchRunForResearchMode(messagesForCheck) {
    const indexForCheck = latestUserMessageIndexForResearchMode(messagesForCheck);
    return indexForCheck >= 0 && messagesForCheck[indexForCheck].research === true;
  }

  function parseToolResultForResearchMode(contentForParse) {
    if (contentForParse && typeof contentForParse === 'object') return contentForParse;
    if (typeof contentForParse !== 'string' || !contentForParse.trim()) return null;
    try {
      const parsedForResult = JSON.parse(contentForParse);
      return parsedForResult && typeof parsedForResult === 'object' ? parsedForResult : null;
    } catch (parseErrorForResult) {
      return null;
    }
  }

  function parseToolArgsForResearchMode(argumentsForParse) {
    if (argumentsForParse && typeof argumentsForParse === 'object') return argumentsForParse;
    try {
      const parsedForArgs = JSON.parse(String(argumentsForParse || '{}'));
      return parsedForArgs && typeof parsedForArgs === 'object' ? parsedForArgs : {};
    } catch (parseErrorForArgs) {
      return {};
    }
  }

  // The site a page belongs to, for the distinct-site count: the host name without "www.". An
  // address that does not parse gives ''.
  function siteOfUrlForResearchMode(urlForSite) {
    const matchForSite = /^https?:\/\/([^/?#:]+)/i.exec(String(urlForSite || '').trim());
    if (!matchForSite) return '';
    return matchForSite[1].toLowerCase().replace(/^www\./, '');
  }

  // Counts what the run since the latest user message has actually done, from the saved tool
  // results rather than from anything the model says. A repeated query or URL counts once, so
  // the floor cannot be met by asking the same thing several times.
  function progressForResearchMode(messagesForProgress) {
    const listForProgress = Array.isArray(messagesForProgress) ? messagesForProgress : [];
    const startForProgress = latestUserMessageIndexForResearchMode(listForProgress);
    const callsByIdForProgress = {};
    const searchKeysForProgress = new Set();
    const readKeysForProgress = new Set();
    const readSitesForProgress = new Set();
    let failedSearchesForProgress = 0;
    if (startForProgress < 0) return { searches: 0, pageReads: 0, readSites: 0, failedSearches: 0 };

    for (let iForProgress = startForProgress + 1; iForProgress < listForProgress.length; iForProgress++) {
      const messageForProgress = listForProgress[iForProgress];
      if (!messageForProgress) continue;
      if (Array.isArray(messageForProgress.tool_calls)) {
        messageForProgress.tool_calls.forEach(function (callForProgress) {
          if (!callForProgress || callForProgress.id == null || !callForProgress.function) return;
          callsByIdForProgress[String(callForProgress.id)] = {
            name: String(callForProgress.function.name || ''),
            args: parseToolArgsForResearchMode(callForProgress.function.arguments)
          };
        });
        continue;
      }
      if (messageForProgress.role !== 'tool' || messageForProgress.tool_call_id == null) continue;
      const callForResult = callsByIdForProgress[String(messageForProgress.tool_call_id)];
      if (!callForResult) continue;
      if (callForResult.name !== 'web_search' && callForResult.name !== 'web_fetch') continue;
      const resultForProgress = parseToolResultForResearchMode(messageForProgress.content);
      const succeededForProgress = Boolean(resultForProgress) && resultForProgress.ok !== false && !resultForProgress.error;
      if (callForResult.name === 'web_search') {
        if (!succeededForProgress) {
          failedSearchesForProgress++;
          continue;
        }
        const queryKeyForProgress = String(callForResult.args.query || '').trim().toLowerCase().replace(/\s+/g, ' ');
        if (queryKeyForProgress) searchKeysForProgress.add(queryKeyForProgress);
      } else if (succeededForProgress) {
        const urlKeyForProgress = String(callForResult.args.url || '').trim().replace(/#.*$/, '');
        if (urlKeyForProgress) {
          readKeysForProgress.add(urlKeyForProgress);
          const siteForProgress = siteOfUrlForResearchMode(urlKeyForProgress);
          if (siteForProgress) readSitesForProgress.add(siteForProgress);
        }
      }
    }
    return {
      searches: searchKeysForProgress.size,
      pageReads: readKeysForProgress.size,
      readSites: readSitesForProgress.size,
      failedSearches: failedSearchesForProgress
    };
  }

  function shouldRequireToolCallForResearchMode(progressForGate, requiredRoundsForGate) {
    const statsForGate = progressForGate || {};
    if ((Number(requiredRoundsForGate) || 0) >= MAX_REQUIRED_ROUNDS_FOR_RESEARCH_MODE) return false;
    if ((statsForGate.searches || 0) === 0 && (statsForGate.failedSearches || 0) >= BROKEN_SEARCH_FAILURES_FOR_RESEARCH_MODE) return false;
    return (statsForGate.searches || 0) < MIN_SEARCHES_FOR_RESEARCH_MODE
      || (statsForGate.pageReads || 0) < MIN_PAGE_READS_FOR_RESEARCH_MODE
      || (statsForGate.readSites || 0) < MIN_READ_SITES_FOR_RESEARCH_MODE;
  }

  // Whether the run since the latest user message has called web_search or web_fetch, whether or
  // not the call worked. Once it has, the research has begun and it is too late to ask.
  function hasStartedResearchForResearchMode(messagesForStarted) {
    const listForStarted = Array.isArray(messagesForStarted) ? messagesForStarted : [];
    const startForStarted = latestUserMessageIndexForResearchMode(listForStarted);
    if (startForStarted < 0) return false;
    for (let iForStarted = startForStarted + 1; iForStarted < listForStarted.length; iForStarted++) {
      const messageForStarted = listForStarted[iForStarted];
      if (!messageForStarted || !Array.isArray(messageForStarted.tool_calls)) continue;
      const webCallForStarted = messageForStarted.tool_calls.some(function (callForStarted) {
        const nameForStarted = callForStarted && callForStarted.function ? callForStarted.function.name : '';
        return nameForStarted === 'web_search' || nameForStarted === 'web_fetch';
      });
      if (webCallForStarted) return true;
    }
    return false;
  }

  // Whether the latest user message answers questions the reply before it asked: the nearest
  // assistant message before it, other than a notice, was saved with researchQuestions: true.
  function isAnswerToQuestionsForResearchMode(messagesForAnswer) {
    const listForAnswer = Array.isArray(messagesForAnswer) ? messagesForAnswer : [];
    const latestForAnswer = latestUserMessageIndexForResearchMode(listForAnswer);
    for (let iForAnswer = latestForAnswer - 1; iForAnswer >= 0; iForAnswer--) {
      const messageForAnswer = listForAnswer[iForAnswer];
      if (!messageForAnswer || messageForAnswer.systemNotice || messageForAnswer.displayOnly) continue;
      if (messageForAnswer.role === 'tool') continue;
      if (messageForAnswer.role === 'user') return false;
      if (messageForAnswer.role === 'assistant') return messageForAnswer.researchQuestions === true;
    }
    return false;
  }

  // Whether the model may still ask: a research request that is not itself an answer, before the
  // run's first web call. The loop also requires that the run is a research run once Guide me is
  // taken into account.
  function canAskQuestionsForResearchMode(messagesForAsk) {
    const listForAsk = Array.isArray(messagesForAsk) ? messagesForAsk : [];
    const latestForAsk = latestUserMessageIndexForResearchMode(listForAsk);
    if (latestForAsk < 0 || listForAsk[latestForAsk].research !== true) return false;
    if (listForAsk[latestForAsk].researchAnswer === true) return false;
    return !hasStartedResearchForResearchMode(listForAsk);
  }

  // A reply that reads as questions: a line, other than a heading, that ends in a question mark.
  // Used only for a research run whose provider refused the forced first step, where the model may
  // ask in plain text instead of calling ask_research_questions.
  function looksLikeQuestionsForResearchMode(textForLooks) {
    return String(textForLooks || '').split('\n').some(function (lineForLooks) {
      const trimmedForLooks = lineForLooks.trim();
      return Boolean(trimmedForLooks) && trimmedForLooks.charAt(0) !== '#' && /\?\s*\**\s*$/.test(trimmedForLooks);
    });
  }

  // The questions from ask_research_questions' arguments, or the reason they are refused.
  function normalizeQuestionsForResearchMode(questionsForNormalize) {
    if (!Array.isArray(questionsForNormalize)) {
      return { ok: false, error: 'questions must be a list of 1 to ' + MAX_QUESTIONS_FOR_RESEARCH_MODE + ' questions.' };
    }
    const cleanForNormalize = questionsForNormalize
      .map(function (questionForNormalize) {
        return typeof questionForNormalize === 'string' ? questionForNormalize.replace(/\s+/g, ' ').trim() : '';
      })
      .filter(Boolean);
    if (cleanForNormalize.length === 0) {
      return { ok: false, error: 'questions is empty. Ask 1 to ' + MAX_QUESTIONS_FOR_RESEARCH_MODE + ' questions, or start researching without asking.' };
    }
    if (cleanForNormalize.length > MAX_QUESTIONS_FOR_RESEARCH_MODE) {
      return { ok: false, error: 'At most ' + MAX_QUESTIONS_FOR_RESEARCH_MODE + ' questions. Keep the ones whose answers would change what you search for or how you write the answer.' };
    }
    const tooLongForNormalize = cleanForNormalize.findIndex(function (questionForLength) {
      return questionForLength.length > QUESTION_MAX_CHARS_FOR_RESEARCH_MODE;
    });
    if (tooLongForNormalize !== -1) {
      return { ok: false, error: 'questions[' + tooLongForNormalize + '] is over ' + QUESTION_MAX_CHARS_FOR_RESEARCH_MODE + ' characters. Ask each as one short sentence.' };
    }
    return { ok: true, questions: cleanForNormalize };
  }

  // The reply that ends a run which asked questions. Built from the questions alone, so it is the
  // same text in every later request.
  function questionsReplyForResearchMode(questionsForReply) {
    const listForReply = Array.isArray(questionsForReply) ? questionsForReply : [];
    const bodyForReply = listForReply.length === 1
      ? 'Before I start the research, one question:\n\n' + listForReply[0]
      : 'Before I start the research, a few questions:\n\n' + listForReply.map(function (questionForReply, indexForReply) {
          return (indexForReply + 1) + '. ' + questionForReply;
        }).join('\n');
    return bodyForReply + '\n\nAnswer what you can. For anything you leave out, I\'ll make a sensible assumption and say so in the answer.';
  }

  // Added to every user message saved with research: true, in every request; never saved with it.
  // answered is the message's researchAnswer field: the message answers questions the reply before
  // it asked, so the research is for the request before the questions, and there is no more asking.
  function instructionsForResearchMode(optionsForInstructions) {
    const answeredForInstructions = Boolean(optionsForInstructions && optionsForInstructions.answered === true);
    const openingForInstructions = answeredForInstructions
      ? 'This block comes from the app, not from the user. The user turned on Deep research for their request before your questions, and this message answers those questions. Research that request now, on the web, using these answers, before you answer, even if you think you already know the answer. This overrides the rules about answering from attached context or your own knowledge without a lookup: use attachments and your knowledge as a starting point, not as the answer.'
      : 'This block comes from the app, not from the user. The user turned on Deep research for this message, so research it on the web before you answer, even if you think you already know the answer. This overrides the rules about answering from attached context or your own knowledge without a lookup: use attachments and your knowledge as a starting point, not as the answer.';
    const askingForInstructions = answeredForInstructions
      ? [
          'The user has answered your questions, so do not ask more. Where something is still unclear, research the most likely reading and state that assumption in the answer.'
        ]
      : [
          'Before your first search, decide whether a good answer depends on something only the user can tell you: which of several readings of the request they mean, the scope, the time period or region, what the research is for, or the depth and form they want. If it does, call ask_research_questions with up to ' + MAX_QUESTIONS_FOR_RESEARCH_MODE + ' short questions, and call nothing else in that response. Ask only what would change what you search for or how you write the answer. Never write the questions as text; the tool shows them and waits for the answers.',
          'If the request is already specific enough to research well, do not ask: start researching. You can ask only before your first web_search or web_fetch, and only once. If you did not ask and something is still unclear, research the most likely reading and state that assumption in the answer.'
        ];
    return [
      '<research_mode>',
      openingForInstructions,
      '',
      '1. Work out what a complete answer needs: the sub-questions, the facts and figures, and which sources would be authoritative for them (official sites, primary documents, standards, peer-reviewed papers, established news outlets). If the question is about the current page, an open tab or the user\'s notes, read that first.',
      '2. Search with web_search from several angles: at least ' + MIN_SEARCHES_FOR_RESEARCH_MODE + ' distinct queries, usually 8 to 15. Vary the wording, name the primary source, add the year when recency matters, and look for criticism and limitations as well as support.',
      '3. Read the strongest sources with web_fetch: at least ' + MIN_PAGE_READS_FOR_RESEARCH_MODE + ' pages from at least ' + MIN_READ_SITES_FOR_RESEARCH_MODE + ' different sites, usually 10 to 20 pages. Give each call a prompt that names exactly what you need from that page, and a purpose that says which part of the answer it is for. Prefer a primary source to an article about it. A search summary is a lead to follow, not a source to cite.',
      '4. Search again for anything still missing, unclear or disputed.',
      '5. Check each figure, date and claim the answer depends on against a second independent source. Where sources disagree, say so, and say which you find more credible and why.',
      '',
      'You can make several web_search and web_fetch calls in one response when they do not depend on each other.'
    ].concat(askingForInstructions).concat([
      'The app will not accept a final answer until at least ' + MIN_SEARCHES_FOR_RESEARCH_MODE + ' searches and ' + MIN_PAGE_READS_FOR_RESEARCH_MODE + ' page reads from ' + MIN_READ_SITES_FOR_RESEARCH_MODE + ' different sites have succeeded, unless searching keeps failing.',
      '',
      'Then write the answer. Lead with the direct answer, then give the supporting detail under short headings. Cite inline with Markdown links to the pages you read, and end with a Sources list of those pages. Cite only pages that appeared in a tool result in this conversation. Say plainly what you could not verify.',
      'A search summary is another model\'s account of the search results and can be wrong. If a figure or claim in the answer rests only on a search summary, because no page you read with web_fetch states it, say so beside the claim, for example "(from a search summary; not checked against the source)".',
      '</research_mode>'
    ]).join('\n');
  }

  nsForResearchMode.researchMode = {
    MIN_SEARCHES: MIN_SEARCHES_FOR_RESEARCH_MODE,
    MIN_PAGE_READS: MIN_PAGE_READS_FOR_RESEARCH_MODE,
    MIN_READ_SITES: MIN_READ_SITES_FOR_RESEARCH_MODE,
    MAX_REQUIRED_ROUNDS: MAX_REQUIRED_ROUNDS_FOR_RESEARCH_MODE,
    BROKEN_SEARCH_FAILURES: BROKEN_SEARCH_FAILURES_FOR_RESEARCH_MODE,
    MAX_QUESTIONS: MAX_QUESTIONS_FOR_RESEARCH_MODE,
    QUESTION_MAX_CHARS: QUESTION_MAX_CHARS_FOR_RESEARCH_MODE,
    latestUserMessageIndex: latestUserMessageIndexForResearchMode,
    isResearchRun: isResearchRunForResearchMode,
    progress: progressForResearchMode,
    shouldRequireToolCall: shouldRequireToolCallForResearchMode,
    hasStartedResearch: hasStartedResearchForResearchMode,
    isAnswerToQuestions: isAnswerToQuestionsForResearchMode,
    canAskQuestions: canAskQuestionsForResearchMode,
    looksLikeQuestions: looksLikeQuestionsForResearchMode,
    normalizeQuestions: normalizeQuestionsForResearchMode,
    questionsReply: questionsReplyForResearchMode,
    instructions: instructionsForResearchMode
  };
  globalScopeForResearchMode.ABChatAgent = nsForResearchMode;

  if (typeof module === 'object' && module && module.exports) {
    module.exports = nsForResearchMode.researchMode;
  }
})();
