(function () {
  const globalScopeForClient = globalThis;
  var nsForClient = globalScopeForClient.ABChatAgent || {};

  const OPENROUTER_URL_FOR_CLIENT = "https://openrouter.ai/api/v1/chat/completions";

  function parseSSELineForClient(lineForParse) {
    if (!lineForParse || !lineForParse.startsWith("data: ")) return null;
    const dataStr = lineForParse.slice(6).trim();
    if (dataStr === "[DONE]") return { done: true };
    try {
      return { done: false, chunk: JSON.parse(dataStr) };
    } catch (e) {
      return null;
    }
  }

  // OpenRouter streams thinking as delta.reasoning (text) or delta.reasoning_details (structured,
  // and an encrypted block carries no text at all). SSE comment lines such as OpenRouter's
  // keepalive are not counted: they show only that OpenRouter is still waiting on the provider.
  function hasReasoningDeltaForClient(deltaForReasoning) {
    if (typeof deltaForReasoning.reasoning === "string" && deltaForReasoning.reasoning) return true;
    return Array.isArray(deltaForReasoning.reasoning_details) && deltaForReasoning.reasoning_details.length > 0;
  }

  function accumulateToolCallsForClient(accumForClient, deltaToolCallsForClient) {
    if (!Array.isArray(deltaToolCallsForClient)) return;
    for (var i = 0; i < deltaToolCallsForClient.length; i++) {
      const dtc = deltaToolCallsForClient[i];
      if (dtc == null) continue;
      const idx = typeof dtc.index === "number" ? dtc.index : i;
      const isNewEntryForClient = !accumForClient[idx];
      if (isNewEntryForClient) {
        accumForClient[idx] = {
          id: dtc.id || "",
          type: "function",
          function: { name: dtc.function ? (dtc.function.name || "") : "", arguments: "" }
        };
      }
      const entry = accumForClient[idx];
      if (dtc.id) entry.id = dtc.id;
      if (dtc.function) {
        if (dtc.function.name && !isNewEntryForClient) entry.function.name += dtc.function.name;
        if (dtc.function.arguments) entry.function.arguments += dtc.function.arguments;
      }
    }
  }

  // Set once a provider refuses the system message's cache marker, with its hour-long TTL or at all;
  // from then on no request in this document carries that form. A refusal steps down one form at a
  // time, so a provider that takes the marker but not the TTL keeps the five-minute marker.
  var systemCacheTtlRefusedForClient = false;
  var systemCacheMarkRefusedForClient = false;

  // A copy of messages whose leading system message carries a cache marker, as the one text part
  // OpenRouter's Anthropic format takes it on, with ttl "1h" when ttlForMark is "1h". The caller's
  // array and message are not changed: the agent loop keeps them for the API log and the next step.
  // Returns messages itself when there is no plain-text system message to mark.
  function withCachedSystemPromptForClient(messagesForMark, ttlForMark) {
    var firstForMark = messagesForMark[0];
    if (!firstForMark || firstForMark.role !== "system" || typeof firstForMark.content !== "string" || !firstForMark.content) {
      return messagesForMark;
    }
    var cacheControlForMark = ttlForMark === "1h" ? { type: "ephemeral", ttl: "1h" } : { type: "ephemeral" };
    var markedForMark = messagesForMark.slice();
    markedForMark[0] = Object.assign({}, firstForMark, {
      content: [{ type: "text", text: firstForMark.content, cache_control: cacheControlForMark }]
    });
    return markedForMark;
  }

  // The fields that route a request on OpenRouter, from the model alone. Anthropic and Gemini only
  // cache when cache_control is sent, and that cache lives on the specific provider endpoint that
  // wrote it. Route these stickily so the cache survives across turns: send a stable session_id
  // (OpenRouter uses it directly as the sticky key and pins one provider from the first request)
  // and drop the throughput sort, which re-ranks providers per request and would scatter the cache.
  // Other providers (OpenAI, DeepSeek) cache automatically and keep throughput-based routing. The
  // agent loop's API log records these same fields, so the log shows what was sent: it used to
  // record the throughput sort for every model, which read as a provider switch on Anthropic.
  function routingFieldsForClient(modelForRouting, sessionIdForRouting) {
    var modelIdForRouting = String(modelForRouting || "").toLowerCase();
    if (modelIdForRouting.indexOf("anthropic/") !== 0 && modelIdForRouting.indexOf("google/") !== 0) {
      return { provider: { sort: "throughput" } };
    }
    var stickyForRouting = { cache_control: { type: "ephemeral" } };
    if (typeof sessionIdForRouting === "string" && sessionIdForRouting) {
      stickyForRouting.session_id = sessionIdForRouting.slice(0, 256);
    }
    return stickyForRouting;
  }

  async function streamCompletionForClient(paramsForClient) {
    const {
      model,
      apiKey,
      messages,
      tools,
      tool_choice,
      parallelToolCalls,
      onDelta,
      signal,
      sessionId,
      systemCacheTtl,
      reasoningEffort
    } = paramsForClient || {};

    if (!apiKey) throw new Error("No API key provided.");
    if (!model) throw new Error("No model specified.");
    if (!Array.isArray(messages) || messages.length === 0) throw new Error("No messages.");

    const modelIdForClient = String(model).toLowerCase();

    // The top-level cache_control below caches the request up to its last message, so a new chat
    // read nothing another chat had written unless its whole first request matched: two chats 47 s
    // apart on different pages each paid about $0.0053 to write the same 42K tokens of tools and
    // system prompt again. A second marker on the system message ends a cache entry there, where
    // every chat's request is the same, so the next chat reads it (tools render before the system
    // prompt, so the entry holds both). Anthropic only: on Gemini OpenRouter uses just the last
    // explicit marker, as an explicit cache, which would change how those models cache.
    // systemCacheTtl "1h" keeps that entry an hour instead of five minutes, at twice the base input
    // price for the write instead of 1.25 times; each read starts the hour again. The agent loop
    // passes it unless the user turned it off in settings. The top-level marker stays at five
    // minutes, which Anthropic allows after a longer one.
    const markSystemForClient = modelIdForClient.indexOf("anthropic/") === 0 && !systemCacheMarkRefusedForClient;
    const systemTtlForClient = systemCacheTtl === "1h" && !systemCacheTtlRefusedForClient ? "1h" : "";
    const messagesForBody = markSystemForClient ? withCachedSystemPromptForClient(messages, systemTtlForClient) : messages;
    const systemMarkedForClient = messagesForBody !== messages;

    const bodyForClient = {
      model: model,
      messages: messagesForBody,
      stream: true
    };

    Object.assign(bodyForClient, routingFieldsForClient(model, sessionId));

    // A level from the model's own list in OpenRouter's model list, chosen per chat in the composer.
    // Nothing is sent for the model's default. The pattern only keeps junk out of the request.
    if (typeof reasoningEffort === "string" && /^[a-z][a-z0-9_-]{0,23}$/.test(reasoningEffort)) {
      bodyForClient.reasoning = { effort: reasoningEffort };
    }

    if (Array.isArray(tools) && tools.length > 0) {
      bodyForClient.tools = tools;
      bodyForClient.tool_choice = tool_choice || "auto";
      // One call per step unless the caller asks for more. Only a deep research run does, so its
      // independent searches and page reads can go out together.
      bodyForClient.parallel_tool_calls = parallelToolCalls === true;
    }

    const headersForClient = {
      "Content-Type": "application/json",
      "Authorization": "Bearer " + apiKey,
      "HTTP-Referer": "chrome-extension://agentic-browser-chat",
      "X-OpenRouter-Title": "Agentic Browser Chat"
    };

    const fetchOptsForClient = {
      method: "POST",
      headers: headersForClient,
      body: JSON.stringify(bodyForClient)
    };

    if (signal) fetchOptsForClient.signal = signal;

    const MAX_RETRIES_FOR_CLIENT = 2;
    const RETRY_DELAYS_MS_FOR_CLIENT = [1500, 3000];
    const RETRYABLE_STATUSES_FOR_CLIENT = [429, 502, 503, 504];

    let responseForClient;
    let lastFetchErrForClient = null;
    for (var retryIdxForClient = 0; retryIdxForClient <= MAX_RETRIES_FOR_CLIENT; retryIdxForClient++) {
      if (retryIdxForClient > 0) {
        if (typeof onDelta === 'function') {
          onDelta({ type: 'retry_notice', attempt: retryIdxForClient, maxAttempts: MAX_RETRIES_FOR_CLIENT + 1 });
        }
        await new Promise(function (resolveDelay) {
          var delayTimer = setTimeout(resolveDelay, RETRY_DELAYS_MS_FOR_CLIENT[retryIdxForClient - 1]);
          if (signal) {
            signal.addEventListener('abort', function () { clearTimeout(delayTimer); resolveDelay(); }, { once: true });
          }
        });
        if (signal && signal.aborted) return { cancelled: true, message: null };
      }
      lastFetchErrForClient = null;
      try {
        responseForClient = await fetch(OPENROUTER_URL_FOR_CLIENT, fetchOptsForClient);
        if (!responseForClient.ok && RETRYABLE_STATUSES_FOR_CLIENT.indexOf(responseForClient.status) !== -1 && retryIdxForClient < MAX_RETRIES_FOR_CLIENT) {
          lastFetchErrForClient = new Error("OpenRouter error " + responseForClient.status);
          responseForClient = null;
          continue;
        }
        break;
      } catch (fetchErrForClient) {
        if (fetchErrForClient && fetchErrForClient.name === "AbortError") {
          return { cancelled: true, message: null };
        }
        lastFetchErrForClient = fetchErrForClient;
        if (retryIdxForClient >= MAX_RETRIES_FOR_CLIENT) break;
      }
    }
    if (lastFetchErrForClient) throw lastFetchErrForClient;

    if (!responseForClient.ok) {
      let errBodyForClient = "";
      try { errBodyForClient = await responseForClient.text(); } catch (e) {}
      // OpenRouter documents a marker on a system message and the top-level field, but not the two
      // together, and shows the hour-long TTL only on other parts. If a provider refuses the marker,
      // send the request again once, a step down: without the TTL when it had one, else without the
      // marker. That form is not sent again for the life of this document, so a refusal costs one
      // round trip and never a failed run.
      if (responseForClient.status === 400 && systemMarkedForClient && /cache_control|\bttl\b/i.test(errBodyForClient)) {
        if (systemTtlForClient) {
          systemCacheTtlRefusedForClient = true;
          bodyForClient.messages = withCachedSystemPromptForClient(messages, "");
        } else {
          systemCacheMarkRefusedForClient = true;
          bodyForClient.messages = messages;
        }
        fetchOptsForClient.body = JSON.stringify(bodyForClient);
        try {
          responseForClient = await fetch(OPENROUTER_URL_FOR_CLIENT, fetchOptsForClient);
        } catch (refetchErrForClient) {
          if (refetchErrForClient && refetchErrForClient.name === "AbortError") return { cancelled: true, message: null };
          throw refetchErrForClient;
        }
        errBodyForClient = "";
        if (!responseForClient.ok) {
          try { errBodyForClient = await responseForClient.text(); } catch (e) {}
        }
      }
      if (!responseForClient.ok) {
        if (responseForClient.status === 402) {
          const creditsErr = new Error("Your OpenRouter account is out of credits. Please top up at openrouter.ai to continue.");
          creditsErr.isCreditsError = true;
          creditsErr.status = 402;
          throw creditsErr;
        }
        // status and bodyText let the loop name the error's kind (agent/apiErrorKinds.js) for the
        // fix shown under the notice. The message keeps its form, since the API log shows it.
        const statusErrForClient = new Error("OpenRouter error " + responseForClient.status + ": " + errBodyForClient.slice(0, 300));
        statusErrForClient.status = responseForClient.status;
        statusErrForClient.bodyText = errBodyForClient.slice(0, 2000);
        throw statusErrForClient;
      }
    }

    const readerForClient = responseForClient.body.getReader();
    const decoderForClient = new TextDecoder("utf-8");
    let bufferForClient = "";
    let accTextForClient = "";
    const accToolCallsForClient = {};
    let finishReasonForClient = null;
    let usageForClient = null;
    let doneReceivedForClient = false;
    let resolvedModelForClient = null;

    while (true) {
      let readResultForClient;
      try {
        readResultForClient = await readerForClient.read();
      } catch (readErrForClient) {
        if (readErrForClient && readErrForClient.name === "AbortError") {
          // Return whatever text streamed in before the abort so the caller can
          // salvage a partial reply. Tool calls are intentionally omitted: a
          // half-streamed tool_call has truncated argument JSON and cannot be
          // executed, and persisting it would leave an assistant tool_call with
          // no matching tool result, corrupting the conversation for later turns.
          return {
            cancelled: true,
            partial: accTextForClient.length > 0,
            message: accTextForClient.length > 0
              ? { role: "assistant", content: accTextForClient, finish_reason: finishReasonForClient || "stop" }
              : null,
            usage: usageForClient,
            incompleteStream: true,
            resolvedModel: resolvedModelForClient
          };
        }
        throw readErrForClient;
      }

      if (readResultForClient.done) break;

      bufferForClient += decoderForClient.decode(readResultForClient.value, { stream: true });
      const linesForClient = bufferForClient.split("\n");
      bufferForClient = linesForClient.pop();

      for (var j = 0; j < linesForClient.length; j++) {
        const lineForClient = linesForClient[j].trim();
        if (!lineForClient) continue;
        const parsedForClient = parseSSELineForClient(lineForClient);
        if (!parsedForClient) continue;
        if (parsedForClient.done) { doneReceivedForClient = true; if (!finishReasonForClient) finishReasonForClient = "stop"; break; }

        const chunkForClient = parsedForClient.chunk;
        if (chunkForClient && chunkForClient.usage) {
          usageForClient = chunkForClient.usage;
        }
        if (chunkForClient && typeof chunkForClient.model === 'string' && chunkForClient.model) {
          resolvedModelForClient = chunkForClient.model;
        }
        const choiceForClient = chunkForClient && chunkForClient.choices && chunkForClient.choices[0];
        if (!choiceForClient) continue;

        if (choiceForClient.finish_reason) {
          finishReasonForClient = choiceForClient.finish_reason;
        }

        const deltaForClient = choiceForClient.delta || choiceForClient.message;
        if (!deltaForClient) continue;

        const textChunkForClient = (typeof deltaForClient.content === "string" && deltaForClient.content)
          ? deltaForClient.content
          : (typeof deltaForClient.refusal === "string" && deltaForClient.refusal)
            ? deltaForClient.refusal
            : null;
        if (textChunkForClient) {
          accTextForClient += textChunkForClient;
          if (typeof onDelta === "function") {
            onDelta({ type: "text", text: textChunkForClient });
          }
        }

        // Reasoning is neither shown nor kept, but it is the model producing output. A caller that
        // stops an idle stream has to hear about it, or a model that thinks for longer than the idle
        // limit before writing is stopped mid-thought.
        if (hasReasoningDeltaForClient(deltaForClient) && typeof onDelta === "function") {
          onDelta({ type: "reasoning" });
        }

        if (deltaForClient.tool_calls) {
          accumulateToolCallsForClient(accToolCallsForClient, deltaForClient.tool_calls);
          if (typeof onDelta === "function") {
            onDelta({ type: "tool_calls_partial" });
          }
        }
      }
    }

    const toolCallsArrayForClient = Object.keys(accToolCallsForClient)
      .sort(function (a, b) { return Number(a) - Number(b); })
      .map(function (k) { return accToolCallsForClient[k]; });

    const messageForClient = {
      role: "assistant",
      content: accTextForClient || null,
      tool_calls: toolCallsArrayForClient.length > 0 ? toolCallsArrayForClient : undefined,
      finish_reason: finishReasonForClient
    };

    return { cancelled: false, message: messageForClient, usage: usageForClient, incompleteStream: !doneReceivedForClient, resolvedModel: resolvedModelForClient };
  }

  const OPENROUTER_MODELS_URL_FOR_CLIENT = "https://openrouter.ai/api/v1/models";
  async function fetchModelsCatalogForClient(urlForCatalog, apiKey) {
    const MAX_RETRIES_FOR_RAW = 2;
    const RETRY_DELAYS_FOR_RAW = [1500, 3000];
    const RETRYABLE_FOR_RAW = [429, 502, 503, 504];
    let responseForRaw = null;
    let lastErrForRaw = null;
    const headersForRaw = {
      "HTTP-Referer": "chrome-extension://agentic-browser-chat",
      "X-OpenRouter-Title": "Agentic Browser Chat"
    };
    if (apiKey) headersForRaw["Authorization"] = "Bearer " + apiKey;
    for (let retryForRaw = 0; retryForRaw <= MAX_RETRIES_FOR_RAW; retryForRaw++) {
      if (retryForRaw > 0) {
        await new Promise(function (resolve) { setTimeout(resolve, RETRY_DELAYS_FOR_RAW[retryForRaw - 1]); });
      }
      lastErrForRaw = null;
      try {
        responseForRaw = await fetch(urlForCatalog, { headers: headersForRaw });
        if (!responseForRaw.ok && RETRYABLE_FOR_RAW.indexOf(responseForRaw.status) !== -1 && retryForRaw < MAX_RETRIES_FOR_RAW) {
          lastErrForRaw = new Error("HTTP " + responseForRaw.status);
          responseForRaw = null;
          continue;
        }
        break;
      } catch (errForRaw) {
        lastErrForRaw = errForRaw;
        if (retryForRaw >= MAX_RETRIES_FOR_RAW) break;
      }
    }
    if (lastErrForRaw) throw lastErrForRaw;
    if (!responseForRaw.ok) {
      let errBodyForRaw = "";
      try { errBodyForRaw = await responseForRaw.text(); } catch (e) {}
      throw new Error("OpenRouter models error " + responseForRaw.status + ": " + errBodyForRaw.slice(0, 200));
    }
    const jsonForRaw = await responseForRaw.json();
    return Array.isArray(jsonForRaw.data) ? jsonForRaw.data : [];
  }

  async function fetchRawModelsForClient(apiKey) {
    if (!apiKey) throw new Error("No API key provided.");
    return fetchModelsCatalogForClient(OPENROUTER_MODELS_URL_FOR_CLIENT, apiKey);
  }

  // Speech-output (TTS) models are excluded from the default catalog and only surface under the
  // output_modalities=speech filter. The filtered catalog is public, so the key is optional here.
  async function fetchRawTtsModelsForClient(apiKey) {
    return fetchModelsCatalogForClient(OPENROUTER_MODELS_URL_FOR_CLIENT + "?output_modalities=speech", apiKey || "");
  }

  // Look up the real billed cost (USD) of one generation after the fact, for calls whose response
  // body carries no usage object (the audio/speech endpoint returns raw bytes). The id comes from
  // the call's X-Generation-Id response header. Cost is computed asynchronously upstream, so a
  // freshly-finished generation can 404 briefly; retry a few times before giving up. Best-effort:
  // returns a number, or null when unknown. Never throws.
  const OPENROUTER_GENERATION_URL_FOR_CLIENT = "https://openrouter.ai/api/v1/generation";
  async function fetchGenerationCostForClient(apiKey, generationId) {
    if (!apiKey || !generationId) return null;
    const urlForGen = OPENROUTER_GENERATION_URL_FOR_CLIENT + "?id=" + encodeURIComponent(generationId);
    const RETRY_DELAYS_FOR_GEN = [400, 800, 1600];
    for (let attemptForGen = 0; attemptForGen <= RETRY_DELAYS_FOR_GEN.length; attemptForGen++) {
      if (attemptForGen > 0) {
        await new Promise(function (resolve) { setTimeout(resolve, RETRY_DELAYS_FOR_GEN[attemptForGen - 1]); });
      }
      try {
        const respForGen = await fetch(urlForGen, { headers: { "Authorization": "Bearer " + apiKey } });
        if (respForGen.status === 404) continue; // cost not ready yet
        if (!respForGen.ok) return null;
        const jsonForGen = await respForGen.json();
        const dataForGen = (jsonForGen && jsonForGen.data) ? jsonForGen.data : jsonForGen;
        if (!dataForGen) return null;
        const costRawForGen = Number(dataForGen.total_cost != null ? dataForGen.total_cost : dataForGen.usage);
        return Number.isFinite(costRawForGen) ? costRawForGen : null;
      } catch (errForGen) {
        // network hiccup: fall through to the next attempt
      }
    }
    return null;
  }

  async function generateTitleForClient(paramsForTitle) {
    const { apiKey, userMessage, fallbackModel, primaryModel } = paramsForTitle || {};
    if (!apiKey || !userMessage) return null;
    // The helper model from Settings, as stored ('' for the default).
    const secondaryModelsForTitle = (globalThis.ABChatShared || {}).secondaryModels;
    const PRIMARY_TITLE_MODEL = secondaryModelsForTitle
      ? secondaryModelsForTitle.cheapModel(primaryModel)
      : String(primaryModel || '');
    const bodyForTitle = {};
    if (fallbackModel === 'openrouter/free') {
      bodyForTitle.models = [
        'openrouter/free',
        'meta-llama/llama-3.3-70b-instruct:free',
        'nvidia/nemotron-nano-9b-v2:free'
      ];
      bodyForTitle.route = 'fallback';
    } else if (fallbackModel && fallbackModel !== PRIMARY_TITLE_MODEL) {
      bodyForTitle.models = [PRIMARY_TITLE_MODEL, fallbackModel];
      bodyForTitle.route = 'fallback';
    } else {
      bodyForTitle.model = PRIMARY_TITLE_MODEL;
    }
    if (secondaryModelsForTitle) secondaryModelsForTitle.applyDefaultReasoning(bodyForTitle);
    bodyForTitle.messages = [
      {
        role: 'system',
        content: [
          'Generate a concise 3-6 word title for a chat conversation based on the user\'s first message.',
          'Name the topic or intent only. Do not answer the question, assert facts, fact-check, or correct a false or contested premise.',
          'Reply with only the title. No quotes, no trailing punctuation.',
          '',
          'Examples:',
          'User: how did lindsey graham die?',
          'Wrong: Lindsey Graham is alive',
          'Right: Lindsey Graham death question',
          '',
          'User: what is the capital of france?',
          'Wrong: Paris',
          'Right: France capital question',
          '',
          'User: summarize this article about renewable energy',
          'Wrong: Renewable energy is growing fast',
          'Right: Renewable energy article summary',
          '',
          'User: why is the sky blue?',
          'Wrong: Rayleigh scattering',
          'Right: Why sky is blue'
        ].join('\n')
      },
      {
        role: 'user',
        content: String(userMessage).slice(0, 500)
      }
    ];
    bodyForTitle.stream = false;
    const MAX_RETRIES_FOR_TITLE = 2;
    const RETRY_DELAYS_FOR_TITLE = [1500, 3000];
    const RETRYABLE_FOR_TITLE = [429, 502, 503, 504];
    let responseForTitle = null;
    let lastErrForTitle = null;
    for (let retryForTitle = 0; retryForTitle <= MAX_RETRIES_FOR_TITLE; retryForTitle++) {
      if (retryForTitle > 0) {
        await new Promise(function (resolve) { setTimeout(resolve, RETRY_DELAYS_FOR_TITLE[retryForTitle - 1]); });
      }
      lastErrForTitle = null;
      try {
        responseForTitle = await fetch(OPENROUTER_URL_FOR_CLIENT, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer ' + apiKey,
            'HTTP-Referer': 'chrome-extension://agentic-browser-chat',
            'X-OpenRouter-Title': 'Agentic Browser Chat'
          },
          body: JSON.stringify(bodyForTitle)
        });
        // Sent again at once without reasoning; this does not use up a retry.
        if (!responseForTitle.ok && secondaryModelsForTitle && secondaryModelsForTitle.dropRefusedReasoning(bodyForTitle, responseForTitle.status)) {
          responseForTitle = null;
          retryForTitle--;
          continue;
        }
        if (!responseForTitle.ok && RETRYABLE_FOR_TITLE.indexOf(responseForTitle.status) !== -1 && retryForTitle < MAX_RETRIES_FOR_TITLE) {
          lastErrForTitle = new Error("HTTP " + responseForTitle.status);
          responseForTitle = null;
          continue;
        }
        break;
      } catch (e) {
        lastErrForTitle = e;
        if (retryForTitle >= MAX_RETRIES_FOR_TITLE) break;
      }
    }
    if (lastErrForTitle) {
      return { title: null, model: null, error: 'fetch_failed', status: null, body: String((lastErrForTitle && lastErrForTitle.message) || lastErrForTitle || '').slice(0, 500) };
    }
    if (!responseForTitle) {
      return { title: null, model: null, error: 'no_response', status: null, body: '' };
    }
    if (!responseForTitle.ok) {
      let errBodyForTitle = '';
      try { errBodyForTitle = await responseForTitle.text(); } catch (e) {}
      return { title: null, model: null, error: 'http_error', status: responseForTitle.status, body: String(errBodyForTitle).slice(0, 500) };
    }
    let jsonForTitle;
    try { jsonForTitle = await responseForTitle.json(); } catch (e) {
      return { title: null, model: null, error: 'json_parse_failed', status: responseForTitle.status, body: String((e && e.message) || e || '').slice(0, 500) };
    }
    const rawTitleForClient = jsonForTitle && jsonForTitle.choices && jsonForTitle.choices[0] &&
      jsonForTitle.choices[0].message && jsonForTitle.choices[0].message.content;
    if (!rawTitleForClient) {
      let rawJsonForTitle = '';
      try { rawJsonForTitle = JSON.stringify(jsonForTitle); } catch (e) {}
      return { title: null, model: jsonForTitle && jsonForTitle.model || null, error: 'empty_content', status: responseForTitle.status, body: String(rawJsonForTitle).slice(0, 500) };
    }
    const titleTextForClient = String(rawTitleForClient).trim().slice(0, 80) || null;
    if (!titleTextForClient) {
      return { title: null, model: jsonForTitle.model || null, error: 'blank_title', status: responseForTitle.status, body: String(rawTitleForClient).slice(0, 500) };
    }
    return { title: titleTextForClient, model: jsonForTitle.model || PRIMARY_TITLE_MODEL };
  }

  // Side-call / secondary LLM cost: trust OpenRouter usage.cost only. No token-rate estimates
  // (those use the wrong model price for vision/summarizer/search). Returns 0 when absent.
  function costFromUsageForClient(usageForCost) {
    var cost = Number(usageForCost && usageForCost.cost);
    return (Number.isFinite(cost) && cost > 0) ? cost : 0;
  }

  nsForClient.costFromUsage = costFromUsageForClient;
  nsForClient.client = {
    streamCompletion: streamCompletionForClient,
    routingFields: routingFieldsForClient,
    fetchRawModels: fetchRawModelsForClient,
    fetchRawTtsModels: fetchRawTtsModelsForClient,
    fetchGenerationCost: fetchGenerationCostForClient,
    generateTitle: generateTitleForClient
  };

  globalScopeForClient.ABChatAgent = nsForClient;
})();
