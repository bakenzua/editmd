import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { editorViewCtx } from "@milkdown/kit/core";
import { MarkdownEditor } from "../src/editor";
import { caretAfter } from "../src/frontmatter";

const base = "---\ntitle: A\ntags: [x]\n---\n\nBody.\n";

async function make(text: string) {
  const root = document.createElement("div");
  document.body.append(root);
  const events: boolean[] = [];
  const ed = new MarkdownEditor(root, { changed: (d) => events.push(d), openLink() {} });
  await ed.load(text);
  const box = root.querySelector("pre.frontmatter") as HTMLElement;
  /** Type into the front matter box: replace its text, as the browser would. */
  const edit = (text: string) => {
    box.focus();
    box.textContent = text;
    box.dispatchEvent(new Event("input"));
  };
  const view = () => (ed as any).editor.action((ctx: any) => ctx.get(editorViewCtx));
  const markdown = () => (ed as any).serialize() as string;
  return { ed, root, box, events, edit, view, markdown };
}

describe("front matter undo", () => {
  test("undo and redo while the box has focus, back to clean", async () => {
    const { ed, box, events, edit } = await make(base);
    edit("---\ntitle: B\ntags: [x]\n---\n");
    expect(ed.isDirty()).toBe(true);
    expect(ed.run("undo")).toBe(true);
    expect(box.textContent).toBe("---\ntitle: A\ntags: [x]\n---\n");
    expect(ed.isDirty()).toBe(false);
    expect(events.at(-1)).toBe(false);
    expect(ed.run("undo")).toBe(false);
    expect(ed.run("redo")).toBe(true);
    expect(box.textContent).toBe("---\ntitle: B\ntags: [x]\n---\n");
    expect(events.at(-1)).toBe(true);
    expect(await ed.getMarkdown()).toBe("---\ntitle: B\ntags: [x]\n---\n\nBody.\n");
  });

  test("Cmd-Z and Shift-Cmd-Z in the box use its history", async () => {
    const { box, edit } = await make(base);
    edit("---\ntitle: B\ntags: [x]\n---\n");
    const key = (shiftKey: boolean) => {
      const event = new KeyboardEvent("keydown", { key: shiftKey ? "Z" : "z", metaKey: true, shiftKey, bubbles: true, cancelable: true });
      box.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(key(false)).toBe(true);
    expect(box.textContent).toBe("---\ntitle: A\ntags: [x]\n---\n");
    expect(key(true)).toBe(true);
    expect(box.textContent).toBe("---\ntitle: B\ntags: [x]\n---\n");
  });

  test("with the body focused, undo goes to the body and leaves the front matter", async () => {
    const { ed, box, edit, view, markdown } = await make(base);
    view().dispatch(view().state.tr.insertText("My ", 1));
    edit("---\ntitle: B\ntags: [x]\n---\n");
    box.blur();
    view().focus();
    expect(ed.run("undo")).toBe(true);
    expect(markdown()).toBe("---\ntitle: B\ntags: [x]\n---\n\nBody.\n");
    box.focus();
    expect(ed.run("undo")).toBe(true);
    expect(markdown()).toBe(base);
    expect(ed.isDirty()).toBe(false);
  });

  test("undo takes back the user's edit but not a merge from the file", async () => {
    const { ed, box, edit } = await make(base);
    edit("---\ntitle: Mine\ntags: [x]\n---\n");
    const theirs = base.replace("tags: [x]", "tags: [x, y]");
    await ed.merge(theirs);
    expect(box.textContent).toBe("---\ntitle: Mine\ntags: [x, y]\n---\n");
    box.focus();
    expect(ed.run("undo")).toBe(true);
    expect(box.textContent).toBe("---\ntitle: A\ntags: [x, y]\n---\n");
    expect(ed.isDirty()).toBe(false);
    expect(ed.run("undo")).toBe(false);
  });

  test("a newly loaded document starts with no front matter history", async () => {
    const { ed, box, edit } = await make(base);
    edit("---\ntitle: B\n---\n");
    await ed.load("---\ntitle: C\n---\n\nOther.\n");
    box.focus();
    expect(ed.run("undo")).toBe(false);
    expect(box.textContent).toBe("---\ntitle: C\n---\n");
  });
});

describe("caret after undo", () => {
  test("sits at the end of what changed", () => {
    expect(caretAfter("title: AB\n", "title: A\n")).toBe(8);
    expect(caretAfter("title: A\n", "title: AB\n")).toBe(9);
    fc.assert(
      fc.property(fc.string(), fc.string(), fc.string(), fc.string(), (pre, a, b, post) => {
        const before = pre + a + post;
        const after = pre + b + post;
        const at = caretAfter(before, after);
        // Everything after the caret was there before; nothing new is left behind it.
        expect(before.endsWith(after.slice(at))).toBe(true);
        expect(at).toBeLessThanOrEqual(pre.length + b.length);
      }),
    );
  });
});
