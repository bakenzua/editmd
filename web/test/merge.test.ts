import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { MarkdownEditor } from "../src/editor";
import { editorViewCtx } from "@milkdown/kit/core";
import { TextSelection } from "@milkdown/kit/prose/state";
import { Fragment, Slice, type Node as ProseNode } from "@milkdown/kit/prose/model";

async function make(text: string) {
  const root = document.createElement("div");
  document.body.append(root);
  const events: boolean[] = [];
  const ed = new MarkdownEditor(root, { changed: (d) => events.push(d), openLink() {} });
  await ed.load(text);
  const view = () => (ed as any).editor.action((ctx: any) => ctx.get(editorViewCtx));
  const parse = (md: string): ProseNode => (ed as any).parse(md);
  /** Replace top-level blocks [from, to) with `markdown`, as the user would. */
  const replaceBlocks = (from: number, to: number, markdown: string) => {
    const v = view();
    const offsets = [0];
    v.state.doc.forEach((child: ProseNode) => offsets.push(offsets.at(-1)! + child.nodeSize));
    const content = markdown ? parse(markdown).content : Fragment.empty;
    v.dispatch(v.state.tr.replace(offsets[from]!, offsets[to]!, new Slice(content, 0, 0)));
  };
  const type = (s: string, at: number) => {
    const v = view();
    v.dispatch(v.state.tr.insertText(s, at));
  };
  const markdown = () => (ed as any).serialize() as string;
  return { ed, root, events, view, replaceBlocks, type, markdown };
}

describe("merging changes from disk", () => {
  test("a clean document takes the new text byte for byte", async () => {
    const { ed } = await make("# Title\n\nBody.\n");
    const next = "# Title\n\nBody,  *edited*  elsewhere.\n\n* star\n";
    await ed.merge(next);
    expect(ed.isDirty()).toBe(false);
    expect(await ed.getMarkdown()).toBe(next);
  });

  test("unsaved edits survive, and the other side's edits arrive", async () => {
    const { ed, type, markdown } = await make("# Title\n\nFirst.\n\nSecond.\n");
    type("My ", 1);
    await ed.merge("# Title\n\nFirst.\n\nSecond, by the agent.\n");
    expect(markdown()).toBe("# My Title\n\nFirst.\n\nSecond, by the agent.\n");
    expect(ed.isDirty()).toBe(true);
  });

  test("a block inserted above an edit leaves the edit where it was", async () => {
    const { ed, view, type, markdown } = await make("one\n\ntwo\n\nthree\n");
    const at = view().state.doc.content.size - 1;
    type(" more", at);
    await ed.merge("zero\n\none\n\ntwo\n\nthree\n");
    expect(markdown()).toBe("zero\n\none\n\ntwo\n\nthree more\n");
  });

  test("the cursor stays put when text arrives above it", async () => {
    const { ed, view } = await make("one\n\ntwo\n");
    const v = view();
    const inTwo = v.state.doc.content.size - 2;
    v.dispatch(v.state.tr.setSelection(TextSelection.create(v.state.doc, inTwo)));
    const before = v.state.doc.textBetween(inTwo - 2, inTwo);
    await ed.merge("zero zero zero\n\none\n\ntwo\n");
    const sel = view().state.selection.from;
    expect(view().state.doc.textBetween(sel - 2, sel)).toBe(before);
  });

  test("undo only undoes the user's own edits", async () => {
    const { ed, type, markdown } = await make("one\n\ntwo\n");
    type("my ", 1);
    await ed.merge("one\n\ntwo, theirs\n");
    while (ed.run("undo"));
    expect(markdown()).toBe("one\n\ntwo, theirs\n");
    expect(ed.isDirty()).toBe(false);
  });

  test("edits to the same paragraph keep everything the user typed", async () => {
    const { ed, type, markdown } = await make("alpha beta gamma\n");
    type("X", 7);
    await ed.merge("alpha delta gamma\n");
    expect(markdown()).toContain("X");
    expect(markdown()).toContain("delta");
  });

  test("lists, tables and tasks merge block by block", async () => {
    const base = "- [ ] task\n- [x] done\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n1. one\n2. two\n";
    const { ed, markdown, view } = await make(base);
    const v = view();
    v.dispatch(v.state.tr.insertText("my ", 3));
    await ed.merge(base.replace("| 1 | 2 |", "| 1 | 3 |").replace("2. two", "2. two\n3. three"));
    expect(markdown()).toBe("- [ ] my task\n- [x] done\n\n| a | b |\n| - | - |\n| 1 | 3 |\n\n1. one\n2. two\n3. three\n");
  });

  test("front matter merges as text", async () => {
    const base = "---\ntitle: A\ntags: [x]\n---\n\nBody.\n";
    const { ed, root, markdown } = await make(base);
    const fm = root.querySelector("pre.frontmatter") as HTMLElement;
    fm.textContent = "---\ntitle: Mine\ntags: [x]\n---\n";
    fm.dispatchEvent(new Event("input"));
    await ed.merge(base.replace("tags: [x]", "tags: [x, y]"));
    expect(markdown()).toBe("---\ntitle: Mine\ntags: [x, y]\n---\n\nBody.\n");
  });

  test("source mode merges the raw text and keeps the cursor", async () => {
    const { ed, root } = await make("one\n\ntwo\n");
    await ed.toggleSource();
    const ta = root.querySelector("textarea") as HTMLTextAreaElement;
    ta.value = "one\n\ntwo!\n";
    ta.setSelectionRange(9, 9);
    ta.dispatchEvent(new Event("input"));
    await ed.merge("zero\n\none\n\ntwo\n");
    expect(ta.value).toBe("zero\n\none\n\ntwo!\n");
    expect(ta.selectionStart).toBe(15);
    expect(ed.isDirty()).toBe(true);
    expect(await ed.toggleSource()).toBe(false);
    await ed.merge("zero\n\none\n\ntwo\n\nthree\n");
    expect(await ed.getMarkdown()).toBe("zero\n\none\n\ntwo!\n\nthree\n");
  });

  test("edits made while a save is in flight stay unsaved", async () => {
    const { ed, type, markdown } = await make("one\n\ntwo\n\nthree\n");
    type("A", 1);
    const saved = (await ed.getMarkdown());
    type("B", 1);
    await ed.markSaved(saved);
    expect(ed.isDirty()).toBe(true);
    // The agent edits the file as saved, which lacks B; B must not be taken as deleted.
    await ed.merge(saved.replace("three", "three, theirs"));
    expect(markdown()).toBe("BAone\n\ntwo\n\nthree, theirs\n");
  });
});

// MARK: Model-based

const word = fc.stringMatching(/^[a-z]{2,6}$/);
const block = fc.oneof(
  fc.array(word, { minLength: 1, maxLength: 4 }).map((ws) => ws.join(" ")),
  fc.tuple(fc.integer({ min: 1, max: 3 }), word).map(([level, w]) => "#".repeat(level) + " " + w),
  word.map((w) => "```\n" + w + "\n```"),
  fc.array(word, { minLength: 1, maxLength: 3 }).map((ws) => "> " + ws.join(" ")),
);
const blocks = (min: number, max: number) => fc.array(block, { minLength: min, maxLength: max });

type Step =
  | { kind: "user" | "agent"; at: number; length: number; blocks: string[] }
  | { kind: "save" };

const step: fc.Arbitrary<Step> = fc.oneof(
  { weight: 3, arbitrary: fc.record({ kind: fc.constant("user" as const), at: fc.nat(), length: fc.integer({ min: 0, max: 2 }), blocks: blocks(0, 2) }) },
  { weight: 3, arbitrary: fc.record({ kind: fc.constant("agent" as const), at: fc.nat(), length: fc.integer({ min: 0, max: 2 }), blocks: blocks(0, 2) }) },
  { weight: 1, arbitrary: fc.constant({ kind: "save" as const }) },
);

/** Blocks carry ids, so the model can tell which ones each side has touched. */
type Block = { id: number; md: string };
const render = (bs: Block[]) => (bs.length ? bs.map((b) => b.md).join("\n\n") + "\n" : "");

/**
 * Runs `steps` against both the editor and a model of block lists, checking
 * after each one that the editor shows exactly what the model predicts.
 * Returns the editor and the model's final disk contents.
 */
async function runModel(initial: string[], steps: Step[]) {
  let nextId = 0;
  const fresh = (md: string): Block => ({ id: nextId++, md });
  let disk = initial.map(fresh);
  let editor = disk.slice();
  // Blocks the user has changed (or sits beside) since the last save or load.
  let touched = new Set<number>();

  const env = await make(render(disk));
  const { ed, replaceBlocks, markdown } = env;
  expect(markdown()).toBe(render(editor));

  for (const s of steps) {
    if (s.kind === "save") {
      await ed.markSaved(await ed.getMarkdown());
      disk = editor.slice();
      touched = new Set();
    } else if (s.kind === "user") {
      const at = s.at % (editor.length + 1);
      const end = Math.min(at + s.length, editor.length);
      const added = s.blocks.map(fresh);
      for (const b of [...editor.slice(Math.max(at - 1, 0), end + 1), ...added]) touched.add(b.id);
      replaceBlocks(at, end, added.map((b) => b.md).join("\n\n"));
      editor = [...editor.slice(0, at), ...added, ...editor.slice(end)];
    } else {
      // The agent edits a run of the file the user has left alone,
      // including the blocks on either side of it.
      const at = s.at % (disk.length + 1);
      const end = Math.min(at + s.length, disk.length);
      const around = disk.slice(Math.max(at - 1, 0), end + 1);
      if (around.some((b) => touched.has(b.id))) continue;
      // In an empty file there is no neighbour to order an insertion against the user's.
      if (!disk.length && editor.length) continue;
      const added = s.blocks.map(fresh);
      // The same edit in the editor's copy, anchored on the untouched neighbours.
      const removed = disk.slice(at, end);
      const before = disk[at - 1];
      const after = disk[end];
      const start = removed.length ? editor.indexOf(removed[0]!) : before ? editor.indexOf(before) + 1 : after ? editor.indexOf(after) : 0;
      editor = [...editor.slice(0, start), ...added, ...editor.slice(start + removed.length)];
      disk = [...disk.slice(0, at), ...added, ...disk.slice(end)];
      await ed.merge(render(disk));
    }
    expect(markdown()).toBe(render(editor));
    expect(ed.isDirty()).toBe(render(editor) !== render(disk));
    if (!ed.isDirty()) expect(await ed.getMarkdown()).toBe(render(disk));
  }
  return { ...env, disk: render(disk) };
}

describe("model: concurrent edits to different blocks", () => {
  test("both sides' edits always land, in place", async () => {
    await fc.assert(
      fc.asyncProperty(blocks(1, 6), fc.array(step, { maxLength: 12 }), async (initial, steps) => {
        await runModel(initial, steps);
      }),
      { numRuns: 150 },
    );
  });

  test("undoing everything the user did leaves the file's version", async () => {
    const unsaved = step.filter((s) => s.kind !== "save");
    await fc.assert(
      fc.asyncProperty(blocks(1, 6), fc.array(unsaved, { maxLength: 10 }), async (initial, steps) => {
        const { ed, markdown, disk } = await runModel(initial, steps);
        while (ed.run("undo"));
        expect(markdown()).toBe(disk);
        expect(ed.isDirty()).toBe(false);
      }),
      { numRuns: 100 },
    );
  });
});

describe("model: edits inside lists and tables", () => {
  // No "m" or "y", so no item can be confused with one the user typed "my" into.
  const words = fc.uniqueArray(fc.stringMatching(/^[a-l]{2,6}$/), { minLength: 4, maxLength: 8 });
  const listOf = (items: string[]) => items.map((w) => "- " + w).join("\n");
  const tableOf = (cells: string[]) => "| h |\n| - |\n" + cells.map((c) => `| ${c} |`).join("\n");
  const docOf = (items: string[], cells: string[]) => listOf(items) + "\n\n" + tableOf(cells) + "\n";

  test("the user types in one item while the agent edits another, or a table row", async () => {
    await fc.assert(
      fc.asyncProperty(words, words, fc.nat(), fc.nat(), fc.constantFrom("item", "insert", "delete", "row"), async (items, cells, i, j, kind) => {
        const mine = i % items.length;
        const theirs = (mine + 2 + (j % (items.length - 3))) % items.length;
        const { ed, view, markdown } = await make(docOf(items, cells));
        // Type at the start of item `mine`: list > item > paragraph > text.
        let pos = 0;
        view().state.doc.descendants((node: ProseNode, at: number) => {
          if (node.type.name === "list_item" && node.textContent === items[mine] && !pos) pos = at + 2;
          return !pos;
        });
        view().dispatch(view().state.tr.insertText("my", pos));

        const agentItems = items.slice();
        const agentCells = cells.slice();
        if (kind === "item") agentItems[theirs] = agentItems[theirs] + "x";
        if (kind === "insert") agentItems.splice(theirs, 0, "new");
        if (kind === "delete") agentItems.splice(theirs, 1);
        if (kind === "row") agentCells[j % cells.length] = "changed";
        await ed.merge(docOf(agentItems, agentCells));

        const both = agentItems.map((w) => (w === items[mine] ? "my" + w : w));
        const expected = await make(docOf(both, agentCells));
        expect(markdown()).toBe(expected.markdown());
      }),
      { numRuns: 120 },
    );
  });
});

describe("timing", () => {
  test("a merge that arrives while the editor is mounting waits for it", async () => {
    const root = document.createElement("div");
    const ed = new MarkdownEditor(root, { changed() {}, openLink() {} });
    const loading = ed.load("one\n");
    const merging = ed.merge("one\n\ntwo\n");
    await Promise.all([loading, merging]);
    expect(await ed.getMarkdown()).toBe("one\n\ntwo\n");
    expect(ed.isDirty()).toBe(false);
  });
});

describe("switching views while saving", () => {
  test.each([false, true])("starting in source mode: %p", async (startInSource) => {
    const { ed, root, type } = await make("one\n\ntwo\n");
    if (startInSource) await ed.toggleSource();
    if (startInSource) {
      const ta = root.querySelector("textarea") as HTMLTextAreaElement;
      ta.value = "one!\n\ntwo\n";
      ta.dispatchEvent(new Event("input"));
    } else {
      type("!", 4);
    }
    const saved = (await ed.getMarkdown());
    await ed.toggleSource();
    await ed.markSaved(saved);
    expect(ed.isDirty()).toBe(false);
    await ed.merge(saved.replace("two", "two, theirs"));
    expect(await ed.getMarkdown()).toBe("one!\n\ntwo, theirs\n");
    await ed.toggleSource();
    await ed.merge("one!\n\ntwo, theirs\n\nthree\n");
    expect(await ed.getMarkdown()).toBe("one!\n\ntwo, theirs\n\nthree\n");
  });
});

describe("overlapping calls run in order", () => {
  test("switching to the rendered view while a save from source mode completes", async () => {
    const { ed, root } = await make("one\n\ntwo\n");
    await ed.toggleSource();
    const ta = root.querySelector("textarea") as HTMLTextAreaElement;
    ta.value = "one!\n\ntwo\n";
    ta.dispatchEvent(new Event("input"));
    const saving = ed.getMarkdown();
    const toggling = ed.toggleSource();
    const saved = await saving;
    await Promise.all([toggling, ed.markSaved(saved)]);
    expect((ed as any).serialize()).toBe("one!\n\ntwo\n");
    expect(root.querySelectorAll(".ProseMirror").length).toBe(1);
    expect(ed.isDirty()).toBe(false);
  });

  test("a save taken while the rendered view mounts keeps a working baseline", async () => {
    const { ed, root, view } = await make("one\n\ntwo\n");
    await ed.toggleSource();
    const toggling = ed.toggleSource();
    const saved = await ed.getMarkdown();
    await toggling;
    await ed.markSaved(saved);
    view().dispatch(view().state.tr.insertText("x", 1));
    expect(ed.isDirty()).toBe(true);
    await ed.merge("one\n\ntwo, theirs\n");
    expect(await ed.getMarkdown()).toBe("xone\n\ntwo, theirs\n");
    expect(root.querySelectorAll(".ProseMirror").length).toBe(1);
  });

  test("rapid view switches leave one editor", async () => {
    const { ed, root } = await make("one\n");
    await Promise.all([ed.toggleSource(), ed.toggleSource(), ed.toggleSource(), ed.toggleSource()]);
    expect(root.querySelectorAll(".ProseMirror").length).toBe(1);
    expect(await ed.getMarkdown()).toBe("one\n");
  });
});

describe("CRLF in source mode", () => {
  test("shows LF, stays clean, merges by line and saves CRLF", async () => {
    const { ed, root } = await make("a\r\nb\r\nc\r\n");
    await ed.toggleSource();
    const ta = root.querySelector("textarea") as HTMLTextAreaElement;
    expect(ta.value).toBe("a\nb\nc\n");
    expect(ed.isDirty()).toBe(false);
    ta.value = "A\nb\nc\n";
    ta.dispatchEvent(new Event("input"));
    await ed.merge("a\r\nb\r\nC\r\n");
    expect(ta.value).toBe("A\nb\nC\n");
    expect(await ed.getMarkdown()).toBe("A\r\nb\r\nC\r\n");
  });
});
