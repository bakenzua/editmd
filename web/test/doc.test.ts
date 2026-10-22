import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { MarkdownEditor } from "../src/editor";
import { sameContent, type Matches } from "../src/doc";
import type { Node as ProseNode } from "@milkdown/kit/prose/model";

const root = document.createElement("div");
const ed = new MarkdownEditor(root, { changed() {}, openLink() {} });
await ed.load("x\n");
const parse = (md: string): ProseNode => (ed as any).parse(md);

describe("sameContent with remembered matches", () => {
  test("agrees with a fresh comparison as documents change", () => {
    const blocks = fc.array(fc.constantFrom("one", "two", "# Head", "- a\n- b", "> q", "| a |\n| - |\n| 1 |"), { minLength: 1, maxLength: 5 });
    fc.assert(
      fc.property(blocks, blocks, fc.array(blocks, { maxLength: 5 }), (base, other, versions) => {
        const baselines = [parse(base.join("\n\n")), parse(other.join("\n\n"))];
        const matches: Matches = new WeakMap();
        let doc = parse(base.join("\n\n"));
        for (const version of versions) {
          // Keep the blocks the new version shares with the last, as editing does.
          const next = parse(version.join("\n\n"));
          const kept: ProseNode[] = [];
          next.forEach((child, _, i) => kept.push(i < doc.childCount && doc.child(i).eq(child) ? doc.child(i) : child));
          doc = next.type.create(next.attrs, kept);
          for (const baseline of baselines) expect(sameContent(doc, baseline, matches)).toBe(sameContent(doc, baseline));
        }
      }),
    );
  });
});
