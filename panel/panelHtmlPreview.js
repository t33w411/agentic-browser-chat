(function () {
  const globalScope = globalThis;
  const ns = globalScope.ABChatContent || {};

  // Prepares an HTML chip's markup for the attachment preview's Rendered view. The markup is
  // shown in a srcdoc frame whose sandbox has no allow-scripts, inside the extension page
  // preview/htmlPreview.html. The sandbox is what keeps scripts off. The policy written in here
  // is a second layer, and the rest makes a stripped capture readable.

  // Past this the preview renders the first part, and the panel says so. A capture cut short
  // still renders, because the parser closes whatever was left open.
  const MAX_RENDER_CHARS = 2000000;

  // No allow-scripts, allow-forms, allow-same-origin or allow-top-navigation. Popups are
  // allowed, and escape the sandbox, only so a clicked link opens as an ordinary tab. The
  // extension page's own sandbox (manifest content_security_policy.sandbox) must allow the same
  // two, or the child cannot open anything.
  const FRAME_SANDBOX = 'allow-popups allow-popups-to-escape-sandbox';

  // Images, stylesheets, fonts and media load. Scripts, plugins, nested frames, workers and
  // form posts do not.
  const CONTENT_POLICY = "script-src 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'; form-action 'none'";

  // :where() has no specificity, so any rule of the document's own wins over these.
  const BASE_STYLE = ':where(html){background:#fff;color:#0f172a}'
    + ':where(body){margin:16px;font:14px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}'
    + ':where(img,video){max-width:100%;height:auto}'
    + ':where(table){border-collapse:collapse}';

  const MESSAGE_TYPE = 'abchat-html-preview-render';

  // One attribute: a quoted value may hold a '>', so a tag ends only at a '>' outside quotes.
  const TAG_BODY_SOURCE = '((?:[^>"\']|"[^"]*"|\'[^\']*\')*)';
  const PLACEHOLDER_OPEN_RE = /<img_[a-z0-9]+(?=[\s>\/])/gi;
  const PLACEHOLDER_CLOSE_RE = /<\/img_[a-z0-9]+\s*>/gi;
  const BASE_TAG_RE = new RegExp('<base(?=[\\s>/])' + TAG_BODY_SOURCE + '>', 'gi');
  const META_TAG_RE = new RegExp('<meta(?=[\\s>/])' + TAG_BODY_SOURCE + '>', 'gi');
  const LINK_TAG_RE = new RegExp('<(a|area)(?=[\\s>/])' + TAG_BODY_SOURCE + '>', 'gi');
  const TARGET_ATTR_RE = /\s+target\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+)/gi;
  const HREF_ATTR_RE = /\s+href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i;
  const REFRESH_RE = /http-equiv\s*=\s*["']?\s*refresh/i;
  const DOCTYPE_RE = /<!doctype[^>]*>/i;
  const HTML_TAG_RE = /<html(?=[\s>])/i;

  function escapeAttribute(valueForEscape) {
    return String(valueForEscape)
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  // Only a web page's address can resolve the capture's relative links. Anything else (an
  // uploaded file has none) leaves them to resolve against nothing useful, which is no worse.
  function pageBaseUrl(urlForBase) {
    const textForBase = String(urlForBase || '').trim();
    if (!textForBase) return '';
    try {
      const parsedForBase = new URL(textForBase);
      if (parsedForBase.protocol === 'http:' || parsedForBase.protocol === 'https:') return parsedForBase.href;
    } catch (errorForBase) { /* not a URL */ }
    return '';
  }

  // The flattener writes each image as <img_jpg src alt>, a tag no browser draws, and drops its
  // closing tag, so an unknown open element would also swallow everything after it.
  function restoreImagePlaceholders(htmlForImages) {
    return htmlForImages.replace(PLACEHOLDER_CLOSE_RE, '').replace(PLACEHOLDER_OPEN_RE, '<img');
  }

  // The preview's own <base> must be the only one, so its href and target hold. A refresh would
  // load another page into the frame.
  function removeBaseAndRefresh(htmlForStrip) {
    return htmlForStrip
      .replace(BASE_TAG_RE, '')
      .replace(META_TAG_RE, function (tagForMeta, attrsForMeta) {
        return REFRESH_RE.test(attrsForMeta) ? '' : tagForMeta;
      });
  }

  // A link's own target would override <base target="_blank">: _self loads the page inside the
  // preview, and _top does nothing in a sandbox. A link to "#id" resolves against the base URL
  // rather than this document, so it would open the source page in a new tab instead of
  // scrolling; it loses its href and stays as text.
  function rewriteLinks(htmlForLinks) {
    return htmlForLinks.replace(LINK_TAG_RE, function (tagForLink, nameForLink, attrsForLink) {
      let attrsOutForLink = attrsForLink.replace(TARGET_ATTR_RE, '');
      const hrefMatchForLink = HREF_ATTR_RE.exec(attrsOutForLink);
      if (hrefMatchForLink) {
        const hrefValueForLink = String(hrefMatchForLink[1] || hrefMatchForLink[2] || hrefMatchForLink[3] || '').trim();
        if (hrefValueForLink.charAt(0) === '#') {
          attrsOutForLink = attrsOutForLink.replace(HREF_ATTR_RE, '');
        }
      }
      return '<' + nameForLink + attrsOutForLink + '>';
    });
  }

  function headPrefix(baseUrlForHead) {
    const baseHrefForHead = pageBaseUrl(baseUrlForHead);
    return '<meta http-equiv="Content-Security-Policy" content="' + escapeAttribute(CONTENT_POLICY) + '">'
      + '<meta name="referrer" content="no-referrer">'
      + '<base' + (baseHrefForHead ? ' href="' + escapeAttribute(baseHrefForHead) + '"' : '') + ' target="_blank">'
      + '<style>' + BASE_STYLE + '</style>';
  }

  // The prefix goes right after the doctype, never before it, which would put the page in quirks
  // mode. Elements before <html> and <head> are placed in the head by the parser, and the
  // document's own <head> tag is then ignored while its contents still land in the head, so
  // nothing here has to find the head. A fragment (every capture) gets a doctype of its own, so
  // it renders in standards mode. A document without one keeps the quirks mode it was written for.
  function buildDocument(htmlForBuild, optionsForBuild) {
    const sourceForBuild = String(htmlForBuild || '');
    const baseUrlForBuild = optionsForBuild && optionsForBuild.baseUrl;
    const truncatedForBuild = sourceForBuild.length > MAX_RENDER_CHARS;
    let bodyForBuild = truncatedForBuild ? sourceForBuild.slice(0, MAX_RENDER_CHARS) : sourceForBuild;
    bodyForBuild = rewriteLinks(removeBaseAndRefresh(restoreImagePlaceholders(bodyForBuild)));
    const prefixForBuild = headPrefix(baseUrlForBuild);
    const doctypeMatchForBuild = DOCTYPE_RE.exec(bodyForBuild);
    let documentForBuild;
    if (doctypeMatchForBuild) {
      const endForBuild = doctypeMatchForBuild.index + doctypeMatchForBuild[0].length;
      documentForBuild = bodyForBuild.slice(0, endForBuild) + prefixForBuild + bodyForBuild.slice(endForBuild);
    } else if (HTML_TAG_RE.test(bodyForBuild)) {
      documentForBuild = prefixForBuild + bodyForBuild;
    } else {
      documentForBuild = '<!doctype html>' + prefixForBuild + bodyForBuild;
    }
    return {
      html: documentForBuild,
      truncated: truncatedForBuild,
      totalChars: sourceForBuild.length,
      renderedChars: Math.min(sourceForBuild.length, MAX_RENDER_CHARS)
    };
  }

  ns.htmlPreview = {
    MAX_RENDER_CHARS: MAX_RENDER_CHARS,
    FRAME_SANDBOX: FRAME_SANDBOX,
    CONTENT_POLICY: CONTENT_POLICY,
    MESSAGE_TYPE: MESSAGE_TYPE,
    PAGE_PATH: 'preview/htmlPreview.html',
    buildDocument: buildDocument,
    pageBaseUrl: pageBaseUrl
  };

  globalScope.ABChatContent = ns;

  if (typeof module === 'object' && module && module.exports) {
    module.exports = ns.htmlPreview;
  }
})();
