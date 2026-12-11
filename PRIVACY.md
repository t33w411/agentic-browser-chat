# Privacy Policy

_Last updated: 2026-12-10_

Agentic Browser Chat ("the extension") is a Chrome extension that lets you chat with an AI model about web pages, manage notes and tasks, and attach files for context. This policy describes what data the extension handles, where it goes, and what it does not do.

## Summary

- **All your data stays on your device.** Chat history, notes, tasks, attachments, settings, and your API key are stored locally in your browser (IndexedDB and `chrome.storage`). Video and sound files are kept in the browser's private file storage for the extension.
- **Your conversations go only to OpenRouter.** When you send a message, the extension calls the [OpenRouter](https://openrouter.ai) API using the API key you provided. OpenRouter then routes the request to the underlying model provider (OpenAI, Anthropic, Google, Meta, etc.) you selected.
- **PDF fonts come from jsDelivr.** When Chrome prints a PDF for you, the page it prints downloads font files from `cdn.jsdelivr.net`. The document's text is never sent.
- **There is no telemetry, analytics, tracking, or remote server operated by the developer.** The developer has no servers and receives no data from the extension.

## What the extension stores locally

Stored in IndexedDB on your device:

- Chat conversations (messages, tool calls, attachments, token/cost metadata)
- Notes and note version history
- Tasks and reminders
- Quizzes
- Attachment blobs (files, screenshots, generated images and documents)

Stored in the browser's private file storage for the extension (the origin private file system), on your device:

- Video and sound files you attach, and videos, music and voiceovers the assistant makes. Each is deleted with the chat that holds it.

Stored in `chrome.storage`:

- Your OpenRouter API key
- Selected model and related settings
- Theme and UI preferences
- Agent guardrail preferences (e.g. confirm-before-form-submit)
- Other extension settings

You can clear all of this at any time by removing the extension or by using the **Settings** tab inside the panel.

## What the extension sends over the network

When you send a message, the extension makes an HTTPS request directly from your browser to the OpenRouter API endpoint. That request contains:

- Your OpenRouter API key (in the `Authorization` header)
- The conversation history for the current chat
- Any attachments or page content you have explicitly attached
- System prompt, tool definitions, and model parameters

OpenRouter then forwards the request to the underlying model provider (OpenAI, Anthropic, Google, Meta, etc.) that hosts the model you selected. OpenRouter's and the underlying provider's privacy policies and terms govern how they handle that data. See [openrouter.ai/privacy](https://openrouter.ai/privacy) and the policy of the model provider you choose. The developer of this extension does not see, intercept, or store any of that traffic.

### Video and sound

A video or sound file you attach is not sent anywhere when you attach it. When the assistant looks at it, the frames it looks at are sent as pictures with your message, like any other picture. When it writes out what is said, the file's sound is sent to the speech-to-text model you chose in Settings, through OpenRouter. When it looks at a video playing in a tab, the frames it looks at are sent the same way; the video itself is never downloaded.

When you ask for a generated video clip, music, or a voiceover, your prompt or the words to speak go to the model you chose in Settings, through OpenRouter, and the finished file is downloaded from the address OpenRouter returns and kept on your device. Each of these calls is billed to your OpenRouter account.

### Fonts for printed PDFs

If you allow Chrome to print the PDFs the assistant makes (asked once, and changeable in Settings under Documents), the page being printed downloads the font files it uses from `cdn.jsdelivr.net`, which serves the open-source [Fontsource](https://fontsource.org) font library. Each request names one font file, such as the Latin bold file of Inter. Because a script's font is fetched only when the document contains that script, the requests can show which writing systems a document uses (for example, that it contains Arabic). They never contain the document's text, and jsDelivr sees your IP address as any website you visit does. If you choose the built-in PDF writer instead, no fonts are downloaded.

### Rendered previews of HTML attachments

When you switch an HTML attachment's preview to Rendered, your browser loads the images, stylesheets and fonts that HTML names, from the sites that host them, as it would if you opened the page yourself. Those sites see your IP address. No referrer is sent with these requests, and scripts in the HTML never run. The Text view loads nothing.

The extension may also fetch publicly-available resources required for features you use (for example, retrieving a page's own assets when you attach page content). It does not contact any analytics, advertising, or developer-controlled server.

## Permissions and why they are requested

| Permission | Why |
|---|---|
| `<all_urls>` host access | Required to read page content for selection actions, the content selector, and "chat with this page". Activated only when you invoke a feature. |
| `activeTab`, `tabs` | Identify the current tab and synchronize the panel state across tabs. |
| `scripting` | Inject the panel and tool scripts into the page when you open the extension. |
| `contextMenus` | Add right-click menu items for "Explain", "Summarize", and similar actions on selected text. |
| `clipboardRead`, `clipboardWrite` | Copy formatted output to your clipboard and read clipboard content when you paste into the panel. |
| `storage` | Save your settings, API key, and preferences locally. |
| `alarms` | Schedule task reminders. |
| `notifications` | Show reminder notifications when a task is due. |
| `offscreen` | Run background utilities (clipboard, parsing) that require a DOM in Manifest V3. |
| `debugger` | Print PDFs with Chrome's print engine, only on the extension's own blank print page and only after you allow it. Advanced automation also uses it to act on pages, only when you turn that on. Chrome shows a "started debugging this browser" banner while it is attached. |

## Data you should be careful with

Because your messages and any attached page content are sent to OpenRouter and the underlying model provider, do not attach material that you are not authorized to share with them. The extension cannot inspect or restrict what those services do with the content you submit.

Free models (OpenRouter's `:free` variants and its `openrouter/free` router) need extra care. Many free providers log prompts, and some use them to train models. Which free providers OpenRouter may route you to is controlled by the free-model options in your [OpenRouter privacy settings](https://openrouter.ai/settings/privacy). While a free model is selected, the extension shows a notice above the message box and in Quick Question reminding you not to share confidential or personal information. That includes the content of pages the assistant reads, which reaches the model even when you upload nothing.

## Children's privacy

The extension is not directed at children under 13 and does not knowingly collect any data from anyone, including children, on a developer-controlled server.

## Changes to this policy

If the extension's data practices change, this file will be updated and the change will be noted in the release notes. The "Last updated" date at the top will reflect the most recent change.

## Contact

Questions about this policy: please [open an issue](https://github.com/t33w411/agentic-browser-chat/issues) on GitHub. For security-related concerns, use a [private security advisory](https://github.com/t33w411/agentic-browser-chat/security/advisories/new) instead.
