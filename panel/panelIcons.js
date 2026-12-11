(function () {
  const globalScope = globalThis;
  const ns = globalScope.ABChatContent || {};
  const icons = ns.icons || {};

  // Path data is from Lucide stroke-style icons (24x24 viewBox, fill none, round caps/joins).

  function svgForPanelIcon(size, strokeWidth, body, extraAttrs, fillValue, strokeValue) {
    var attrs = extraAttrs ? ' ' + extraAttrs : '';
    var fill = fillValue || 'none';
    var stroke = strokeValue || 'currentColor';
    var strokeAttrs = stroke === 'none'
      ? ''
      : ' stroke="' + stroke + '" stroke-width="' + strokeWidth + '" stroke-linecap="round" stroke-linejoin="round"';
    return '<svg' + attrs + ' width="' + size + '" height="' + size + '" viewBox="0 0 24 24" fill="' + fill + '"' + strokeAttrs + '>' + body + '</svg>';
  }

  var xPaths = '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>';
  var plusPaths = '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>';
  var minusPaths = '<line x1="5" y1="12" x2="19" y2="12"/>';
  var refreshPaths = '<polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/>';
  var chevronLeftPath = '<polyline points="15 18 9 12 15 6"/>';
  var chevronRightPath = '<polyline points="9 18 15 12 9 6"/>';
  var chevronDownPath = '<polyline points="6 9 12 15 18 9"/>';
  var chevronUpPath = '<polyline points="18 15 12 9 6 15"/>';
  var arrowDownPath = '<line x1="12" y1="5" x2="12" y2="19"/><polyline points="19 12 12 19 5 12"/>';
  var arrowUpPath = '<line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/>';
  var searchPaths = '<circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>';
  var filterPaths = '<polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/>';
  var starPath = '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>';
  var zapPath = '<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>';
  var moonPath = '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>';
  var sunPaths = '<circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/>';
  var fileOutlinePaths = '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/>';
  var fileTextPaths = fileOutlinePaths + '<line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/>';
  var noteEditPaths = '<path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>';
  var messagePath = '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>';
  var checkPath = '<polyline points="20 6 9 17 4 12"/>';
  var globePaths = '<circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>';
  var layersPaths = '<polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/>';
  var mousePointerClickPaths = '<path d="M14 4.1 12 6"/><path d="m5.1 8-2.9-.8"/><path d="m6 12-1.9 2"/><path d="M7.2 2.2 8 5.1"/><path d="M9.037 9.69a.498.498 0 0 1 .653-.653l11 4.5a.5.5 0 0 1-.074.949l-4.349 1.041a1 1 0 0 0-.74.739l-1.04 4.35a.5.5 0 0 1-.95.074z"/>';
  var telescopePaths = '<path d="m10.065 12.493-6.18 1.318a.934.934 0 0 1-1.108-.702l-.537-2.15a1.07 1.07 0 0 1 .691-1.265l13.504-4.44"/><path d="m13.56 11.747 4.332-.924"/><path d="m16 21-3.105-6.21"/><path d="M16.485 5.94a2 2 0 0 1 1.455-2.425l1.09-.272a1 1 0 0 1 1.212.727l1.515 6.06a1 1 0 0 1-.727 1.213l-1.09.272a2 2 0 0 1-2.425-1.455z"/><path d="m6.158 8.633 1.114 4.456"/><path d="m8 21 3.105-6.21"/><circle cx="12" cy="13" r="2"/>';
  var contentSelectorPaths = '<path d="M12.034 12.681a.498.498 0 0 1 .647-.647l9 3.5a.5.5 0 0 1-.033.943l-3.444 1.068a1 1 0 0 0-.66.66l-1.067 3.443a.5.5 0 0 1-.943.033z"/><path d="M5 3a2 2 0 0 0-2 2"/><path d="M19 3a2 2 0 0 1 2 2"/><path d="M5 21a2 2 0 0 1-2-2"/><path d="M9 3h1"/><path d="M9 21h2"/><path d="M14 3h1"/><path d="M3 9v1"/><path d="M21 9v2"/><path d="M3 14v1"/>';
  var syncPaths = '<polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/>';
  var settingsPaths = '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>';
  var reducePaths = '<polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="10" y1="14" x2="3" y2="21"/><line x1="21" y1="3" x2="14" y2="10"/>';
  var expandPaths = '<polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/>';
  var offlinePaths = '<line x1="1" y1="1" x2="23" y2="23"/><path d="M16.72 11.06A10.94 10.94 0 0 1 19 12.55"/><path d="M5 12.55a10.94 10.94 0 0 1 5.17-2.39"/><path d="M10.71 5.05A16 16 0 0 1 22.56 9"/><path d="M1.42 9a15.91 15.91 0 0 1 4.7-2.88"/><path d="M8.53 16.11a6 6 0 0 1 6.95 0"/><line x1="12" y1="20" x2="12.01" y2="20"/>';
  var imagePaths = '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/>';
  var screenshotPaths = '<rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/>';
  var uploadPaths = '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>';
  var browserTabPaths = '<rect x="2" y="3" width="20" height="18" rx="2"/><line x1="2" y1="9" x2="22" y2="9"/><line x1="9" y1="3" x2="9" y2="9"/>';
  var spreadsheetPaths = '<rect x="3" y="3" width="18" height="18" rx="2"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="3" y1="15" x2="21" y2="15"/><line x1="9" y1="3" x2="9" y2="21"/><line x1="15" y1="3" x2="15" y2="21"/>';
  var sendPaths = '<line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/>';
  var calendarPaths = '<rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/><line x1="8" y1="14" x2="8" y2="14"/><line x1="12" y1="14" x2="12" y2="14"/>';
  var playPath = '<polygon points="5 3 19 12 5 21 5 3"/>';
  var questionPaths = '<circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/>';
  var pausePaths = '<rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/>';
  var copyPaths = '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>';
  var videoPaths = '<path d="m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5"/><rect x="2" y="6" width="14" height="12" rx="2"/>';
  var audioPaths = '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>';
  var downloadPaths = '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>';
  var chipTabPaths = '<rect x="3" y="3" width="18" height="18" rx="2"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="9" y1="21" x2="9" y2="9"/>';
  var cameraPaths = '<path d="M4 7h4l2-2h4l2 2h4v12H4z"/><circle cx="12" cy="13" r="4"/>';
  var pastePaths = '<path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><rect x="8" y="2" width="8" height="4" rx="1" ry="1"/>';
  var trashPaths = '<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4h6v2"/>';
  var bookmarkPaths = '<path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/>';
  var codePaths = '<polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/>';
  var stopSquarePath = '<rect x="4" y="4" width="16" height="16" rx="2"/>';
  var volumePaths = '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>';
  var bellPaths = '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>';
  var paperclipPaths = '<path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/>';
  var brainPaths = '<path d="M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z"/><path d="M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z"/><path d="M15 13a4.5 4.5 0 0 1-3-4 4.5 4.5 0 0 1-3 4"/><path d="M17.599 6.5a3 3 0 0 0 .399-1.375"/><path d="M6.003 5.125A3 3 0 0 0 6.401 6.5"/><path d="M3.477 10.896a4 4 0 0 1 .585-.396"/><path d="M19.938 10.5a4 4 0 0 1 .585.396"/><path d="M6 18a4 4 0 0 1-1.967-.516"/><path d="M19.967 17.484A4 4 0 0 1 18 18"/>';
  var eyePaths = '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>';
  var eyeOffPaths = '<path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/>';
  var historyPaths = '<path d="M3 3v5h5"/><path d="M3.05 13A9 9 0 1 0 6 5.3L3 8"/><path d="M12 7v5l4 2"/>';
  var micPaths = '<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="22"/><line x1="8" y1="22" x2="16" y2="22"/>';
  var dollarPaths = '<line x1="12" y1="1" x2="12" y2="23"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/>';
  var shieldAlertPaths = '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>';

  icons.x10 = svgForPanelIcon(10, 2.5, xPaths);
  icons.x12 = svgForPanelIcon(12, 2.5, xPaths);
  icons.x13 = svgForPanelIcon(13, 2.5, xPaths);
  icons.plus12 = svgForPanelIcon(12, 2.5, plusPaths);
  icons.plus14 = svgForPanelIcon(14, 2.2, plusPaths);
  icons.minus12 = svgForPanelIcon(12, 2.5, minusPaths);
  icons.refresh12 = svgForPanelIcon(12, 2.2, refreshPaths);
  icons.chevronLeft12 = svgForPanelIcon(12, 2.5, chevronLeftPath);
  icons.chevronRight12 = svgForPanelIcon(12, 2.5, chevronRightPath);
  icons.chevronDown10 = svgForPanelIcon(10, 2.5, chevronDownPath);
  icons.chevronDown12 = svgForPanelIcon(12, 2.5, chevronDownPath);
  icons.chevronUp12 = svgForPanelIcon(12, 2.5, chevronUpPath);
  icons.arrowDown13 = svgForPanelIcon(13, 2, arrowDownPath);
  icons.arrowDown12 = svgForPanelIcon(12, 2.5, arrowDownPath);
  icons.arrowUp12 = svgForPanelIcon(12, 2.5, arrowUpPath);
  icons.modelPickerChevron10 = svgForPanelIcon(10, 2.5, chevronDownPath, 'class="model-picker-chevron"');
  icons.search11 = svgForPanelIcon(11, 2.5, searchPaths);
  icons.filter11 = svgForPanelIcon(11, 2, filterPaths);
  icons.search12 = svgForPanelIcon(12, 2.5, searchPaths);
  icons.starEmpty12 = svgForPanelIcon(12, 2, starPath);
  icons.starFilled12 = svgForPanelIcon(12, 2, starPath, '', 'currentColor', 'currentColor');
  icons.zap12 = svgForPanelIcon(12, 2.2, zapPath);
  icons.moon13 = svgForPanelIcon(13, 2, moonPath);
  icons.sun13 = svgForPanelIcon(13, 2, sunPaths);
  icons.moon14 = svgForPanelIcon(14, 2.2, moonPath);
  icons.sun14 = svgForPanelIcon(14, 2.2, sunPaths);
  icons.file10 = svgForPanelIcon(10, 2.5, fileOutlinePaths);
  icons.file13 = svgForPanelIcon(13, 2.5, fileOutlinePaths);
  icons.fileText10 = svgForPanelIcon(10, 2.5, fileOutlinePaths);
  icons.fileText14 = svgForPanelIcon(14, 2, fileTextPaths);
  icons.fileText16 = svgForPanelIcon(16, 2, fileTextPaths);
  icons.noteEdit10 = svgForPanelIcon(10, 2.5, noteEditPaths);
  icons.noteEdit11 = svgForPanelIcon(11, 2.3, noteEditPaths);
  icons.noteEdit12 = svgForPanelIcon(12, 2, noteEditPaths);
  icons.noteEdit13 = svgForPanelIcon(13, 2, noteEditPaths);
  icons.noteEdit32 = svgForPanelIcon(32, 1.5, noteEditPaths);
  icons.message10 = svgForPanelIcon(10, 2.5, messagePath);
  icons.message14 = svgForPanelIcon(14, 2, messagePath);
  icons.message16 = svgForPanelIcon(16, 2, messagePath);
  icons.check12 = svgForPanelIcon(12, 2.5, checkPath);
  icons.check14 = svgForPanelIcon(14, 2.5, checkPath);
  icons.globe10 = svgForPanelIcon(10, 2, globePaths);
  icons.globe14 = svgForPanelIcon(14, 2, globePaths);
  icons.layers14 = svgForPanelIcon(14, 2, layersPaths);
  icons.telescope12 = svgForPanelIcon(12, 2.2, telescopePaths);
  icons.guide12 = svgForPanelIcon(12, 2.2, mousePointerClickPaths);
  icons.telescope16 = svgForPanelIcon(16, 2, telescopePaths);
  icons.guide16 = svgForPanelIcon(16, 2, mousePointerClickPaths);
  icons.contentSelector18 = svgForPanelIcon(18, 2.2, contentSelectorPaths);
  icons.sync14 = svgForPanelIcon(14, 2.2, syncPaths);
  icons.settings14 = svgForPanelIcon(14, 2, settingsPaths);
  icons.reduce14 = svgForPanelIcon(14, 2.2, reducePaths);
  icons.expand14 = svgForPanelIcon(14, 2.2, expandPaths);
  icons.offline13 = svgForPanelIcon(13, 2.2, offlinePaths);
  icons.image10 = svgForPanelIcon(10, 2.5, imagePaths);
  icons.image16 = svgForPanelIcon(16, 2, imagePaths);
  icons.screenshot10 = svgForPanelIcon(10, 2.5, cameraPaths);
  icons.screenshot16 = svgForPanelIcon(16, 2, screenshotPaths);
  icons.upload16 = svgForPanelIcon(16, 2, uploadPaths);
  icons.browserTab16 = svgForPanelIcon(16, 2, browserTabPaths);
  icons.chipTab10 = svgForPanelIcon(10, 2.5, chipTabPaths);
  icons.spreadsheet10 = svgForPanelIcon(10, 2.5, spreadsheetPaths);
  icons.spreadsheet16 = svgForPanelIcon(16, 2, spreadsheetPaths);
  icons.send12 = svgForPanelIcon(12, 2.5, sendPaths);
  icons.send14 = svgForPanelIcon(14, 2.5, sendPaths);
  icons.calendar32 = svgForPanelIcon(32, 1.5, calendarPaths);
  icons.play11 = svgForPanelIcon(11, 2.5, playPath);
  icons.play16 = svgForPanelIcon(16, 2, playPath);
  icons.video10 = svgForPanelIcon(10, 2.5, videoPaths);
  icons.video16 = svgForPanelIcon(16, 2, videoPaths);
  icons.audio10 = svgForPanelIcon(10, 2.5, audioPaths);
  icons.audio16 = svgForPanelIcon(16, 2, audioPaths);
  icons.question28 = svgForPanelIcon(28, 1.5, questionPaths, 'color="#94a3b8"');
  icons.pause11 = svgForPanelIcon(11, 2.3, pausePaths);
  icons.copy12 = svgForPanelIcon(12, 2.5, copyPaths);
  icons.download13 = svgForPanelIcon(13, 2.5, downloadPaths);
  icons.paste10 = svgForPanelIcon(10, 2.5, pastePaths);
  icons.trash11 = svgForPanelIcon(11, 2.3, trashPaths);
  icons.trash12 = svgForPanelIcon(12, 2, trashPaths);
  icons.code12 = svgForPanelIcon(12, 2, codePaths);
  icons.stopSquare14 = svgForPanelIcon(14, 0, stopSquarePath, '', 'currentColor', 'none');
  icons.stopSquare13 = svgForPanelIcon(13, 0, stopSquarePath, '', 'currentColor', 'none');
  icons.volume13 = svgForPanelIcon(13, 2, volumePaths);
  icons.bell11 = svgForPanelIcon(11, 2.2, bellPaths);
  icons.paperclip12 = svgForPanelIcon(12, 2.2, paperclipPaths);
  icons.brain13 = svgForPanelIcon(13, 2, brainPaths);
  // The composer's reasoning effort button: the brain for any level, struck through for Off. The
  // mask cuts a gap in the brain along the slash; a bare line over it was lost among the brain's
  // own strokes at this size. The mask id is used once: only the effort button shows this icon.
  icons.brain14 = svgForPanelIcon(14, 2, brainPaths);
  icons.brainOff14 = svgForPanelIcon(14, 2,
    '<defs><mask id="abchat-brain-off-mask" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24">'
    + '<rect x="0" y="0" width="24" height="24" fill="white" stroke="none"/>'
    + '<line x1="2" y1="2" x2="22" y2="22" stroke="black" stroke-width="6"/></mask></defs>'
    + '<g mask="url(#abchat-brain-off-mask)">' + brainPaths + '</g>'
    + '<line x1="2" y1="2" x2="22" y2="22"/>');
  icons.eye13 = svgForPanelIcon(13, 2, eyePaths);
  icons.eyeOff13 = svgForPanelIcon(13, 2, eyeOffPaths);
  icons.dollar13 = svgForPanelIcon(13, 2, dollarPaths);
  icons.shieldAlert13 = svgForPanelIcon(13, 2, shieldAlertPaths);
  icons.history12 = svgForPanelIcon(12, 2, historyPaths);
  icons.mic16 = svgForPanelIcon(16, 2, micPaths);
  icons.bookmark10 = svgForPanelIcon(10, 2.5, bookmarkPaths);
  icons.bookmark12 = svgForPanelIcon(12, 2.2, bookmarkPaths);
  icons.bookmarkFilled12 = svgForPanelIcon(12, 2.2, bookmarkPaths, '', 'currentColor', 'currentColor');
  icons.bookmark16 = svgForPanelIcon(16, 2, bookmarkPaths);
  icons.bookmark32 = svgForPanelIcon(32, 1.5, bookmarkPaths);
  // The tip card in the empty chat state.
  var lightbulbPaths = '<path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"/><path d="M9 18h6"/><path d="M10 22h4"/>';
  icons.lightbulb13 = svgForPanelIcon(13, 2, lightbulbPaths);

  ns.icons = icons;
  globalScope.ABChatContent = ns;
})();
