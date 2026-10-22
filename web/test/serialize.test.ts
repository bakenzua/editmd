import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { editorViewCtx, parserCtx, serializerCtx } from "@milkdown/kit/core";
import { Fragment, Slice, type Node as ProseNode } from "@milkdown/kit/prose/model";
import { MarkdownEditor } from "../src/editor";
import { BlockSerializer } from "../src/serialize";
import { hasDefinitions } from "../src/markdown/links";

const sample = await Bun.file(new URL("./sample.md", import.meta.url)).text();

async function make(text: string) {
  const root = document.createElement("div");
  document.body.append(root);
  const ed = new MarkdownEditor(root, { changed() {}, openLink() {} });
  await ed.load(text);
  const action = <T>(f: (ctx: any) => T): T => (ed as any).editor.action(f);
  const view = () => action((ctx) => ctx.get(editorViewCtx));
  const serialize = action((ctx) => ctx.get(serializerCtx)) as (doc: ProseNode) => string;
  const parse = (md: string) => action((ctx) => ctx.get(parserCtx)(md)) as ProseNode;
  return { ed, view, serialize, parse };
}

// Blocks chosen for what they share with their neighbours when written out:
// lists of each kind side by side (bullets alternate), empty paragraphs (the
// editor's trailing one is left out), and text that needs escaping.
const word = fc.stringMatching(/^[a-z]{1,5}$/);
const inline = fc.oneof(word, word.map((w) => `*${w}*`), word.map((w) => `**${w}**`), word.map((w) => `\`${w}\``), fc.constantFrom("a_b", "5 * 3", "<b>", "# no", "1. no", "- no", "x\\", "[^1]"));
const text = fc.array(inline, { minLength: 1, maxLength: 4 }).map((ws) => ws.join(" "));
const items = (marker: string) => fc.array(text, { minLength: 1, maxLength: 3 }).map((xs) => xs.map((x) => `${marker} ${x}`).join("\n"));
const block = fc.oneof(
  text,
  fc.tuple(fc.integer({ min: 1, max: 6 }), text).map(([level, t]) => "#".repeat(level) + " " + t),
  items("-"),
  items("*"),
  items("1."),
  items("2)"),
  items("- [ ]"),
  items("- [x]"),
  text.map((t) => `- ${t}\n  - nested ${t}`),
  text.map((t) => `- ${t}\n\n- loose`),
  text.map((t) => "> " + t + "\n>\n> - quoted list"),
  word.map((w) => "```js\n" + w + "\n```"),
  word.map((w) => "````\n```\n" + w + "\n````"),
  text.map((t) => `| a | b |\n| - | :-: |\n| ${t} | x |`),
  fc.constantFrom("---", "<div>html</div>", "[^1]: A note.", "![alt](a b.png)", "<br />", ""),
);

describe("block serializer", () => {
  test("writes the sample exactly as the full serializer does", async () => {
    // Without its link definitions, so that it is written in chunks.
    const { view, serialize } = await make(sample.replace(/^\[[^\]]+\]: .*\n/gm, ""));
    expect(hasDefinitions(view().state.doc)).toBe(false);
    expect(new BlockSerializer(serialize).markdown(view().state.doc)).toBe(serialize(view().state.doc));
  });

  test("writes the whole sample as the editor configures it", async () => {
    const { view, serialize } = await make(sample);
    const blocks = new BlockSerializer(serialize, { independent: (d) => !hasDefinitions(d) });
    expect(blocks.markdown(view().state.doc)).toBe(serialize(view().state.doc));
  });

  test("matches the full serializer through a series of edits", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(1, 2, 4),
        fc.array(block, { minLength: 1, maxLength: 10 }),
        fc.array(fc.tuple(fc.nat(), fc.integer({ min: 0, max: 2 }), fc.array(block, { maxLength: 2 })), { maxLength: 6 }),
        async (chunkSize, initial, edits) => {
          const { view, serialize, parse } = await make(initial.join("\n\n") + "\n");
          const blocks = new BlockSerializer(serialize, { chunkSize });
          expect(blocks.markdown(view().state.doc)).toBe(serialize(view().state.doc));
          for (const [at, length, added] of edits) {
            // Replace a run of top-level blocks, as typing or pasting would.
            const v = view();
            const offsets = [0];
            v.state.doc.forEach((child: ProseNode) => offsets.push(offsets.at(-1)! + child.nodeSize));
            const from = at % offsets.length;
            const to = Math.min(from + length, offsets.length - 1);
            const content = added.length ? parse(added.join("\n\n")).content : Fragment.empty;
            const tr = v.state.tr.replace(offsets[from]!, offsets[to]!, new Slice(content, 0, 0));
            if (tr.doc.childCount) v.dispatch(tr);
            expect(blocks.markdown(view().state.doc)).toBe(serialize(view().state.doc));
          }
        },
      ),
      { numRuns: 100 },
    );
  }, 30_000);

  test("reuses the markdown of blocks an edit left alone", async () => {
    const { view, serialize } = await make("one\n\ntwo\n\n- a\n- b\n\n* c\n\nthree\n\nfour\n\nfive\n");
    const calls: number[] = [];
    // A chunk for every run, to count what is written.
    const blocks = new BlockSerializer((doc) => {
      calls.push(doc.childCount);
      return serialize(doc);
    }, { chunkSize: 1 });
    blocks.markdown(view().state.doc);
    // Starting cold, every run but the end is written in one pass.
    expect(calls).toEqual([2, 8]);
    calls.length = 0;
    view().dispatch(view().state.tr.insertText("!", 1));
    expect(blocks.markdown(view().state.doc)).toBe(serialize(view().state.doc));
    // The edited paragraph (with a closing one) and the document's end.
    expect(calls).toEqual([2, 2]);
    calls.length = 0;
    expect(blocks.markdown(view().state.doc)).toBe(serialize(view().state.doc));
    expect(calls).toEqual([]);
  });

  test("still writes a document that holds the text it marks runs with", async () => {
    const { view, serialize } = await make("one\n\nmarker\n\ntwo\n\nthree\n");
    const blocks = new BlockSerializer(serialize);
    (blocks as any).marker = "marker";
    expect(blocks.markdown(view().state.doc)).toBe(serialize(view().state.doc));
  });

  test("writes a document whole when its blocks depend on each other", async () => {
    // Every paragraph a chunk of its own, so the reference and its
    // definition are written apart unless the document is written whole.
    const text = "See [docs][d].\n\nMiddle.\n\nMore.\n\n[d]: https://x\n";
    const { view, serialize } = await make(text);
    const doc = view().state.doc;
    const blocks = new BlockSerializer(serialize, { chunkSize: 1, independent: (d) => !hasDefinitions(d) });
    expect(blocks.markdown(doc)).toBe(serialize(doc));
    expect(serialize(doc)).toBe(text);
  });
});
