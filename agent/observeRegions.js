(function () {
  var globalScopeForObserveRegions = globalThis;
  var nsForObserveRegions = globalScopeForObserveRegions.ABChatAgent || {};

  // Pure rules for the omitted-controls summary page_observe and page_act attach when their list
  // was cut by the item cap. The summary tells the model how many controls it was not shown, which
  // regions of the page hold them, and what to call to list them, so it can reach a control whose
  // name it does not know. The DOM walk that finds each control's regions lives in
  // agent/toolExec.js; only the decisions live here, with no DOM or chrome.* dependency, so the file
  // loads as an ordinary content-script IIFE and is unit-testable from Node via the CommonJS tail.

  // At most this many regions are listed. The rest of the cut controls are counted under `other`.
  var MAX_REGIONS_FOR_OBSERVE_REGIONS = 8;
  // A region holding one cut control is folded into `other`: listing it costs a row, and drilling
  // into it returns the one control its sample already names.
  var MIN_REGION_COUNT_FOR_OBSERVE_REGIONS = 2;
  var MAX_SAMPLES_FOR_OBSERVE_REGIONS = 3;
  // Bounds the name lookups per region, so a region of a thousand unnamed rows costs 25 probes.
  var MAX_SAMPLE_PROBES_FOR_OBSERVE_REGIONS = 25;
  var MAX_ROLES_FOR_OBSERVE_REGIONS = 5;

  // Tags that are landmarks without a role attribute. HEADER and FOOTER count only at page level:
  // inside article, aside, main, nav or section they are a card's header, not the page banner.
  var TAG_KINDS_FOR_OBSERVE_REGIONS = {
    NAV: 'navigation', MAIN: 'main', ASIDE: 'complementary', HEADER: 'banner', FOOTER: 'contentinfo',
    FORM: 'form', DIALOG: 'dialog', SEARCH: 'search'
  };
  // Roles that make a region whether or not they are labelled: landmarks, dialogs, and containers
  // of a widget's items (a menu's options, a grid's rows, a toolbar's buttons).
  var ALWAYS_ROLES_FOR_OBSERVE_REGIONS = {
    banner: 1, navigation: 1, main: 1, complementary: 1, contentinfo: 1, search: 1, form: 1,
    dialog: 1, alertdialog: 1, menu: 1, menubar: 1, listbox: 1, tablist: 1, toolbar: 1, tree: 1,
    treegrid: 1, grid: 1, radiogroup: 1, tabpanel: 1, feed: 1
  };
  // Roles common enough that only a labelled one is worth naming as a region.
  var LABELLED_ROLES_FOR_OBSERVE_REGIONS = { region: 1, group: 1, list: 1, table: 1 };

  // What kind of region an element is, or '' when it is not one. desc: { tag, role, labelled,
  // sectioned }, where labelled means it has an accessible name of its own (aria-label, a resolved
  // aria-labelledby, or a fieldset legend) and sectioned means a HEADER or FOOTER sits inside a
  // sectioning element. An explicit role wins over the tag, so role="presentation" on a <nav>
  // makes it no region. Items (article, li, tr, a row role) are never regions: they are what a
  // region holds, and naming each one would list rows instead of the places they sit.
  function regionKindForObserveRegions(desc) {
    if (!desc) return '';
    var roleForKind = String(desc.role || '').trim().toLowerCase().split(/\s+/)[0] || '';
    var tagForKind = String(desc.tag || '').toUpperCase();
    var labelledForKind = desc.labelled === true;
    if (roleForKind) {
      if (ALWAYS_ROLES_FOR_OBSERVE_REGIONS[roleForKind]) return roleForKind;
      if (LABELLED_ROLES_FOR_OBSERVE_REGIONS[roleForKind]) return labelledForKind ? roleForKind : '';
      return '';
    }
    if ((tagForKind === 'HEADER' || tagForKind === 'FOOTER') && desc.sectioned === true) {
      return labelledForKind ? 'region' : '';
    }
    if (TAG_KINDS_FOR_OBSERVE_REGIONS[tagForKind]) return TAG_KINDS_FOR_OBSERVE_REGIONS[tagForKind];
    if (!labelledForKind) return '';
    if (tagForKind === 'SECTION' || tagForKind === 'DIV' || tagForKind.indexOf('-') !== -1) return 'region';
    if (tagForKind === 'FIELDSET') return 'group';
    if (tagForKind === 'UL' || tagForKind === 'OL') return 'list';
    if (tagForKind === 'TABLE') return 'table';
    return '';
  }

  function topRolesForObserveRegions(entriesForRoles, indexesForRoles) {
    var countsForRoles = {};
    var orderForRoles = [];
    for (var iForRoles = 0; iForRoles < indexesForRoles.length; iForRoles++) {
      var roleForRoles = entriesForRoles[indexesForRoles[iForRoles]].role || 'clickable';
      if (!countsForRoles[roleForRoles]) { countsForRoles[roleForRoles] = 0; orderForRoles.push(roleForRoles); }
      countsForRoles[roleForRoles]++;
    }
    orderForRoles.sort(function (aForSort, bForSort) {
      if (countsForRoles[bForSort] !== countsForRoles[aForSort]) return countsForRoles[bForSort] - countsForRoles[aForSort];
      return aForSort < bForSort ? -1 : (aForSort > bForSort ? 1 : 0);
    });
    var outForRoles = {};
    for (var oForRoles = 0; oForRoles < orderForRoles.length && oForRoles < MAX_ROLES_FOR_OBSERVE_REGIONS; oForRoles++) {
      outForRoles[orderForRoles[oForRoles]] = countsForRoles[orderForRoles[oForRoles]];
    }
    return outForRoles;
  }

  // Up to three distinct, non-empty names from the start of the group, in page order.
  function samplesForObserveRegions(indexesForSamples, nameForSamples) {
    var outForSamples = [];
    if (typeof nameForSamples !== 'function') return outForSamples;
    var seenForSamples = {};
    for (var iForSamples = 0; iForSamples < indexesForSamples.length && iForSamples < MAX_SAMPLE_PROBES_FOR_OBSERVE_REGIONS; iForSamples++) {
      var nameForSample = '';
      try { nameForSample = String(nameForSamples(indexesForSamples[iForSamples]) || '').trim(); } catch (eSample) { nameForSample = ''; }
      if (!nameForSample) continue;
      var keyForSample = nameForSample.toLowerCase();
      if (seenForSamples[keyForSample]) continue;
      seenForSamples[keyForSample] = true;
      outForSamples.push(nameForSample);
      if (outForSamples.length >= MAX_SAMPLES_FOR_OBSERVE_REGIONS) break;
    }
    return outForSamples;
  }

  // The regions every listed control sits in, outermost first: the start their chains have in
  // common. chains has one array per control, outermost region first, keys compared with ===. Empty
  // when there are no chains or any control sits in no region.
  function commonRegionsForObserveRegions(chainsForCommon) {
    var listForCommon = Array.isArray(chainsForCommon) ? chainsForCommon : [];
    if (!listForCommon.length) return [];
    var firstForCommon = Array.isArray(listForCommon[0]) ? listForCommon[0] : [];
    var outForCommon = [];
    for (var levelForCommon = 0; levelForCommon < firstForCommon.length; levelForCommon++) {
      var keyForCommon = firstForCommon[levelForCommon];
      for (var cIdxForCommon = 1; cIdxForCommon < listForCommon.length; cIdxForCommon++) {
        var chainForCommon = Array.isArray(listForCommon[cIdxForCommon]) ? listForCommon[cIdxForCommon] : [];
        if (chainForCommon[levelForCommon] !== keyForCommon) return outForCommon;
      }
      outForCommon.push(keyForCommon);
    }
    return outForCommon;
  }

  // Groups the cut controls by region. entries is in page order, one per cut control:
  // { chain, role }, where chain lists the regions holding the control from the outermost down,
  // below the scope of the call. nameFor(index) returns a control's name, and is called only for
  // the few controls a sample needs.
  //
  // Each control is grouped under its outermost region, so a call on the whole page lists the
  // page's main areas and a call with `within` lists the areas inside that one. When every control
  // sits in the same region and also in some region below it, that level tells the model nothing,
  // so the grouping moves down a level, and keeps moving until the controls split. It never moves
  // down past a control that has no region below the current level: that control would drop out of
  // every group, and the shared region would be the better answer.
  //
  // Returns { count, regions: [{ key, count, roles, sample }],
  // other: { count, unlisted_regions, sample } | null }, with regions in page order. A key is whatever
  // the caller put in the chains.
  function summarizeOmittedForObserveRegions(entriesForSummary, nameForSummary) {
    var entriesListForSummary = Array.isArray(entriesForSummary) ? entriesForSummary : [];
    var totalForSummary = entriesListForSummary.length;
    // shared: the regions every cut control sits in, above the level the regions are listed at,
    // outermost first. The caller names them as inside, so a model that was shown the outer region
    // earlier can tell the listed regions are parts of it.
    var resultForSummary = { count: totalForSummary, shared: [], regions: [], other: null };
    if (!totalForSummary) return resultForSummary;

    var levelForSummary = 0;
    for (;;) {
      var sharedKeyForLevel;
      var canDescendForLevel = true;
      for (var dIdx = 0; dIdx < totalForSummary; dIdx++) {
        var chainForLevel = entriesListForSummary[dIdx].chain || [];
        if (chainForLevel.length < levelForSummary + 2) { canDescendForLevel = false; break; }
        if (dIdx === 0) sharedKeyForLevel = chainForLevel[levelForSummary];
        else if (chainForLevel[levelForSummary] !== sharedKeyForLevel) { canDescendForLevel = false; break; }
      }
      if (!canDescendForLevel) break;
      resultForSummary.shared.push(sharedKeyForLevel);
      levelForSummary++;
    }

    var groupsByKeyForSummary = new Map();
    var groupListForSummary = [];
    var ungroupedForSummary = [];
    for (var gIdx = 0; gIdx < totalForSummary; gIdx++) {
      var chainForGroup = entriesListForSummary[gIdx].chain || [];
      if (chainForGroup.length <= levelForSummary) { ungroupedForSummary.push(gIdx); continue; }
      var keyForGroup = chainForGroup[levelForSummary];
      var groupForKey = groupsByKeyForSummary.get(keyForGroup);
      if (!groupForKey) {
        groupForKey = { key: keyForGroup, first: gIdx, indexes: [] };
        groupsByKeyForSummary.set(keyForGroup, groupForKey);
        groupListForSummary.push(groupForKey);
      }
      groupForKey.indexes.push(gIdx);
    }

    // Pick the largest regions, then list them in page order, which is how the model pictures a page.
    var eligibleGroupsForSummary = groupListForSummary.filter(function (gForFilter) {
      return gForFilter.indexes.length >= MIN_REGION_COUNT_FOR_OBSERVE_REGIONS;
    });
    eligibleGroupsForSummary.sort(function (aForSort, bForSort) {
      if (bForSort.indexes.length !== aForSort.indexes.length) return bForSort.indexes.length - aForSort.indexes.length;
      return aForSort.first - bForSort.first;
    });
    var chosenForSummary = eligibleGroupsForSummary.slice(0, MAX_REGIONS_FOR_OBSERVE_REGIONS);
    chosenForSummary.sort(function (aForSort, bForSort) { return aForSort.first - bForSort.first; });
    var chosenSetForSummary = new Set(chosenForSummary);

    var otherIndexesForSummary = ungroupedForSummary.slice();
    // Regions of two or more controls that missed the cut. Saying how many there are tells the model
    // that `other` is more regions like the listed ones (more sections of a long page), not loose
    // controls, so it knows continue_with or a narrower call will reach them.
    var unlistedRegionsForSummary = 0;
    for (var lIdx = 0; lIdx < groupListForSummary.length; lIdx++) {
      if (!chosenSetForSummary.has(groupListForSummary[lIdx])) {
        otherIndexesForSummary = otherIndexesForSummary.concat(groupListForSummary[lIdx].indexes);
        if (groupListForSummary[lIdx].indexes.length >= MIN_REGION_COUNT_FOR_OBSERVE_REGIONS) unlistedRegionsForSummary++;
      }
    }
    otherIndexesForSummary.sort(function (aForSort, bForSort) { return aForSort - bForSort; });

    for (var cIdx = 0; cIdx < chosenForSummary.length; cIdx++) {
      var chosenGroup = chosenForSummary[cIdx];
      resultForSummary.regions.push({
        key: chosenGroup.key,
        count: chosenGroup.indexes.length,
        roles: topRolesForObserveRegions(entriesListForSummary, chosenGroup.indexes),
        sample: samplesForObserveRegions(chosenGroup.indexes, nameForSummary)
      });
    }
    if (otherIndexesForSummary.length) {
      resultForSummary.other = {
        count: otherIndexesForSummary.length,
        unlisted_regions: unlistedRegionsForSummary,
        sample: samplesForObserveRegions(otherIndexesForSummary, nameForSummary)
      };
    }
    return resultForSummary;
  }

  // The one line that tells the model what to call next. hasRegions: the summary lists at least one
  // region. hasContinue: the cut controls follow the last listed one in page order, so a call with
  // `after` lists them; false for page_act's window, which is centered on the acted control.
  function describeOmittedHintForObserveRegions(flagsForHint) {
    var hasRegionsForHint = !!(flagsForHint && flagsForHint.hasRegions);
    var hasContinueForHint = !!(flagsForHint && flagsForHint.hasContinue);
    if (hasRegionsForHint && hasContinueForHint) {
      return 'Call page_observe with within set to a region\'s ref to list its controls, or with the continue_with arguments to list the next controls in page order.';
    }
    if (hasRegionsForHint) {
      return 'Call page_observe with within set to a region\'s ref to list its controls, or with name_filter to find one by name.';
    }
    if (hasContinueForHint) {
      return 'Call page_observe with the continue_with arguments to list the next controls in page order, or with name_filter to find one by name.';
    }
    return 'Call page_observe with name_filter to find a control by name.';
  }

  // A hint for a control with no name, from the names its markup gives it. A lab table's star
  // buttons had no label, title or column header, and the model spent four calls looking for
  // something called "star" before clicking a button whose class was "icon-btn star".
  //
  // Sources, first that yields a word wins: data-icon values; test ids (data-testid and the like);
  // icon-library classes on the control or its icon (fa-trash, lucide-star, bi-star-fill, star-icon);
  // SVG sprite references (#icon-pencil); then the control's own classes, where only a word from
  // ACTION_WORDS counts. A plain class is too often layout (Tailwind's items-center) or scrambled
  // (Gmail's T-I J-J5-Ji) to be read as words, so it is only trusted when it names a common action.
  var MAX_HINT_WORDS_FOR_OBSERVE_REGIONS = 3;
  var MAX_HINT_CHARS_FOR_OBSERVE_REGIONS = 30;
  var HINT_STOP_WORDS_FOR_OBSERVE_REGIONS = {
    btn: 1, button: 1, buttons: 1, icon: 1, icons: 1, ico: 1, svg: 1, img: 1, image: 1, glyph: 1, symbol: 1,
    fa: 1, fas: 1, far: 1, fab: 1, fal: 1, fad: 1, solid: 1, regular: 1, light: 1, thin: 1, duotone: 1, sharp: 1,
    outline: 1, outlined: 1, filled: 1, fill: 1, line: 1, round: 1, rounded: 1, sm: 1, md: 1, lg: 1, xl: 1, xs: 1,
    xxl: 1, fw: 1, js: 1, ui: 1, el: 1, wrap: 1, wrapper: 1, container: 1, inner: 1, outer: 1, component: 1,
    primary: 1, secondary: 1, tertiary: 1, ghost: 1, default: 1, small: 1, large: 1, medium: 1, mini: 1
  };
  var ACTION_WORDS_FOR_OBSERVE_REGIONS = {
    star: 1, starred: 1, unstar: 1, favorite: 1, favourite: 1, like: 1, unlike: 1, heart: 1, bookmark: 1,
    pin: 1, unpin: 1, flag: 1, delete: 1, remove: 1, trash: 1, edit: 1, pencil: 1, close: 1, dismiss: 1,
    cancel: 1, clear: 1, menu: 1, more: 1, kebab: 1, ellipsis: 1, overflow: 1, options: 1, settings: 1,
    gear: 1, cog: 1, share: 1, copy: 1, duplicate: 1, download: 1, upload: 1, export: 1, print: 1,
    archive: 1, unarchive: 1, mute: 1, unmute: 1, play: 1, pause: 1, next: 1, prev: 1, previous: 1,
    back: 1, forward: 1, expand: 1, collapse: 1, add: 1, plus: 1, minus: 1, search: 1, filter: 1, sort: 1,
    refresh: 1, reload: 1, save: 1, send: 1, reply: 1, attach: 1, paperclip: 1, lock: 1, unlock: 1,
    info: 1, help: 1, notifications: 1, bell: 1, calendar: 1, profile: 1, account: 1, home: 1,
    upvote: 1, downvote: 1, comment: 1, chat: 1, mail: 1, compose: 1, phone: 1, camera: 1, mic: 1,
    volume: 1, fullscreen: 1, zoom: 1, drag: 1, grip: 1, rename: 1, tag: 1, folder: 1, logout: 1,
    undo: 1, redo: 1, cart: 1
  };
  var ICON_CLASS_PREFIX_FOR_OBSERVE_REGIONS = /^(?:fa|fas|far|fab|fal|fad|bi|icon|icons|lucide|mdi|ti|ri|glyphicon|octicon|feather|ph|bx|bxs|bxl|la|las|lar|ion|ionicon|tabler|iconoir|codicon|uil|zmdi|gg|oi)[-_](.+)$/i;
  var ICON_CLASS_SUFFIX_FOR_OBSERVE_REGIONS = /^(.+)[-_]icon$/i;

  // The words of one name: split at separators and camelCase humps, lowercased, kept when they are
  // 2 to 20 letters and not a stop word.
  function hintWordsForObserveRegions(rawForWords) {
    var spacedForWords = String(rawForWords == null ? '' : rawForWords)
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .toLowerCase();
    var partsForWords = spacedForWords.split(/[^a-z0-9]+/);
    var wordsForHint = [];
    for (var iForWords = 0; iForWords < partsForWords.length; iForWords++) {
      var wordForHint = partsForWords[iForWords];
      if (!/^[a-z]{2,20}$/.test(wordForHint) || HINT_STOP_WORDS_FOR_OBSERVE_REGIONS[wordForHint]) continue;
      if (wordsForHint.indexOf(wordForHint) === -1) wordsForHint.push(wordForHint);
    }
    return wordsForHint;
  }

  function joinHintWordsForObserveRegions(wordsForJoin) {
    var joinedForHint = wordsForJoin.slice(0, MAX_HINT_WORDS_FOR_OBSERVE_REGIONS).join(' ');
    return joinedForHint.length > MAX_HINT_CHARS_FOR_OBSERVE_REGIONS
      ? joinedForHint.slice(0, MAX_HINT_CHARS_FOR_OBSERVE_REGIONS).replace(/\s+\S*$/, '')
      : joinedForHint;
  }

  // sources: { dataIcons, testIds, classTokens, spriteRefs, ownClassTokens }, each an array of
  // strings. classTokens holds the classes of the control and of the icon elements inside it;
  // ownClassTokens holds the control's own classes only. Returns '' when nothing names it.
  function controlHintForObserveRegions(sourcesForHint) {
    var srcForHint = sourcesForHint || {};
    var listsInOrderForHint = [srcForHint.dataIcons, srcForHint.testIds];
    for (var lIdxForHint = 0; lIdxForHint < listsInOrderForHint.length; lIdxForHint++) {
      var listForHint = listsInOrderForHint[lIdxForHint] || [];
      for (var vIdxForHint = 0; vIdxForHint < listForHint.length; vIdxForHint++) {
        var fromValueForHint = hintWordsForObserveRegions(listForHint[vIdxForHint]);
        if (fromValueForHint.length) return joinHintWordsForObserveRegions(fromValueForHint);
      }
    }
    var classTokensForHint = srcForHint.classTokens || [];
    for (var cIdxForHint = 0; cIdxForHint < classTokensForHint.length; cIdxForHint++) {
      var tokenForHint = String(classTokensForHint[cIdxForHint] || '');
      var iconMatchForHint = ICON_CLASS_PREFIX_FOR_OBSERVE_REGIONS.exec(tokenForHint) || ICON_CLASS_SUFFIX_FOR_OBSERVE_REGIONS.exec(tokenForHint);
      if (!iconMatchForHint) continue;
      var fromIconForHint = hintWordsForObserveRegions(iconMatchForHint[1]);
      if (fromIconForHint.length) return joinHintWordsForObserveRegions(fromIconForHint);
    }
    var spriteRefsForHint = srcForHint.spriteRefs || [];
    for (var sIdxForHint = 0; sIdxForHint < spriteRefsForHint.length; sIdxForHint++) {
      var refForHint = String(spriteRefsForHint[sIdxForHint] || '');
      var hashForHint = refForHint.lastIndexOf('#');
      if (hashForHint === -1) continue;
      var fromSpriteForHint = hintWordsForObserveRegions(refForHint.slice(hashForHint + 1));
      if (fromSpriteForHint.length) return joinHintWordsForObserveRegions(fromSpriteForHint);
    }
    var ownTokensForHint = srcForHint.ownClassTokens || [];
    for (var oIdxForHint = 0; oIdxForHint < ownTokensForHint.length; oIdxForHint++) {
      var ownWordsForHint = hintWordsForObserveRegions(ownTokensForHint[oIdxForHint]);
      for (var wIdxForHint = 0; wIdxForHint < ownWordsForHint.length; wIdxForHint++) {
        if (ACTION_WORDS_FOR_OBSERVE_REGIONS[ownWordsForHint[wIdxForHint]]) return ownWordsForHint[wIdxForHint];
      }
    }
    return '';
  }

  nsForObserveRegions.observeRegions = {
    MAX_REGIONS: MAX_REGIONS_FOR_OBSERVE_REGIONS,
    MIN_REGION_COUNT: MIN_REGION_COUNT_FOR_OBSERVE_REGIONS,
    MAX_SAMPLES: MAX_SAMPLES_FOR_OBSERVE_REGIONS,
    MAX_ROLES: MAX_ROLES_FOR_OBSERVE_REGIONS,
    regionKind: regionKindForObserveRegions,
    summarizeOmitted: summarizeOmittedForObserveRegions,
    commonRegions: commonRegionsForObserveRegions,
    describeHint: describeOmittedHintForObserveRegions,
    controlHint: controlHintForObserveRegions
  };

  globalScopeForObserveRegions.ABChatAgent = nsForObserveRegions;

  if (typeof module === 'object' && module && module.exports) {
    module.exports = nsForObserveRegions.observeRegions;
  }
})();
