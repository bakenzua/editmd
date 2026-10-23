// The text cursor in the rich document. WebKit draws the native caret as tall
// as the gap between baselines on every line of a paragraph but the first, so
// with the body's open line spacing it reaches up into the line above. The
// document hides the native caret (`caret-color: transparent` on
// `.markdown-body`) and this plugin draws one sized to the text beside it.

import { $prose } from "@milkdown/kit/utils";
import { Plugin, TextSelection } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";

export const caret = $prose(() => new Plugin({ view: (view) => new Caret(view) }));

class Caret {
  private readonly element: HTMLElement;
  private readonly resize: ResizeObserver;
  private readonly refresh = () => this.draw();
  /**
   * Which line the caret sits on when its position is where a paragraph
   * wraps: the end of the upper line (-1) or the start of the lower one (1).
   * The selection doesn't say, so it is inferred from how the caret got there.
   */
  private side: -1 | 1 = 1;
  private clickY: number | null = null;
  private last = "";

  constructor(private readonly view: EditorView) {
    const doc = view.dom.ownerDocument;
    this.element = doc.createElement("div");
    this.element.className = "caret";
    this.element.hidden = true;
    doc.body.append(this.element);
    this.resize = new ResizeObserver(this.refresh);
    this.resize.observe(view.dom);
    view.dom.addEventListener("focus", this.refresh);
    view.dom.addEventListener("blur", this.refresh);
    view.dom.addEventListener("mousedown", this.mousedown);
    view.dom.addEventListener("keydown", this.keydown);
    const win = doc.defaultView!;
    win.addEventListener("focus", this.refresh);
    win.addEventListener("blur", this.refresh);
    win.addEventListener("resize", this.refresh);
    // Capturing, so scrolled code blocks and tables move it too.
    doc.addEventListener("scroll", this.refresh, true);
    this.draw();
  }

  update(): void {
    this.draw();
  }

  destroy(): void {
    const doc = this.view.dom.ownerDocument;
    const win = doc.defaultView!;
    this.resize.disconnect();
    this.view.dom.removeEventListener("focus", this.refresh);
    this.view.dom.removeEventListener("blur", this.refresh);
    this.view.dom.removeEventListener("mousedown", this.mousedown);
    this.view.dom.removeEventListener("keydown", this.keydown);
    win.removeEventListener("focus", this.refresh);
    win.removeEventListener("blur", this.refresh);
    win.removeEventListener("resize", this.refresh);
    doc.removeEventListener("scroll", this.refresh, true);
    this.element.remove();
  }

  private readonly mousedown = (event: MouseEvent) => {
    this.clickY = event.clientY;
  };

  private readonly keydown = (event: KeyboardEvent) => {
    this.clickY = null;
    // Moving to the end of a line leaves the caret there even when the next
    // line starts at the same position; everything else goes to the start.
    const lineEnd =
      event.key === "End" ||
      (event.key === "ArrowRight" && event.metaKey) ||
      (event.key === "e" && event.ctrlKey && !event.metaKey && !event.altKey);
    this.side = lineEnd ? -1 : 1;
  };

  private draw(): void {
    const { view, element } = this;
    const selection = view.state.selection;
    const doc = view.dom.ownerDocument;
    const visible =
      view.editable &&
      view.hasFocus() &&
      doc.hasFocus() &&
      selection instanceof TextSelection &&
      selection.empty;
    if (!visible) {
      element.hidden = true;
      this.last = "";
      return;
    }
    const rect = this.coords(selection.head);
    const win = doc.defaultView!;
    const left = rect.left + win.scrollX;
    const top = rect.top + win.scrollY;
    const height = rect.bottom - rect.top;
    const key = `${left},${top},${height}`;
    element.hidden = false;
    if (key === this.last) return;
    this.last = key;
    element.style.left = `${left}px`;
    element.style.top = `${top}px`;
    element.style.height = `${height}px`;
    // Solid while it moves; blinking starts again once it settles.
    element.style.animation = "none";
    void element.offsetWidth;
    element.style.animation = "";
  }

  private coords(pos: number): Rect {
    const before = this.view.coordsAtPos(pos, -1);
    const after = this.glyphAfter(pos) ?? this.view.coordsAtPos(pos, 1);
    // Same line: no question of which side.
    if (Math.abs(before.top - after.top) < 1) return after;
    if (this.clickY !== null) {
      const distance = (r: Rect) =>
        this.clickY! < r.top ? r.top - this.clickY! : Math.max(0, this.clickY! - r.bottom);
      return distance(before) < distance(after) ? before : after;
    }
    return this.side < 0 ? before : after;
  }

  /**
   * The left edge of the character after `pos`. At a wrap, WebKit reports
   * that character as an empty box at the end of the upper line followed by
   * the glyph itself, and `coordsAtPos` picks the empty box.
   */
  private glyphAfter(pos: number): Rect | null {
    const { node, offset } = this.view.domAtPos(pos, 1);
    if (node.nodeType !== Node.TEXT_NODE || offset >= node.nodeValue!.length) return null;
    const range = node.ownerDocument!.createRange();
    range.setStart(node, offset);
    range.setEnd(node, offset + 1);
    const rects = range.getClientRects();
    const glyph = rects[rects.length - 1];
    return glyph ? { left: glyph.left, top: glyph.top, bottom: glyph.bottom } : null;
  }
}

type Rect = { left: number; top: number; bottom: number };
