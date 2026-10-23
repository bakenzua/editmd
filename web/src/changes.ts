// What changed between two versions of a document, as positions in the newer
// one: used to point out the edits a merge brought in.

import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import { childrenOf, sameNode } from "./doc";
import { diff } from "./diff";

export type Change =
  /** Inline content from `from` to `to` was added or changed. */
  | { kind: "text"; from: number; to: number }
  /** The whole block starting at `at` is new, or was replaced. */
  | { kind: "block"; at: number }
  /** `text` was removed at `at`, and nothing took its place. */
  | { kind: "deleted"; at: number; text: string };

/**
 * The changes that turn `before` into `after`, in document order. Blocks are
 * aligned the way merges align them (see `sync.ts`), so an inserted block
 * shows as one new block rather than as edits to every block after it.
 */
export function changes(before: ProseNode, after: ProseNode): Change[] {
  const out: Change[] = [];
  compareChildren(before, after, 0, 0, out);
  return out;
}

/** `aStart` and `bStart` are where the two parents' content begins. */
function compareChildren(a: ProseNode, b: ProseNode, aStart: number, bStart: number, out: Change[]) {
  const from = childrenOf(a);
  const to = childrenOf(b);
  const aPos = starts(from, aStart);
  const bPos = starts(to, bStart);
  for (const hunk of diff(from, to, sameNode)) {
    const paired = Math.min(hunk.aEnd - hunk.aStart, hunk.bEnd - hunk.bStart);
    for (let i = 0; i < paired; i++) {
      compareNode(from[hunk.aStart + i]!, to[hunk.bStart + i]!, aPos[hunk.aStart + i]!, bPos[hunk.bStart + i]!, out);
    }
    for (let j = hunk.bStart + paired; j < hunk.bEnd; j++) {
      if (!isBlank(to[j]!)) out.push({ kind: "block", at: bPos[j]! });
    }
    const removed = from.slice(hunk.aStart + paired, hunk.aEnd).filter((node) => !isBlank(node));
    if (removed.length > 0) {
      out.push({ kind: "deleted", at: bPos[hunk.bEnd]!, text: removed.map(describe).join("\n") });
    }
  }
}

function compareNode(x: ProseNode, y: ProseNode, xPos: number, yPos: number, out: Change[]) {
  if (x.type !== y.type || y.isLeaf || !sameAttrs(x, y)) {
    out.push({ kind: "block", at: yPos });
  } else if (y.isTextblock) {
    compareInline(x, y, yPos + 1, out);
  } else {
    compareChildren(x, y, xPos + 1, yPos + 1, out);
  }
}

/** One range per textblock: from the first difference to the last. */
function compareInline(x: ProseNode, y: ProseNode, start: number, out: Change[]) {
  const first = x.content.findDiffStart(y.content);
  if (first == null) return;
  let { a: endA, b: endB } = x.content.findDiffEnd(y.content)!;
  // Repeated text can make the two ends cross; push them back past the start.
  const overlap = first - Math.min(endA, endB);
  if (overlap > 0) {
    endA += overlap;
    endB += overlap;
  }
  if (endB > first) {
    out.push({ kind: "text", from: start + first, to: start + endB });
  } else if (endA > first) {
    out.push({ kind: "deleted", at: start + first, text: x.textBetween(first, endA, "\n", describe) });
  }
}

/** Where each child starts, and where the last one ends. */
function starts(nodes: ProseNode[], start: number): number[] {
  const positions = [start];
  for (const node of nodes) positions.push(positions.at(-1)! + node.nodeSize);
  return positions;
}

/** Attributes, less the ids the editor generates for headings. */
function sameAttrs(x: ProseNode, y: ProseNode): boolean {
  const { id: _x, ...a } = x.attrs;
  const { id: _y, ...b } = y.attrs;
  return JSON.stringify(a) === JSON.stringify(b);
}

/** An empty paragraph: the editor adds and drops these on its own. */
function isBlank(node: ProseNode): boolean {
  return node.type.name === "paragraph" && node.content.size === 0;
}

/** Text standing in for a removed node, for a tooltip. */
function describe(node: ProseNode): string {
  return node.textContent || `(${node.type.name.replace(/_/g, " ")})`;
}
