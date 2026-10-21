# editmd

A small native macOS editor that shows a markdown file as rendered text you can edit in place, and saves it back as markdown.

```sh
open -a editmd notes.md
```

## Install

You need Xcode (or the Swift toolchain) and [bun](https://bun.sh).

```sh
make install     # builds build/editmd.app, copies it to ~/Applications, registers it
```

`make build` only builds the app, `make run` opens it, and `make check` runs the tests. Set `DEST=/Applications` to install somewhere else.

## Using it

Type as you would in any word processor. Markdown shortcuts also work as you type: `# ` starts a heading, `- ` a list, `> ` a quote, `` ``` `` a code block, and `**bold**` turns bold when you close it.

Saving follows the usual Mac rules. Cmd-S writes the file, the close button shows a dot while there are unsaved changes, and closing asks before discarding them. Undoing back to the saved text clears the dot. Save As, Revert to Saved, Open Recent and printing work too.

If you open a file and save it without editing, the bytes on disk stay exactly as they were. Once you edit, the whole document is written out by the serializer, which normalizes some style choices: `*` bullets become `-`, table columns get padded, and a few literal characters get backslash escapes.

| Shortcut | Action |
| --- | --- |
| Cmd-B / Cmd-I / Cmd-E | Bold, italic, inline code |
| Shift-Cmd-X | Strikethrough |
| Cmd-K | Add, edit or remove a link |
| Opt-Cmd-1 … 6, Opt-Cmd-0 | Heading level, body text |
| Shift-Cmd-8 / Shift-Cmd-7 | Bulleted / numbered list |
| Cmd-] / Cmd-[ | Indent / outdent list item |
| Shift-Cmd-B | Quote |
| Opt-Cmd-C | Code block |
| Cmd-/ | Switch between rendered view and markdown source |
| Cmd-F, Cmd-G, Shift-Cmd-G | Find, next, previous |
| Cmd-= / Cmd-- / Cmd-0 | Zoom in, out, actual size |

Cmd-click opens a link. Links to other text files open in editmd, and `#heading` links scroll within the document. Click a task's checkbox to tick it. Front matter (a leading `---` YAML block) appears as a plain text box above the document and is saved verbatim. Images with relative paths load from the document's folder. Raw HTML stays in the file, shown as source text. Fenced `mermaid` code blocks render as diagrams. Put the cursor in one, or click the diagram, to edit its source with a live preview underneath. The file keeps the ordinary fenced block, and Mermaid only loads when a document contains a diagram. The window follows the system's light or dark appearance.

## How it works

editmd is an AppKit document-based app. NSDocument handles opening, saving, the edited state and the close prompt. Each window holds a WKWebView running a [Milkdown](https://milkdown.dev) editor (ProseMirror for editing, remark for parsing and serializing CommonMark and GFM), bundled into the app so nothing is loaded from the network. [Mermaid](https://mermaid.js.org) is bundled the same way, split into chunks the page loads on demand.

- `Sources/editmd/` is the Swift app. `Document.swift` reads and writes files. On save it asks the page for markdown first. `EditorBridge.swift` wraps the page's `window.editmd` API, and `AssetSchemeHandler.swift` serves the page and local images over an `editmd:` URL scheme.
- `web/src/editor.ts` is the editor: loading, serializing, dirty tracking, source mode and formatting commands. `web/src/diagrams.ts` renders mermaid blocks. `web/test/` holds their unit tests, which run under bun with happy-dom.
- `scripts/` builds, installs and checks the app. The app icon is drawn by `scripts/make-icon.swift` at build time.

The binary has a few headless modes, used by `make check`, that drive the real page in WebKit without showing a window:

```sh
editmd --roundtrip FILE        # what Save writes for an untouched FILE
editmd --normalize FILE        # FILE re-serialized by the editor
editmd --snapshot FILE OUT.png [--dark] [--width N]
editmd --selftest FILE         # opens, edits, undoes, saves and reverts FILE (overwrites it)
```
