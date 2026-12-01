(function () {
  // The Rendered view of the attachment preview. The panel frames this page and posts it a
  // chip's HTML; it draws that HTML in a child frame whose sandbox has no allow-scripts.
  //
  // This page is listed under the manifest's sandbox.pages, so it runs at an opaque origin with
  // no chrome.* APIs, and it is web-accessible, so any website can frame it and post to it. A
  // website gains nothing that way: all the page does is render HTML with scripts off. Keep it
  // that way. Never give this page a route to chrome.runtime, storage or the panel.
  const previewNsForPage = (globalThis.ABChatContent || {}).htmlPreview;

  function renderForPage(htmlForRender, baseUrlForRender) {
    const builtForRender = previewNsForPage.buildDocument(htmlForRender, { baseUrl: baseUrlForRender });
    const frameForRender = document.createElement('iframe');
    frameForRender.setAttribute('sandbox', previewNsForPage.FRAME_SANDBOX);
    frameForRender.setAttribute('referrerpolicy', 'no-referrer');
    frameForRender.title = 'Rendered preview';
    frameForRender.srcdoc = builtForRender.html;
    const previousForRender = document.querySelector('iframe');
    if (previousForRender) previousForRender.replaceWith(frameForRender);
    else document.body.appendChild(frameForRender);
  }

  window.addEventListener('message', function (eventForPage) {
    if (!previewNsForPage || typeof previewNsForPage.buildDocument !== 'function') return;
    if (eventForPage.source !== window.parent) return;
    const dataForPage = eventForPage.data;
    if (!dataForPage || dataForPage.type !== previewNsForPage.MESSAGE_TYPE) return;
    if (typeof dataForPage.html !== 'string') return;
    renderForPage(dataForPage.html, typeof dataForPage.baseUrl === 'string' ? dataForPage.baseUrl : '');
  });
})();
