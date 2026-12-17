# Earlier Annotations (Display Only)

[简体中文](README.md)

In TokenWorks, `@eduwork/dsh-annotation` does one thing: annotations that were already sent in earlier conversations keep rendering as numbered quote cards.

Creating annotations has been removed. To quote part of a response, use the official quote action (「引用文本」 in the Chinese interface): select the text, choose it, then continue typing in the composer.

## Why the plugin is still bundled

A sent annotation stores its excerpt and note as a versioned structured prefix inside that user message; there is no separate store. Without the plugin, those messages would show the raw protocol text. Keeping the display part leaves earlier conversations looking the same.

## What is kept and what is removed

Kept:

- Display of sent annotations (`src/client/sent.js`, through the official `uiConversation.userText` rule and the `conversation.user.text.node` slot).
- The host `agent/pre-step` normalization (`src/index.js`, `src/protocol.js`): a user message that carries annotation fragments is still normalized into the same format.
- Protocol and display tests.

Removed:

- The Annotate button on selected text and the note editor.
- The annotation count beside the composer and the numbers below the source response.
- The selection-action extension offered to other plugins (`annotationSelection`).

Unknown versions, unknown fields, damaged records and code samples stay visible as the original text.

## Origin

This maintained copy was extracted from school core `1d375d8` and ships inside TokenWorks without a separate npm release. Original hashes are recorded in `tools/upstream/SOURCES.json`.

## Development

```sh
npm ci --ignore-scripts
npm run check
```

Run these commands inside this plugin directory. The campus build rebuilds the plugin and runs the same checks in an isolated directory.

Primary license: Mulan PSL v2; historical MIT code and scope are described in [LICENSING.md](LICENSING.md).
