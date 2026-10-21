// The WYSIWYG editor that runs inside each document window's WKWebView.
//
// The Swift side owns the file; this module owns the rich-text view of it.
// The contract is small: Swift hands over markdown with `load`, asks for it
// back with `getMarkdown` when saving, and listens for `dirty` messages so the
// window's edited state follows the document (including undo back to clean).

import {
  Editor,
  rootCtx,
  defaultValueCtx,
  editorViewCtx,
  editorViewOptionsCtx,
  parserCtx,
  serializerCtx,
  remarkStringifyOptionsCtx,
  commandsCtx,
} from "@milkdown/kit/core";
import {
  commonmark,
  toggleStrongCommand,
  toggleEmphasisCommand,
  toggleInlineCodeCommand,
  wrapInHeadingCommand,
  turnIntoTextCommand,
  wrapInBlockquoteCommand,
  wrapInBulletListCommand,
  wrapInOrderedListCommand,
  createCodeBlockCommand,
  insertHrCommand,
  toggleLinkCommand,
  sinkListItemCommand,
  liftListItemCommand,
} from "@milkdown/kit/preset/commonmark";
import {
  gfm,
  toggleStrikethroughCommand,
  insertTableCommand,
} from "@milkdown/kit/preset/gfm";
import { history, undoCommand, redoCommand } from "@milkdown/kit/plugin/history";
import { clipboard } from "@milkdown/kit/plugin/clipboard";
import { cursor } from "@milkdown/kit/plugin/cursor";
import { indent } from "@milkdown/kit/plugin/indent";
import { trailing } from "@milkdown/kit/plugin/trailing";
import { $prose } from "@milkdown/kit/utils";
import { diagrams } from "./diagrams";
import { Plugin, TextSelection } from "@milkdown/kit/prose/state";
import { Mark, type Node as ProseNode } from "@milkdown/kit/prose/model";

export type Host = {
  /** Called whenever the document's dirty state may have changed. */
  dirty(dirty: boolean): void;
  /** Called when the user asks to open a link (Cmd-click). */
  openLink(href: string): void;
};

const FRONTMATTER = /^---[ \t]*\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/;

/** Split a leading YAML front matter block off the markdown body. */
export function splitFrontmatter(text: string): { frontmatter: string; body: string } {
  const match = FRONTMATTER.exec(text);
  if (!match) return { frontmatter: "", body: text };
  return { frontmatter: match[0], body: text.slice(match[0].length) };
}

function joinFrontmatter(frontmatter: string, body: string): string {
  if (!frontmatter) return body;
  const fm = frontmatter.endsWith("\n") ? frontmatter : frontmatter + "\n";
  return body.trim() === "" ? fm : fm + "\n" + body.replace(/^\n+/, "");
}

const stringifyOptions = {
  bullet: "-",
  bulletOther: "*",
  bulletOrdered: ".",
  emphasis: "_",
  strong: "*",
  fence: "`",
  fences: true,
  rule: "-",
  listItemIndent: "one",
  incrementListMarker: true,
} as const;

const commands = {
  bold: toggleStrongCommand,
  italic: toggleEmphasisCommand,
  code: toggleInlineCodeCommand,
  strike: toggleStrikethroughCommand,
  blockquote: wrapInBlockquoteCommand,
  bulletList: wrapInBulletListCommand,
  orderedList: wrapInOrderedListCommand,
  codeBlock: createCodeBlockCommand,
  rule: insertHrCommand,
  table: insertTableCommand,
  paragraph: turnIntoTextCommand,
  indent: sinkListItemCommand,
  outdent: liftListItemCommand,
  undo: undoCommand,
  redo: redoCommand,
} as const;

export type CommandName = keyof typeof commands | "heading" | "link";

type Baseline = { text: string; doc: ProseNode | null; frontmatter: string };

/**
 * One editor surface: a front matter box, the rich editor, and a raw
 * markdown view that can be swapped in for it.
 */
export class MarkdownEditor {
  private editor: Editor | null = null;
  private baseline: Baseline = { text: "", doc: null, frontmatter: "" };
  private frontmatter = "";
  private crlf = false;
  private lastDirty: boolean | null = null;
  private sourceMode = false;

  private readonly frontmatterEl: HTMLElement;
  private readonly richEl: HTMLElement;
  private readonly sourceEl: HTMLTextAreaElement;

  constructor(private readonly root: HTMLElement, private readonly host: Host) {
    const doc = root.ownerDocument;
    this.frontmatterEl = doc.createElement("pre");
    this.frontmatterEl.className = "frontmatter";
    this.frontmatterEl.setAttribute("contenteditable", "plaintext-only");
    this.frontmatterEl.setAttribute("spellcheck", "false");
    this.frontmatterEl.hidden = true;
    this.frontmatterEl.addEventListener("input", () => {
      this.frontmatter = this.frontmatterEl.textContent ?? "";
      this.reportDirty();
    });

    this.richEl = doc.createElement("div");
    this.richEl.className = "rich";

    this.sourceEl = doc.createElement("textarea");
    this.sourceEl.className = "source";
    this.sourceEl.spellcheck = false;
    this.sourceEl.hidden = true;
    this.sourceEl.addEventListener("input", () => this.reportDirty());

    root.append(this.frontmatterEl, this.richEl, this.sourceEl);
    this.richEl.addEventListener("click", (event) => this.onClick(event));
  }

  /** Replace the whole document. The loaded text becomes the clean baseline. */
  async load(text: string): Promise<void> {
    this.crlf = text.includes("\r\n");
    this.baseline = { text, doc: null, frontmatter: "" };
    if (this.sourceMode) {
      this.sourceEl.value = text;
    } else {
      await this.mountRich(text);
    }
    this.reportDirty(true);
  }

  /** The document as markdown. Returns the original text if nothing changed. */
  getMarkdown(): string {
    if (!this.isDirty()) return this.baseline.text;
    let text = this.sourceMode ? this.sourceEl.value : this.richMarkdown();
    if (this.crlf) text = text.replace(/\r?\n/g, "\r\n");
    return text;
  }

  /** Make the current content the clean baseline (after a successful save). */
  markSaved(text: string): void {
    this.baseline = {
      text,
      doc: this.sourceMode ? null : this.currentDoc(),
      frontmatter: this.frontmatter,
    };
    this.reportDirty(true);
  }

  /** Serialize the current content, even if it is unchanged. */
  serialize(): string {
    return this.sourceMode ? this.sourceEl.value : this.richMarkdown();
  }

  /** Collapse the selection to its start, so a new search can match there again. */
  collapseSelection(): void {
    if (this.sourceMode) {
      const start = this.sourceEl.selectionStart;
      this.sourceEl.setSelectionRange(start, start);
    } else {
      this.root.ownerDocument.getSelection()?.collapseToStart();
    }
  }

  isDirty(): boolean {
    if (this.sourceMode) return this.sourceEl.value !== this.baseline.text;
    const doc = this.currentDoc();
    if (!doc || !this.baseline.doc) return false;
    return !sameContent(doc, this.baseline.doc) || this.frontmatter !== this.baseline.frontmatter;
  }

  isSourceMode(): boolean {
    return this.sourceMode;
  }

  /** Swap between the rendered editor and the raw markdown text. */
  async toggleSource(): Promise<boolean> {
    if (this.sourceMode) {
      const text = this.sourceEl.value;
      this.sourceMode = false;
      this.sourceEl.hidden = true;
      this.richEl.hidden = false;
      await this.mountRich(text);
    } else {
      const text = this.isDirty() ? this.richMarkdown() : this.baseline.text;
      this.sourceMode = true;
      this.destroyRich();
      this.frontmatterEl.hidden = true;
      this.richEl.hidden = true;
      this.sourceEl.hidden = false;
      this.sourceEl.value = text;
      this.sourceEl.setSelectionRange(0, 0);
    }
    this.reportDirty(true);
    this.focus();
    return this.sourceMode;
  }

  /** Run a formatting command against the current selection. */
  run(name: CommandName, arg?: unknown): boolean {
    if (this.sourceMode || !this.editor) return false;
    return this.editor.action((ctx) => {
      const cmds = ctx.get(commandsCtx);
      if (name === "heading") return cmds.call(wrapInHeadingCommand.key, Number(arg) || 1);
      if (name === "link") return this.toggleLink(ctx, typeof arg === "string" ? arg : "");
      const command = commands[name];
      if (!command) return false;
      return cmds.call(command.key as never);
    });
  }

  focus(): void {
    if (this.sourceMode) {
      this.sourceEl.focus();
      return;
    }
    this.editor?.action((ctx) => ctx.get(editorViewCtx).focus());
  }

  /** The URL of the link under the selection, if any (for the link dialog). */
  selectedLink(): string | null {
    if (this.sourceMode || !this.editor) return null;
    return this.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      const link = view.state.schema.marks.link;
      if (!link) return null;
      const { $from } = view.state.selection;
      const mark = link.isInSet($from.marks()) ?? link.isInSet($from.nodeAfter?.marks ?? []);
      return mark ? String(mark.attrs.href ?? "") : null;
    });
  }

  private toggleLink(ctx: Parameters<Parameters<Editor["action"]>[0]>[0], href: string): boolean {
    const view = ctx.get(editorViewCtx);
    const { state } = view;
    const link = state.schema.marks.link;
    if (!link) return false;
    const { from, to, empty } = state.selection;
    if (!href) {
      // Remove the link around the cursor or across the selection.
      const range = empty ? markRange(state.doc, from, link) : { from, to };
      if (!range) return false;
      view.dispatch(state.tr.removeMark(range.from, range.to, link));
      return true;
    }
    if (empty) {
      const range = markRange(state.doc, from, link);
      if (range) {
        view.dispatch(state.tr.addMark(range.from, range.to, link.create({ href })));
        return true;
      }
      // Nothing selected: insert the URL itself as the link text.
      const tr = state.tr.insert(from, state.schema.text(href, [link.create({ href })]));
      view.dispatch(tr.setSelection(TextSelection.create(tr.doc, from + href.length)));
      return true;
    }
    return ctx.get(commandsCtx).call(toggleLinkCommand.key, { href });
  }

  private onClick(event: MouseEvent): void {
    const target = event.target as HTMLElement | null;
    const task = target?.closest<HTMLElement>('li[data-item-type="task"]');
    if (task && this.toggleTask(task, event)) return;
    if (!event.metaKey) return;
    const anchor = (event.target as HTMLElement | null)?.closest("a");
    const href = anchor?.getAttribute("href");
    if (!href) return;
    event.preventDefault();
    this.host.openLink(href);
  }

  /** Clicking the checkbox (drawn in the item's left gutter) toggles it. */
  private toggleTask(item: HTMLElement, event: MouseEvent): boolean {
    const content = item.firstElementChild ?? item;
    if (event.clientX >= content.getBoundingClientRect().left) return false;
    return this.editor?.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      const pos = view.posAtDOM(item, 0) - 1;
      const node = view.state.doc.nodeAt(pos);
      if (!node || node.attrs.checked == null) return false;
      event.preventDefault();
      view.dispatch(view.state.tr.setNodeAttribute(pos, "checked", !node.attrs.checked));
      return true;
    }) ?? false;
  }

  private async mountRich(text: string): Promise<void> {
    this.destroyRich();
    const { frontmatter, body } = splitFrontmatter(text);
    this.frontmatter = frontmatter;
    this.frontmatterEl.textContent = frontmatter;
    this.frontmatterEl.hidden = frontmatter === "";

    const self = this;
    const dirtyTracker = $prose(
      () =>
        new Plugin({
          view: () => ({
            update(view, prev) {
              if (view.state.doc !== prev.doc) self.reportDirty();
            },
          }),
        }),
    );

    const editor = await Editor.make()
      .config((ctx) => {
        ctx.set(rootCtx, this.richEl);
        ctx.set(defaultValueCtx, body);
        ctx.update(remarkStringifyOptionsCtx, (prev) => ({ ...prev, ...stringifyOptions }));
        ctx.update(editorViewOptionsCtx, (prev) => ({
          ...prev,
          attributes: { class: "markdown-body", spellcheck: "true" },
        }));
      })
      .use(commonmark)
      .use(gfm)
      .use(history)
      .use(clipboard)
      .use(cursor)
      .use(indent)
      .use(trailing)
      .use(diagrams)
      .use(dirtyTracker)
      .create();
    this.editor = editor;

    // The baseline doc is the clean text as parsed by *this* editor's schema,
    // so that toggling modes and undoing back still compare equal.
    const clean = splitFrontmatter(this.baseline.text);
    this.baseline.frontmatter = clean.frontmatter;
    this.baseline.doc = editor.action((ctx) => {
      const parsed = ctx.get(parserCtx)(clean.body);
      return typeof parsed === "string" ? null : parsed;
    });
  }

  private destroyRich(): void {
    if (!this.editor) return;
    void this.editor.destroy();
    this.editor = null;
    this.richEl.replaceChildren();
  }

  private currentDoc(): ProseNode | null {
    return this.editor?.action((ctx) => ctx.get(editorViewCtx).state.doc) ?? null;
  }

  private richMarkdown(): string {
    const body = this.editor?.action((ctx) =>
      ctx.get(serializerCtx)(ctx.get(editorViewCtx).state.doc),
    ) ?? "";
    return joinFrontmatter(this.frontmatter, body);
  }

  private reportDirty(force = false): void {
    const dirty = this.isDirty();
    if (!force && dirty === this.lastDirty) return;
    this.lastDirty = dirty;
    this.host.dirty(dirty);
  }
}

/**
 * Document equality for dirty tracking. Ignores what the editor derives on its
 * own: generated heading ids, and the empty paragraph the trailing plugin
 * appends after a final table or code block.
 */
function sameContent(a: ProseNode, b: ProseNode): boolean {
  const children = (n: ProseNode) => {
    const nodes: ProseNode[] = [];
    n.forEach((child) => nodes.push(child));
    const last = nodes.at(-1);
    if (nodes.length > 1 && last?.type.name === "paragraph" && last.content.size === 0) nodes.pop();
    return nodes;
  };
  const xs = children(a);
  const ys = children(b);
  return xs.length === ys.length && xs.every((child, i) => sameNode(child, ys[i]!));
}

function sameNode(a: ProseNode, b: ProseNode): boolean {
  if (a.type !== b.type || !Mark.sameSet(a.marks, b.marks)) return false;
  if (a.isText) return a.text === b.text;
  const { id: _a, ...attrsA } = a.attrs;
  const { id: _b, ...attrsB } = b.attrs;
  if (a.type.name !== "heading" && a.attrs.id !== b.attrs.id) return false;
  if (JSON.stringify(attrsA) !== JSON.stringify(attrsB)) return false;
  if (a.childCount !== b.childCount) return false;
  for (let i = 0; i < a.childCount; i++) if (!sameNode(a.child(i), b.child(i))) return false;
  return true;
}

/** The extent of `markType` around `pos`, if the position sits inside one. */
function markRange(
  doc: ProseNode,
  pos: number,
  markType: import("@milkdown/kit/prose/model").MarkType,
): { from: number; to: number } | null {
  const $pos = doc.resolve(pos);
  const parent = $pos.parent;
  const start = $pos.parentOffset;
  let mark = null;
  let from = -1;
  let to = -1;
  let offset = 0;
  for (let i = 0; i < parent.childCount; i++) {
    const child = parent.child(i);
    const end = offset + child.nodeSize;
    const found = markType.isInSet(child.marks);
    if (found && (!mark || found.eq(mark)) && (from >= 0 || (start >= offset && start <= end))) {
      if (from < 0) from = offset;
      mark = found;
      to = end;
    } else if (from >= 0) {
      if (start <= to) break;
      from = -1;
      mark = null;
    }
    offset = end;
  }
  if (from < 0 || start > to) return null;
  const base = $pos.start();
  return { from: base + from, to: base + to };
}
