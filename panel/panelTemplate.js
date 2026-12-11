(function () {
  const globalScopeForPanelTemplate = globalThis;
  const contentNamespaceForPanelTemplate = globalScopeForPanelTemplate.ABChatContent || {};
  const icForPanelTemplate = contentNamespaceForPanelTemplate.icons || {};

  // Shared find-in-content search bar, used by every large-text surface (attachment preview,
  // note editor, API and page-action log detail). The matching toggle button and a
  // [data-content-search-scope] on the surface plus a [data-content-search-target] on the
  // searchable element are added at each site. Logic lives in panelRuntime.js (CONTENT SEARCH).
  function contentSearchRowMarkupForPanelTemplate(placeholderForRow) {
    return '<div class="cs-row hidden">'
      + '<span class="cs-icon">' + (icForPanelTemplate.search12 || '') + '</span>'
      + '<input class="cs-input" type="text" placeholder="' + (placeholderForRow || 'Search...') + '" data-action="content-search-input" autocomplete="off" spellcheck="false" />'
      + '<span class="cs-count"></span>'
      + '<button class="cs-nav cs-prev" type="button" data-action="content-search-prev" title="Previous match (Shift+Enter)" aria-label="Previous match">' + (icForPanelTemplate.chevronUp12 || '') + '</button>'
      + '<button class="cs-nav cs-next" type="button" data-action="content-search-next" title="Next match (Enter)" aria-label="Next match">' + (icForPanelTemplate.chevronDown12 || '') + '</button>'
      + '<button class="cs-close" type="button" data-action="content-search-close" title="Close search (Esc)" aria-label="Close search">' + (icForPanelTemplate.x13 || '') + '</button>'
      + '</div>';
  }

  const panelMarkupForPanelTemplate = `
<div class="panel-host mode-expanded header-ctrl-theme" id="panel-host" data-theme="light">
  <div class="panel">
  <div id="abchat-libs-overlay" class="libs-loading-overlay"><div class="libs-loading-spinner"></div><span class="libs-loading-label">Initialising...</span></div>
  <div id="api-key-onboarding-overlay" class="api-key-onboarding-overlay hidden">
    <img id="api-key-onboarding-icon" class="api-key-onboarding-icon" src="" alt="Agentic Browser Chat">
    <h2 class="api-key-onboarding-title">OpenRouter API key required</h2>
    <p class="api-key-onboarding-desc">Agentic Browser Chat uses OpenRouter for AI functionality. Enter your API key to get started.</p>
    <input type="password" id="api-key-onboarding-input" class="api-key-onboarding-input" placeholder="Enter your OpenRouter API key...">
    <p class="api-key-onboarding-link">Get a key at <a href="https://openrouter.ai/sign-up" target="_blank" rel="noopener noreferrer">openrouter.ai</a></p>
    <button class="api-key-onboarding-btn" data-action="save-api-key-onboarding">Save and continue</button>
  </div>

    <!-- HEADER -->
    <div class="panel-header">
      <div class="panel-tabs-wrap">
        <div class="panel-tabs">
          <button class="tab-btn active" data-tab="chats" data-action="set-tab">Chats</button>
          <button class="tab-btn" data-tab="notes" data-action="set-tab">Notes</button>
          <button class="tab-btn" data-tab="tasks" data-action="set-tab">Tasks<span class="tab-badge-dot" id="tasks-tab-dot"></span></button>
          <button class="tab-btn" data-tab="quiz" data-action="set-tab">Quiz<span class="tab-badge-dot" id="quiz-tab-dot"></span></button>
          <button class="tab-btn" data-tab="macros" data-action="set-tab" title="Saved page steps that run with one click">Macros</button>
          <!-- Content selector -->
          <button class="tab-icon-btn" id="selector-tab" data-action="toggle-selector">
            ${icForPanelTemplate.contentSelector18}
          </button>
          <!-- New menu (visible in reduced and expanded views) -->
          <div class="new-menu-wrap">
            <button class="new-menu-btn" id="new-menu-btn" title="Create new" data-action="toggle-new-menu">+ New</button>
            <div class="new-menu-dropdown" id="new-menu-dropdown">
              <button class="new-menu-item" data-action="new-menu-create" data-new-kind="chat">New Chat</button>
              <button class="new-menu-item" data-action="new-menu-create" data-new-kind="note">New Note</button>
              <button class="new-menu-item" data-action="new-menu-create" data-new-kind="task">New Task</button>
              <button class="new-menu-item" data-action="new-menu-create" data-new-kind="quiz">New Quiz</button>
            </div>
          </div>
        </div>
      </div>
      <div class="panel-controls">
        <button class="ctrl-btn ctrl-sync" id="sync-all-btn" title="Sync chats, notes, tasks, and quiz questions across tabs" data-action="sync-all">
          ${icForPanelTemplate.sync14}
        </button>
        <button class="ctrl-btn ctrl-header-theme" id="header-theme-btn" title="Toggle light / dark theme" data-action="toggle-header-theme">
          ${icForPanelTemplate.moon14}
        </button>
        <!-- Settings: in-panel settings view -->
        <button class="ctrl-btn" title="Settings (opens extension settings)" data-action="set-tab" data-tab="settings">
          ${icForPanelTemplate.settings14}
        </button>
        <button class="ctrl-btn ctrl-reduce" title="Reduce to float" data-action="set-mode" data-mode="reduced">
          ${icForPanelTemplate.reduce14}
        </button>
        <button class="ctrl-btn ctrl-expand" title="Expand to full" data-action="set-mode" data-mode="expanded">
          ${icForPanelTemplate.expand14}
        </button>
        <button class="ctrl-btn ctrl-close" title="Close / Minimize">
          ${icForPanelTemplate.x13}
        </button>
      </div>
    </div>
    <div id="offline-banner" class="offline-banner hidden">
      ${icForPanelTemplate.offline13}
      <span id="offline-banner-text">No internet connection</span>
    </div>
    <!-- A running macro's steps, shown over every view. Filled by panel/panelMacros.js. -->
    <div id="macro-run-card" class="macro-run-card hidden" role="status" aria-live="polite"></div>

    <!-- CONTENT AREA -->
    <div class="panel-content">

      <!-- ===================================================
           CHAT VIEW
      =================================================== -->
      <div class="view" id="view-chats">

        <!-- Sidebar -->
        <div class="chat-sidebar" id="chat-sidebar">
          <div class="sidebar-top">
            <div class="sidebar-row1">
              <button class="new-chat-btn" data-action="new-chat">
                ${icForPanelTemplate.plus12}
                New chat
              </button>
              <button class="favs-btn" id="favs-btn" data-action="toggle-favs">${icForPanelTemplate.starEmpty12} Favs</button>
              <button class="chat-select-mode-btn hidden" id="chat-select-mode-btn" data-action="toggle-chat-select-mode" title="Select chats" aria-label="Select chats" aria-pressed="false">
                ${icForPanelTemplate.check14}
              </button>
              <button class="collapse-btn" data-action="collapse-sidebar" title="Collapse sidebar">
                ${icForPanelTemplate.chevronLeft12}
              </button>
            </div>
            <div class="chat-type-row">
              <button class="ctab-btn active" data-ctype="chats" data-action="set-chat-type" data-chat-type="chats">Chats</button>
              <button class="ctab-btn" data-ctype="quickq" data-action="set-chat-type" data-chat-type="quickq">${icForPanelTemplate.zap12} Quick Q</button>
            </div>
            <div class="sidebar-search">
              <span class="s-icon">
                ${icForPanelTemplate.search11}
              </span>
              <input type="text" placeholder="Search chats..." data-action="search-chats" id="chat-search-input">
              <button class="s-clear" data-action="clear-search" data-search-id="chat-search-input" title="Clear">${icForPanelTemplate.x10}</button>
            </div>
            <div class="list-filter-bar hidden" id="chat-filter-bar" role="status" aria-live="polite">
              <span class="lfb-icon">${icForPanelTemplate.filter11}</span>
              <span class="lfb-text" id="chat-filter-bar-text"></span>
              <button class="lfb-clear" data-action="clear-list-filters" data-list="chats" title="Clear filters">Clear</button>
            </div>
            <div class="chat-bulk-bar hidden" id="chat-bulk-bar">
              <button class="btn-ghost btn-sm btn-delete hidden" id="chat-delete-selected-btn" data-action="delete-selected-chats">Delete selected</button>
              <button class="btn-ghost btn-sm" data-action="exit-chat-select-mode">Done</button>
            </div>
          </div>
          <div class="chat-list">
          </div>
        </div>

        <!-- Chat Main -->
        <div class="chat-main" id="chat-main">
          <button class="expand-sidebar-trigger" data-action="expand-sidebar" title="Show sidebar">
            ${icForPanelTemplate.chevronRight12}
          </button>
          <button class="chat-back-btn" data-action="back-from-chat">
            ${icForPanelTemplate.chevronLeft12}
            <span class="chat-back-label">All chats</span>
            <span class="chat-back-current-title is-empty" id="chat-current-title">New chat</span>
          </button>

          <div class="messages-area">

            <!-- Empty state: shown when no chat is open -->
            <div id="chat-empty-state" class="empty-chat-state">
              <img class="ecs-icon" id="chat-empty-extension-icon" src="" alt="" width="48" height="48" />
              <div class="ecs-title">Start a new conversation</div>
              <div class="ecs-sub">Ask anything about this page, attach a note, or pick from your history.</div>
              <div class="ecs-prompts">
                <button class="ecs-prompt-btn" data-action="use-prompt">Summarise this for me</button>
                <button class="ecs-prompt-btn" data-action="use-prompt">Explain this to me</button>
                <button class="ecs-prompt-btn" data-action="use-prompt">Help me with this task/question</button>
              </div>
              <!-- One tip about a feature, filled by renderTipSlotForPanelRuntime from
                   panel/panelHints.js. Empty and hidden when there is no tip to show. -->
              <div class="ecs-tip hidden" id="chat-empty-tip" role="note"></div>
            </div>

            <!-- Messages: populated by renderChatMessages() when a chat is selected -->
            <div id="chat-messages-content" class="hidden"></div><!-- /chat-messages-content -->

            <!-- Raw JSON view: shown by "View raw" dropdown option -->
            <div id="chat-raw-view" class="hidden">
              <div class="raw-view-header">
                <span class="raw-view-title">Raw messages</span>
                <div class="raw-view-actions">
                  <button class="raw-view-btn" data-action="toggle-raw-wrap" aria-pressed="false">Wrap</button>
                  <button class="raw-view-btn" data-action="copy-raw-chat">Copy</button>
                  <button class="raw-view-btn raw-view-back-btn" data-action="close-raw-view">Back</button>
                </div>
              </div>
              <pre id="chat-raw-view-content" class="raw-view-pre"></pre>
            </div>

          </div><!-- /messages-area -->

          <!-- Input area -->
          <div class="chat-input-area">
            <!-- Centered above the composer (bottom: 100%), so it floats just above it
                 regardless of the composer's height. Starts hidden; the runtime shows it
                 whenever the messages area is scrolled up away from the bottom. -->
            <button type="button" class="chat-jump-bottom-btn hidden" id="chat-jump-bottom-btn" data-action="jump-to-bottom" aria-label="Jump to latest messages"><span class="chat-jump-bottom-label">Jump to bottom</span>${icForPanelTemplate.arrowDown13}</button>
            <!-- Shown while the staged chat model is free. Deliberately not dismissible. It sits
                 inside the composer box rather than above it, where the jump button would cover
                 it. Visibility belongs to syncFreeModelNoticeForPanelRuntime. -->
            <div class="free-model-notice hidden" id="chat-free-model-notice" role="note">
              <span class="free-model-notice-icon" aria-hidden="true">${icForPanelTemplate.shieldAlert13}</span>
              <span class="free-model-notice-text">Free models may log your prompts and use them for training. Don't share confidential or personal information, including page content. Free models are also rate-limited, and one message can use several requests. <a href="https://openrouter.ai/settings/privacy" target="_blank" rel="noopener noreferrer">OpenRouter privacy settings</a></span>
            </div>
            <!-- The button is a SIBLING of the chips row, never a child: the row is emptied with
                 innerHTML on every draft apply and composer clear, which would take the button with
                 it. Its visibility rides the row's :empty state in CSS, so no JS has to remember to
                 keep it in step with the chip count. -->
            <div class="input-chips-bar">
              <!-- Deep research for this message. A sibling of the chips row for the same reason as
                   the copy button, and placed before the row so the row's :empty rule still reaches
                   the copy button. The slot takes a whole line of the bar, so the attachments below
                   it keep their full width; nothing is added to the bottom row either. -->
              <div class="composer-research-slot hidden" id="composer-research-chip">
                <span class="composer-research-chip" title="Deep research is on: the reply will search and read several sources before answering">
                  ${icForPanelTemplate.telescope12}<span class="composer-research-chip-label">Deep research</span>
                  <button type="button" class="composer-research-chip-off" data-action="toggle-research-mode" title="Turn off Deep research" aria-label="Turn off Deep research">${icForPanelTemplate.x10}</button>
                </span>
              </div>
              <!-- Guide me for this chat, shown while it is on. Placed like the Deep research slot, which
                   it never shows beside: turning one on turns the other off. -->
              <div class="composer-research-slot composer-guide-slot hidden" id="composer-guide-chip">
                <span class="composer-research-chip composer-guide-chip" title="Guide me is on: the assistant shows you each step on the page instead of doing it">
                  ${icForPanelTemplate.guide12}<span class="composer-research-chip-label">Guide me</span>
                  <button type="button" class="composer-research-chip-off" data-action="toggle-guide-me" title="Turn off Guide me" aria-label="Turn off Guide me">${icForPanelTemplate.x10}</button>
                </span>
              </div>
              <!-- The macro this message finishes, from "Let the agent finish". Its replies then offer
                   Update macro. The x sends the message as a plain request. Filled by panelRuntime.js. -->
              <div class="composer-research-slot hidden" id="composer-macro-chip">
                <span class="composer-research-chip composer-macro-chip" title="This message finishes a macro that failed. When the agent is done, choose Update macro under its reply.">
                  ${icForPanelTemplate.refresh12}<span class="composer-research-chip-label">Finishing a macro</span>
                  <button type="button" class="composer-research-chip-off" data-action="clear-composer-macro-link" title="Send without the link to the macro" aria-label="Send without the link to the macro">${icForPanelTemplate.x10}</button>
                </span>
              </div>
              <div class="input-chips-row"></div>
              <button type="button" class="chips-copy-btn" data-action="copy-composer" title="Copy message and attachments as Markdown" aria-label="Copy message and attachments">${icForPanelTemplate.copy12}</button>
            </div>
            <!-- Ships disabled: this markup is built before the panel runtime initialises, and
                 text typed before the draft mirror mounts is persisted by nothing and then
                 overwritten by the stored draft. The libs-ready gate enables it once both the
                 libraries and the draft mount have settled. -->
            <textarea class="chat-textarea" placeholder="Type your message..." rows="3" disabled></textarea>
            <div class="input-bottom">
              <div class="input-left">
                <div style="position:relative">
                  <button class="attach-btn" id="attach-btn" data-action="toggle-attach-picker" title="Add context, or turn on Deep research or Guide me">
                    ${icForPanelTemplate.plus14}
                  </button>
                  <div class="attach-picker" id="attach-picker">
                    <button class="ap-item" data-action="open-image-upload"><span class="ap-icon">${icForPanelTemplate.image16}</span> Image upload</button>
                    <button class="ap-item" data-action="open-file-upload"><span class="ap-icon">${icForPanelTemplate.upload16}</span> File upload</button>
                    <button class="ap-item" data-action="open-media-attach" title="Attach a video or audio file, up to 30 minutes"><span class="ap-icon">${icForPanelTemplate.video16}</span> Video or audio</button>
                    <button class="ap-item" data-action="capture-screenshot"><span class="ap-icon">${icForPanelTemplate.screenshot16}</span> Take screenshot</button>
                    <button class="ap-item" data-action="open-tab-picker"><span class="ap-icon">${icForPanelTemplate.browserTab16}</span> Browser tab content</button>
                    <button class="ap-item" data-action="open-note-picker"><span class="ap-icon">${icForPanelTemplate.fileText16}</span> Note</button>
                    <button class="ap-item" data-action="open-clip-picker"><span class="ap-icon">${icForPanelTemplate.bookmark16}</span> Saved clip</button>
                    <button class="ap-item" data-action="open-chat-picker"><span class="ap-icon">${icForPanelTemplate.message16}</span> Chat summary</button>
                    <button class="ap-item" data-action="spreadsheet-from-clipboard"><span class="ap-icon">${icForPanelTemplate.spreadsheet16}</span> Spreadsheet in page</button>
                    <div class="ap-sep" aria-hidden="true"></div>
                    <button class="ap-item ap-research-item" id="ap-research-item" data-action="toggle-research-mode" aria-pressed="false" title="Search and read several sources before answering this message"><span class="ap-icon">${icForPanelTemplate.telescope16}</span> Deep research<span class="ap-check" aria-hidden="true">${icForPanelTemplate.check14}</span></button>
                    <button class="ap-item ap-research-item ap-guide-item" id="ap-guide-item" data-action="toggle-guide-me" aria-pressed="false" title="The assistant shows you each step on the page and you do it, for the rest of this chat"><span class="ap-icon">${icForPanelTemplate.guide16}</span> Guide me<span class="ap-check" aria-hidden="true">${icForPanelTemplate.check14}</span></button>
                  </div>
                  <input type="file" id="chat-image-input" data-action="chat-image-input-change" accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml,.svg" multiple hidden>
                  <input type="file" id="chat-file-input" data-action="chat-file-input-change" accept=".txt,.md,.markdown,.json,.csv,.pdf,.docx,.xlsx,.xls,.ods,.pptx,text/*" multiple hidden>
                </div>
                <div class="model-wrap">
                  <select class="model-select" id="chat-model-select" hidden></select>
                  <button class="model-picker-btn" id="model-picker-btn" data-action="toggle-model-picker" title="Select model">
                    <span class="model-picker-label" id="model-picker-label">Select model</span>
                    ${icForPanelTemplate.modelPickerChevron10}
                  </button>
                  <div class="model-picker-dropdown" id="model-picker-dropdown">
                    <div class="mp-search-row">
                      <input type="text" class="mp-search" id="model-picker-search" data-action="filter-models" placeholder="Search models" autocomplete="off" spellcheck="false" role="combobox" aria-label="Search models" aria-controls="model-picker-list" aria-expanded="true" aria-autocomplete="list" />
                      <button class="s-clear mp-search-clear" data-action="clear-search" data-search-id="model-picker-search" title="Clear">${icForPanelTemplate.x10}</button>
                    </div>
                    <div class="mp-filter-row">
                      <button type="button" class="mp-filter-chip" id="mp-reasoning-filter" data-action="toggle-reasoning-filter" aria-pressed="false" title="Show only reasoning models">${icForPanelTemplate.brain13}<span>Reasoning</span></button>
                      <button type="button" class="mp-filter-chip mp-vision-filter" id="mp-vision-filter" data-action="toggle-vision-filter" aria-label="Filter by vision: showing all models" title="Filter by vision support">${icForPanelTemplate.eye13}<span>Vision</span></button>
                      <button type="button" class="mp-filter-chip mp-price-toggle" id="mp-price-filter" data-action="toggle-price-filter" aria-expanded="false" aria-controls="mp-price-row" title="Filter by price">${icForPanelTemplate.dollar13}<span>Price</span><span class="mp-price-caret">${icForPanelTemplate.chevronDown10}</span></button>
                      <span class="mp-filter-count hidden" id="model-picker-count" role="status" aria-live="polite"></span>
                    </div>
                    <!-- Price range per axis, both ends inclusive. The grid keeps the two rows' boxes
                         in the same columns; the clear button sits beside both rows. -->
                    <div class="mp-price-row hidden" id="mp-price-row">
                      <div class="mp-price-grid" role="group" aria-label="Price range in USD per 1M tokens">
                        <label class="mp-price-label" for="mp-min-input-cost">Input</label>
                        <span class="mp-price-unit" aria-hidden="true">$/1M</span>
                        <input type="number" class="mp-price-input" id="mp-min-input-cost" data-action="filter-price" data-price-axis="input" data-price-bound="min" min="0" step="0.1" inputmode="decimal" placeholder="min" autocomplete="off" aria-label="Minimum input price in USD per 1M tokens" />
                        <span class="mp-price-sep" aria-hidden="true">&#8211;</span>
                        <input type="number" class="mp-price-input" id="mp-max-input-cost" data-action="filter-price" data-price-axis="input" data-price-bound="max" min="0" step="0.1" inputmode="decimal" placeholder="max" autocomplete="off" aria-label="Maximum input price in USD per 1M tokens" />
                        <label class="mp-price-label" for="mp-min-output-cost">Output</label>
                        <span class="mp-price-unit" aria-hidden="true">$/1M</span>
                        <input type="number" class="mp-price-input" id="mp-min-output-cost" data-action="filter-price" data-price-axis="output" data-price-bound="min" min="0" step="0.1" inputmode="decimal" placeholder="min" autocomplete="off" aria-label="Minimum output price in USD per 1M tokens" />
                        <span class="mp-price-sep" aria-hidden="true">&#8211;</span>
                        <input type="number" class="mp-price-input" id="mp-max-output-cost" data-action="filter-price" data-price-axis="output" data-price-bound="max" min="0" step="0.1" inputmode="decimal" placeholder="max" autocomplete="off" aria-label="Maximum output price in USD per 1M tokens" />
                      </div>
                      <button type="button" class="mp-price-clear" id="mp-price-clear" data-action="clear-price-filters" title="Clear price range" aria-label="Clear price range">${icForPanelTemplate.x10}</button>
                    </div>
                    <div class="mp-list" id="model-picker-list" role="listbox" aria-label="Models"></div>
                    <div class="mp-empty" id="model-picker-empty" hidden>No matching models</div>
                  </div>
                </div>
                <!-- Reasoning effort for this chat. Hidden unless the chat model lists levels to
                     choose from. At narrow widths it is a round button with a brain icon, struck
                     through for Off; the level's word shows only when the row has room for it beside
                     a full-width model picker (effort-wide on .input-bottom). The runtime fills the
                     icon, label and menu. -->
                <div class="effort-wrap hidden" id="effort-wrap">
                  <button type="button" class="effort-btn" id="effort-btn" data-action="toggle-effort-menu" aria-haspopup="menu" aria-expanded="false" aria-controls="effort-menu" title="Reasoning effort" aria-label="Reasoning effort">
                    <span class="effort-icon-slot" id="effort-icon-slot" aria-hidden="true"></span><span class="effort-label" id="effort-label"></span>
                  </button>
                  <div class="effort-menu" id="effort-menu" role="menu" aria-label="Reasoning effort">
                    <div class="effort-menu-title" aria-hidden="true">Reasoning effort</div>
                    <div class="effort-menu-items" id="effort-menu-items"></div>
                    <div class="effort-menu-note">Higher levels think longer and cost more.</div>
                  </div>
                </div>
              </div>
              <div class="input-right">
                <div class="voice-waveform" id="voice-waveform" aria-hidden="true">
                  <span></span><span></span><span></span><span></span><span></span>
                </div>
                <button class="voice-btn" id="voice-input-btn" data-action="toggle-voice-input" title="Voice input" aria-pressed="false">
                  ${icForPanelTemplate.mic16}
                </button>
                <button class="send-btn" data-action="send-chat">
                  ${icForPanelTemplate.send14}
                </button>
              </div>
            </div>
          </div>
        </div><!-- /chat-main -->

      </div><!-- /view-chats -->

      <!-- ===================================================
           NOTES VIEW
      =================================================== -->
      <div class="view hidden" id="view-notes">

        <!-- Notes Sidebar -->
        <div class="notes-sidebar">
          <div class="ns-header">
            <div class="ns-row1">
              <button class="sec-btn" id="new-note-btn" data-action="open-note-editor">
                ${icForPanelTemplate.plus12}
                New note
              </button>
              <button class="favs-btn" id="note-favs-btn" data-action="toggle-note-favs">${icForPanelTemplate.starEmpty12} Favs</button>
              <button class="collapse-btn" data-action="collapse-notes-sidebar" title="Collapse sidebar">
                ${icForPanelTemplate.chevronLeft12}
              </button>
            </div>
            <div class="note-type-row">
              <button class="ntab-btn active" data-ntype="notes" data-action="set-note-type" data-note-type="notes">Notes</button>
              <button class="ntab-btn" data-ntype="clips" data-action="set-note-type" data-note-type="clips">${icForPanelTemplate.bookmark12} Clips</button>
            </div>
            <div class="ns-search">
              <span class="s-icon">
                ${icForPanelTemplate.search11}
              </span>
              <input type="text" placeholder="Search notes..." data-action="search-notes" id="notes-search-input">
              <button class="s-clear" data-action="clear-search" data-search-id="notes-search-input" title="Clear">${icForPanelTemplate.x10}</button>
            </div>
            <div class="list-filter-bar hidden" id="note-filter-bar" role="status" aria-live="polite">
              <span class="lfb-icon">${icForPanelTemplate.filter11}</span>
              <span class="lfb-text" id="note-filter-bar-text"></span>
              <button class="lfb-clear" data-action="clear-list-filters" data-list="notes" title="Clear filters">Clear</button>
            </div>
          </div>
          <div class="notes-list">
          </div>
          <div class="notes-list-empty hidden" id="notes-list-empty">
            <div class="nle-icon">${icForPanelTemplate.bookmark32}</div>
            <div class="nle-title" id="notes-list-empty-title">No notes yet</div>
            <div class="nle-sub" id="notes-list-empty-sub"></div>
          </div>
        </div>

        <!-- Note Editor -->
        <div class="note-editor" id="note-editor">
          <button class="expand-notes-sidebar-trigger" data-action="expand-notes-sidebar" title="Show sidebar">
            ${icForPanelTemplate.chevronRight12}
          </button>
          <button class="ne-back-btn" data-action="back-from-note">
            ${icForPanelTemplate.chevronLeft12}
            <span class="ne-back-label" id="ne-back-label">All notes</span>
          </button>

          <!-- Pane empty state: visible in expanded mode when nothing is selected -->
          <div class="pane-empty-state" id="note-pane-empty">
            ${icForPanelTemplate.noteEdit32}
            <p>Select a note to edit it, or create a new one.</p>
          </div>
          <div class="note-popout-handoff hidden" id="note-popout-handoff">
            <p class="note-popout-handoff-title">This note is open in pop out mode for this tab.</p>
            <div class="note-popout-handoff-actions">
              <button class="btn-primary" data-action="focus-note-popout">Focus popout</button>
              <button class="btn-ghost" data-action="close-note-popout-handoff">Close popout</button>
            </div>
          </div>

          <!-- Actual editor: hidden until a note is selected or New note is clicked -->
          <div id="note-editor-form" class="hidden" data-content-search-scope style="display:flex;flex-direction:column;flex:1;overflow:hidden;">
            <div class="ne-header">
              <!-- Preview mode: plain text display -->
              <div class="ne-title-display untitled" id="ne-title-display">Untitled</div>
              <!-- Edit mode: editable input -->
              <input class="ne-title-input" id="ne-title" type="text" placeholder="Note title...">
              <!-- Search shown in preview mode -->
              <button class="btn-icon cs-toggle hidden" data-action="content-search-toggle" title="Search (⌘/Ctrl+F)" aria-label="Search note">${icForPanelTemplate.search12}</button>
              <!-- Edit button shown in preview mode -->
              <button class="btn-icon ne-edit-btn" title="Edit note" data-action="enter-note-edit-mode">
                ${icForPanelTemplate.noteEdit13}
              </button>
            </div>
            ${contentSearchRowMarkupForPanelTemplate('Search note...')}
            <div class="ne-body">
              <!-- Clip mode only: where this snapshot came from -->
              <div class="ne-clip-source hidden" id="ne-clip-source">
                <div class="ne-clip-source-row" id="ne-clip-source-url-row">
                  <span class="ne-clip-source-label">Source</span>
                  <span class="ne-clip-source-value" id="ne-clip-source-url"></span>
                </div>
                <div class="ne-clip-source-row" id="ne-clip-source-title-row">
                  <span class="ne-clip-source-label">Page</span>
                  <span class="ne-clip-source-value" id="ne-clip-source-title"></span>
                </div>
                <div class="ne-clip-source-row" id="ne-clip-source-selector-row">
                  <span class="ne-clip-source-label">Element</span>
                  <span class="ne-clip-source-value" id="ne-clip-source-selector"></span>
                </div>
                <div class="ne-clip-source-row" id="ne-clip-source-captured-row">
                  <span class="ne-clip-source-label">Captured</span>
                  <span class="ne-clip-source-value" id="ne-clip-source-captured"></span>
                </div>
                <div class="ne-clip-readonly-note" id="ne-clip-readonly-note"></div>
              </div>
              <!-- Preview mode: rendered output -->
              <div class="ne-preview" id="ne-preview" data-content-search-target></div>
              <!-- Edit mode: raw text -->
              <div class="ne-body-ta-wrap">
                <textarea class="ne-body-ta" id="ne-body" rows="8" placeholder="Write anything — plain text, markdown, JSON, code…" data-no-auto-expand="1"></textarea>
              </div>
              <div id="ne-tags-section">
                <div class="field-label">Tags</div>
                <div class="tags-wrap" id="ne-tags-wrap">
                  <input class="tags-input ne-tags-input" id="ne-tags-input" type="text" placeholder="Add tag…">
                </div>
              </div>
              <div id="ne-attachments-section">
                <div class="field-label">Attachments</div>
                <div class="ne-attach-row" id="ne-attachments">
                  <button class="btn-ghost btn-sm ne-attach-add" data-action="add-note-attachment">+ Add</button>
                </div>
                <input type="file" id="ne-attach-file-input" data-action="ne-attach-file-input-change" style="display:none" accept=".txt,.md,.markdown,.json,.csv,.pdf,.docx,.xlsx,.xls,.ods,.pptx,text/*,image/png,image/jpeg,image/webp,image/gif" multiple>
              </div>
            </div>
            <div class="ne-footer">
              <!-- Preview mode footer -->
              <div class="ne-preview-btns" style="align-items:center;gap:6px;width:100%">
                <button class="btn-primary" data-action="enter-note-edit-mode">Edit</button>
                <button class="btn-ghost ne-clip-only" data-action="view-active-clip-payload">View full payload</button>
                <button class="btn-ghost ne-clip-only" data-action="convert-active-clip-to-note">Convert to note</button>
                <button class="btn-ghost ne-note-only" data-action="open-note-popout">Pop out</button>
                <button class="btn-danger" id="ne-delete-btn" data-action="delete-note" style="margin-left:auto">Delete</button>
              </div>
              <!-- Edit mode footer -->
              <div class="ne-edit-btns" style="align-items:center;gap:6px;width:100%">
                <button class="btn-primary" data-action="save-note">Save</button>
                <button class="btn-ghost" data-action="exit-note-edit-mode">Cancel</button>
                <button class="btn-danger" id="ne-delete-btn-edit" data-action="delete-note" style="margin-left:auto">Delete</button>
              </div>
            </div>
          </div>
        </div>

      </div><!-- /view-notes -->

      <!-- ===================================================
           TASKS VIEW
      =================================================== -->
      <div class="view hidden" id="view-tasks">

        <!-- Tasks Main -->
        <div class="tasks-main">
          <div class="tasks-header">
            <div class="tasks-row1">
              <button class="sec-btn" style="flex:0;white-space:nowrap;gap:5px" data-action="new-task">
                ${icForPanelTemplate.plus12}
                New task
              </button>
              <div class="filter-tabs" style="margin-left:auto">
                <button class="ftab active" data-filter="all" data-action="set-task-filter" data-filter="all">All</button>
                <button class="ftab" data-filter="pending" data-action="set-task-filter" data-filter="pending">Pending</button>
                <button class="ftab" data-filter="completed" data-action="set-task-filter" data-filter="completed">Completed</button>
              </div>
            </div>
            <div class="task-search">
              <span class="s-icon">
                ${icForPanelTemplate.search11}
              </span>
              <input type="text" placeholder="Search tasks..." data-action="search-tasks" id="task-search-input">
              <button class="s-clear" data-action="clear-search" data-search-id="task-search-input" title="Clear">${icForPanelTemplate.x10}</button>
            </div>
            <div class="list-filter-bar hidden" id="task-filter-bar" role="status" aria-live="polite">
              <span class="lfb-icon">${icForPanelTemplate.filter11}</span>
              <span class="lfb-text" id="task-filter-bar-text"></span>
              <button class="lfb-clear" data-action="clear-list-filters" data-list="tasks" title="Clear filters">Clear</button>
            </div>
          </div>
          <div class="tasks-list">
          </div>
        </div>

        <!-- Task Editor Pane -->
        <div class="task-editor-pane" id="task-editor-pane">
          <button class="tep-back-btn" data-action="back-from-task">
            ${icForPanelTemplate.chevronLeft12}
            All tasks
          </button>

          <!-- Pane empty state: visible in expanded mode when nothing is selected -->
          <div class="pane-empty-state" id="task-pane-empty">
            ${icForPanelTemplate.calendar32}
            <p>Select a task to edit it, or create a new one.</p>
          </div>

          <!-- Actual editor: hidden until a task is selected or New task is clicked -->
          <div id="task-editor-form" class="hidden" style="display:flex;flex-direction:column;flex:1;overflow:hidden;">
            <div class="tep-header">
              <span class="tep-title" id="tep-title">New Task</span>
              <button class="btn-icon" data-action="close-task-editor">
                ${icForPanelTemplate.x12}
              </button>
            </div>
            <div class="tep-body">
              <div class="form-row">
                <label class="form-label">Title <span class="required-dot">*</span></label>
                <input class="form-input" id="tep-title-input" type="text" placeholder="Task title…">
              </div>
              <div class="form-row">
                <label class="form-label">Notes <span style="font-weight:400;text-transform:none;font-size:12px;color:var(--text-muted)">(optional)</span></label>
                <textarea class="form-ta" id="tep-notes" placeholder="Add details…"></textarea>
              </div>
              <div class="form-row">
                <label class="form-label">Due date &amp; time <span class="required-dot">*</span></label>
                <input class="form-input" id="tep-due" type="datetime-local" data-action="tep-due-change">
              </div>
              <div class="form-row">
                <label class="form-label">Reminder <span class="required-dot">*</span></label>
                <input class="form-input" id="tep-reminder" type="datetime-local">
              </div>
            </div>
            <div class="tep-footer">
              <button class="btn-primary btn-sm" data-action="save-task">Save</button>
              <button class="btn-ghost btn-sm" id="tep-markdone-btn" data-action="mark-task-done">Mark done</button>
              <button class="btn-danger btn-sm" id="tep-delete-btn" data-action="delete-task">Delete</button>
            </div>
          </div>
        </div>

      </div><!-- /view-tasks -->

      <!-- ===================================================
           SETTINGS VIEW
      =================================================== -->
      <div class="view hidden" id="view-settings">
        <div class="settings-inner">

          <div class="stg-section">
            <div class="stg-section-title">Appearance</div>
            <div class="stg-row">
              <div class="stg-label">
                <strong>Theme</strong>
                <span>Light, dark, or follow system preference</span>
              </div>
              <select class="stg-select" data-action="apply-theme-settings">
                <option value="light">Light</option>
                <option value="dark">Dark</option>
                <option value="system">System</option>
              </select>
            </div>
            <div class="stg-row">
              <div class="stg-label">
                <strong>Header button</strong>
                <span>What the button in the panel header does: quickly toggle light/dark, or sync your data across tabs.</span>
              </div>
              <select class="stg-select" data-action="apply-header-btn">
                <option value="theme">Theme toggle</option>
                <option value="sync">Sync across tabs</option>
              </select>
            </div>
            <div class="stg-row">
              <div class="stg-label">
                <strong>Sync now</strong>
                <span>Manually refresh chats, notes, tasks, and quiz questions across all open tabs. Handy when the header button is set to theme toggle.</span>
              </div>
              <button class="btn-ghost btn-sm" id="settings-sync-now-btn" data-action="sync-all">Sync</button>
            </div>
            <div class="stg-row">
              <div class="stg-label">
                <strong>Transparent when inactive</strong>
                <span>Fade the floating panel when your mouse isn't over it, so you can see the page underneath. Reduced view only.</span>
              </div>
              <label class="ts"><input type="checkbox" id="settings-transparency-toggle" data-action="toggle-panel-transparency"><span class="ts-slider"></span></label>
            </div>
          </div>

          <div class="stg-section">
            <div class="stg-section-title">Keyboard</div>
            <div class="stg-row stg-shortcut-row">
              <div class="stg-label">
                <strong>Open and close the panel</strong>
                <span>Click the shortcut, then press new keys. If pressing it does nothing, another app or extension may be using it.</span>
                <span class="stg-shortcut-msg" id="settings-panel-shortcut-msg" aria-live="polite"></span>
              </div>
              <div class="stg-shortcut-controls">
                <button type="button" class="stg-shortcut-key" id="settings-panel-shortcut-recorder" data-action="record-panel-shortcut">&hellip;</button>
                <button type="button" class="btn-ghost btn-sm" id="settings-panel-shortcut-reset" data-action="reset-panel-shortcut">Reset</button>
                <button type="button" class="btn-ghost btn-sm" id="settings-panel-shortcut-off" data-action="turn-off-panel-shortcut">Turn off</button>
              </div>
            </div>
          </div>

          <div class="stg-section">
            <div class="stg-section-title">API</div>
            <div class="stg-row">
              <div class="stg-label">
                <strong>OpenRouter API Key</strong>
                <span>Stored locally, never synced</span>
              </div>
              <input class="stg-input mono" type="password" id="settings-api-key-input" value="" placeholder="sk-or-v1-..." data-action="save-api-key">
            </div>
          </div>

          <div class="stg-section">
            <div class="stg-section-title">Models</div>
            <div class="stg-row">
              <div class="stg-label">
                <strong>Default chat model</strong>
                <span>Used for new conversations</span>
              </div>
              <select class="stg-select" id="settings-default-model-select" data-action="save-default-model"></select>
            </div>
            <div class="stg-row">
              <div class="stg-label">
                <strong>Image generation model</strong>
                <span>Choose which model is used when generating images</span>
              </div>
              <select class="stg-select" id="settings-image-model-select" data-action="save-image-model"></select>
            </div>
            <div class="stg-row">
              <div class="stg-label">
                <strong>Speech to text (video)</strong>
                <span>Turns the speech in a video or audio file into text with a time for each word, so the agent can read a recording and draw captions. Billed by the length of the sound, once per file; prices are per hour of sound. Lists models that time each word.</span>
              </div>
              <select class="stg-select" id="settings-stt-model-select" data-action="save-media-model" data-media-catalog="stt"></select>
            </div>
            <div class="stg-row stg-row-col" id="settings-video-model-row">
              <div class="stg-label">
                <strong>Video clips</strong>
                <span>Makes short video clips from a description or an image when you ask the agent for one. Billed by the second of video, at the size the agent asks for unless you name another, without sound.</span>
              </div>
              <div class="vmc" id="settings-video-model-chooser"></div>
            </div>
            <div class="stg-row">
              <div class="stg-label">
                <strong>Music</strong>
                <span>Makes music for a video when you ask the agent for it. Billed by the track.</span>
              </div>
              <select class="stg-select" id="settings-music-model-select" data-action="save-media-model" data-media-catalog="music"></select>
            </div>
            <div class="stg-row">
              <div class="stg-label">
                <strong>Voiceover</strong>
                <span>Speaks a voiceover for a video when you ask the agent for one. Separate from Read aloud. Most are billed by the character, priced per million characters; the rest say what they charge for.</span>
              </div>
              <select class="stg-select" id="settings-voiceover-model-select" data-action="save-voiceover-model"></select>
            </div>
            <div class="stg-row hidden" id="settings-voiceover-voice-row">
              <div class="stg-label">
                <strong>Voiceover voice</strong>
                <span>The voice the voiceover model speaks in. The agent uses another only when you ask for one.</span>
              </div>
              <select class="stg-select" id="settings-voiceover-voice-select" data-action="save-voiceover-voice"></select>
            </div>
            <div class="stg-row">
              <div class="stg-label">
                <strong>Helper model</strong>
                <span>Writes chat and note titles, summarizes fetched pages and long chats, runs Deep research searches, and takes the OCR text of fully scanned PDFs. It runs often, so pick a cheap one. Deep research gets OpenAI's own web search only with an OpenAI model. Lists paid models with a context window of 1M tokens or more. Prices are per million tokens.</span>
              </div>
              <select class="stg-select" id="settings-cheap-model-select" data-action="save-cheap-model"></select>
            </div>
            <div class="stg-row">
              <div class="stg-label">
                <strong>Helper vision model</strong>
                <span>Describes screenshots and images when the chat model can't see them, and transcribes scanned PDF pages. Lists paid models that accept images, with a context window of 1M tokens or more. Prices are per million tokens.</span>
              </div>
              <select class="stg-select" id="settings-vision-model-select" data-action="save-vision-model"></select>
            </div>
            <div class="stg-row">
              <div class="stg-label">
                <strong>Keep Claude's prompt cache for an hour</strong>
                <span>Claude models only. The assistant's tools and instructions stay cached for an hour instead of five minutes, so a new chat or a reply after a pause reads them for a tenth of the price or less. After an hour with no messages, the next one costs a little more, because an hour-long cache costs more to write.</span>
              </div>
              <label class="ts"><input type="checkbox" id="settings-long-prompt-cache-toggle" data-action="toggle-long-prompt-cache"><span class="ts-slider"></span></label>
            </div>
          </div>

          <div class="stg-section">
            <div class="stg-section-title">Read aloud</div>
            <div class="stg-row">
              <div class="stg-label">
                <strong>Read-aloud voice</strong>
                <span>Voice used by the speaker button on answers</span>
              </div>
              <select class="stg-select" id="settings-tts-engine-select" data-action="save-tts-engine">
                <option value="browser">Browser (free, offline)</option>
                <option value="openrouter">OpenRouter TTS</option>
              </select>
            </div>
            <div class="stg-row" id="settings-tts-model-row">
              <div class="stg-label">
                <strong>OpenRouter TTS model</strong>
                <span>Used when the read-aloud voice is OpenRouter TTS</span>
              </div>
              <select class="stg-select" id="settings-tts-model-select" data-action="save-tts-model"></select>
            </div>
            <div class="stg-row" id="settings-tts-voice-row">
              <div class="stg-label">
                <strong>Voice</strong>
                <span>Voice used by the selected OpenRouter TTS model</span>
              </div>
              <select class="stg-select" id="settings-tts-voice-select" data-action="save-tts-voice"></select>
            </div>
          </div>

          <div class="stg-section">
            <div class="stg-section-title">Agent</div>
            <div class="stg-row stg-row-col">
              <div class="stg-field-head">
                <div class="stg-label">
                  <strong>About you</strong>
                  <span>Facts about you the assistant should know in every chat</span>
                </div>
                <label class="ts"><input type="checkbox" id="settings-about-user-toggle" data-action="toggle-about-user-enabled"><span class="ts-slider"></span></label>
              </div>
              <textarea class="stg-input stg-textarea" id="settings-about-user-input" data-action="count-profile-field" data-profile-field="aboutUser" maxlength="2500" placeholder="e.g. I'm a frontend developer. I prefer British English and metric units." style="min-height:80px"></textarea>
              <div class="stg-field-footer">
                <span class="stg-field-counter" id="about-user-counter"></span>
                <span class="stg-field-saved-msg" id="about-user-saved-msg"></span>
                <button class="btn-primary btn-sm" id="about-user-save-btn" data-action="save-about-user-btn">Save</button>
              </div>
            </div>
            <div class="stg-row stg-row-col">
              <div class="stg-field-head">
                <div class="stg-label">
                  <strong>Custom instructions</strong>
                  <span>How the assistant should behave, injected into every new chat</span>
                </div>
                <label class="ts"><input type="checkbox" id="settings-agent-rules-toggle" data-action="toggle-agent-rules-enabled"><span class="ts-slider"></span></label>
              </div>
              <textarea class="stg-input stg-textarea" id="settings-agent-rules-input" data-action="count-profile-field" data-profile-field="agentRules" maxlength="2500" placeholder="e.g. Always respond in Spanish. Keep answers concise." style="min-height:80px"></textarea>
              <div class="stg-field-footer">
                <span class="stg-field-counter" id="agent-rules-counter"></span>
                <span class="stg-field-saved-msg" id="agent-rules-saved-msg"></span>
                <button class="btn-primary btn-sm" id="agent-rules-save-btn" data-action="save-agent-rules-btn">Save</button>
              </div>
            </div>
            <div class="stg-row stg-agent-manage-row">
              <button class="stg-agent-manage-btn" data-action="set-tab" data-tab="skills">Manage Skills <span class="stg-agent-manage-count" id="settings-skills-count">(0)</span></button>
              <button class="stg-agent-manage-btn" data-action="set-tab" data-tab="memory">Manage Memory <span class="stg-agent-manage-count" id="settings-memory-count">(0)</span></button>
            </div>
            <div class="stg-row stg-row-col" id="settings-site-notes-row">
              <div class="stg-field-head">
                <div class="stg-label">
                  <strong>Learn how sites work</strong>
                  <span>When an action on a page works, note what was clicked and what the page did, and give those notes to the assistant the next time it works on that site. Kept only in this browser. Typed text is never kept.</span>
                </div>
                <label class="ts"><input type="checkbox" id="settings-site-notes-toggle" data-action="toggle-site-notes"><span class="ts-slider"></span></label>
              </div>
              <div class="stg-site-notes">
                <div class="stg-site-notes-head">
                  <span class="stg-site-notes-summary" id="settings-site-notes-summary">No sites noted yet</span>
                  <button class="btn-ghost btn-sm btn-delete hidden" id="settings-site-notes-clear-btn" data-action="clear-site-notes">Clear all</button>
                </div>
                <ul class="stg-site-notes-list" id="settings-site-notes-list"></ul>
                <button class="btn-ghost btn-sm hidden" id="settings-site-notes-more-btn" data-action="more-site-notes">Show more</button>
              </div>
            </div>
          </div>

          <div class="stg-section">
            <div class="stg-section-title">Behaviour</div>
            <div class="stg-row">
              <div class="stg-label">
                <strong>Alert sound</strong>
                <span>Play a sound for reminders and run notifications</span>
              </div>
              <label class="ts"><input type="checkbox" id="settings-alert-sound-toggle" data-action="save-alert-sound"><span class="ts-slider"></span></label>
            </div>
            <div class="stg-row">
              <div class="stg-label">
                <strong>Notify when a run ends</strong>
                <span>A system notification when the agent finishes, stops or needs your answer while you are not looking at that chat. The toolbar icon counts the chats you have not opened yet.</span>
              </div>
              <label class="ts"><input type="checkbox" id="settings-run-notice-toggle" data-action="toggle-run-notice" checked><span class="ts-slider"></span></label>
            </div>
            <div class="stg-row">
              <div class="stg-label">
                <strong>Reminder lead time</strong>
                <span>Minutes before due date (default)</span>
              </div>
              <input class="stg-input" type="number" id="settings-reminder-lead-time" data-action="save-reminder-lead-time" value="15" min="0" max="1440" style="max-width:80px">
            </div>
            <div class="stg-row">
              <div class="stg-label">
                <strong>Show tips</strong>
                <span>A short tip in new chats about something the extension can do, up to 3 a day. Fixes shown under an error stay on.</span>
              </div>
              <label class="ts"><input type="checkbox" id="settings-show-tips-toggle" data-action="toggle-show-tips" checked><span class="ts-slider"></span></label>
            </div>
            <div class="stg-data-row">
              <button class="btn-ghost btn-sm" data-action="reset-tips">Show all tips again</button>
              <button class="btn-ghost btn-sm" data-action="replay-tour">Replay tour</button>
              <span class="stg-field-saved-msg" id="settings-tips-result" role="status"></span>
            </div>
          </div>

          <div class="stg-section">
            <div class="stg-section-title">Documents</div>
            <div class="stg-row">
              <div class="stg-label">
                <strong>Print PDFs with Chrome</strong>
                <span>Proper fonts for any language and cleaner layout, and the assistant can check how its Word files, decks, and web pages look. While a PDF prints or a file is checked, a tab opens briefly and Chrome shows a "debugging this browser" banner. Off uses the built-in writer, which has standard fonts and Western European characters only.</span>
              </div>
              <label class="ts"><input type="checkbox" id="settings-pdf-print-toggle" data-action="toggle-pdf-print"><span class="ts-slider"></span></label>
            </div>
          </div>

          <div class="stg-section">
            <div class="stg-section-title">Downloads</div>
            <div class="stg-row">
              <div class="stg-label">
                <strong>Save images straight to Downloads</strong>
                <span>When the assistant or a macro saves a page's images, one image comes as a file and several as one zip. On, they go into Downloads/ABChat, one folder per site, and the extension checks that each one saved. Chrome asks you to let the extension manage your downloads. Off, they still save into Downloads, through Chrome's usual download.</span>
              </div>
              <label class="ts"><input type="checkbox" id="settings-downloads-toggle" data-action="toggle-downloads"><span class="ts-slider"></span></label>
            </div>
          </div>

          <div class="stg-section">
            <div class="stg-section-title">Advanced automation</div>
            <div class="stg-row">
              <div class="stg-label">
                <strong>Let the assistant control pages</strong>
                <span>Click, type, and act on pages the normal tools cannot reach, such as spreadsheet grids and other canvas apps. Chrome shows a "debugging this browser" banner while it runs.</span>
              </div>
              <label class="ts"><input type="checkbox" id="settings-automation-toggle" data-action="toggle-automation"><span class="ts-slider"></span></label>
            </div>
          </div>

          <div class="stg-section">
            <div class="stg-section-title">Privacy</div>
            <div class="stg-row">
              <div class="stg-label">
                <strong>Share current page with each message</strong>
                <span>Attaches the current tab's title and URL to every message so the assistant knows what "this page", "this site", or "this domain" refers to. Turn off to keep your current page private unless you attach it yourself.</span>
              </div>
              <label class="ts"><input type="checkbox" id="settings-page-context-toggle" data-action="toggle-page-context"><span class="ts-slider"></span></label>
            </div>
          </div>

          <div class="stg-section">
            <div class="stg-section-title">Data</div>
            <div class="stg-row">
              <div class="stg-label">
                <strong>Storage used</strong>
                <span id="settings-storage-estimate">...</span>
              </div>
            </div>
            <div class="stg-row">
              <div class="stg-label">
                <strong>Delete chats older than</strong>
                <span>Pinned chats are excluded</span>
              </div>
              <select class="stg-select" id="settings-delete-chats-older-than" data-action="save-delete-chats-older-than">
                <option value="">Never</option>
                <option value="30">30 days</option>
                <option value="60">60 days</option>
                <option value="90">90 days</option>
                <option value="180">6 months</option>
                <option value="365">1 year</option>
              </select>
            </div>
            <div class="stg-row">
              <div class="stg-label">
                <strong>Delete clips older than</strong>
                <span>Starred clips are excluded</span>
              </div>
              <select class="stg-select" id="settings-delete-clips-older-than" data-action="save-delete-clips-older-than">
                <option value="1">1 day</option>
                <option value="7">7 days</option>
                <option value="14">14 days</option>
                <option value="30">30 days</option>
              </select>
            </div>
            <div class="stg-data-row">
              <button class="btn-ghost btn-sm" data-action="prune-orphaned-blobs">Prune orphaned blobs</button>
              <span class="stg-field-saved-msg" id="settings-prune-blobs-result"></span>
            </div>
          </div>

          <div class="stg-section">
            <div class="stg-section-title">Logs</div>
            <div class="stg-row stg-row-col" id="settings-kept-shots-row">
              <div class="stg-field-head">
                <div class="stg-label">
                  <strong>Keep screenshots for debugging</strong>
                  <span>Keeps each screenshot the assistant takes, including the ones with numbered boxes on the page's controls, so you can view or download them from that chat's API log. Kept only in this browser, newest 50. A screenshot shows whatever was on the page.</span>
                </div>
                <label class="ts"><input type="checkbox" id="settings-kept-shots-toggle" data-action="toggle-keep-screenshots"><span class="ts-slider"></span></label>
              </div>
              <div class="stg-kept-shots">
                <div class="stg-kept-shots-head">
                  <span class="stg-kept-shots-summary" id="settings-kept-shots-summary">No screenshots kept</span>
                  <button class="btn-ghost btn-sm btn-delete hidden" id="settings-kept-shots-clear-btn" data-action="clear-kept-screenshots">Delete all</button>
                </div>
              </div>
            </div>
            <div class="stg-data-row">
              <button class="btn-ghost btn-sm" data-action="set-tab" data-tab="logs">View API logs</button>
              <button class="btn-ghost btn-sm" data-action="set-tab" data-tab="page-action-logs">View page action logs</button>
            </div>
          </div>

        </div>
      </div><!-- /view-settings -->

      <!-- ===================================================
           LOGS VIEW
      =================================================== -->
      <div class="view hidden" id="view-logs">
        <div class="logs-topbar">
          <button class="logs-back-btn" data-action="set-tab" data-tab="settings">&#8592; Settings</button>
          <span class="logs-topbar-title">API Logs</span>
          <label class="logs-select-all"><input type="checkbox" data-action="toggle-select-all-api-logs" id="api-logs-select-all"> Select all</label>
          <button class="btn-ghost btn-sm btn-delete hidden" data-action="delete-selected-api-logs" id="api-logs-delete-selected-btn">Delete selected</button>
          <button class="btn-ghost btn-sm btn-delete" data-action="clear-api-logs">Clear all</button>
        </div>
        <div class="logs-list-container" id="logs-list-container">
          <div class="logs-empty" id="logs-empty-state">No API logs recorded yet.</div>
        </div>
        <div class="logs-pagination-bar" id="logs-pagination-bar"></div>
        <div class="logs-detail hidden" id="logs-detail-overlay" data-content-search-scope>
          <div class="logs-topbar">
            <button class="logs-back-btn" data-action="close-log-detail">&#8592; Back</button>
            <span class="logs-topbar-title">Log Detail</span>
            <button class="btn-icon cs-toggle" data-action="content-search-toggle" title="Search (⌘/Ctrl+F)" aria-label="Search log">${icForPanelTemplate.search12}</button>
            <button class="btn-ghost btn-sm" data-action="toggle-log-view" id="log-view-toggle-btn">JSON</button>
            <button class="btn-ghost btn-sm hidden" data-action="toggle-log-wrap" id="log-wrap-toggle-btn" aria-pressed="false">Wrap</button>
            <button class="btn-ghost btn-sm" data-action="copy-log-detail">Copy</button>
          </div>
          ${contentSearchRowMarkupForPanelTemplate('Search log...')}
          <div class="logs-detail-body" id="logs-detail-body" data-content-search-target></div>
        </div>
      </div><!-- /view-logs -->

      <!-- ===================================================
           PAGE ACTION LOGS VIEW
      =================================================== -->
      <div class="view hidden" id="view-page-action-logs">
        <div class="logs-topbar">
          <button class="logs-back-btn" data-action="set-tab" data-tab="settings">&#8592; Settings</button>
          <span class="logs-topbar-title">Page Action Logs</span>
          <label class="logs-select-all"><input type="checkbox" data-action="toggle-select-all-pa-logs" id="pa-logs-select-all"> Select all</label>
          <button class="btn-ghost btn-sm btn-delete hidden" data-action="delete-selected-pa-logs" id="pa-logs-delete-selected-btn">Delete selected</button>
          <button class="btn-ghost btn-sm" data-action="export-all-pa-logs">Export all</button>
          <button class="btn-ghost btn-sm btn-delete" data-action="clear-page-action-logs">Clear all</button>
        </div>
        <div class="logs-list-container" id="pa-logs-list-container">
          <div class="logs-empty" id="pa-logs-empty-state">No page action logs recorded yet.</div>
        </div>
        <div class="logs-pagination-bar" id="pa-logs-pagination-bar"></div>
        <div class="logs-detail hidden" id="pa-logs-detail-overlay" data-content-search-scope>
          <div class="logs-topbar">
            <button class="logs-back-btn" data-action="close-pa-log-detail">&#8592; Back</button>
            <span class="logs-topbar-title">Page Action Detail</span>
            <button class="btn-icon cs-toggle" data-action="content-search-toggle" title="Search (⌘/Ctrl+F)" aria-label="Search log">${icForPanelTemplate.search12}</button>
            <button class="btn-ghost btn-sm hidden" data-action="toggle-pa-log-wrap" id="pa-log-wrap-toggle-btn" aria-pressed="false">Wrap</button>
            <button class="btn-ghost btn-sm" data-action="toggle-pa-log-view" id="pa-log-view-toggle-btn">JSON</button>
            <button class="btn-ghost btn-sm" data-action="export-pa-log-run" id="pa-log-export-run-btn">Export run</button>
            <button class="btn-ghost btn-sm" data-action="copy-pa-log-detail">Copy</button>
          </div>
          ${contentSearchRowMarkupForPanelTemplate('Search log...')}
          <div class="logs-detail-body" id="pa-logs-detail-body" data-content-search-target></div>
        </div>
      </div><!-- /view-page-action-logs -->

      <!-- ===================================================
           MACROS VIEW
      =================================================== -->
      <div class="view hidden" id="view-macros">
        <div class="macro-main">
          <div class="macro-intro">
            <div class="macro-intro-title">Macros</div>
            <p class="macro-intro-text">Saved page steps that run with one click, without the AI. Each step waits for proof that it worked.</p>
          </div>
          <div class="macro-list" id="macros-list"></div>
        </div>
        <div class="agent-editor hidden" id="macro-editor-overlay">
          <div class="logs-topbar">
            <button class="logs-back-btn" data-action="macro-editor-cancel">&#8592; Back</button>
            <span class="logs-topbar-title" id="macro-editor-heading">New macro</span>
            <button class="btn-primary btn-sm" data-action="macro-editor-save">Save</button>
          </div>
          <div class="agent-editor-body macro-editor-body" id="macro-editor-body"></div>
        </div>
      </div><!-- /view-macros -->

      <!-- ===================================================
           SKILLS VIEW
      =================================================== -->
      <div class="view hidden" id="view-skills">
        <div class="logs-topbar">
          <button class="logs-back-btn" data-action="set-tab" data-tab="settings">&#8592; Settings</button>
          <span class="logs-topbar-title">Skills</span>
          <button class="btn-ghost btn-sm agent-add-btn" data-action="skill-new">${icForPanelTemplate.plus12} Add</button>
        </div>
        <div class="agent-manage-list" id="skills-list-container">
          <div class="logs-empty" id="skills-empty-state">No skills yet. Skills are reusable instructions the agent applies on demand.</div>
        </div>
        <div class="agent-editor hidden" id="skill-editor-overlay">
          <div class="logs-topbar">
            <button class="logs-back-btn" data-action="skill-editor-cancel">&#8592; Back</button>
            <span class="logs-topbar-title" id="skill-editor-heading">New skill</span>
            <button class="btn-primary btn-sm" data-action="skill-editor-save">Save</button>
          </div>
          <div class="agent-editor-body">
            <div class="agent-editor-field">
              <label class="agent-editor-label" for="skill-editor-slug">Command</label>
              <div class="agent-editor-slug-wrap">
                <span class="agent-editor-slug-prefix">/</span>
                <input class="stg-input agent-editor-slug-input" id="skill-editor-slug" type="text" autocomplete="off" spellcheck="false" maxlength="100" placeholder="summarize-page">
              </div>
              <span class="agent-editor-hint">Lowercase letters, numbers and hyphens only. Used as a /command.</span>
            </div>
            <div class="agent-editor-field">
              <label class="agent-editor-label" for="skill-editor-title-input">Title</label>
              <input class="stg-input agent-editor-full" id="skill-editor-title-input" type="text" maxlength="100" placeholder="Short, descriptive name">
            </div>
            <div class="agent-editor-field">
              <label class="agent-editor-label" for="skill-editor-body">Instructions</label>
              <textarea class="stg-input stg-textarea agent-editor-textarea" id="skill-editor-body" placeholder="Numbered steps for the agent, e.g.&#10;1. Find the comment box&#10;2. Click it to reveal the editor&#10;3. Fill in the text&#10;4. Stop; let the user click Post"></textarea>
              <span class="agent-editor-hint">Write self-contained, numbered steps the agent can follow on its own later: be specific about each action and why, and stop before anything that submits, sends, or deletes so it can be confirmed first.</span>
            </div>
            <div class="agent-editor-error" id="skill-editor-error"></div>
          </div>
        </div>
      </div><!-- /view-skills -->

      <!-- ===================================================
           MEMORY VIEW
      =================================================== -->
      <div class="view hidden" id="view-memory">
        <div class="logs-topbar">
          <button class="logs-back-btn" data-action="set-tab" data-tab="settings">&#8592; Settings</button>
          <span class="logs-topbar-title">Memory</span>
          <button class="btn-ghost btn-sm agent-add-btn" data-action="memory-new">${icForPanelTemplate.plus12} Add</button>
        </div>
        <div class="agent-manage-list" id="memory-list-container">
          <div class="logs-empty" id="memory-empty-state">Nothing remembered yet. Memory entries are facts the agent keeps across chats.</div>
        </div>
        <div class="agent-editor hidden" id="memory-editor-overlay">
          <div class="logs-topbar">
            <button class="logs-back-btn" data-action="memory-editor-cancel">&#8592; Back</button>
            <span class="logs-topbar-title" id="memory-editor-heading">New entry</span>
            <button class="btn-primary btn-sm" data-action="memory-editor-save">Save</button>
          </div>
          <div class="agent-editor-body">
            <div class="agent-editor-field">
              <label class="agent-editor-label" for="memory-editor-input">Entry</label>
              <textarea class="stg-input stg-textarea agent-editor-textarea" id="memory-editor-input" maxlength="280" placeholder="e.g. The user prefers concise answers."></textarea>
              <span class="agent-editor-hint">One fact per entry. Keep it short.</span>
            </div>
            <div class="agent-editor-error" id="memory-editor-error"></div>
          </div>
        </div>
      </div><!-- /view-memory -->

      <!-- ===================================================
           QUIZ VIEW
      =================================================== -->
      <div class="view hidden" id="view-quiz">

        <!-- Question List -->
        <div class="quiz-main" id="quiz-main">
          <div class="quiz-header">
            <div class="quiz-row1">
              <button class="sec-btn" data-action="open-quiz-editor">
                ${icForPanelTemplate.plus12}
                New question
              </button>
              <button class="session-btn" data-action="start-session">
                ${icForPanelTemplate.play11}
                Start session
                <span class="due-count-badge" id="session-due-count">0</span>
              </button>
              <button class="session-btn" id="quiz-select-mode-btn" data-action="toggle-quiz-select-mode" title="Select multiple questions" aria-pressed="false">
                ${icForPanelTemplate.check12}
                Select
              </button>
            </div>
            <div class="quiz-filter-tabs">
              <button class="qftab active" data-qfilter="all" data-action="set-quiz-filter" data-filter="all">All</button>
              <button class="qftab" data-qfilter="due" data-action="set-quiz-filter" data-filter="due">Due <span class="due-count-badge" id="filter-due-count">0</span></button>
              <button class="qftab" data-qfilter="paused" data-action="set-quiz-filter" data-filter="paused">Paused</button>
            </div>
            <div class="quiz-bulk-bar hidden" id="quiz-bulk-bar">
              <label class="quiz-select-all-label"><input type="checkbox" data-action="toggle-select-all-questions" id="quiz-select-all"> Select all</label>
              <button class="btn-ghost btn-sm btn-delete hidden" data-action="delete-selected-questions" id="quiz-delete-selected-btn">Delete selected</button>
              <button class="btn-ghost btn-sm" data-action="exit-quiz-select-mode">Done</button>
            </div>
          </div>
          <div class="questions-list" id="questions-list">
          </div><!-- /questions-list -->
        </div><!-- /quiz-main -->

        <!-- Quiz Editor / Answer Pane -->
        <div class="quiz-editor-pane" id="quiz-editor-pane">

          <button class="qep-back-btn" data-action="back-from-quiz">
            ${icForPanelTemplate.chevronLeft12}
            All questions
          </button>

          <!-- Empty state -->
          <div class="pane-empty-state" id="quiz-pane-empty">
            ${icForPanelTemplate.question28}
            <p>Select a question to answer it,<br>or create a new one.</p>
          </div>

          <!-- Editor form (hidden by default) -->
          <div id="quiz-editor-form" class="hidden" style="display:flex;flex-direction:column;overflow:hidden;flex:1">
            <div class="qep-header">
              <span class="qep-pane-title" id="qep-form-title">New Question</span>
            </div>
            <div class="qep-body">

              <!-- Title -->
              <div class="form-row">
                <label class="form-label">Title <span class="required-dot">*</span></label>
                <input class="form-input" id="qep-title-input" type="text" placeholder="Short label for this question">
              </div>

              <!-- Question text -->
              <div class="form-row">
                <label class="form-label">Question <span class="required-dot">*</span></label>
                <textarea class="form-ta" id="qep-question-text" placeholder="Write the question..." style="min-height:72px"></textarea>
              </div>

              <!-- Type toggle -->
              <div class="form-row">
                <label class="form-label">Type</label>
                <div class="type-toggle">
                  <button class="type-btn active" id="type-mcq-btn" data-action="set-question-type" data-question-type="mcq">MCQ</button>
                  <button class="type-btn" id="type-fitb-btn" data-action="set-question-type" data-question-type="fitb">Fill in the blank</button>
                </div>
              </div>

              <!-- MCQ options -->
              <div id="mcq-fields">
                <div class="form-row">
                  <label class="form-label">Options <span style="font-size:11px;font-weight:400;text-transform:none;letter-spacing:0;color:var(--text-muted)">— select the correct one</span></label>
                  <div class="mcq-options">
                    <div class="mcq-option-row is-correct">
                      <input type="radio" name="mcq-correct" class="mcq-correct-radio" checked data-action="update-correct-option">
                      <input class="mcq-option-input" type="text" value="A function that retains access to its outer scope after the outer function returns" placeholder="Option A">
                    </div>
                    <div class="mcq-option-row">
                      <input type="radio" name="mcq-correct" class="mcq-correct-radio" data-action="update-correct-option">
                      <input class="mcq-option-input" type="text" value="A function that is defined inside a class" placeholder="Option B">
                    </div>
                    <div class="mcq-option-row">
                      <input type="radio" name="mcq-correct" class="mcq-correct-radio" data-action="update-correct-option">
                      <input class="mcq-option-input" type="text" value="A function that runs immediately after being defined" placeholder="Option C">
                    </div>
                    <div class="mcq-option-row">
                      <input type="radio" name="mcq-correct" class="mcq-correct-radio" data-action="update-correct-option">
                      <input class="mcq-option-input" type="text" value="A function that accepts another function as an argument" placeholder="Option D">
                    </div>
                  </div>
                </div>
              </div>

              <!-- FITB fields (hidden by default) -->
              <div id="fitb-fields" class="hidden">
                <div class="form-row">
                  <label class="form-label">Correct answer <span class="required-dot">*</span></label>
                  <input class="form-input" id="fitb-answer" type="text" placeholder="The exact correct answer">
                </div>
                <div class="form-row">
                  <label class="form-label">Accepted alternatives</label>
                  <div class="alt-answers-wrap" id="alt-answers-wrap">
                    <span class="alt-pill">lexical<span class="ic-remove" data-action="remove-alt-pill">${icForPanelTemplate.x10}</span></span>
                    <span class="alt-pill">outer<span class="ic-remove" data-action="remove-alt-pill">${icForPanelTemplate.x10}</span></span>
                    <input class="alt-input" id="alt-input" type="text" placeholder="Type and press Enter...">
                  </div>
                </div>
                <div class="form-row">
                  <label class="form-label">Case sensitive</label>
                  <div class="cs-row">
                    <span class="cs-label">Match must be case-exact (e.g. for variable names)</span>
                    <label class="ts"><input type="checkbox" id="fitb-case-sensitive"><span class="ts-slider"></span></label>
                  </div>
                </div>
              </div>

              <!-- Explanation -->
              <div class="form-row">
                <label class="form-label">Explanation <span style="font-size:11px;font-weight:400;text-transform:none;letter-spacing:0;color:var(--text-muted)">— shown after a wrong answer</span></label>
                <textarea class="form-ta" id="qep-explanation" placeholder="Optional: explain why the correct answer is right..." style="min-height:56px"></textarea>
              </div>

            </div><!-- /qep-body -->
            <div class="qep-footer">
              <button class="btn-primary btn-sm" data-action="save-question">Save</button>
              <button class="btn-ghost btn-sm" data-action="cancel-quiz-editor">Cancel</button>
              <button class="btn-danger btn-sm" id="qep-delete-btn" data-action="delete-question" style="display:none">Delete</button>
              <span class="qep-error-msg hidden" id="qep-error-msg"></span>
            </div>
          </div><!-- /quiz-editor-form -->

          <!-- Answer view (hidden by default) -->
          <div id="quiz-answer-view" class="hidden" style="display:flex;flex-direction:column;overflow:hidden;flex:1">

            <!-- Header: single-question mode -->
            <div class="qav-header" id="qav-header-single">
              <span class="qav-progress" id="qav-single-title">Closure definition</span>
              <button class="qav-exit-btn" title="Close" data-action="close-answer-view">${icForPanelTemplate.x13}</button>
            </div>

            <!-- Header: session mode (hidden initially) -->
            <div class="qav-header hidden" id="qav-header-session">
              <span class="qav-session-label">Session</span>
              <span class="qav-progress" id="qav-session-progress">Question 1 of 2</span>
              <button class="qav-exit-btn" title="End session" data-action="close-answer-view">${icForPanelTemplate.x13}</button>
            </div>

            <div class="qav-body" id="qav-body">

              <div class="qav-meta">
                <span class="qav-type-chip qi-badge-mcq qi-badge" id="qav-type-chip">MCQ</span>
                <span class="qav-question-title" id="qav-qtitle">Closure definition</span>
              </div>

              <div class="qav-question-text" id="qav-qtext">
                Which of the following best describes what a closure is in JavaScript?
              </div>

              <!-- MCQ options (shown for MCQ questions) -->
              <div class="qav-options" id="qav-mcq-options">
                <button class="qav-option" data-action="select-option">
                  <span class="qav-letter">A</span>
                  A function that retains access to its outer scope after the outer function returns
                </button>
                <button class="qav-option" data-action="select-option">
                  <span class="qav-letter">B</span>
                  A function that is defined inside a class constructor
                </button>
                <button class="qav-option" data-action="select-option">
                  <span class="qav-letter">C</span>
                  A function that runs immediately after being defined (IIFE)
                </button>
                <button class="qav-option" data-action="select-option">
                  <span class="qav-letter">D</span>
                  A function that accepts another function as an argument
                </button>
              </div>

              <!-- FITB input (hidden for MCQ) -->
              <div class="qav-fitb-row hidden" id="qav-fitb-row">
                <input class="qav-fitb-input" id="qav-fitb-input" type="text" placeholder="Type your answer...">
                <button class="btn-primary btn-sm" data-action="submit-fitb">Check</button>
              </div>

              <!-- Feedback (hidden until answer submitted) -->
              <div class="qav-feedback" id="qav-feedback"></div>

            </div><!-- /qav-body -->

            <div class="qav-footer" id="qav-footer">
              <!-- Submit button for MCQ -->
              <button class="btn-primary btn-sm" id="qav-submit-btn" data-action="submit-mcq" disabled>Submit</button>
              <!-- Next button (shown after answering) -->
              <button class="btn-ghost btn-sm hidden" id="qav-next-btn" data-action="next-question">Next →</button>
              <!-- Skip (session mode only) -->
              <button class="qav-skip-btn hidden" id="qav-skip-btn" data-action="skip-question">Skip</button>
              <!-- Pause / Resume button -->
              <button class="qav-pause-btn hidden" id="qav-pause-btn" data-action="toggle-pause-question">
                ${icForPanelTemplate.pause11}
                <span id="qav-pause-label">Pause</span>
              </button>
            </div>

          </div><!-- /quiz-answer-view -->

          <!-- Pause dialog overlay -->
          <div class="pause-dialog hidden" id="pause-dialog">
            <div class="pause-dialog-card">
              <div class="pause-dialog-hdr">Pause question</div>
              <p class="pause-dialog-desc">Choose a date to resume. The question will be excluded from sessions until then.</p>
              <input class="pause-date-input" type="date" id="pause-date-input">
              <div class="pause-dialog-actions">
                <button class="btn-primary btn-sm" data-action="confirm-pause">Confirm pause</button>
                <button class="btn-ghost btn-sm" data-action="close-pause-dialog">Cancel</button>
              </div>
            </div>
          </div>

        </div><!-- /quiz-editor-pane -->

      </div><!-- /view-quiz -->

    </div><!-- /panel-content -->
  </div><!-- /panel -->
</div><!-- /panel-host -->

<!-- ============================================================
     INLINE CHAT OVERLAY
============================================================ -->
<div id="inline-overlay" class="hidden" data-theme="light">
  <div class="inline-modal">
    <div class="im-header">
      <span class="im-title">Quick Question</span>
      <button class="im-close" data-action="close-inline-chat">${icForPanelTemplate.x13}</button>
    </div>
    <!-- Highlighted text snippet -->
    <div class="im-snippet">
      <div class="im-snippet-label">Selected text</div>
      "closures are created every time a function is created, at function creation time."
    </div>
    <!-- Conversation (hidden until first message sent) -->
    <div class="im-conversation empty" id="im-conversation"></div>
    <!-- Quick Question sends to the chat composer's model, so it carries the same notice. -->
    <div class="free-model-notice im-free-model-notice hidden" id="im-free-model-notice" role="note">
      <span class="free-model-notice-icon" aria-hidden="true">${icForPanelTemplate.shieldAlert13}</span>
      <span class="free-model-notice-text">Free models may log your prompts and use them for training. Don't share confidential or personal information. <a href="https://openrouter.ai/settings/privacy" target="_blank" rel="noopener noreferrer">OpenRouter privacy settings</a></span>
    </div>
    <!-- Input area -->
    <div class="im-body">
      <textarea class="im-ta" id="im-ta" placeholder="Ask about the selected text..." rows="2">What is the difference between a closure and a callback?</textarea>
    </div>
    <div class="im-footer">
      <span class="im-footer-note">Esc to close · saved to Quick Questions log</span>
      <div style="display:flex;gap:6px">
        <button class="im-cancel-btn" data-action="close-inline-chat">Cancel</button>
        <button id="im-send-btn" data-action="send-inline-message" style="border:1px solid #2563eb;border-radius:6px;padding:6px 13px;background:#2563eb;color:#fff;font-family:inherit;font-size:13px;cursor:pointer;display:flex;align-items:center;gap:6px">
          Ask
          ${icForPanelTemplate.send12}
        </button>
      </div>
    </div>
  </div>
</div>

<!-- ============================================================
     PICKER OVERLAY (note / chat / clip / tab selection, one or several at once)
============================================================ -->
<div id="picker-overlay" class="hidden" data-theme="light">
  <div class="picker-modal">
    <div class="pk-header">
      <span class="pk-title" id="pk-title">Select Note</span>
      <button class="pk-close" data-action="close-picker-modal">${icForPanelTemplate.x13}</button>
    </div>
    <div class="pk-search-wrap">
      <span class="pk-search-icon">
        ${icForPanelTemplate.search12}
      </span>
      <input class="pk-search" id="pk-search" type="text" placeholder="Search...">
      <button class="s-clear pk-search-clear" data-action="clear-search" data-search-id="pk-search" title="Clear">${icForPanelTemplate.x10}</button>
    </div>
    <div class="list-filter-bar pk-filter-bar hidden" id="pk-filter-bar" role="status" aria-live="polite">
      <span class="lfb-icon">${icForPanelTemplate.filter11}</span>
      <span class="lfb-text" id="pk-filter-bar-text"></span>
      <button class="lfb-clear" data-action="clear-search" data-search-id="pk-search" title="Clear search">Clear</button>
    </div>
    <div class="pk-list" id="pk-list"></div>
    <div class="pk-footer hidden" id="pk-footer">
      <span class="pk-footer-text" id="pk-footer-text" role="status" aria-live="polite"></span>
      <button type="button" class="btn-ghost btn-sm pk-footer-btn" id="pk-footer-clear" data-action="clear-picker-selection">Clear</button>
      <button type="button" class="btn-primary btn-sm pk-footer-btn" id="pk-footer-attach" data-action="attach-picker-selection">Attach</button>
    </div>
  </div>
</div>

<!-- ============================================================
     ATTACHMENT PREVIEW OVERLAY
============================================================ -->
<div id="attach-preview-overlay" class="hidden" data-theme="light" data-content-search-scope>
  <div class="ap-modal">
    <div class="ap-header">
      <div class="ap-header-left">
        <span class="ap-icon">
          ${icForPanelTemplate.file13}
        </span>
        <span class="ap-title" id="ap-title"></span>
      </div>
      <div class="ap-header-actions">
        <div class="ap-view-switch hidden" id="ap-view-switch" role="group" aria-label="Preview as">
          <button type="button" class="ap-view-btn is-active" data-action="set-attach-preview-view" data-view="text" aria-pressed="true" title="Show the HTML source">Text</button>
          <button type="button" class="ap-view-btn" data-action="set-attach-preview-view" data-view="rendered" aria-pressed="false" title="Show the HTML as a page, with scripts turned off">Rendered</button>
        </div>
        <button class="cs-toggle hidden" data-action="content-search-toggle" title="Search (⌘/Ctrl+F)" aria-label="Search preview">${icForPanelTemplate.search12}</button>
        <button class="ap-close" data-action="close-attach-preview">${icForPanelTemplate.x13}</button>
      </div>
    </div>
    ${contentSearchRowMarkupForPanelTemplate('Search preview...')}
    <div class="ap-meta hidden" id="ap-meta">
      <div class="ap-meta-row hidden" id="ap-meta-url-row">
        <span class="ap-meta-label">URL</span>
        <span class="ap-meta-value" id="ap-meta-url"></span>
      </div>
      <div class="ap-meta-row hidden" id="ap-meta-title-row">
        <span class="ap-meta-label">Page</span>
        <span class="ap-meta-value" id="ap-meta-title"></span>
      </div>
    </div>
    <div class="ap-changed-banner hidden" id="ap-changed-banner"></div>
    <div class="ap-body ne-preview" id="ap-content" data-content-search-target></div>
    <div class="ap-footer hidden" id="ap-footer">
      <span class="ap-counts" id="ap-counts"></span>
      <div class="ap-footer-actions">
        <button class="ap-action hidden" id="ap-copy-btn" data-action="copy-attach-preview" title="Copy text">${icForPanelTemplate.copy12}<span class="ap-action-label">Copy</span></button>
        <button class="ap-action hidden" id="ap-download-btn" data-action="download-attach-preview" title="Download image">${icForPanelTemplate.download13}<span class="ap-action-label">Download</span></button>
      </div>
    </div>
  </div>
</div>

<!-- ============================================================
     NOTE VERSION HISTORY OVERLAY
============================================================ -->
<div id="note-history-overlay" class="hidden" data-theme="light">
  <div class="nh-modal">
    <div class="nh-header">
      <button class="nh-back hidden" data-action="note-history-back" title="Back to versions">${icForPanelTemplate.chevronLeft12}</button>
      <span class="nh-title" id="nh-title">Version history</span>
      <button class="nh-close" data-action="close-note-history" title="Close">${icForPanelTemplate.x13}</button>
    </div>
    <div class="nh-list" id="nh-list"></div>
    <div class="nh-detail hidden" id="nh-detail">
      <div class="nh-detail-scroll">
        <div class="nh-detail-meta" id="nh-detail-meta"></div>
        <div class="nh-detail-title" id="nh-detail-title"></div>
        <div class="nh-detail-preview ne-preview" id="nh-detail-preview"></div>
      </div>
      <div class="nh-detail-footer" id="nh-detail-footer">
        <button class="btn-primary nh-restore-btn" data-action="restore-note-version" type="button">Restore this version</button>
      </div>
    </div>
  </div>
</div>

<!-- ============================================================
     FEATURE TOUR OVERLAY
============================================================ -->
<div id="feature-tour-overlay" class="ft-overlay hidden" data-theme="light">
  <div class="ft-card">
    <div class="ft-illustration"></div>
    <div class="ft-content">
      <h2 class="ft-title"></h2>
      <p class="ft-desc"></p>
      <ul class="ft-bullets"></ul>
    </div>
    <div class="ft-footer">
      <div class="ft-dots"></div>
      <div class="ft-nav">
        <button class="ft-btn-skip" data-action="tour-skip">Skip tour</button>
        <div class="ft-nav-btns">
          <button class="ft-btn-back" data-action="tour-back">Back</button>
          <button class="ft-btn-next" data-action="tour-next">Next &rarr;</button>
        </div>
      </div>
    </div>
  </div>
</div>`;

  contentNamespaceForPanelTemplate.ui = contentNamespaceForPanelTemplate.ui || {};
  contentNamespaceForPanelTemplate.ui.panelTemplate = {
    buildMarkup: function buildMarkupForPanelTemplate() {
      return panelMarkupForPanelTemplate;
    }
  };

  globalScopeForPanelTemplate.ABChatContent = contentNamespaceForPanelTemplate;
})();
