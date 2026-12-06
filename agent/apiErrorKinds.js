// Names the kind of a failed model request, so the chat can show a fix under the error notice.
//
// The agent loop calls classify() when a run ends on an error and saves the result on the notice
// as errorKind. The panel looks the kind up in panel/panelHints.js and shows that hint's text and
// buttons; a kind it does not know shows nothing. Notices never reach the model (contextBuilder
// skips systemNotice messages), so the kind changes no request.
//
// The kind is decided here, where the status and the model are known, and not from the notice
// text in the panel: the text carries OpenRouter's own wording, which changes, and the panel
// cannot tell which model a past error came from.
//
// Pure: no DOM and no chrome.*, so tests/apiErrorKinds.test.js requires it from Node.
(function () {
  const globalScopeForApiErrorKinds = globalThis;
  const nsForApiErrorKinds = globalScopeForApiErrorKinds.ABChatAgent || {};

  // Every kind the panel has a hint for. classify() returns one of these or ''.
  const KINDS_FOR_API_ERROR_KINDS = [
    'key-refused',
    'out-of-credits',
    'content-refused',
    'free-data-policy',
    'model-unavailable',
    'rate-limited-free',
    'provider-busy',
    'context-too-long'
  ];

  // OpenRouter's 404 when the account's privacy settings rule out every endpoint of the model,
  // which in practice means a free model whose providers may train on prompts.
  const DATA_POLICY_PATTERN_FOR_API_ERROR_KINDS = /data policy/i;

  // A 400 for a request longer than the model's context window. Providers word it differently.
  const CONTEXT_LENGTH_PATTERN_FOR_API_ERROR_KINDS = /context length|context window|maximum context|too many tokens|prompt is too long|context_length_exceeded/i;

  // The same rule as the panel's free model notice: a ':free' variant, or the openrouter/free
  // router, which only routes to free variants. Their rate limits come with the free endpoint.
  function isFreeModelIdForApiErrorKinds(modelIdForCheck) {
    const idForCheck = String(modelIdForCheck || '').trim().toLowerCase();
    if (!idForCheck) return false;
    return idForCheck === 'openrouter/free' || idForCheck.endsWith(':free');
  }

  // infoForClassify: { status, body, isCreditsError, model }. status is the HTTP status of the last
  // attempt (the client retries 429 and 5xx before giving up), body its response text.
  function classifyForApiErrorKinds(infoForClassify) {
    const safeInfoForClassify = infoForClassify && typeof infoForClassify === 'object' ? infoForClassify : {};
    const statusForClassify = Number(safeInfoForClassify.status) || 0;
    const bodyForClassify = typeof safeInfoForClassify.body === 'string' ? safeInfoForClassify.body : '';
    if (safeInfoForClassify.isCreditsError === true || statusForClassify === 402) return 'out-of-credits';
    if (statusForClassify === 401) return 'key-refused';
    if (statusForClassify === 403) return 'content-refused';
    if (statusForClassify === 404) {
      return DATA_POLICY_PATTERN_FOR_API_ERROR_KINDS.test(bodyForClassify) ? 'free-data-policy' : 'model-unavailable';
    }
    if (statusForClassify === 503) return 'model-unavailable';
    if (statusForClassify === 429) {
      return isFreeModelIdForApiErrorKinds(safeInfoForClassify.model) ? 'rate-limited-free' : 'provider-busy';
    }
    if (statusForClassify === 408 || statusForClassify === 500 || statusForClassify === 502 || statusForClassify === 504) {
      return 'provider-busy';
    }
    if (statusForClassify === 413) return 'context-too-long';
    if (statusForClassify === 400 && CONTEXT_LENGTH_PATTERN_FOR_API_ERROR_KINDS.test(bodyForClassify)) {
      return 'context-too-long';
    }
    return '';
  }

  nsForApiErrorKinds.apiErrorKinds = {
    KINDS: KINDS_FOR_API_ERROR_KINDS.slice(),
    classify: classifyForApiErrorKinds,
    isFreeModelId: isFreeModelIdForApiErrorKinds
  };
  globalScopeForApiErrorKinds.ABChatAgent = nsForApiErrorKinds;

  if (typeof module === 'object' && module && module.exports) {
    module.exports = nsForApiErrorKinds.apiErrorKinds;
  }
})();
