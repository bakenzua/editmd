import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import type { Root } from "mdast";
import { editorViewCtx } from "@milkdown/kit/core";
import { NodeSelection, TextSelection } from "@milkdown/kit/prose/state";
import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import { MarkdownEditor } from "../src/editor";
import { MARKS, encodeMarks, settleMarks } from "../src/markdown/inline";
import { settleReferences } from "../src/markdown/references";

async function make(text: string) {
  const root = document.createElement("div");
  document.body.append(root);
  const links: string[] = [];
  const ed = new MarkdownEditor(root, { changed() {}, openLink: (href) => links.push(href) });
  await ed.load(text);
  const view = () => (ed as any).editor.action((ctx: any) => ctx.get(editorViewCtx));
  const select = (from: number, to: number) => {
    const v = view();
    v.dispatch(v.state.tr.setSelection(TextSelection.create(v.state.doc, from, to)));
  };
  /** Select the whole first paragraph. */
  const selectAll = () => select(1, view().state.doc.child(0).nodeSize - 1);
  /** Select the node at `pos`, as clicking an image does. */
  const selectNode = (pos: number) => {
    const v = view();
    v.dispatch(v.state.tr.setSelection(NodeSelection.create(v.state.doc, pos)));
  };
  return { ed, root, links, view, select, selectAll, selectNode };
}

// Forces serialization, bypassing the "unchanged returns original" path. The
// editor's document is drawn from Yjs, so this covers the trip through it.
const serialized = (ed: MarkdownEditor) => (ed as any).richMarkdown() as string;

/** The document `markdown` parses to, with mark delimiter choices left out. */
const parsed = (ed: MarkdownEditor, markdown: string) =>
  JSON.stringify((ed as any).parse(markdown).toJSON(), (key, value) => (key === "marker" ? undefined : value));

describe("links survive re-serialization", () => {
  test.each([
    // A link around an image: README badges.
    ["[![Build](https://img.shields.io/b.svg)](https://ci.example.com)\n"],
    ["[text ![alt](a.png) more](http://x)\n"],
    ['[![A](a.svg "t")](http://a "lt") [![B](b.svg)](http://b)\n'],
    ["**![a](b.png)** and *a\\\nb* and *a <b>x</b> c*\n"],
    ["[a\\\nb](http://x)\n"],
    // A link with part of its text formatted is still one link.
    ["[**bold** plain](http://x)\n"],
    ["[*a* **b** `c`](http://x)\n"],
    ["**[a](x)** and **[a](x) b** and [a **b**](x)\n"],
    // Links with no text.
    ["before [](http://x) after\n"],
    ['[](http://x "T") **[](y)**\n'],
    ["[][x]\n\n[x]: /y\n"],
    // References and definitions, used or not.
    ["[a]: /x\n"],
    ["text\n\n[unused]: /x\n"],
    ['[foo][bar] and [baz] and [qux][]\n\n[bar]: /b "B"\n[baz]: /z\n[qux]: /q\n'],
    ["![logo][l] and ![l][] and [![l]][x]\n\n[l]: /l.png\n[x]: /x\n"],
    ["- [a]\n\n  [a]: /x\n"],
  ])("%j", async (md) => {
    const { ed } = await make(md);
    expect(ed.isDirty()).toBe(false);
    expect(serialized(ed)).toBe(md);
  });

  test("an edit elsewhere keeps a badge and a reference", async () => {
    const { ed, view } = await make("[![b](b.svg)](http://ci) see [docs]\n\nText.\n\n[docs]: /docs\n");
    const v = view();
    const end = v.state.doc.child(0).nodeSize + v.state.doc.child(1).nodeSize - 1;
    v.dispatch(v.state.tr.insertText(" More.", end));
    expect(await ed.getMarkdown()).toBe("[![b](b.svg)](http://ci) see [docs]\n\nText. More.\n\n[docs]: /docs\n");
  });

  test("a linked image shows as a link, which Cmd-click follows", async () => {
    const { root, links } = await make("[![b](b.svg)](http://ci)\n");
    const img = root.querySelector("a > img")!;
    expect(img.parentElement!.getAttribute("href")).toBe("http://ci");
    img.dispatchEvent(new MouseEvent("click", { bubbles: true, metaKey: true }));
    expect(links).toEqual(["http://ci"]);
  });

  test("a definition shows as its source line", async () => {
    const { root } = await make('[a]: /x "T"\n');
    expect(root.querySelector('[data-type="definition"]')?.textContent).toBe('[a]: /x "T"');
  });
});

describe("editing marks over images and breaks", () => {
  test("linking a selection that holds an image links the image too, and undo and redo keep it", async () => {
    const { ed, select, view } = await make("a ![i](i.png) b\n");
    select(1, view().state.doc.child(0).nodeSize - 1);
    ed.run("link", "http://x");
    expect(serialized(ed)).toBe("[a ![i](i.png) b](http://x)\n");
    ed.run("undo");
    expect(serialized(ed)).toBe("a ![i](i.png) b\n");
    ed.run("redo");
    expect(serialized(ed)).toBe("[a ![i](i.png) b](http://x)\n");
  });

  test("bold over a selection that holds an image stays one span", async () => {
    const { ed, select, view } = await make("a ![i](i.png) b\n");
    select(1, view().state.doc.child(0).nodeSize - 1);
    ed.run("bold");
    ed.run("undo");
    ed.run("redo");
    expect(serialized(ed)).toBe("**a ![i](i.png) b**\n");
  });

  test.each([
    // Unlinking or unbolding a selection takes the mark off the image in it.
    ["[a ![i](i.png) b](http://x)\n", "all", "link", "", "a ![i](i.png) b\n"],
    ["x [![b](b.svg)](http://ci) y\n", "all", "link", "", "x ![b](b.svg) y\n"],
    ["**a ![i](i.png) b**\n", "all", "bold", undefined, "a ![i](i.png) b\n"],
    ["*a\\\nb*\n", "all", "italic", undefined, "a\\\nb\n"],
    // A badge on its own, selected as a node.
    ["[![b](b.svg)](http://ci)\n", "node", "link", "", "![b](b.svg)\n"],
    ["![b](b.svg)\n", "node", "link", "http://new", "[![b](b.svg)](http://new)\n"],
    ["**![b](b.svg)**\n", "node", "bold", undefined, "![b](b.svg)\n"],
    // With only a cursor, Cmd-K acts on the whole link, image and all.
    ["[text ![alt](a.png) more](http://x)\n", "cursor", "link", "", "text ![alt](a.png) more\n"],
    ["[text ![alt](a.png) more](http://x)\n", "cursor", "link", "http://y", "[text ![alt](a.png) more](http://y)\n"],
  ] as const)("%j, %s selected, %s %j", async (md, selection, command, arg, expected) => {
    const { ed, select, selectAll, selectNode } = await make(md);
    if (selection === "all") selectAll();
    else if (selection === "node") selectNode(1);
    else select(2, 2);
    ed.run(command, arg);
    expect(serialized(ed)).toBe(expected);
    ed.run("undo");
    expect(serialized(ed)).toBe(md);
    ed.run("redo");
    expect(serialized(ed)).toBe(expected);
  });

  test("settleMarks trusts the marks after an edit and the attribute after Yjs", async () => {
    const { view } = await make("");
    const schema = view().state.schema;
    const link = schema.marks.link!.create({ href: "http://x" });
    const image = (marks: readonly typeof link[], recorded: readonly typeof link[]) =>
      schema.nodes.image!.create({ src: "i.png", [MARKS]: encodeMarks(recorded) }, null, marks);
    // In agreement: nothing to do, whatever the origin.
    expect(settleMarks(image([link], [link]), "edit")).toBeNull();
    expect(settleMarks(image([link], [link]), "yjs")).toBeNull();
    // A mark added or removed by an edit is copied into the attribute.
    expect(settleMarks(image([link], []), "edit")!.attrs[MARKS]).toBe(encodeMarks([link]));
    expect(settleMarks(image([], [link]), "edit")!.attrs[MARKS]).toBe("");
    // A node Yjs redrew gets its marks back from the attribute.
    expect(settleMarks(image([], [link]), "yjs")!.marks).toEqual([link]);
    // Text keeps its marks as marks.
    expect(settleMarks(schema.text("a", [link]), "edit")).toBeNull();
  });

  test("the link dialog sees the link of a selected badge", async () => {
    const { ed, selectNode } = await make("[![b](b.svg)](http://ci)\n");
    selectNode(1);
    expect(ed.selectedLink()).toBe("http://ci");
  });

  test("a change on disk lines up with paragraphs that hold badges", async () => {
    // The merge pairs paragraphs by content, so a badge paragraph has to
    // match itself even though Yjs keeps its link only in the attribute.
    const { ed, view } = await make("[![b](b.svg)](http://ci) one\n\nTwo.\n");
    const v = view();
    v.dispatch(v.state.tr.insertText(" more", v.state.doc.child(0).nodeSize - 1));
    await ed.merge("New.\n\n[![b](b.svg)](http://ci) one\n\nTwo.\n");
    expect(await ed.getMarkdown()).toBe("New.\n\n[![b](b.svg)](http://ci) one more\n\nTwo.\n");
  });

  test("a change on disk merges with an unsaved edit next to a badge", async () => {
    const { ed, view } = await make("[![b](b.svg)](http://ci)\n\nText.\n");
    const v = view();
    v.dispatch(v.state.tr.insertText("New ", v.state.doc.child(0).nodeSize + 1));
    await ed.merge("[![b](b2.svg)](http://ci) [](http://e)\n\nText.\n");
    expect(await ed.getMarkdown()).toBe("[![b](b2.svg)](http://ci) [](http://e)\n\nNew Text.\n");
  });
});

describe("references after editing", () => {
  test("a link whose URL changes is written inline", async () => {
    const { ed, select } = await make("see [docs][d]\n\n[d]: /docs\n");
    select(6, 6);
    ed.run("link", "/other");
    expect(await ed.getMarkdown()).toBe("see [docs](/other)\n\n[d]: /docs\n");
  });

  test("a reference whose definition is deleted is written inline", async () => {
    const { ed, view } = await make("see [docs]\n\n[docs]: /docs\n");
    const v = view();
    const start = v.state.doc.child(0).nodeSize;
    v.dispatch(v.state.tr.delete(start, start + v.state.doc.child(1).nodeSize));
    expect(await ed.getMarkdown()).toBe("see [docs](/docs)\n");
  });

  test("a shortcut reference whose text changes keeps its label", async () => {
    const { ed, view } = await make("see [docs]\n\n[docs]: /docs\n");
    const v = view();
    v.dispatch(v.state.tr.insertText("x", 7));
    expect(await ed.getMarkdown()).toBe("see [doxcs][docs]\n\n[docs]: /docs\n");
  });

  test("settleReferences checks each reference against the definitions", () => {
    const text = (value: string) => ({ type: "text" as const, value });
    const tree = {
      type: "root",
      children: [
        {
          type: "paragraph",
          children: [
            { type: "linkReference", identifier: "a", label: "A", referenceType: "shortcut", url: "/a", title: null, children: [text("A")] },
            { type: "linkReference", identifier: "a", label: "A", referenceType: "collapsed", url: "/a", title: null, children: [text("B")] },
            { type: "linkReference", identifier: "a", label: "A", referenceType: "full", url: "/changed", title: null, children: [text("C")] },
            { type: "imageReference", identifier: "gone", label: "gone", referenceType: "full", url: "/g.png", title: "T", alt: "g" },
          ],
        },
        { type: "definition", identifier: "a", label: "a", url: "/a", title: null },
      ],
    } as Root;
    const [a, b, c, gone] = (settleReferences(tree).children[0] as any).children;
    expect([a.type, a.referenceType]).toEqual(["linkReference", "shortcut"]);
    expect([b.type, b.referenceType]).toEqual(["linkReference", "full"]);
    expect(c).toEqual({ type: "link", url: "/changed", title: null, children: [text("C")] });
    expect(gone).toEqual({ type: "image", url: "/g.png", title: "T", alt: "g" });
  });
});

const corpus = (await Bun.file(new URL("./links.corpus.txt", import.meta.url)).text())
  .split(/^=== (\S+)\n/m)
  .slice(1)
  .reduce<[string, string][]>((cases, part, i, parts) => (i % 2 ? cases : [...cases, [part, parts[i + 1]!]]), []);

describe("serialization keeps the document and settles at once", () => {
  // Cases from a corpus of link, image and reference edge cases.
  test.each(corpus)("%s", async (_name, md) => {
    const { ed } = await make(md);
    const once = serialized(ed);
    await ed.load(once);
    expect(serialized(ed)).toBe(once);
    expect(parsed(ed, once)).toBe(parsed(ed, md));
  });

  test("for generated inline content", async () => {
    const { ed } = await make("");
    const word = fc.constantFrom("a", "b c", "dé", "x_y", "1");
    const url = fc.constantFrom("http://x", "/y", "z.png", "<a b>");
    const image = fc.tuple(word, url, fc.constantFrom("", ' "T"')).map(([alt, src, title]) => `![${alt}](${src}${title})`);
    const leaf = fc.oneof(
      word,
      word.map((w) => `**${w}**`),
      word.map((w) => `_${w}_`),
      word.map((w) => `\`${w}\``),
      fc.constant("a\\\nb"),
      fc.constant("<b>"),
      image,
      fc.constantFrom("[r]", "[r][]", "![r]"),
    );
    const content = fc.array(leaf, { minLength: 1, maxLength: 4 }).map((parts) => parts.join(" "));
    const link = fc.tuple(fc.oneof(content, fc.constant("")), url).map(([text, href]) => `[${text}](${href})`);
    const wrapped = fc.oneof(content, link, link.map((l) => `**${l} x**`), content.map((c) => `[${c}][r]`));
    const definitions = fc.constantFrom("", '\n\n[r]: /r "R"', "\n\n[r]: /r\n[u]: /unused");
    const doc = fc.tuple(fc.array(wrapped, { minLength: 1, maxLength: 3 }), definitions).map(([parts, defs]) => `${parts.join(" ")}${defs}\n`);

    await fc.assert(
      fc.asyncProperty(doc, async (md) => {
        await ed.load(md);
        const once = serialized(ed);
        await ed.load(once);
        expect(serialized(ed)).toBe(once);
        expect(parsed(ed, once)).toBe(parsed(ed, md));
      }),
      { numRuns: 150 },
    );
  });
});
