// Page entry point: wires the editor to the native app through
// `window.webkit.messageHandlers.editmd` and exposes `window.editmd` for the
// Swift side to call with evaluateJavaScript / callAsyncJavaScript.

import "@milkdown/kit/prose/view/style/prosemirror.css";
import "@milkdown/kit/prose/tables/style/tables.css";
import "@milkdown/kit/prose/gapcursor/style/gapcursor.css";
import "./style.css";
import { MarkdownEditor, type CommandName } from "./editor";
import { rerenderAll, settled } from "./diagrams";
import { findHeading } from "./anchors";
import { setRemoteImagesAllowed } from "./remote";

type Message =
  | { type: "ready" }
  | { type: "changed"; dirty: boolean }
  | { type: "openLink"; href: string };

declare global {
  interface Window {
    webkit?: { messageHandlers?: { editmd?: { postMessage(message: Message): void } } };
    editmd: typeof api;
  }
}

const post = (message: Message) => window.webkit?.messageHandlers?.editmd?.postMessage(message);

const root = document.getElementById("editor")!;
const editor = new MarkdownEditor(root, {
  changed: (dirty) => post({ type: "changed", dirty }),
  openLink(href) {
    if (href.startsWith("#")) {
      // Looked up by heading text rather than by id, which could also match
      // the page's own elements.
      const headings = [...root.querySelectorAll(".markdown-body :is(h1, h2, h3, h4, h5, h6)")];
      const index = findHeading(href, headings.map((h) => h.textContent ?? ""));
      headings[index]?.scrollIntoView({ behavior: "smooth" });
      return;
    }
    post({ type: "openLink", href: new URL(href, document.baseURI).href });
  },
});

// Links open on Cmd-click, so show the pointer only while Cmd is held.
const trackCmd = (event: KeyboardEvent | MouseEvent) =>
  document.body.classList.toggle("cmd-down", event.metaKey);
window.addEventListener("keydown", trackCmd);
window.addEventListener("keyup", trackCmd);
window.addEventListener("mousemove", trackCmd);
window.addEventListener("blur", () => document.body.classList.remove("cmd-down"));

function setBase(href: string | null) {
  let base = document.querySelector("base");
  if (!href) {
    base?.remove();
    return;
  }
  if (!base) {
    base = document.createElement("base");
    document.head.prepend(base);
  }
  base.href = href;
}

const api = {
  /** Load a document. `base` is the URL relative images and links resolve against. */
  async load(text: string, base: string | null) {
    setBase(base);
    await editor.load(text);
    editor.focus();
  },
  setBase,
  /** The file changed on disk; fold its new text into the document. */
  merge: (text: string) => editor.merge(text),
  getMarkdown: () => editor.getMarkdown(),
  serialize: () => editor.serialize(),
  collapseSelection: () => editor.collapseSelection(),
  markSaved: (text: string) => editor.markSaved(text),
  run: (name: CommandName, arg?: unknown) => editor.run(name, arg),
  selectedLink: () => editor.selectedLink(),
  toggleSource: () => editor.toggleSource(),
  isSourceMode: () => editor.isSourceMode(),
  focus: () => editor.focus(),
  /** Show remote images, which are blocked until the user asks for them. */
  allowRemoteImages() {
    setRemoteImagesAllowed(true);
    rerenderAll();
  },
  /** Resolves once pending diagrams have rendered. */
  settled,
};

window.editmd = api;
post({ type: "ready" });
