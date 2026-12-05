(function () {
  const globalScopeForGuideMeGate = globalThis;
  const nsForGuideMeGate = globalScopeForGuideMeGate.ABChatAgent || {};
  if (!nsForGuideMeGate.hooks || typeof nsForGuideMeGate.hooks.register !== 'function') {
    globalScopeForGuideMeGate.ABChatAgent = nsForGuideMeGate;
    return;
  }

  // With Guide me on, the user does every step and the agent shows them with page_guide, so a call
  // that acts on a page or changes tabs is refused. The loop sets turnContext.guideMe from the latest
  // user message, which carries the chat's switch as it was when the message was sent. The list of
  // such tools is the one the page_guide round rule uses (agent/pageMutatorBatchGate.js), so a tool
  // added there is refused here too.
  //
  // It runs ahead of builtin-guide-gate (priority 10), so a call that is refused anyway does not get
  // a guide sent with its refusal.
  const REFUSAL_FOR_GUIDE_ME_GATE =
    'Not run: Guide me is on, so the user does every step on the page themselves and you do not act on a page or change tabs. ' +
    'Show this step with page_guide instead. If the user asked you to do it for them, tell them to turn off Guide me in the + menu first.';

  nsForGuideMeGate.hooks.register('PreToolUse', {
    name: 'guide-me-gate',
    priority: 20,
    handler: async function (payloadForGuideMeGate, turnContextForGuideMeGate) {
      if (!payloadForGuideMeGate || !turnContextForGuideMeGate || turnContextForGuideMeGate.guideMe !== true) return;
      const gateForGuideMe = (globalScopeForGuideMeGate.ABChatAgent || {}).pageMutatorBatchGate;
      if (!gateForGuideMe || typeof gateForGuideMe.actsOnPageOrTabs !== 'function') return;
      if (!gateForGuideMe.actsOnPageOrTabs(payloadForGuideMeGate.toolName, payloadForGuideMeGate.args)) return;
      return {
        block: {
          reason: REFUSAL_FOR_GUIDE_ME_GATE,
          code: 'guide-me',
          result: { guide_me: true }
        }
      };
    }
  });

  globalScopeForGuideMeGate.ABChatAgent = nsForGuideMeGate;
})();
