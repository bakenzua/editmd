import { describe, expect, test } from "bun:test";
import { editorViewCtx } from "@milkdown/kit/core";
import { TextSelection } from "@milkdown/kit/prose/state";
import { MarkdownEditor } from "../src/editor";
import { imagesMarkdown } from "../src/images";

async function make(text: string) {
  const root = document.createElement("div");
  document.body.append(root);
  const ed = new MarkdownEditor(root, { changed() {}, openLink() {} });
  await ed.load(text);
  const view = () => (ed as any).editor.action((ctx: any) => ctx.get(editorViewCtx));
  return { ed, root, view };
}

const pic = { src: "images/my%20pic.png", alt: "my pic" };

describe("dropped images", () => {
  test("go in at the cursor without a drop point, as markdown images", async () => {
    const { ed, root, view } = await make("one two\n");
    view().dispatch(view().state.tr.setSelection(TextSelection.create(view().state.doc, 5)));
    expect(ed.insertImages([pic], null)).toBe(true);
    expect(await ed.getMarkdown()).toBe("one ![my pic](images/my%20pic.png)two\n");
    expect(root.querySelector("img")?.getAttribute("src")).toBe("images/my%20pic.png");
    expect(view().state.selection.from).toBe(6);
  });

  test("go where they were dropped, in a paragraph of their own between blocks", async () => {
    const { ed, view } = await make("one\n\ntwo\n");
    const between = view().state.doc.child(0).nodeSize;
    view().posAtCoords = ({ left, top }: { left: number; top: number }) => (left === 10 && top === 20 ? { pos: between, inside: -1 } : null);
    expect(ed.insertImages([pic, { src: "b.png", alt: "b" }], { x: 10, y: 20 })).toBe(true);
    expect(await ed.getMarkdown()).toBe("one\n\n![my pic](images/my%20pic.png) ![b](b.png)\n\ntwo\n");
  });

  test("are an ordinary edit: undo takes them out again", async () => {
    const { ed } = await make("one\n");
    ed.insertImages([pic], null);
    expect(ed.isDirty()).toBe(true);
    ed.run("undo");
    expect(ed.isDirty()).toBe(false);
  });

  test("never split a code block or diagram: they go next to it instead", async () => {
    for (const code of ["```js\nlet x = 1\nlet y\n```", "```mermaid\ngraph TD\nA-->B\n```"]) {
      const { ed, view } = await make(`a\n\n${code}\n\nb\n`);
      const start = view().state.doc.child(0).nodeSize + 1;
      // Dropped near the start of the code, then near its end.
      view().posAtCoords = () => ({ pos: start + 1, inside: -1 });
      expect(ed.insertImages([pic], { x: 1, y: 1 })).toBe(true);
      expect(await ed.getMarkdown()).toBe(`a\n\n![my pic](images/my%20pic.png)\n\n${code}\n\nb\n`);
      ed.run("undo");
      view().posAtCoords = () => ({ pos: start + code.split("\n").slice(1, -1).join("\n").length - 1, inside: -1 });
      expect(ed.insertImages([pic], { x: 1, y: 1 })).toBe(true);
      expect(await ed.getMarkdown()).toBe(`a\n\n${code}\n\n![my pic](images/my%20pic.png)\n\nb\n`);
    }
  });

  test("never split a code block holding the cursor either", async () => {
    const { ed, view } = await make("```js\nconst x = 1\nconst y = 2\n```\n");
    view().dispatch(view().state.tr.setSelection(TextSelection.create(view().state.doc, 3)));
    expect(ed.insertImages([pic], null)).toBe(true);
    expect(await ed.getMarkdown()).toBe("![my pic](images/my%20pic.png)\n\n```js\nconst x = 1\nconst y = 2\n```\n");
  });

  test("go in as markdown text in the source view, as typing would", async () => {
    const { ed, root } = await make("one two\n");
    await ed.toggleSource();
    const ta = root.querySelector("textarea") as HTMLTextAreaElement;
    ta.setSelectionRange(4, 4);
    // WebKit's insertText, which keeps the textarea's undo history; happy-dom
    // has none.
    const inserted: string[] = [];
    (document as any).execCommand = (command: string, _: boolean, text: string) => {
      if (command !== "insertText" || document.activeElement !== ta) return false;
      inserted.push(text);
      ta.setRangeText(text, ta.selectionStart, ta.selectionEnd, "end");
      ta.dispatchEvent(new Event("input"));
      return true;
    };
    try {
      expect(ed.insertImages([pic], null)).toBe(true);
    } finally {
      delete (document as any).execCommand;
    }
    expect(inserted).toEqual(["![my pic](images/my%20pic.png)"]);
    expect(ta.value).toBe("one ![my pic](images/my%20pic.png)two\n");
    expect(ed.isDirty()).toBe(true);
  });

  test("alt text brackets are escaped in markdown", () => {
    expect(imagesMarkdown([{ src: "a.png", alt: "a [1]" }])).toBe("![a \\[1\\]](a.png)");
  });
});
