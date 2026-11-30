// Draws the pictures view_file shows the agent: a picture scaled to the size the model can use,
// the pages of a PDF at full size, or contact sheets of page thumbnails. Which pages and how many
// is decided in agent/fileViewRules.js; this file only draws. It also draws page_view's pictures:
// items cut from a screen capture or downloaded, and the numbered grids they go into, laid out by
// agent/pageViewRules.js; and a page_act or page_observe look, the screen with each listed
// control's ref drawn on it, laid out by agent/pageLookRules.js.
//
// It needs a page canvas and pdf.js (through pdfRaster.js), so it lives in the offscreen
// document, where the agent loop runs, and in no other script list. Canvases are encoded with
// toDataURL: toBlob and convertToBlob wait for idle time, which the hidden offscreen document
// rarely gets.
(function () {
  var globalScopeForFileViewRender = globalThis;
  var nsForFileViewRender = globalScopeForFileViewRender.ABChatOffscreen || {};

  // A picture is sent as it is when it is one of these types, within the size limit, and its data
  // URL is at most this long. Anything else is drawn again as a JPEG.
  var PASS_THROUGH_TYPES_FOR_FILE_VIEW_RENDER = ['image/png', 'image/jpeg', 'image/webp'];
  var PASS_THROUGH_MAX_CHARS_FOR_FILE_VIEW_RENDER = 4 * 1024 * 1024;
  var SHEET_BACKGROUND_FOR_FILE_VIEW_RENDER = '#e5e7eb';
  var SHEET_BORDER_FOR_FILE_VIEW_RENDER = '#6b7280';
  var SHEET_LABEL_COLOR_FOR_FILE_VIEW_RENDER = '#111827';
  var SHEET_NOTE_COLOR_FOR_FILE_VIEW_RENDER = '#b91c1c';

  function rulesForFileViewRender() {
    var rulesForRender = (globalScopeForFileViewRender.ABChatAgent || {}).fileViewRules;
    if (!rulesForRender) throw new Error('view_file rules are not loaded.');
    return rulesForRender;
  }

  function bytesFromDataUrlForFileViewRender(dataUrlForBytes) {
    var textForBytes = String(dataUrlForBytes || '');
    var commaForBytes = textForBytes.indexOf(',');
    if (textForBytes.indexOf('data:') !== 0 || commaForBytes < 0) return null;
    var headerForBytes = textForBytes.slice(5, commaForBytes);
    var bodyForBytes = textForBytes.slice(commaForBytes + 1);
    var mimeForBytes = headerForBytes.split(';')[0].toLowerCase();
    var binaryForBytes;
    try {
      binaryForBytes = /;base64/i.test(headerForBytes) ? atob(bodyForBytes) : decodeURIComponent(bodyForBytes);
    } catch (errForBytes) {
      return null;
    }
    var arrayForBytes = new Uint8Array(binaryForBytes.length);
    for (var iForBytes = 0; iForBytes < binaryForBytes.length; iForBytes++) arrayForBytes[iForBytes] = binaryForBytes.charCodeAt(iForBytes) & 0xff;
    return { mime: mimeForBytes, bytes: arrayForBytes };
  }

  // A drawable picture. createImageBitmap cannot read SVG, which an <img> can.
  function decodeForFileViewRender(dataUrlForDecode) {
    var parsedForDecode = bytesFromDataUrlForFileViewRender(dataUrlForDecode);
    if (!parsedForDecode) return Promise.reject(new Error('The picture\'s data could not be read.'));
    var blobForDecode = new Blob([parsedForDecode.bytes], { type: parsedForDecode.mime || 'application/octet-stream' });
    return decodeBlobForFileViewRender(blobForDecode, parsedForDecode.mime);
  }

  function decodeBlobForFileViewRender(blobForDecode, mimeForDecode) {
    var mime = String(mimeForDecode || blobForDecode.type || '').toLowerCase().split(';')[0].trim();
    return createImageBitmap(blobForDecode).then(function (bitmapForDecode) {
      return { mime: mime, source: bitmapForDecode, width: bitmapForDecode.width, height: bitmapForDecode.height, done: function () { if (bitmapForDecode.close) bitmapForDecode.close(); } };
    }, function () {
      return new Promise(function (resolveForImage, rejectForImage) {
        var urlForImage = URL.createObjectURL(blobForDecode);
        var elementForImage = new Image();
        elementForImage.onload = function () {
          URL.revokeObjectURL(urlForImage);
          var widthForImage = elementForImage.naturalWidth || 1600;
          var heightForImage = elementForImage.naturalHeight || Math.round(widthForImage * 9 / 16);
          resolveForImage({ mime: mime, source: elementForImage, width: widthForImage, height: heightForImage, done: function () {} });
        };
        elementForImage.onerror = function () {
          URL.revokeObjectURL(urlForImage);
          rejectForImage(new Error('The picture could not be decoded.'));
        };
        elementForImage.src = urlForImage;
      });
    });
  }

  function canvasForFileViewRender(widthForCanvas, heightForCanvas) {
    var canvasElement = document.createElement('canvas');
    canvasElement.width = Math.max(1, Math.round(widthForCanvas));
    canvasElement.height = Math.max(1, Math.round(heightForCanvas));
    return canvasElement;
  }

  // A picture for the model: as it is when it is small enough and of a type every provider takes,
  // otherwise drawn on white and encoded as JPEG. Resolves to { dataUrl, width, height,
  // pictureWidth, pictureHeight }, where width and height are the source picture's own size and
  // pictureWidth and pictureHeight are the size of the picture in dataUrl.
  function scaleImageForFileViewRender(dataUrlForScale, optionsForScale) {
    var rules = rulesForFileViewRender();
    var optsForScale = optionsForScale || {};
    var maxEdgeForScale = Number(optsForScale.maxEdge) > 0 ? Number(optsForScale.maxEdge) : rules.LIMITS.imageEdge;
    var qualityForScale = Number(optsForScale.quality) > 0 ? Number(optsForScale.quality) : rules.LIMITS.pageQuality;
    return decodeForFileViewRender(dataUrlForScale).then(function (decodedForScale) {
      try {
        var widthForScale = decodedForScale.width;
        var heightForScale = decodedForScale.height;
        if (!(widthForScale > 0 && heightForScale > 0)) throw new Error('The picture has no size.');
        var fitsForScale = Math.max(widthForScale, heightForScale) <= maxEdgeForScale;
        if (fitsForScale
            && PASS_THROUGH_TYPES_FOR_FILE_VIEW_RENDER.indexOf(decodedForScale.mime) !== -1
            && String(dataUrlForScale).length <= PASS_THROUGH_MAX_CHARS_FOR_FILE_VIEW_RENDER) {
          return { dataUrl: String(dataUrlForScale), width: widthForScale, height: heightForScale, pictureWidth: widthForScale, pictureHeight: heightForScale };
        }
        var factorForScale = Math.min(1, maxEdgeForScale / Math.max(widthForScale, heightForScale));
        // An SVG with no pixels of its own is drawn as large as the limit allows.
        if (decodedForScale.mime === 'image/svg+xml') factorForScale = maxEdgeForScale / Math.max(widthForScale, heightForScale);
        var canvasForScale = canvasForFileViewRender(widthForScale * factorForScale, heightForScale * factorForScale);
        var contextForScale = canvasForScale.getContext('2d');
        contextForScale.fillStyle = '#ffffff';
        contextForScale.fillRect(0, 0, canvasForScale.width, canvasForScale.height);
        contextForScale.drawImage(decodedForScale.source, 0, 0, canvasForScale.width, canvasForScale.height);
        var encodedForScale = canvasForScale.toDataURL('image/jpeg', qualityForScale);
        var pictureWidthForScale = canvasForScale.width;
        var pictureHeightForScale = canvasForScale.height;
        canvasForScale.width = 0;
        canvasForScale.height = 0;
        return { dataUrl: encodedForScale, width: widthForScale, height: heightForScale, pictureWidth: pictureWidthForScale, pictureHeight: pictureHeightForScale };
      } finally {
        decodedForScale.done();
      }
    });
  }

  function drawLabelForFileViewRender(contextForLabel, cellForLabel, textForLabel, noteForLabel) {
    contextForLabel.textBaseline = 'middle';
    contextForLabel.font = '600 18px system-ui, -apple-system, "Segoe UI", sans-serif';
    contextForLabel.fillStyle = SHEET_LABEL_COLOR_FOR_FILE_VIEW_RENDER;
    var midForLabel = cellForLabel.labelY + (cellForLabel.y - cellForLabel.labelY) / 2;
    contextForLabel.fillText(textForLabel, cellForLabel.labelX, midForLabel);
    if (noteForLabel) {
      var widthForLabel = contextForLabel.measureText(textForLabel + '  ').width;
      contextForLabel.fillStyle = SHEET_NOTE_COLOR_FOR_FILE_VIEW_RENDER;
      contextForLabel.fillText(noteForLabel, cellForLabel.labelX + widthForLabel, midForLabel);
    }
  }

  // One contact sheet. thumbs: [{ page, dataUrl, blank, error }] in sheet order.
  function composeSheetForFileViewRender(thumbsForSheet, pageSizeForSheet) {
    var rules = rulesForFileViewRender();
    var layoutForSheet = rules.sheetLayout(pageSizeForSheet.width, pageSizeForSheet.height, thumbsForSheet.length, rules.LIMITS.sheetEdge);
    var canvasForSheet = canvasForFileViewRender(layoutForSheet.width, layoutForSheet.height);
    var contextForSheet = canvasForSheet.getContext('2d');
    contextForSheet.fillStyle = SHEET_BACKGROUND_FOR_FILE_VIEW_RENDER;
    contextForSheet.fillRect(0, 0, canvasForSheet.width, canvasForSheet.height);
    var chainForSheet = Promise.resolve();
    thumbsForSheet.forEach(function (thumbForSheet, indexForSheet) {
      chainForSheet = chainForSheet.then(function () {
        var cellForSheet = layoutForSheet.cells[indexForSheet];
        var noteForSheet = thumbForSheet.blank ? 'blank page' : (thumbForSheet.error ? 'could not be drawn' : '');
        drawLabelForFileViewRender(contextForSheet, cellForSheet, 'Page ' + thumbForSheet.page, noteForSheet);
        contextForSheet.fillStyle = '#ffffff';
        contextForSheet.fillRect(cellForSheet.x, cellForSheet.y, cellForSheet.width, cellForSheet.height);
        var drawnForSheet = !thumbForSheet.dataUrl ? Promise.resolve() : decodeForFileViewRender(thumbForSheet.dataUrl).then(function (decodedForThumb) {
          try {
            // A page of another shape than the first is fitted inside the cell, centred.
            var fitForThumb = Math.min(cellForSheet.width / decodedForThumb.width, cellForSheet.height / decodedForThumb.height);
            var widthForThumb = decodedForThumb.width * fitForThumb;
            var heightForThumb = decodedForThumb.height * fitForThumb;
            var xForThumb = cellForSheet.x + (cellForSheet.width - widthForThumb) / 2;
            var yForThumb = cellForSheet.y + (cellForSheet.height - heightForThumb) / 2;
            contextForSheet.drawImage(decodedForThumb.source, xForThumb, yForThumb, widthForThumb, heightForThumb);
          } finally {
            decodedForThumb.done();
          }
        }, function () {});
        return drawnForSheet.then(function () {
          contextForSheet.strokeStyle = SHEET_BORDER_FOR_FILE_VIEW_RENDER;
          contextForSheet.lineWidth = 1;
          contextForSheet.strokeRect(cellForSheet.x - 0.5, cellForSheet.y - 0.5, cellForSheet.width + 1, cellForSheet.height + 1);
        });
      });
    });
    return chainForSheet.then(function () {
      var encodedForSheet = canvasForSheet.toDataURL('image/jpeg', rules.LIMITS.sheetQuality);
      canvasForSheet.width = 0;
      canvasForSheet.height = 0;
      return encodedForSheet;
    });
  }

  // The pages of a PDF. options: { pages (sorted page numbers, or null for all), signal,
  // reserve(plan) }. reserve is called once the page count is known and before anything is drawn;
  // it returns '' to go on or the refusal text. Resolves to { numPages, plan, pictures, blank,
  // failed } or { error, numPages }. pictures: [{ pages, sheet, dataUrl }] in order.
  async function renderPdfForFileViewRender(bytesForPdf, optionsForPdf) {
    var rules = rulesForFileViewRender();
    var optsForPdf = optionsForPdf || {};
    var raster = (globalScopeForFileViewRender.ABChatOffscreen || {}).pdfRaster;
    if (!raster || typeof raster.openDocument !== 'function') return { error: 'The PDF renderer is not loaded.' };
    var documentForPdf;
    try {
      documentForPdf = await raster.openDocument(bytesForPdf, { signal: optsForPdf.signal || null });
    } catch (errForOpen) {
      return { error: 'The PDF could not be opened: ' + ((errForOpen && errForOpen.message) || 'unknown error') + '.' };
    }
    try {
      var planForPdf = rules.planPages(documentForPdf.numPages, optsForPdf.pages || null);
      if (planForPdf.error) return { error: planForPdf.error, numPages: documentForPdf.numPages };
      var refusalForPdf = typeof optsForPdf.reserve === 'function' ? optsForPdf.reserve(planForPdf) : '';
      if (refusalForPdf) return { error: refusalForPdf, numPages: documentForPdf.numPages };
      var picturesForPdf = [];
      var blankForPdf = [];
      var failedForPdf = [];
      var renderOneForPdf = async function (pageForRender, renderOptions) {
        try {
          var renderedForPage = await documentForPdf.renderPage(pageForRender, renderOptions);
          if (renderedForPage.error) throw new Error(renderedForPage.error);
          if (renderedForPage.blank) blankForPdf.push(pageForRender);
          return renderedForPage;
        } catch (errForPage) {
          if (optsForPdf.signal && optsForPdf.signal.aborted) throw errForPage;
          failedForPdf.push(pageForRender);
          return { page: pageForRender, dataUrl: '', blank: false, error: (errForPage && errForPage.message) || 'Page render failed.' };
        }
      };
      if (planForPdf.mode === 'full') {
        for (var iForFull = 0; iForFull < planForPdf.shown.length; iForFull++) {
          var renderedForFull = await renderOneForPdf(planForPdf.shown[iForFull], { maxEdge: rules.LIMITS.pageEdge, quality: rules.LIMITS.pageQuality });
          if (renderedForFull.dataUrl) picturesForPdf.push({ pages: [planForPdf.shown[iForFull]], sheet: false, dataUrl: renderedForFull.dataUrl });
        }
      } else {
        var sizeForSheets = await documentForPdf.pageSize(planForPdf.sheets[0][0]);
        for (var iForSheet = 0; iForSheet < planForPdf.sheets.length; iForSheet++) {
          var pagesForSheet = planForPdf.sheets[iForSheet];
          var layoutForThumb = rules.sheetLayout(sizeForSheets.width, sizeForSheets.height, pagesForSheet.length, rules.LIMITS.sheetEdge);
          var thumbEdgeForSheet = Math.max(layoutForThumb.thumbWidth, layoutForThumb.thumbHeight);
          var thumbsForSheet = [];
          for (var iForThumb = 0; iForThumb < pagesForSheet.length; iForThumb++) {
            thumbsForSheet.push(await renderOneForPdf(pagesForSheet[iForThumb], { maxEdge: thumbEdgeForSheet, quality: rules.LIMITS.sheetQuality }));
          }
          picturesForPdf.push({ pages: pagesForSheet.slice(), sheet: true, dataUrl: await composeSheetForFileViewRender(thumbsForSheet, sizeForSheets) });
        }
      }
      return { numPages: documentForPdf.numPages, plan: planForPdf, pictures: picturesForPdf, blank: blankForPdf, failed: failedForPdf };
    } finally {
      documentForPdf.close();
    }
  }

  // ---- page_view: pictures cut from a screen capture or downloaded, and labelled grids ----

  function pageRulesForFileViewRender() {
    var rulesForPage = (globalScopeForFileViewRender.ABChatAgent || {}).pageViewRules;
    if (!rulesForPage) throw new Error('page_view rules are not loaded.');
    return rulesForPage;
  }

  // Whether a drawn region is one flat colour, from a 24 x 24 copy of it on white.
  function uniformForFileViewRender(sourceForUniform, sxForUniform, syForUniform, swForUniform, shForUniform) {
    var sampleForUniform = canvasForFileViewRender(24, 24);
    var contextForUniform = sampleForUniform.getContext('2d', { willReadFrequently: true });
    contextForUniform.fillStyle = '#ffffff';
    contextForUniform.fillRect(0, 0, 24, 24);
    contextForUniform.drawImage(sourceForUniform, sxForUniform, syForUniform, swForUniform, shForUniform, 0, 0, 24, 24);
    var resultForUniform = pageRulesForFileViewRender().isUniform(contextForUniform.getImageData(0, 0, 24, 24).data);
    sampleForUniform.width = 0;
    sampleForUniform.height = 0;
    return resultForUniform;
  }

  // Draws one region of a decoded picture, on white, no larger than maxEdge, as a JPEG.
  // Resolves to { dataUrl, width, height, uniform, mean }.
  function drawRegionForFileViewRender(decodedForRegion, regionForDraw, maxEdgeForRegion, qualityForRegion) {
    var sx = Math.max(0, Math.floor(regionForDraw.x));
    var sy = Math.max(0, Math.floor(regionForDraw.y));
    var sw = Math.min(decodedForRegion.width - sx, Math.ceil(regionForDraw.width));
    var sh = Math.min(decodedForRegion.height - sy, Math.ceil(regionForDraw.height));
    if (!(sw > 0 && sh > 0)) return { error: 'It is outside the captured screen.' };
    var factor = Math.min(1, maxEdgeForRegion / Math.max(sw, sh));
    if (decodedForRegion.mime === 'image/svg+xml') factor = maxEdgeForRegion / Math.max(sw, sh);
    var canvasForRegion = canvasForFileViewRender(sw * factor, sh * factor);
    var contextForRegion = canvasForRegion.getContext('2d');
    contextForRegion.fillStyle = '#ffffff';
    contextForRegion.fillRect(0, 0, canvasForRegion.width, canvasForRegion.height);
    contextForRegion.drawImage(decodedForRegion.source, sx, sy, sw, sh, 0, 0, canvasForRegion.width, canvasForRegion.height);
    var uniformForRegion = uniformForFileViewRender(canvasForRegion, 0, 0, canvasForRegion.width, canvasForRegion.height);
    var encodedForRegion = canvasForRegion.toDataURL('image/jpeg', qualityForRegion);
    var out = { dataUrl: encodedForRegion, width: canvasForRegion.width, height: canvasForRegion.height, uniform: uniformForRegion.uniform, mean: uniformForRegion.mean };
    canvasForRegion.width = 0;
    canvasForRegion.height = 0;
    return out;
  }

  // Cuts regions out of a screen capture. regions: [{ x, y, width, height }] in CSS pixels of a
  // viewport of viewportWidth x viewportHeight; the capture is in device pixels, so each region is
  // scaled by the capture's own size over the viewport's, which also covers page zoom. Resolves to
  // one entry per region, { dataUrl, width, height, uniform, mean } or { error }.
  function cropRegionsForFileViewRender(captureDataUrlForCrop, regionsForCrop, optionsForCrop) {
    var opts = optionsForCrop || {};
    var maxEdge = Number(opts.maxEdge) > 0 ? Number(opts.maxEdge) : rulesForFileViewRender().LIMITS.imageEdge;
    var quality = rulesForFileViewRender().LIMITS.pageQuality;
    return decodeForFileViewRender(captureDataUrlForCrop).then(function (decodedForCrop) {
      try {
        var scaleX = decodedForCrop.width / (Number(opts.viewportWidth) || decodedForCrop.width);
        var scaleY = decodedForCrop.height / (Number(opts.viewportHeight) || decodedForCrop.height);
        return (Array.isArray(regionsForCrop) ? regionsForCrop : []).map(function (regionForCrop) {
          try {
            return drawRegionForFileViewRender(decodedForCrop, {
              x: regionForCrop.x * scaleX,
              y: regionForCrop.y * scaleY,
              width: regionForCrop.width * scaleX,
              height: regionForCrop.height * scaleY
            }, maxEdge, quality);
          } catch (errForRegion) {
            return { error: 'It could not be cut from the screen: ' + ((errForRegion && errForRegion.message) || 'unknown error') + '.' };
          }
        });
      } finally {
        decodedForCrop.done();
      }
    });
  }

  // A picture from a Blob (a download) or a data URL (a canvas or inline image from the page), no
  // larger than maxEdge, as a JPEG on white. Resolves to { dataUrl, width, height, naturalWidth,
  // naturalHeight, uniform, mean }.
  function loadPictureForFileViewRender(sourceForLoad, optionsForLoad) {
    var opts = optionsForLoad || {};
    var maxEdge = Number(opts.maxEdge) > 0 ? Number(opts.maxEdge) : rulesForFileViewRender().LIMITS.imageEdge;
    var quality = rulesForFileViewRender().LIMITS.pageQuality;
    var decodedPromise = typeof sourceForLoad === 'string'
      ? decodeForFileViewRender(sourceForLoad)
      : decodeBlobForFileViewRender(sourceForLoad, opts.mime);
    return decodedPromise.then(function (decodedForLoad) {
      try {
        if (!(decodedForLoad.width > 0 && decodedForLoad.height > 0)) throw new Error('The picture has no size.');
        var drawn = drawRegionForFileViewRender(decodedForLoad, { x: 0, y: 0, width: decodedForLoad.width, height: decodedForLoad.height }, maxEdge, quality);
        if (drawn.error) throw new Error(drawn.error);
        drawn.naturalWidth = decodedForLoad.width;
        drawn.naturalHeight = decodedForLoad.height;
        return drawn;
      } finally {
        decodedForLoad.done();
      }
    });
  }

  // One page_view grid. entries: [{ label, note, dataUrl, width, height }] in grid order; the
  // layout comes from pageViewRules.gridLayout over the entries' shapes. Each cell has its number
  // in the strip above it, and a note after the number in grey (such as a video's time).
  function composeGridForFileViewRender(entriesForGrid) {
    var rules = rulesForFileViewRender();
    var entries = Array.isArray(entriesForGrid) ? entriesForGrid : [];
    var layoutForGrid = pageRulesForFileViewRender().gridLayout(entries.map(function (entry) {
      return entry.width > 0 && entry.height > 0 ? entry.width / entry.height : 1;
    }), rules.LIMITS.sheetEdge);
    var canvasForGrid = canvasForFileViewRender(layoutForGrid.width, layoutForGrid.height);
    var contextForGrid = canvasForGrid.getContext('2d');
    contextForGrid.fillStyle = SHEET_BACKGROUND_FOR_FILE_VIEW_RENDER;
    contextForGrid.fillRect(0, 0, canvasForGrid.width, canvasForGrid.height);
    var chainForGrid = Promise.resolve();
    entries.forEach(function (entryForGrid, indexForGrid) {
      chainForGrid = chainForGrid.then(function () {
        var cell = layoutForGrid.cells[indexForGrid];
        contextForGrid.textBaseline = 'middle';
        contextForGrid.font = '700 20px system-ui, -apple-system, "Segoe UI", sans-serif';
        contextForGrid.fillStyle = SHEET_LABEL_COLOR_FOR_FILE_VIEW_RENDER;
        var midForLabel = cell.labelY + (cell.y - cell.labelY) / 2;
        var numberText = String(entryForGrid.label);
        contextForGrid.fillText(numberText, cell.labelX, midForLabel);
        if (entryForGrid.note) {
          var numberWidth = contextForGrid.measureText(numberText + '  ').width;
          contextForGrid.font = '500 15px system-ui, -apple-system, "Segoe UI", sans-serif';
          contextForGrid.fillStyle = '#4b5563';
          var room = cell.width - numberWidth;
          var fullNote = String(entryForGrid.note);
          var note = fullNote;
          if (contextForGrid.measureText(note).width > room) {
            var cut = fullNote;
            while (cut.length > 1 && contextForGrid.measureText(cut + '...').width > room) cut = cut.slice(0, -1);
            note = cut + '...';
          }
          if (room > 20) contextForGrid.fillText(note, cell.labelX + numberWidth, midForLabel);
        }
        contextForGrid.fillStyle = '#ffffff';
        contextForGrid.fillRect(cell.x, cell.y, cell.width, cell.height);
        return decodeForFileViewRender(entryForGrid.dataUrl).then(function (decodedForCell) {
          try {
            var fit = Math.min(cell.width / decodedForCell.width, cell.height / decodedForCell.height);
            var drawWidth = decodedForCell.width * fit;
            var drawHeight = decodedForCell.height * fit;
            contextForGrid.drawImage(decodedForCell.source, cell.x + (cell.width - drawWidth) / 2, cell.y + (cell.height - drawHeight) / 2, drawWidth, drawHeight);
          } finally {
            decodedForCell.done();
          }
        }, function () {}).then(function () {
          contextForGrid.strokeStyle = SHEET_BORDER_FOR_FILE_VIEW_RENDER;
          contextForGrid.lineWidth = 1;
          contextForGrid.strokeRect(cell.x - 0.5, cell.y - 0.5, cell.width + 1, cell.height + 1);
        });
      });
    });
    return chainForGrid.then(function () {
      var encodedForGrid = canvasForGrid.toDataURL('image/jpeg', rules.LIMITS.sheetQuality);
      var out = { dataUrl: encodedForGrid, width: canvasForGrid.width, height: canvasForGrid.height };
      canvasForGrid.width = 0;
      canvasForGrid.height = 0;
      return out;
    });
  }

  // A page_act or page_observe look: the capture scaled to the size the model is sent, with a red
  // box round each listed control on screen and its ref in a tag beside the box. labels: [{ ref, x,
  // y, width, height }] in CSS pixels of a viewport of viewport.width; agent/pageLookRules.js moves
  // them into the picture and places the tags. Boxes are drawn before tags, so no box line crosses
  // a number. Resolves to { dataUrl, width, height, drawn }, where drawn lists the refs boxed.
  // options: { focus, obstacles }, both in CSS pixels of the viewport. focus, the acted control's
  // box, lets pageLookRules.planPicture crop to the area around it; obstacles are the other
  // controls on screen, which tags keep clear of. Returns cropped: true when it cropped.
  function labelRefsForFileViewRender(captureDataUrlForLabels, labelsForDraw, viewportForDraw, optionsForDraw) {
    var drawOptions = optionsForDraw || {};
    var rules = rulesForFileViewRender();
    var lookRules = (globalScopeForFileViewRender.ABChatAgent || {}).pageLookRules;
    if (!lookRules) return Promise.reject(new Error('The look rules are not loaded.'));
    var limits = lookRules.LIMITS;
    var colors = lookRules.COLORS;
    return decodeForFileViewRender(captureDataUrlForLabels).then(function (decodedForLabels) {
      try {
        var widthForLabels = decodedForLabels.width;
        var heightForLabels = decodedForLabels.height;
        if (!(widthForLabels > 0 && heightForLabels > 0)) throw new Error('The capture has no size.');
        var planForLabels = lookRules.planPicture({ width: widthForLabels, height: heightForLabels }, viewportForDraw,
          drawOptions.focus || null, rules.LIMITS.imageEdge);
        var canvasForLabels = canvasForFileViewRender(planForLabels.picture.width, planForLabels.picture.height);
        var contextForLabels = canvasForLabels.getContext('2d');
        var sourceForLabels = planForLabels.source;
        contextForLabels.drawImage(decodedForLabels.source, sourceForLabels.x, sourceForLabels.y, sourceForLabels.width, sourceForLabels.height,
          0, 0, canvasForLabels.width, canvasForLabels.height);
        var pictureForLabels = { width: canvasForLabels.width, height: canvasForLabels.height };
        var boxesForLabels = lookRules.scaleBoxes(labelsForDraw, viewportForDraw, pictureForLabels, planForLabels.crop);
        var obstaclesForLabels = lookRules.scaleRects(drawOptions.obstacles || [], viewportForDraw, pictureForLabels, planForLabels.crop);
        contextForLabels.font = '700 ' + limits.tagFontPx + 'px system-ui, -apple-system, "Segoe UI", sans-serif';
        var tagWidthsForLabels = {};
        boxesForLabels.forEach(function (boxForWidth) {
          tagWidthsForLabels[boxForWidth.ref] = contextForLabels.measureText(String(boxForWidth.ref)).width + limits.tagPadPx * 2;
        });
        var placedForLabels = lookRules.placeTags(boxesForLabels, tagWidthsForLabels, pictureForLabels, obstaclesForLabels);
        contextForLabels.lineWidth = limits.boxLinePx;
        contextForLabels.strokeStyle = colors.box;
        placedForLabels.forEach(function (placedForBox) {
          var boxForStroke = placedForBox.box;
          contextForLabels.strokeRect(boxForStroke.x + 1, boxForStroke.y + 1, Math.max(1, boxForStroke.width - 2), Math.max(1, boxForStroke.height - 2));
        });
        contextForLabels.textBaseline = 'middle';
        contextForLabels.textAlign = 'left';
        placedForLabels.forEach(function (placedForTag) {
          var tagForDraw = placedForTag.tag;
          contextForLabels.fillStyle = colors.tag;
          contextForLabels.fillRect(tagForDraw.x, tagForDraw.y, tagForDraw.width, tagForDraw.height);
          contextForLabels.fillStyle = colors.text;
          contextForLabels.fillText(String(placedForTag.ref), tagForDraw.x + limits.tagPadPx, tagForDraw.y + tagForDraw.height / 2 + 0.5);
        });
        var encodedForLabels = canvasForLabels.toDataURL('image/jpeg', rules.LIMITS.pageQuality);
        canvasForLabels.width = 0;
        canvasForLabels.height = 0;
        return {
          dataUrl: encodedForLabels,
          width: pictureForLabels.width,
          height: pictureForLabels.height,
          cropped: !!planForLabels.crop,
          drawn: placedForLabels.map(function (placedForRef) { return placedForRef.ref; })
        };
      } finally {
        decodedForLabels.done();
      }
    });
  }

  nsForFileViewRender.fileViewRender = {
    scaleImage: scaleImageForFileViewRender,
    renderPdf: renderPdfForFileViewRender,
    cropRegions: cropRegionsForFileViewRender,
    loadPicture: loadPictureForFileViewRender,
    composeGrid: composeGridForFileViewRender,
    labelRefs: labelRefsForFileViewRender
  };
  globalScopeForFileViewRender.ABChatOffscreen = nsForFileViewRender;
})();
