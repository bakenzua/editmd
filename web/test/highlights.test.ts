import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { MarkdownEditor } from "../src/editor";
import { changes, type Change } from "../src/changes";
import { editorViewCtx } from "@milkdown/kit/core";
import type { Node as ProseNode } from "@milkdown/kit/prose/model";

const claude = { id: "s1", name: "Claude · notes" };
const codex = { id: "s2", name: "Codex · notes" };

async function make(text: string) {
  const root = document.createElement("div");
  document.body.append(root);
  const renamed: [string, string][] = [];
  const ed = new MarkdownEditor(root, { changed() {}, openLink() {}, renameAgent: (id, name) => renamed.push([id, name]) });
  await ed.load(text);
  const view = () => (ed as any).editor.action((ctx: any) => ctx.get(editorViewCtx));
  const parse = (md: string): ProseNode => (ed as any).parse(md);
  const type = (s: string, at: number) => {
    const v = view();
    v.dispatch(v.state.tr.insertText(s, at));
  };
  /** The highlighted text, by color class, in document order. */
  const marked = () =>
    [...root.querySelectorAll(".agent-change")].map((el) => [colorOf(el), el.textContent]);
  const blocks = () => [...root.querySelectorAll(".agent-block")].map((el) => [colorOf(el), el.textContent]);
  const deleted = () => [...root.querySelectorAll(".agent-deleted")].map((el) => (el as HTMLElement).title);
  const legend = () =>
    [...root.querySelectorAll(".agent-legend:not([hidden]) .agent-name")].map((el) => el.textContent);
  const clear = (name: string | null) => {
    const rows = [...root.querySelectorAll(".agent-row")];
    const row = rows.find((r) => r.querySelector(".agent-name")!.textContent!.startsWith(name ?? ""));
    if (name === null) (root.querySelector(".agent-clear-all") as HTMLElement).click();
    else (row!.querySelector(".agent-clear") as HTMLElement).click();
  };
  /** Double-click an agent's name in the legend, type `name`, then press `key`. */
  const rename = (from: string, name: string, key = "Enter") => {
    const button = [...root.querySelectorAll(".agent-name")].find((b) => b.textContent!.startsWith(from)) as HTMLElement;
    button.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    const field = root.querySelector(".agent-rename") as HTMLInputElement | null;
    if (!field) return false;
    field.value = name;
    field.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    return true;
  };
  const titles = () => [...root.querySelectorAll(".agent-change")].map((el) => (el as HTMLElement).title.split(",")[0]);
  return { ed, root, view, parse, type, marked, blocks, deleted, legend, clear, rename, renamed, titles };
}

const colorOf = (el: Element) => [...el.classList].find((c) => /^agent-(\d|unknown)/.test(c));

/** The text each change covers, for comparing against expectations. */
function describe_(doc: ProseNode, list: Change[]) {
  return list.map((c) =>
    c.kind === "text" ? ["text", doc.textBetween(c.from, c.to)]
    : c.kind === "block" ? ["block", doc.nodeAt(c.at)!.textContent]
    : ["deleted", c.text],
  );
}

describe("changes", () => {
  test("finds a changed word, a new block and a removed one", async () => {
    const { parse } = await make("x\n");
    const before = parse("One two three.\n\nKeep.\n\nGone.\n");
    const after = parse("One 2 three.\n\nNew here.\n\nKeep.\n");
    expect(describe_(after, changes(before, after))).toEqual([
      ["text", "2"],
      ["block", "New here."],
      ["deleted", "Gone."],
    ]);
  });

  test("goes into lists and quotes, and marks retyped blocks whole", async () => {
    const { parse } = await make("x\n");
    const before = parse("- a\n- b\n\n> quoted\n\n# Title\n");
    const after = parse("- a\n- new\n- b\n\n> quoted more\n\n## Title\n");
    expect(describe_(after, changes(before, after))).toEqual([
      ["block", "new"],
      ["text", " more"],
      ["block", "Title"],
    ]);
  });

  test("text cut from a paragraph leaves a deletion at the cut", async () => {
    const { parse } = await make("x\n");
    const before = parse("Keep this, not this.\n");
    const after = parse("Keep this.\n");
    const found = changes(before, after);
    expect(describe_(after, found)).toEqual([["deleted", ", not this"]]);
    expect(after.textBetween(0, (found[0] as { at: number }).at)).toBe("Keep this");
  });

  test("an unchanged document has none, and every change lies inside the new one", async () => {
    const { parse } = await make("x\n");
    const block = fc.constantFrom("Alpha.", "Beta two.", "- item\n- other", "> quote", "# Head", "```\ncode\n```", "Gamma *em*.");
    const docs = fc.array(block, { minLength: 1, maxLength: 6 }).map((bs) => parse(bs.join("\n\n") + "\n"));
    fc.assert(fc.property(docs, docs, (a, b) => {
      expect(changes(a, a)).toEqual([]);
      for (const change of changes(a, b)) {
        const at = change.kind === "text" ? change.from : change.at;
        expect(at).toBeGreaterThanOrEqual(0);
        expect(change.kind === "text" ? change.to : at).toBeLessThanOrEqual(b.content.size);
        if (change.kind === "block") expect(b.nodeAt(at)).not.toBeNull();
      }
    }), { numRuns: 200 });
  });
});

describe("highlights", () => {
  test("mark what an agent changed, in its color, and list it", async () => {
    const t = await make("First paragraph.\n\nSecond paragraph.\n");
    await t.ed.merge("First paragraph, edited.\n\nSecond paragraph.\n\nA new one.\n", claude);
    expect(t.marked()).toEqual([["agent-0", ", edited"]]);
    expect(t.blocks()).toEqual([["agent-0", "A new one."]]);
    expect(t.legend()).toEqual(["Claude · notes2"]);
  });

  test("tell agents apart, and changes nobody reported", async () => {
    const t = await make("One.\n\nTwo.\n\nThree.\n");
    await t.ed.merge("One!\n\nTwo.\n\nThree.\n", claude);
    await t.ed.merge("One!\n\nTwo?\n\nThree.\n", codex);
    await t.ed.merge("One!\n\nTwo?\n\nThree;\n", null);
    expect(t.marked()).toEqual([["agent-0", "!"], ["agent-1", "?"], ["agent-unknown", ";"]]);
    expect(t.legend()).toEqual(["Claude · notes1", "Codex · notes1", "Outside edit1"]);
  });

  test("two agents with one name get numbered", async () => {
    const t = await make("One.\n\nTwo.\n");
    await t.ed.merge("One!\n\nTwo.\n", claude);
    await t.ed.merge("One!\n\nTwo!\n", { id: "s3", name: claude.name });
    expect(t.legend()).toEqual(["Claude · notes1", "Claude · notes (2)1"]);
  });

  test("stay on the agent's text through the user's edits, undo and later merges", async () => {
    const t = await make("Alpha.\n\nBeta.\n");
    await t.ed.merge("Alpha.\n\nBeta, by the agent.\n", claude);
    expect(t.marked()).toEqual([["agent-0", ", by the agent"]]);

    t.type("Typed ", 1); // before the highlight, shifting it
    expect(t.marked()).toEqual([["agent-0", ", by the agent"]]);

    await t.ed.merge("Alpha.\n\nBeta, by the agent.\n\nMore.\n", codex);
    expect(t.marked()).toEqual([["agent-0", ", by the agent"]]);
    expect(t.blocks()).toEqual([["agent-1", "More."]]);

    t.ed.run("undo");
    expect(t.view().state.doc.textContent).not.toContain("Typed");
    expect(t.marked()).toEqual([["agent-0", ", by the agent"]]);
  });

  test("text the user types right after an agent's is not theirs", async () => {
    const t = await make("Alpha.\n");
    await t.ed.merge("Alpha beta.\n", claude);
    const end = t.view().state.doc.textContent.indexOf(".") + 1;
    t.type(" gamma", end);
    expect(t.marked()).toEqual([["agent-0", " beta"]]);
  });

  test("show deletions with what was deleted", async () => {
    const t = await make("Keep.\n\nDrop me.\n\nAlso keep.\n");
    await t.ed.merge("Keep.\n\nAlso keep.\n", claude);
    expect(t.deleted()).toEqual([expect.stringMatching(/^Deleted by Claude · notes, .*:\nDrop me\.$/)]);
  });

  test("clear one agent's highlights, then everyone's", async () => {
    const t = await make("One.\n\nTwo.\n");
    await t.ed.merge("One!\n\nTwo.\n", claude);
    await t.ed.merge("One!\n\nTwo!\n", codex);
    t.clear("Claude");
    expect(t.marked()).toEqual([["agent-1", "!"]]);
    expect(t.legend()).toEqual(["Codex · notes1"]);
    await t.ed.merge("One!\n\nTwo!\n\nThree.\n", claude);
    t.clear(null);
    expect(t.marked()).toEqual([]);
    expect(t.blocks()).toEqual([]);
    expect(t.legend()).toEqual([]);
  });

  test("are not part of the saved document", async () => {
    const t = await make("One.\n");
    await t.ed.merge("One, two.\n", claude);
    expect(await t.ed.getMarkdown()).toBe("One, two.\n");
    expect(t.ed.serialize()).toBe("One, two.\n");
  });

  test("rename an agent from the legend", async () => {
    const t = await make("One.\n\nTwo.\n");
    await t.ed.merge("One!\n\nTwo.\n", claude);
    await t.ed.merge("One!\n\nTwo?\n", null);
    expect(t.rename("Claude", "Docs agent")).toBe(true);
    expect(t.legend()).toEqual(["Docs agent1", "Outside edit1"]);
    expect(t.titles()).toEqual(["Docs agent", "Outside edit"]);
    expect(t.renamed).toEqual([["s1", "Docs agent"]]);

    expect(t.rename("Docs agent", "Never mind", "Escape")).toBe(true);
    expect(t.legend()).toEqual(["Docs agent1", "Outside edit1"]);
    expect(t.rename("Outside edit", "Someone")).toBe(false);
  });

  test("take a name given in another window", async () => {
    const t = await make("One.\n");
    await t.ed.merge("One!\n", claude);
    t.ed.renameAgent("s1", "Planner");
    t.ed.renameAgent("unknown", "Nobody");
    expect(t.legend()).toEqual(["Planner1"]);
    expect(t.titles()).toEqual(["Planner"]);
    expect(t.renamed).toEqual([]);
  });

  test("the legend minimizes to a pill of colored dots, and stays that way", async () => {
    localStorage.clear();
    const t = await make("One.\n\nTwo.\n");
    await t.ed.merge("One!\n\nTwo.\n", claude);
    (t.root.querySelector(".agent-minimize") as HTMLElement).click();
    expect(t.legend()).toEqual([]);
    const dots = () => [...t.root.querySelectorAll(".agent-pill .agent-dot")].map(colorOf);
    expect(dots()).toEqual(["agent-0"]);
    await t.ed.merge("One!\n\nTwo?\n", codex);
    expect(dots()).toEqual(["agent-0", "agent-1"]);
    expect(t.root.querySelector(".agent-pill .agent-count")!.textContent).toBe("2");

    const other = await make("Three.\n");
    await other.ed.merge("Three!\n", claude);
    expect(other.legend()).toEqual([]);

    (t.root.querySelector(".agent-pill") as HTMLElement).click();
    expect(t.legend()).toEqual(["Claude · notes1", "Codex · notes1"]);
    localStorage.clear();
  });
});
