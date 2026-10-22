// Marks on inline content, as the serializer needs to see them.
//
// y-prosemirror keeps the marks of text but drops those of every other
// inline node, so a linked image (a README badge), or a hard break or inline
// HTML in bold text, lost its link or its bold on the way into Yjs. Those
// nodes keep their marks twice: as real marks, which editing commands add
// and remove like any other, and as a copy in a `marks` attribute, which Yjs
// stores. `settleMarks` brings the two back into agreement after a change.
//
// The serializer opens the marks of each node in schema order, so a link
// that starts on bold text opened inside the bold and was cut in two where
// the bold ended. `arrangeInline` orders each node's marks so the one that
// runs longest opens first.

import { Fragment, Mark, type Node, type Schema } from "@milkdown/kit/prose/model";

/** The attribute an inline node keeps its marks in. */
export const MARKS = "marks";

/** The attribute spec for it: the marks as JSON, or "" for none (Yjs drops null). */
export const marksAttr = { default: "", validate: "string" } as const;

/** Whether `node` is an inline node that keeps its marks in `MARKS`. */
export function carriesMarks(node: Node): boolean {
  return node.isInline && !node.isText && MARKS in (node.type.spec.attrs ?? {});
}

export function encodeMarks(marks: readonly Mark[]): string {
  return marks.length ? JSON.stringify(marks.map((mark) => mark.toJSON())) : "";
}

export function decodeMarks(schema: Schema, value: unknown): readonly Mark[] {
  if (typeof value !== "string" || value === "") return Mark.none;
  try {
    return Mark.setFrom((JSON.parse(value) as unknown[]).map((json) => schema.markFromJSON(json)));
  } catch {
    return Mark.none;
  }
}

/** All of `node`'s marks, whether held as marks or only in its attribute (as Yjs has it). */
export function marksOf(node: Node): readonly Mark[] {
  if (!carriesMarks(node)) return node.marks;
  return node.marks.reduce((set, mark) => mark.addToSet(set), decodeMarks(node.type.schema, node.attrs[MARKS]));
}

/**
 * Where a change came from: an edit in the editor, or Yjs redrawing the
 * document (an undo or redo, a merge, the first render).
 */
export type Origin = "edit" | "yjs";

/**
 * `node` with its marks and its attribute in agreement, or null if they
 * already agree. After an edit the marks are right: commands like Cmd-B and
 * Cmd-K change only those. A node Yjs has just redrawn has lost its marks,
 * and the attribute is right.
 */
export function settleMarks(node: Node, origin: Origin): Node | null {
  if (!carriesMarks(node)) return null;
  if (origin === "yjs") {
    const marks = decodeMarks(node.type.schema, node.attrs[MARKS]);
    return Mark.sameSet(marks, node.marks) ? null : node.mark(marks);
  }
  const encoded = encodeMarks(node.marks);
  if (encoded === node.attrs[MARKS]) return null;
  return node.type.create({ ...node.attrs, [MARKS]: encoded }, node.content, node.marks);
}

/** `node` with its marks copied into its attribute, if it keeps them there. */
export function recordMarks(node: Node): Node {
  return settleMarks(node, "edit") ?? node;
}

/**
 * Inline content as the serializer should see it: every node carrying all
 * its marks, ordered so that the mark running furthest from that node comes
 * first. Ties keep schema order. Nodes that need a change are stand-ins
 * that share everything with the original but their `marks`; they are only
 * for the serializer to read.
 */
export function arrangeInline(fragment: Fragment): Fragment {
  const marks: (readonly Mark[])[] = [];
  fragment.forEach((child) => marks.push(marksOf(child)));
  if (marks.every((set) => set.length === 0)) return fragment;

  const runFrom = (index: number, mark: Mark) => {
    let end = index;
    while (end < marks.length && mark.isInSet(marks[end]!)) end++;
    return end - index;
  };
  const children: Node[] = [];
  fragment.forEach((child, _offset, index) => {
    const ordered = marks[index]!
      .map((mark, rank) => ({ mark, rank, run: runFrom(index, mark) }))
      .sort((a, b) => b.run - a.run || a.rank - b.rank)
      .map(({ mark }) => mark);
    const same = ordered.length === child.marks.length && ordered.every((mark, i) => mark === child.marks[i]);
    children.push(same ? child : (Object.create(child, { marks: { value: ordered } }) as Node));
  });
  return Fragment.fromArray(children);
}
