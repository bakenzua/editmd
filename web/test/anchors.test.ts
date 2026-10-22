import { describe, expect, test } from "bun:test";
import { editorViewCtx } from "@milkdown/kit/core";
import { findHeading, headingSlugs, slug } from "../src/anchors";
import { MarkdownEditor } from "../src/editor";

describe("slug", () => {
  test("matches GitHub's anchors", () => {
    expect(slug("What's new")).toBe("whats-new");
    expect(slug("Hello, World!")).toBe("hello-world");
    expect(slug("  Leading and trailing  ")).toBe("--leading-and-trailing--");
    expect(slug("snake_case and kebab-case")).toBe("snake_case-and-kebab-case");
    expect(slug("C++ & Rust (2024)")).toBe("c--rust-2024");
    expect(slug("Ελληνικά Café")).toBe("ελληνικά-café");
    expect(slug("Emoji 🎉 here")).toBe("emoji--here");
    expect(slug("x² ½")).toBe("x-");
    expect(slug("`code` *em*")).toBe("code-em");
  });

  test("repeats are numbered in document order", () => {
    expect(headingSlugs(["A", "A", "A"])).toEqual(["a", "a-1", "a-2"]);
    expect(headingSlugs(["A", "A", "A-1"])).toEqual(["a", "a-1", "a-1-1"]);
    expect(headingSlugs(["A-1", "A", "A"])).toEqual(["a-1", "a", "a-2"]);
    expect(headingSlugs(["", ""])).toEqual(["", "-1"]);
  });
});

describe("findHeading", () => {
  const texts = ["Intro", "What's new", "Setup", "Setup", "Über uns"];

  test("finds the heading a fragment names", () => {
    expect(findHeading("#whats-new", texts)).toBe(1);
    expect(findHeading("#setup-1", texts)).toBe(3);
    expect(findHeading("#%C3%BCber-uns", texts)).toBe(4);
    expect(findHeading("#über-uns", texts)).toBe(4);
    expect(findHeading("#Intro", texts)).toBe(0);
  });

  test("returns -1 for unknown or malformed fragments instead of throwing", () => {
    expect(findHeading("#nope", texts)).toBe(-1);
    expect(findHeading("#%", texts)).toBe(-1);
    expect(findHeading("#%E0%A4%A", texts)).toBe(-1);
  });
});

describe("heading ids in the editor", () => {
  async function make(text: string) {
    const root = document.createElement("div");
    document.body.append(root);
    const events: boolean[] = [];
    const ed = new MarkdownEditor(root, { changed: (dirty) => events.push(dirty), openLink() {} });
    await ed.load(text);
    const view = () => (ed as any).editor.action((ctx: any) => ctx.get(editorViewCtx));
    const ids = () => [...root.querySelectorAll("h1, h2")].map((h) => h.id);
    return { ed, events, view, ids };
  }

  test("are GitHub's, numbered for repeats", async () => {
    const { ids } = await make("# What's new\n\n## A\n\n## A\n");
    expect(ids()).toEqual(["whats-new", "a", "a-1"]);
  });

  test("do not dirty the document or save", async () => {
    const text = "# What's new\n\n## A\n\n## A\n";
    const { ed, events } = await make(text);
    expect(ed.isDirty()).toBe(false);
    expect(events.every((dirty) => !dirty)).toBe(true);
    expect(await ed.getMarkdown()).toBe(text);
  });

  test("follow edits, and one undo takes back the edit and its id change", async () => {
    const { ed, view, ids } = await make("# A\n\n# A\n");
    const v = view();
    v.dispatch(v.state.tr.insertText("B", 2));
    expect(ids()).toEqual(["ab", "a"]);
    ed.run("undo");
    expect(ids()).toEqual(["a", "a-1"]);
    expect(ed.isDirty()).toBe(false);
  });

  test("come back the same after a merge from disk", async () => {
    const { ed, ids } = await make("# A\n\nx\n");
    await ed.merge("# A\n\nx\n\n# A\n");
    expect(ids()).toEqual(["a", "a-1"]);
    expect(ed.isDirty()).toBe(false);
  });
});
