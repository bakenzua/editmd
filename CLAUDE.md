# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

editmd is a native macOS (14+) markdown editor: an AppKit document app whose windows each hold a WKWebView running a bundled Milkdown/ProseMirror editor. The README is the user manual and the architecture overview; keep it in step with any user-visible change.

## Commands

Needs Xcode (or the Swift toolchain) and bun.

```sh
make build        # scripts/build.sh: bundle web/ with bun, swift build -c release, assemble build/editmd.app
make check        # build, then scripts/check.sh: every check below
make run          # open build/editmd.app
make install      # copy to ~/Applications (DEST=… elsewhere) and register with Launch Services
```

`CONFIG=debug scripts/build.sh` builds a debug app; `UNIVERSAL=1` builds arm64 + x86_64.

Tests, individually:

```sh
cd web && bun run typecheck                 # tsc --noEmit
cd web && bun test                          # editor unit + property tests (happy-dom, fast-check)
cd web && bun test test/sync.test.ts        # one file
cd web && bun test -t "<name pattern>"      # by test name
swift test                                  # EditmdCore tests (Swift Testing)
swift test --filter PersistenceTests        # one suite or test
```

The app binary doubles as the integration harness: it drives the real page in an offscreen WebKit window.

```sh
bin=build/editmd.app/Contents/MacOS/editmd
$bin --roundtrip FILE        # what Save writes for an untouched FILE (must equal FILE byte for byte)
$bin --normalize FILE        # FILE re-serialized by the editor (must be stable when run twice)
$bin --snapshot FILE OUT.png [--dark] [--width N] [--theme ID]
$bin --selftest FILE         # opens, edits, saves, reverts FILE (OVERWRITES it): work on a copy
```

Run snapshots one at a time: concurrent processes race to compile WebKit's content rule list and one fails. To check a styling change, snapshot `web/test/sample.md` before and after and diff the PNGs (ImageMagick `magick compare -metric AE`).

Releases come from `main` via `scripts/release.sh` (`DRY_RUN=1` publishes nothing). Demo videos have their own skill in `.claude/skills/demo-video`.

## Architecture

Three layers, with deciding kept apart from doing:

- **`Sources/EditmdCore/`**: pure Swift, no AppKit or WebKit, fully unit-tested. The autosave and file-watching state machine (`Persistence`), encodings and line endings (`TextFile`; the page only ever sees LF), link and remote-content policy, image links, agent edit attribution, and themes (`Theme`, `ThemeFile` for the JSON format, `ThemeCSS` for the stylesheet, `ThemeLibrary` for the user's Themes folder and which theme to show when a file breaks). New logic that can be pure belongs here, with tests.
- **`Sources/editmd/`**: the app, carrying out the core's decisions. `Document` (NSDocument) reads, writes and watches files; `EditorWindowController` owns a window, its find bar and menu actions; `EditorBridge` is the typed Swift wrapper around the page's `window.editmd` API (calls are queued until the page posts `ready`; a crashed web process is reloaded and the document re-sent). `AssetSchemeHandler` serves everything over the `editmd:` scheme: `editmd://app/…` is the bundled page (plus `theme.css`, generated from the current theme by `ThemeStore`, which also watches the Themes folder; `ThemeMenu` is its menu and error alert), `editmd://file/<abs path>` is local files so relative images resolve. `AgentEdits` receives `--report-edit` reports as distributed notifications. `Headless` and `SelfTest` are the command-line modes above; the self-test points `ThemeStore.folder` at a scratch folder, so it never touches the user's themes.
- **`web/src/`**: the editor page, bundled by `web/build.ts` into `build/web` and copied into the app. `editor.ts` is the editor; `main.ts` wires it to the app (`window.webkit.messageHandlers.editmd` out, `window.editmd` in). The document lives in a Yjs CRDT bound to ProseMirror: `sync.ts` and `diff.ts` merge outside changes to the file with unsaved edits (pure functions over encoded Yjs states), `changes.ts` and `highlights.ts` find and draw agents' changes. `web/src/markdown/` overrides Milkdown's parse/serialize wherever its defaults would alter the file.

Invariants the checks enforce:

- Saving an unedited file writes the original bytes; serialization is idempotent; an edited file keeps its encoding and line endings.
- The page never touches the network. A WebKit content rule list blocks every scheme except `editmd`, `data` and `blob` until the user chooses Load Remote Images for that window. Mermaid and everything else is bundled (Mermaid loads lazily as chunks).
- Styling is CSS variables on `:root` in `web/src/style.css`; text sizes are `rem` from `--font-size`. A theme only overrides those variables via `theme.css`, which loads after `main.css`. `Theme.default` must equal `style.css`'s values (a core test compares them), so change both together. Theme values are built only from validated types (hex `ThemeColor`, `FontName` without CSS punctuation) so theme files cannot inject CSS. Built-in theme ids are also listed in `scripts/check.sh`.

## Conventions

- Comments say why, not what, in plain sentences; doc comments on types and non-obvious members.
- Commit messages: a short imperative title, then prose paragraphs on what the user sees and why it is built that way (see `git log`).
- The README's prose is precise about behavior, including limits and failure cases; match that when documenting a feature.
