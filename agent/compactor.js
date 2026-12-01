(function () {
  var globalScopeForCompactor = globalThis;
  var nsForCompactor = globalScopeForCompactor.ABChatAgent || {};

  var OPENROUTER_URL_FOR_COMPACTOR = "https://openrouter.ai/api/v1/chat/completions";

  var DEFAULT_TOKEN_BUDGET_FOR_COMPACTOR = 128000;
  var THRESHOLD_FRACTION_FOR_COMPACTOR = 0.83;
  var TARGET_FRACTION_FOR_COMPACTOR = 0.4;
  var FLOOR_TAIL_FRACTION_FOR_COMPACTOR = 0.15;
  var MIN_RECENT_USER_TURNS_FOR_COMPACTOR = 2;
  var TOOL_CONTENT_FOLD_CAP_FOR_COMPACTOR = 1500;
  var IMAGE_PART_TOKEN_ESTIMATE_FOR_COMPACTOR = 600;
  // The skills list sits in the system message, so it is capped. The oldest read drops first.
  var SKILLS_READ_CAP_FOR_COMPACTOR = 12;
  var SKILL_SLUG_MAX_CHARS_FOR_COMPACTOR = 60;
  var SKILL_TITLE_MAX_CHARS_FOR_COMPACTOR = 120;

  // The context window is sourced from the OpenRouter model fetch (model.context_length),
  // resolved by the caller and passed in. When absent or invalid, fall back to the default.
  function getTokenBudgetForCompactor(contextWindowForCompactor) {
    var windowValueForCompactor = Number(contextWindowForCompactor);
    if (Number.isFinite(windowValueForCompactor) && windowValueForCompactor > 0) {
      return windowValueForCompactor;
    }
    return DEFAULT_TOKEN_BUDGET_FOR_COMPACTOR;
  }

  function estimateTokensFromTextForCompactor(textForCompactor) {
    if (textForCompactor == null) return 0;
    var stringTextForCompactor;
    if (typeof textForCompactor === "string") {
      stringTextForCompactor = textForCompactor;
    } else {
      try { stringTextForCompactor = JSON.stringify(textForCompactor); }
      catch (errForCompactor) { stringTextForCompactor = ""; }
    }
    return Math.ceil((stringTextForCompactor.length || 0) / 4);
  }

  function isVisibleMessageForCompactor(messageForCompactor) {
    if (!messageForCompactor || !messageForCompactor.role) return false;
    if (messageForCompactor.role === "_loading") return false;
    if (messageForCompactor.role === "_hidden_pair_indicator") return false;
    return true;
  }

  function getMessageTokenSizeForCompactor(messageForCompactor) {
    if (!isVisibleMessageForCompactor(messageForCompactor)) return 0;
    var totalForCompactor = 4; // small per-message envelope overhead
    var contentForCompactor = messageForCompactor.content;
    if (typeof contentForCompactor === "string" && contentForCompactor) {
      totalForCompactor += estimateTokensFromTextForCompactor(contentForCompactor);
    } else if (Array.isArray(contentForCompactor)) {
      for (var iForCompactor = 0; iForCompactor < contentForCompactor.length; iForCompactor++) {
        var partForCompactor = contentForCompactor[iForCompactor];
        if (!partForCompactor) continue;
        if (partForCompactor.type === "text" && typeof partForCompactor.text === "string") {
          totalForCompactor += estimateTokensFromTextForCompactor(partForCompactor.text);
        } else if (partForCompactor.type === "image_url") {
          totalForCompactor += IMAGE_PART_TOKEN_ESTIMATE_FOR_COMPACTOR;
        }
      }
    } else if (typeof messageForCompactor.md === "string") {
      totalForCompactor += estimateTokensFromTextForCompactor(messageForCompactor.md);
    }
    if (Array.isArray(messageForCompactor.tool_calls)) {
      for (var jForCompactor = 0; jForCompactor < messageForCompactor.tool_calls.length; jForCompactor++) {
        var toolCallForCompactor = messageForCompactor.tool_calls[jForCompactor] || {};
        var fnForCompactor = toolCallForCompactor.function || {};
        totalForCompactor += estimateTokensFromTextForCompactor(fnForCompactor.name || "");
        totalForCompactor += estimateTokensFromTextForCompactor(fnForCompactor.arguments || "");
      }
    }
    if (Array.isArray(messageForCompactor.chips)) {
      for (var kForCompactor = 0; kForCompactor < messageForCompactor.chips.length; kForCompactor++) {
        var chipForCompactor = messageForCompactor.chips[kForCompactor] || {};
        totalForCompactor += estimateTokensFromTextForCompactor(chipForCompactor.label || "");
        totalForCompactor += estimateTokensFromTextForCompactor(chipForCompactor.content || "");
      }
    }
    return totalForCompactor;
  }

  function findIndexByMessageIdForCompactor(messagesForCompactor, targetIdForCompactor) {
    if (targetIdForCompactor == null) return -1;
    var targetTextForCompactor = String(targetIdForCompactor);
    for (var iForCompactor = 0; iForCompactor < messagesForCompactor.length; iForCompactor++) {
      var messageForCompactor = messagesForCompactor[iForCompactor];
      if (messageForCompactor && messageForCompactor.id != null && String(messageForCompactor.id) === targetTextForCompactor) {
        return iForCompactor;
      }
    }
    return -1;
  }

  function resolveStartIndexFromCompactedIdForCompactor(messagesForCompactor, compactedThroughMessageIdForCompactor) {
    if (compactedThroughMessageIdForCompactor == null) return 0;
    var matchedIndexForCompactor = findIndexByMessageIdForCompactor(messagesForCompactor, compactedThroughMessageIdForCompactor);
    if (matchedIndexForCompactor < 0) return 0;
    return matchedIndexForCompactor + 1;
  }

  function renderChipsForFoldInputForCompactor(chipsForCompactor) {
    if (!Array.isArray(chipsForCompactor) || chipsForCompactor.length === 0) return "";
    var partsForCompactor = chipsForCompactor.map(function (chipForCompactor) {
      var chipTypeForCompactor = String((chipForCompactor && chipForCompactor.type) || "").trim();
      var chipLabelForCompactor = String((chipForCompactor && chipForCompactor.label) || "").trim();
      return chipTypeForCompactor + (chipLabelForCompactor ? ":" + chipLabelForCompactor : "");
    }).filter(Boolean);
    if (partsForCompactor.length === 0) return "";
    return "[attachments: " + partsForCompactor.join(", ") + "]";
  }

  function renderMessageForFoldInputForCompactor(messageForCompactor) {
    if (!isVisibleMessageForCompactor(messageForCompactor)) return "";
    var roleForCompactor = messageForCompactor.role;
    var contentTextForCompactor = "";
    if (typeof messageForCompactor.content === "string") {
      contentTextForCompactor = messageForCompactor.content;
    } else if (Array.isArray(messageForCompactor.content)) {
      contentTextForCompactor = messageForCompactor.content
        .filter(function (partForCompactor) {
          return partForCompactor && partForCompactor.type === "text";
        })
        .map(function (partForCompactor) { return String(partForCompactor.text || ""); })
        .join("\n");
    } else if (typeof messageForCompactor.md === "string") {
      contentTextForCompactor = messageForCompactor.md;
    }

    if (roleForCompactor === "user") {
      var chipsLineForCompactor = renderChipsForFoldInputForCompactor(messageForCompactor.chips);
      var bodyForUserForCompactor = (chipsLineForCompactor ? chipsLineForCompactor + "\n" : "") + contentTextForCompactor;
      bodyForUserForCompactor = bodyForUserForCompactor.trim();
      if (!bodyForUserForCompactor) return "USER: (empty)";
      return "USER: " + bodyForUserForCompactor;
    }

    if (roleForCompactor === "assistant") {
      var assistantBodyForCompactor = contentTextForCompactor.trim();
      if (Array.isArray(messageForCompactor.tool_calls) && messageForCompactor.tool_calls.length > 0) {
        var toolCallSummariesForCompactor = messageForCompactor.tool_calls.map(function (toolCallForCompactor) {
          var fnForCompactor = (toolCallForCompactor && toolCallForCompactor.function) || {};
          var argsTextForCompactor = String(fnForCompactor.arguments || "{}");
          if (argsTextForCompactor.length > 400) argsTextForCompactor = argsTextForCompactor.slice(0, 400) + "…";
          return "tool_call(" + String(fnForCompactor.name || "") + ", args=" + argsTextForCompactor + ")";
        }).join("; ");
        assistantBodyForCompactor = assistantBodyForCompactor
          ? assistantBodyForCompactor + "\n" + toolCallSummariesForCompactor
          : toolCallSummariesForCompactor;
      }
      if (!assistantBodyForCompactor) return "ASSISTANT: (empty)";
      return "ASSISTANT: " + assistantBodyForCompactor;
    }

    if (roleForCompactor === "tool") {
      var toolBodyForCompactor = String(messageForCompactor.content || "");
      if (toolBodyForCompactor.length > TOOL_CONTENT_FOLD_CAP_FOR_COMPACTOR) {
        toolBodyForCompactor = toolBodyForCompactor.slice(0, TOOL_CONTENT_FOLD_CAP_FOR_COMPACTOR) + "…";
      }
      toolBodyForCompactor = toolBodyForCompactor.trim();
      if (!toolBodyForCompactor) return "TOOL_RESULT: (empty)";
      return "TOOL_RESULT: " + toolBodyForCompactor;
    }

    var fallbackBodyForCompactor = contentTextForCompactor.trim();
    if (!fallbackBodyForCompactor) return "";
    return String(roleForCompactor).toUpperCase() + ": " + fallbackBodyForCompactor;
  }

  // ---- Skills read in folded turns ----
  // A user skill has no gate, so once the turn that read it is folded the model would carry on from
  // the summarizer's paraphrase. The loop saves the skills read in folded turns on the chat and lists
  // them after the summary, so the model reads one again before applying it. The list is built here,
  // from the tool calls, and never by the summarizer, which drops items it is not sure of.

  function oneLineForCompactor(valueForCompactor, maxCharsForCompactor) {
    var textForCompactor = String(valueForCompactor == null ? "" : valueForCompactor).replace(/\s+/g, " ").trim();
    return textForCompactor.length > maxCharsForCompactor ? textForCompactor.slice(0, maxCharsForCompactor) : textForCompactor;
  }

  function skillKeyForCompactor(entryForCompactor) {
    return entryForCompactor.id > 0 ? "id:" + entryForCompactor.id : "slug:" + entryForCompactor.slug;
  }

  function normalizeSkillEntryForCompactor(rawForCompactor) {
    if (!rawForCompactor || typeof rawForCompactor !== "object") return null;
    var slugForCompactor = oneLineForCompactor(rawForCompactor.slug, SKILL_SLUG_MAX_CHARS_FOR_COMPACTOR);
    var idForCompactor = Number(rawForCompactor.id);
    if (!Number.isInteger(idForCompactor) || idForCompactor <= 0) idForCompactor = 0;
    if (!slugForCompactor && !idForCompactor) return null;
    return {
      slug: slugForCompactor,
      id: idForCompactor,
      title: oneLineForCompactor(rawForCompactor.title, SKILL_TITLE_MAX_CHARS_FOR_COMPACTOR)
    };
  }

  // Older entries first. A skill read again moves to the end, and the list keeps the newest
  // SKILLS_READ_CAP_FOR_COMPACTOR.
  function mergeSkillsReadForCompactor(existingForCompactor, addedForCompactor) {
    var mergedForCompactor = [];
    var allForCompactor = (Array.isArray(existingForCompactor) ? existingForCompactor : [])
      .concat(Array.isArray(addedForCompactor) ? addedForCompactor : []);
    for (var iForCompactor = 0; iForCompactor < allForCompactor.length; iForCompactor++) {
      var entryForCompactor = normalizeSkillEntryForCompactor(allForCompactor[iForCompactor]);
      if (!entryForCompactor) continue;
      var keyForCompactor = skillKeyForCompactor(entryForCompactor);
      mergedForCompactor = mergedForCompactor.filter(function (keptForCompactor) {
        return skillKeyForCompactor(keptForCompactor) !== keyForCompactor;
      });
      mergedForCompactor.push(entryForCompactor);
    }
    return mergedForCompactor.slice(-SKILLS_READ_CAP_FOR_COMPACTOR);
  }

  function parseJsonObjectForCompactor(textForCompactor) {
    if (typeof textForCompactor !== "string" || textForCompactor.charAt(0) !== "{") return null;
    try {
      var parsedForCompactor = JSON.parse(textForCompactor);
      return parsedForCompactor && typeof parsedForCompactor === "object" ? parsedForCompactor : null;
    } catch (errForCompactor) {
      return null;
    }
  }

  function isBuiltinGuideSlugForCompactor(slugForCompactor) {
    var guidesForCompactor = (globalScopeForCompactor.ABChatAgent || {}).builtinGuides;
    if (guidesForCompactor && typeof guidesForCompactor.isReservedSlug === "function") {
      return guidesForCompactor.isReservedSlug(slugForCompactor);
    }
    return String(slugForCompactor).toLowerCase().indexOf("builtin-") === 0;
  }

  // The skills a successful read loaded between two message indexes, in the order they were read.
  // A skill is read with skill (operation read, by slug) or with read (type note, by the id the
  // system prompt lists). A note read counts only when the note is a skill, which loadSkillNotes
  // answers; it is called only when the range holds a note read.
  async function collectSkillsReadForCompactor(messagesForCompactor, startIndexForCompactor, endIndexExclusiveForCompactor, loadSkillNotesForCompactor) {
    var callsByIdForCompactor = {};
    var foundForCompactor = [];
    var hasNoteReadForCompactor = false;
    for (var iForCompactor = startIndexForCompactor; iForCompactor < endIndexExclusiveForCompactor; iForCompactor++) {
      var messageForCompactor = messagesForCompactor[iForCompactor];
      if (!messageForCompactor) continue;
      if (messageForCompactor.role === "assistant" && Array.isArray(messageForCompactor.tool_calls)) {
        messageForCompactor.tool_calls.forEach(function (callForCompactor) {
          if (!callForCompactor || callForCompactor.id == null) return;
          var fnForCompactor = callForCompactor.function || {};
          var argsForCompactor = parseJsonObjectForCompactor(String(fnForCompactor.arguments || "").trim()) || {};
          if (fnForCompactor.name === "skill" && argsForCompactor.operation === "read") {
            var slugForCompactor = typeof argsForCompactor.slug === "string" ? argsForCompactor.slug.trim() : "";
            if (slugForCompactor && !isBuiltinGuideSlugForCompactor(slugForCompactor)) {
              callsByIdForCompactor[String(callForCompactor.id)] = { kind: "skill", slug: slugForCompactor };
            }
          } else if (fnForCompactor.name === "read" && argsForCompactor.type === "note") {
            var noteIdForCompactor = Number(argsForCompactor.id);
            if (Number.isInteger(noteIdForCompactor) && noteIdForCompactor > 0) {
              callsByIdForCompactor[String(callForCompactor.id)] = { kind: "note", id: noteIdForCompactor };
            }
          }
        });
        continue;
      }
      if (messageForCompactor.role !== "tool" || messageForCompactor.tool_call_id == null) continue;
      var callInfoForCompactor = callsByIdForCompactor[String(messageForCompactor.tool_call_id)];
      if (!callInfoForCompactor) continue;
      var resultForCompactor = parseJsonObjectForCompactor(String(messageForCompactor.content || "").trim());
      if (!resultForCompactor || resultForCompactor.ok !== true) continue;
      if (callInfoForCompactor.kind === "skill") {
        foundForCompactor.push({ slug: callInfoForCompactor.slug, id: resultForCompactor.id, title: resultForCompactor.title });
      } else {
        hasNoteReadForCompactor = true;
        foundForCompactor.push({ noteId: callInfoForCompactor.id });
      }
    }
    if (!hasNoteReadForCompactor) return foundForCompactor;

    var skillNotesByIdForCompactor = {};
    if (typeof loadSkillNotesForCompactor === "function") {
      try {
        var skillNotesForCompactor = await loadSkillNotesForCompactor();
        (Array.isArray(skillNotesForCompactor) ? skillNotesForCompactor : []).forEach(function (noteForCompactor) {
          if (noteForCompactor && noteForCompactor.id != null) skillNotesByIdForCompactor[String(noteForCompactor.id)] = noteForCompactor;
        });
      } catch (errForCompactor) { /* note reads are left out; skill reads still count */ }
    }
    return foundForCompactor.map(function (entryForCompactor) {
      if (entryForCompactor.noteId == null) return entryForCompactor;
      var skillNoteForCompactor = skillNotesByIdForCompactor[String(entryForCompactor.noteId)];
      return skillNoteForCompactor
        ? { slug: skillNoteForCompactor.slug, id: entryForCompactor.noteId, title: skillNoteForCompactor.title }
        : null;
    }).filter(Boolean);
  }

  async function callSummarizerForCompactor(paramsForCompactor) {
    var apiKeyForCompactor = paramsForCompactor.apiKey;
    var fallbackModelForCompactor = paramsForCompactor.fallbackModel;
    // The helper model from Settings. The loop passes it resolved; '' falls back to the default.
    var secondaryModelsForCompactor = (globalThis.ABChatShared || {}).secondaryModels;
    var summarizerModelForCompactor = secondaryModelsForCompactor
      ? secondaryModelsForCompactor.cheapModel(paramsForCompactor.summarizerModel)
      : String(paramsForCompactor.summarizerModel || "");
    var existingSummaryForCompactor = String(paramsForCompactor.existingSummary || "");
    var newMessagesTextForCompactor = String(paramsForCompactor.newMessagesText || "");

    var bodyForCompactor = {};
    if (fallbackModelForCompactor === 'openrouter/free') {
      bodyForCompactor.models = [
        'openrouter/free',
        'meta-llama/llama-3.3-70b-instruct:free',
        'nvidia/nemotron-nano-9b-v2:free'
      ];
      bodyForCompactor.route = 'fallback';
    } else if (fallbackModelForCompactor && fallbackModelForCompactor !== summarizerModelForCompactor) {
      bodyForCompactor.models = [summarizerModelForCompactor, fallbackModelForCompactor];
      bodyForCompactor.route = "fallback";
    } else {
      bodyForCompactor.model = summarizerModelForCompactor;
    }
    if (secondaryModelsForCompactor) secondaryModelsForCompactor.applyDefaultReasoning(bodyForCompactor);

    var systemTextForCompactor = [
      "You maintain a running summary of an ongoing chat between a user and an AI assistant.",
      "The assistant will continue the chat from this summary and the newest messages alone, so it must be able to tell what is finished and what is still owed.",
      "Update the existing summary by folding in the new messages. Output ONLY the updated summary text. No markdown headings, no preamble, no quotes.",
      "Capture: the user's goals and questions, decisions made, key facts, important data the user asked to remember, and outcomes of any tools the assistant called.",
      "Drop: pleasantries, repetition, transient UI chit-chat.",
      "Write in third person, past tense. Aim for 200 to 600 words in all. Be concrete and specific (names, numbers, links, file titles).",
      "After the prose, always add a STATUS block in this exact format, with one short line per item and \"- none\" under a label that has nothing:",
      "\nSTATUS:\nDone:\n- <finished work, with its result>\nPending:\n- <asked for or accepted, not done yet>\nIn progress:\n- <started and not finished, with how far it got, such as 3 of 7 form fields filled>\n",
      "The angle-bracket lines show the kind of item only; never copy them. List only items from this chat.",
      "Done is work the assistant finished, with its result. Pending is what the user asked for, or accepted when the assistant offered it, that has not been done or answered yet. In progress is work that was started and not finished where the new messages end, with how far it got.",
      "Carry every Pending and In progress item over from the existing summary unless the new messages show it was finished, replaced, or dropped by the user. Move a finished item to Done.",
      "Keep Done short: when it passes about 10 items, merge the oldest into one line.",
      "If any URLs were fetched or searched, or any notes/chats/tasks/questions were read or modified, append a SOURCES block at the very end, after STATUS (omit it entirely if there are none).",
      "The SOURCES block must follow this exact format:",
      "\nSOURCES:\nURLs:\n- https://example.com/page (fetched; used to answer question about X)\n- https://news.example.com/article (search result; summarized above)\nIDs:\n- note:42 \"Meeting notes from Monday\"\n- task:7 \"Draft blog post\"\n- chat:15 \"Research session on climate data\"\n- question:3 \"What is the capital of France?\""
    ].join(" ");

    bodyForCompactor.messages = [
      { role: "system", content: systemTextForCompactor },
      {
        role: "user",
        content: "EXISTING SUMMARY (may be empty):\n"
          + (existingSummaryForCompactor || "(none)")
          + "\n\n--- NEW MESSAGES TO FOLD IN ---\n"
          + newMessagesTextForCompactor
          + "\n--- END ---\n\nReturn the updated summary now. End it with the STATUS block, carrying over every Pending and In progress item from the existing summary that is not finished. If any URLs or note/chat/task/question IDs appeared in these messages, put the SOURCES block after it."
      }
    ];
    bodyForCompactor.stream = false;

    var fetchOptsForCompactor = {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": "Bearer " + apiKeyForCompactor,
        "HTTP-Referer": "chrome-extension://agentic-browser-chat",
        "X-OpenRouter-Title": "Agentic Browser Chat"
      },
      body: JSON.stringify(bodyForCompactor)
    };
    if (paramsForCompactor.signal) fetchOptsForCompactor.signal = paramsForCompactor.signal;

    const MAX_RETRIES_FOR_COMPACTOR = 2;
    const RETRY_DELAYS_FOR_COMPACTOR = [1500, 3000];
    const RETRYABLE_FOR_COMPACTOR = [429, 502, 503, 504];
    var responseForCompactor = null;
    var lastErrForCompactor = null;
    for (var retryForCompactor = 0; retryForCompactor <= MAX_RETRIES_FOR_COMPACTOR; retryForCompactor++) {
      if (retryForCompactor > 0) {
        await new Promise(function (resolve) {
          var delayForCompactor = setTimeout(resolve, RETRY_DELAYS_FOR_COMPACTOR[retryForCompactor - 1]);
          if (paramsForCompactor.signal) {
            paramsForCompactor.signal.addEventListener('abort', function () { clearTimeout(delayForCompactor); resolve(); }, { once: true });
          }
        });
        if (paramsForCompactor.signal && paramsForCompactor.signal.aborted) return null;
      }
      lastErrForCompactor = null;
      try {
        responseForCompactor = await fetch(OPENROUTER_URL_FOR_COMPACTOR, fetchOptsForCompactor);
        // Sent again at once without reasoning; this does not use up a retry.
        if (!responseForCompactor.ok && secondaryModelsForCompactor && secondaryModelsForCompactor.dropRefusedReasoning(bodyForCompactor, responseForCompactor.status)) {
          fetchOptsForCompactor.body = JSON.stringify(bodyForCompactor);
          responseForCompactor = null;
          retryForCompactor--;
          continue;
        }
        if (!responseForCompactor.ok && RETRYABLE_FOR_COMPACTOR.indexOf(responseForCompactor.status) !== -1 && retryForCompactor < MAX_RETRIES_FOR_COMPACTOR) {
          lastErrForCompactor = new Error("HTTP " + responseForCompactor.status);
          responseForCompactor = null;
          continue;
        }
        break;
      } catch (errorForCompactor) {
        if (errorForCompactor && errorForCompactor.name === 'AbortError') return null;
        lastErrForCompactor = errorForCompactor;
        if (retryForCompactor >= MAX_RETRIES_FOR_COMPACTOR) break;
      }
    }
    if (lastErrForCompactor || !responseForCompactor || !responseForCompactor.ok) return null;
    var jsonForCompactor;
    try { jsonForCompactor = await responseForCompactor.json(); }
    catch (errorForCompactor) { return null; }
    var rawTextForCompactor = jsonForCompactor
      && jsonForCompactor.choices
      && jsonForCompactor.choices[0]
      && jsonForCompactor.choices[0].message
      && jsonForCompactor.choices[0].message.content;
    if (!rawTextForCompactor) return null;
    return { text: String(rawTextForCompactor).trim(), usage: jsonForCompactor.usage || null, model: jsonForCompactor.model || null };
  }

  async function maybeCompactForCompactor(paramsForCompactor) {
    var optsForCompactor = paramsForCompactor || {};
    var apiKeyForCompactor = optsForCompactor.apiKey;
    var modelForCompactor = optsForCompactor.model;
    var summarizerModelOptForCompactor = optsForCompactor.summarizerModel;
    var messagesForCompactor = Array.isArray(optsForCompactor.messages) ? optsForCompactor.messages : [];
    var existingSummaryForCompactor = String(optsForCompactor.existingSummary || "");
    var alreadyFoldedThroughIdForCompactor = optsForCompactor.compactedThroughMessageId != null
      ? optsForCompactor.compactedThroughMessageId
      : null;
    var systemOverheadTokensForCompactor = Number(optsForCompactor.systemOverheadTokens) || 0;
    var contextWindowForCompactor = optsForCompactor.contextWindow;
    var existingSkillsReadForCompactor = mergeSkillsReadForCompactor(optsForCompactor.existingSkillsRead, []);

    var alreadyFoldedThroughIndexForCompactor = alreadyFoldedThroughIdForCompactor != null
      ? findIndexByMessageIdForCompactor(messagesForCompactor, alreadyFoldedThroughIdForCompactor)
      : -1;
    if (alreadyFoldedThroughIdForCompactor != null && alreadyFoldedThroughIndexForCompactor < 0) {
      // Stale pointer (folded message no longer present, e.g., after a fork). Reset, the skills
      // read in the folded turns with it.
      alreadyFoldedThroughIndexForCompactor = -1;
      existingSummaryForCompactor = "";
      existingSkillsReadForCompactor = [];
      alreadyFoldedThroughIdForCompactor = null;
    }

    var noOpResultForCompactor = {
      didCompact: false,
      summaryText: existingSummaryForCompactor,
      skillsRead: existingSkillsReadForCompactor,
      compactedThroughMessageId: alreadyFoldedThroughIdForCompactor,
      startIndex: alreadyFoldedThroughIndexForCompactor + 1
    };
    // reason says why nothing was folded, which the /compact command reports to the user.
    function noOpForCompactor(reasonForCompactor) {
      return Object.assign({}, noOpResultForCompactor, { reason: reasonForCompactor });
    }

    if (!apiKeyForCompactor || !modelForCompactor) return noOpForCompactor("no-key");

    var userIndicesForCompactor = [];
    for (var rForCompactor = 0; rForCompactor < messagesForCompactor.length; rForCompactor++) {
      var msgForCompactor = messagesForCompactor[rForCompactor];
      if (isVisibleMessageForCompactor(msgForCompactor) && msgForCompactor.role === "user") {
        userIndicesForCompactor.push(rForCompactor);
      }
    }
    if (userIndicesForCompactor.length <= MIN_RECENT_USER_TURNS_FOR_COMPACTOR) return noOpForCompactor("too-few-turns");
    var maxKForCompactor = userIndicesForCompactor.length - MIN_RECENT_USER_TURNS_FOR_COMPACTOR;
    var selectedBoundaryForCompactor = -1;

    if (optsForCompactor.force === true) {
      // The /compact command folds everything before the last MIN_RECENT_USER_TURNS_FOR_COMPACTOR
      // user turns, whatever the chat's size, so it needs neither the window nor the threshold.
      if (userIndicesForCompactor[maxKForCompactor] > alreadyFoldedThroughIndexForCompactor) {
        selectedBoundaryForCompactor = userIndicesForCompactor[maxKForCompactor];
      }
    } else {
      // Never compact against an unknown context window. Without a real window the budget helper falls
      // back to a default, which could fold history prematurely (or not at all) based on a guessed size.
      var numericContextWindowForCompactor = Number(contextWindowForCompactor);
      if (!Number.isFinite(numericContextWindowForCompactor) || numericContextWindowForCompactor <= 0) {
        return noOpForCompactor("unknown-window");
      }

      var currentStartIndexForCompactor = alreadyFoldedThroughIndexForCompactor + 1;

      var summaryTokensForCompactor = estimateTokensFromTextForCompactor(existingSummaryForCompactor)
        + (existingSkillsReadForCompactor.length > 0 ? estimateTokensFromTextForCompactor(existingSkillsReadForCompactor) : 0);
      var visibleTailTokensForCompactor = 0;
      for (var tForCompactor = currentStartIndexForCompactor; tForCompactor < messagesForCompactor.length; tForCompactor++) {
        visibleTailTokensForCompactor += getMessageTokenSizeForCompactor(messagesForCompactor[tForCompactor]);
      }
      var totalTokensForCompactor = systemOverheadTokensForCompactor + summaryTokensForCompactor + visibleTailTokensForCompactor;

      var budgetForCompactor = getTokenBudgetForCompactor(contextWindowForCompactor);
      var thresholdTokensForCompactor = Math.floor(budgetForCompactor * THRESHOLD_FRACTION_FOR_COMPACTOR);
      if (totalTokensForCompactor < thresholdTokensForCompactor) return noOpForCompactor("below-threshold");

      var rawTargetTailTokensForCompactor = Math.floor(budgetForCompactor * TARGET_FRACTION_FOR_COMPACTOR)
        - summaryTokensForCompactor
        - systemOverheadTokensForCompactor;
      var floorTailTokensForCompactor = Math.floor(budgetForCompactor * FLOOR_TAIL_FRACTION_FOR_COMPACTOR);
      var targetTailTokensForCompactor = Math.max(rawTargetTailTokensForCompactor, floorTailTokensForCompactor);

      var tailTokensFromIndexForCompactor = new Array(messagesForCompactor.length + 1);
      tailTokensFromIndexForCompactor[messagesForCompactor.length] = 0;
      for (var qForCompactor = messagesForCompactor.length - 1; qForCompactor >= 0; qForCompactor--) {
        tailTokensFromIndexForCompactor[qForCompactor] = tailTokensFromIndexForCompactor[qForCompactor + 1]
          + getMessageTokenSizeForCompactor(messagesForCompactor[qForCompactor]);
      }

      for (var sForCompactor = 0; sForCompactor <= maxKForCompactor; sForCompactor++) {
        var candidateIndexForCompactor = userIndicesForCompactor[sForCompactor];
        if (candidateIndexForCompactor <= alreadyFoldedThroughIndexForCompactor) continue;
        if (tailTokensFromIndexForCompactor[candidateIndexForCompactor] <= targetTailTokensForCompactor) {
          selectedBoundaryForCompactor = candidateIndexForCompactor;
          break;
        }
      }
      if (selectedBoundaryForCompactor < 0) {
        var fallbackBoundaryForCompactor = userIndicesForCompactor[maxKForCompactor];
        if (fallbackBoundaryForCompactor > alreadyFoldedThroughIndexForCompactor) {
          selectedBoundaryForCompactor = fallbackBoundaryForCompactor;
        }
      }
    }
    if (selectedBoundaryForCompactor < 0) return noOpForCompactor("nothing-new");

    var foldStartIndexForCompactor = alreadyFoldedThroughIndexForCompactor + 1;
    var foldEndIndexExclusiveForCompactor = selectedBoundaryForCompactor;
    if (foldEndIndexExclusiveForCompactor <= foldStartIndexForCompactor) return noOpForCompactor("nothing-new");

    var renderedLinesForCompactor = [];
    var lastFoldedMessageIdForCompactor = null;
    for (var uForCompactor = foldStartIndexForCompactor; uForCompactor < foldEndIndexExclusiveForCompactor; uForCompactor++) {
      var foldMsgForCompactor = messagesForCompactor[uForCompactor];
      if (!isVisibleMessageForCompactor(foldMsgForCompactor)) continue;
      var renderedForCompactor = renderMessageForFoldInputForCompactor(foldMsgForCompactor);
      if (renderedForCompactor) renderedLinesForCompactor.push(renderedForCompactor);
      if (foldMsgForCompactor && foldMsgForCompactor.id != null) {
        lastFoldedMessageIdForCompactor = foldMsgForCompactor.id;
      }
    }
    if (renderedLinesForCompactor.length === 0 || lastFoldedMessageIdForCompactor == null) {
      return noOpForCompactor("nothing-new");
    }

    var summarizerResultForCompactor = await callSummarizerForCompactor({
      apiKey: apiKeyForCompactor,
      fallbackModel: modelForCompactor,
      summarizerModel: summarizerModelOptForCompactor,
      existingSummary: existingSummaryForCompactor,
      newMessagesText: renderedLinesForCompactor.join("\n\n"),
      signal: optsForCompactor.signal
    });
    if (!summarizerResultForCompactor) return noOpForCompactor("summary-failed");

    var foldedSkillsReadForCompactor = await collectSkillsReadForCompactor(
      messagesForCompactor,
      foldStartIndexForCompactor,
      foldEndIndexExclusiveForCompactor,
      optsForCompactor.loadSkillNotes
    );

    return {
      didCompact: true,
      summaryText: summarizerResultForCompactor.text,
      skillsRead: mergeSkillsReadForCompactor(existingSkillsReadForCompactor, foldedSkillsReadForCompactor),
      summarizerUsage: summarizerResultForCompactor.usage || null,
      summarizerModel: summarizerResultForCompactor.model || null,
      compactedThroughMessageId: lastFoldedMessageIdForCompactor,
      startIndex: foldEndIndexExclusiveForCompactor
    };
  }

  nsForCompactor.compactor = {
    // The panel runs a forced compaction for a message that is exactly "/" + this, and no skill may
    // take it as its command.
    COMMAND_SLUG: "compact",
    // Every compaction keeps this many of the latest user turns, and the replies to them, in full.
    KEPT_USER_TURNS: MIN_RECENT_USER_TURNS_FOR_COMPACTOR,
    maybeCompact: maybeCompactForCompactor,
    resolveStartIndexFromCompactedId: resolveStartIndexFromCompactedIdForCompactor,
    mergeSkillsRead: mergeSkillsReadForCompactor,
    estimateTokensFromText: estimateTokensFromTextForCompactor,
    getTokenBudget: getTokenBudgetForCompactor
  };

  globalScopeForCompactor.ABChatAgent = nsForCompactor;
})();
