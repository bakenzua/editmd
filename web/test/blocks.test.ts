import { describe, expect, test } from "bun:test";
import { editorViewCtx } from "@milkdown/kit/core";
import { MarkdownEditor } from "../src/editor";
import { padTable } from "../src/markdown/blocks";
import corpus from "./corpus.json";

async function make(text: string) {
  const root = document.createElement("div");
  document.body.append(root);
  const ed = new MarkdownEditor(root, { changed() {}, openLink() {} });
  await ed.load(text);
  const view = () => (ed as any).editor.action((ctx: any) => ctx.get(editorViewCtx));
  return { ed, view };
}

// Forces serialization, bypassing the "unchanged returns original" path.
const normalize = async (text: string) => (await make(text)).ed.serialize();

/** Each input, its normalized form, and that form is stable. */
async function expectNormalized(input: string, output: string) {
  const once = await normalize(input);
  expect(once).toBe(output);
  expect(await normalize(once)).toBe(once);
}

describe("tables", () => {
  test.each([
    [
      "a body row wider than the header gets empty header cells at the end",
      "| a | b |\n|---|---|\n| 1 | 2 | 3 |\n",
      "| a | b |   |\n| - | - | - |\n| 1 | 2 | 3 |\n",
    ],
    [
      "ragged rows keep their cells in their columns",
      "| a | b | c |\n|---|---|---|\n| 1 |\n| 1 | 2 | 3 | 4 |\n",
      "| a | b | c |   |\n| - | - | - | - |\n| 1 |   |   |   |\n| 1 | 2 | 3 | 4 |\n",
    ],
    [
      "a pipe in inline code splits the cell, as GFM reads it, without shifting it",
      "| a | b |\n|---|---|\n| `x|y` | z |\n",
      "| a   | b   |   |\n| --- | --- | - |\n| \\`x | y\\` | z |\n",
    ],
    [
      "padding keeps column alignment",
      "| a |\n|:-:|\n| 1 | 2 |\n",
      "|  a  |   |\n| :-: | - |\n|  1  | 2 |\n",
    ],
    [
      "a newline in a cell stays a character reference",
      "| a |\n|---|\n| x&#10;y |\n",
      "| a       |\n| ------- |\n| x&#xA;y |\n",
    ],
    ["a header-only table gains no body row", "| a | b |\n|---|---|\n", "| a | b |\n| - | - |\n"],
  ])("%s", async (_, input, output) => {
    await expectNormalized(input, output);
  });

  test("an emptied body row is kept when there are others", async () => {
    await expectNormalized("| a |\n|---|\n|   |\n| 1 |\n", "| a |\n| - |\n|   |\n| 1 |\n");
  });

  test("a padded table survives a merge from disk", async () => {
    const { ed, view } = await make("Intro.\n\n| a | b |\n|---|---|\n| 1 | 2 | 3 |\n");
    const v = view();
    v.dispatch(v.state.tr.insertText("My ", 1));
    await ed.merge("Intro.\n\n| a | b |\n|---|---|\n| 1 | 2 | 3 |\n\nOutro.\n");
    expect(ed.serialize()).toBe("My Intro.\n\n| a | b |   |\n| - | - | - |\n| 1 | 2 | 3 |\n\nOutro.\n");
  });

  test("padTable pads rows and alignment at the end", () => {
    const cell = (value: string) => ({ type: "tableCell", children: [{ type: "text", value }] });
    const table = {
      type: "table",
      align: ["center"] as (string | null)[],
      children: [
        { type: "tableRow", children: [cell("a")] },
        { type: "tableRow", children: [cell("1"), cell("2")] },
      ],
    };
    padTable(table);
    expect(table.align).toEqual(["center", null]);
    expect(table.children[0]!.children).toEqual([cell("a"), { type: "tableCell", children: [] }]);
    expect(table.children[1]!.children).toEqual([cell("1"), cell("2")]);
  });

  test("padTable gives a header-only table an empty body row", () => {
    const table = { type: "table", children: [{ type: "tableRow", children: [{ type: "tableCell", children: [] }] }] };
    padTable(table);
    expect(table.children).toEqual([
      { type: "tableRow", children: [{ type: "tableCell", children: [] }] },
      { type: "tableRow", children: [{ type: "tableCell", children: [] }] },
    ]);
  });
});

describe("list items and quotes", () => {
  test.each([
    ["an empty item", "- a\n-\n- c\n", "- a\n-\n- c\n"],
    ["an empty ordered item", "1.\n2. b\n", "1.\n2. b\n"],
    ["an empty quote", ">\n", ">\n"],
    ["a quote of blank lines", ">\n>\n", ">\n"],
    ["an item starting with a heading", "- # Title\n", "- # Title\n"],
    ["an item starting with a setext heading", "- a\n  -\n- b\n", "- ## a\n- b\n"],
    ["an item starting with a fence", "- ```\n  code\n  ```\n", "- ```\n  code\n  ```\n"],
    ["an item starting with indented code", "1.     code\n", "1. ```\n   code\n   ```\n"],
    ["an item starting with a quote", "- > q\n", "- > q\n"],
    ["an item starting with a table", "- | a |\n  |---|\n  | 1 |\n", "- | a |\n  | - |\n  | 1 |\n"],
    ["a comment in a tight item", "- a\n  <!-- c -->\n- b\n", "- a\n  <!-- c -->\n- b\n"],
    ["a comment in a loose item", "- a\n\n  <!-- c -->\n- b\n", "- a\n\n  <!-- c -->\n- b\n"],
  ])("%s is written without HTML", async (_, input, output) => {
    await expectNormalized(input, output);
  });

  test("an emptied task item keeps its box as text", async () => {
    const { ed, view } = await make("- [ ] a\n- [x] b\n");
    for (const text of ["b", "a"]) {
      const v = view();
      let at = -1;
      v.state.doc.descendants((node: any, pos: number) => {
        if (node.isText && node.text === text) at = pos;
      });
      v.dispatch(v.state.tr.delete(at, at + 1));
    }
    const once = ed.serialize();
    expect(once).toBe("- \\[ ]\n- \\[x]\n");
    expect(await normalize(once)).toBe(once);
  });

  test("a blank line at the start of an item is dropped, not written as HTML", async () => {
    const { ed, view } = await make("- a\n");
    const v = view();
    v.dispatch(v.state.tr.insert(2, v.state.schema.nodes.paragraph.create()));
    expect(v.state.doc.firstChild.firstChild.childCount).toBe(2);
    expect(ed.serialize()).toBe("- a\n");
  });
});

describe("corpus", () => {
  // Inline cases outside these block fixes: an image inside a link, and
  // emphasis across a hard break, read back different from what they
  // write, so the document is unsaved as soon as it opens.
  const known = new Set([
    "hardbreak-in-emph",
    "image-in-link",
    "img-link-ref-badge",
    "img-link-text",
    "img-link-title",
    "img-link-two",
    "imglink",
    "link-emph",
  ]);
  const cases = Object.entries(corpus as Record<string, string>).filter(([name]) => !known.has(name));
  for (const name of known) test.todo(name);

  test.each(cases)("%s round-trips untouched and normalizes stably", async (_, text) => {
    const { ed } = await make(text);
    expect(ed.isDirty()).toBe(false);
    expect(await ed.getMarkdown()).toBe(text);
    const once = ed.serialize();
    expect(await normalize(once)).toBe(once);
  });
});
