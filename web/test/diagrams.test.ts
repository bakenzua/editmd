import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { editorViewCtx } from "@milkdown/kit/core";
import { TextSelection } from "@milkdown/kit/prose/state";
import { MarkdownEditor } from "../src/editor";
import { rerenderAll, setRenderer, settled, themeVariables } from "../src/diagrams";

const rendered: string[] = [];
beforeAll(() =>
  setRenderer(async (_id, source) => {
    if (source.includes("bad")) throw new Error("Parse error on line 1:\nbad\n^");
    rendered.push(source);
    return `<svg data-source="${source.trim()}"></svg>`;
  }),
);
afterAll(() => setRenderer(null));

const diagram = "Intro\n\n```mermaid\ngraph TD\n  A --> B\n```\n\nAfter\n";

async function make(text: string) {
  const root = document.createElement("div");
  document.body.append(root);
  const ed = new MarkdownEditor(root, { changed() {}, openLink() {} });
  await ed.load(text);
  await settled();
  const view = () => (ed as any).editor.action((ctx: any) => ctx.get(editorViewCtx));
  return { ed, root, view };
}

describe("mermaid diagrams", () => {
  test("a mermaid block renders its diagram", async () => {
    const { root } = await make(diagram);
    const block = root.querySelector(".code-block.mermaid")!;
    expect(block.querySelector(".diagram svg")?.getAttribute("data-source")).toBe("graph TD\n  A --> B");
    expect(block.classList.contains("editing")).toBe(false);
  });

  test("other code blocks get no diagram", async () => {
    const { root } = await make("```js\nlet a\n```\n");
    expect(root.querySelector(".code-block.mermaid")).toBeNull();
    expect(root.querySelector(".diagram")?.hasAttribute("hidden")).toBe(true);
    expect(root.querySelector<HTMLElement>(".code-block pre")?.dataset.language).toBe("js");
  });

  test("the source shows while the cursor is inside the block", async () => {
    const { root, view } = await make(diagram);
    const v = view();
    v.dispatch(v.state.tr.setSelection(TextSelection.create(v.state.doc, 10)));
    expect(root.querySelector(".code-block.mermaid")!.classList.contains("editing")).toBe(true);
    v.dispatch(v.state.tr.setSelection(TextSelection.create(v.state.doc, 2)));
    expect(root.querySelector(".code-block.mermaid")!.classList.contains("editing")).toBe(false);
  });

  test("clicking the diagram moves the cursor into its source", async () => {
    const { root, view } = await make(diagram);
    root.querySelector(".diagram")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    const { $from } = view().state.selection;
    expect($from.parent.type.name).toBe("code_block");
    expect(root.querySelector(".code-block.mermaid")!.classList.contains("editing")).toBe(true);
  });

  test("edits re-render, and a syntax error shows the message", async () => {
    const { root, view } = await make(diagram);
    const v = view();
    const end = 7 + v.state.doc.child(1).content.size + 1;
    v.dispatch(v.state.tr.insertText("\n  B --> C", end));
    await new Promise((r) => setTimeout(r, 350));
    await settled();
    expect(root.querySelector(".diagram svg")?.getAttribute("data-source")).toBe("graph TD\n  A --> B\n  B --> C");
    v.dispatch(v.state.tr.insertText(" bad", v.state.doc.child(1).nodeSize + 6));
    await new Promise((r) => setTimeout(r, 350));
    await settled();
    expect(root.querySelector(".diagram-error")?.textContent).toStartWith("Parse error");
  });

  test("diagrams are saved as plain fenced code", async () => {
    const { ed } = await make(diagram);
    expect(ed.isDirty()).toBe(false);
    expect(ed.serialize()).toBe(diagram);
  });
});

describe("re-rendering", () => {
  test("rerenderAll renders unchanged diagrams again, as allowing remote images needs", async () => {
    const { root } = await make("```mermaid\ngraph LR\n  Again --> Twice\n```\n");
    const count = () => rendered.filter((s) => s.includes("Again")).length;
    expect(count()).toBe(1);
    rerenderAll();
    await settled();
    expect(count()).toBe(2);
    root.remove();
  });
});

describe("diagram colors", () => {
  test("come from the theme's variables, trimmed", () => {
    const root = document.documentElement;
    root.style.setProperty("--bg", " #fbf8f1");
    root.style.setProperty("--text", "#2b2722");
    root.style.setProperty("--surface", "#f2ece0");
    const variables = themeVariables(true, getComputedStyle(root));
    expect(variables.darkMode).toBe(true);
    expect(variables.background).toBe("#fbf8f1");
    expect(variables.primaryTextColor).toBe("#2b2722");
    expect(variables.primaryColor).toBe("#f2ece0");
    root.removeAttribute("style");
  });
});
