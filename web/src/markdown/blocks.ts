// Block structure that Milkdown's parser and serializer would otherwise
// change on the way through: ragged tables, newlines in table cells, list
// items and quotes with no leading paragraph, and HTML comments in tight
// lists. `configureBlocks` installs it from the editor's config.
//
// The ProseMirror schema wants a paragraph at the start of every list item
// and quote, a body row in every table, and rectangular tables, so the
// parser fills those in. What was filled in on the way in is left out again
// on the way out, so the file keeps saying what it said.

import type { Ctx, SliceType } from "@milkdown/kit/ctx";
import { remarkPluginsCtx, remarkStringifyOptionsCtx } from "@milkdown/kit/core";
import { blockquoteSchema, paragraphSchema } from "@milkdown/kit/preset/commonmark";
import { extendListItemSchemaForTask, tableSchema } from "@milkdown/kit/preset/gfm";
import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import type { MarkdownNode, NodeSchema, SerializerState } from "@milkdown/kit/transformer";

type Parent = MarkdownNode & { children: MarkdownNode[] };

/**
 * Pad every row of an mdast table with empty cells at the end, up to its
 * widest row. GFM lets a body row have more or fewer cells than the header,
 * and ProseMirror's table fixer would fill the gaps by shifting cells into
 * other columns. A table with no body row gets an empty one, which the
 * schema needs (`tableForMarkdown` leaves it out again).
 */
export function padTable(table: Parent): void {
  const rows = table.children as Parent[];
  if (rows.length === 1) rows.push({ type: "tableRow", children: [] });
  const width = Math.max(0, ...rows.map((row) => row.children.length));
  for (const row of rows) {
    while (row.children.length < width) row.children.push({ type: "tableCell", children: [] });
  }
  const align = (table.align as (string | null)[] | undefined) ?? [];
  table.align = Array.from({ length: width }, (_, i) => align[i] ?? null);
}

/** A remark transform that pads every table in the tree (see `padTable`). */
export function remarkPadTables() {
  return (tree: MarkdownNode) => visitTables(tree);
}

function visitTables(node: MarkdownNode): void {
  if (node.type === "table") padTable(node as Parent);
  node.children?.forEach(visitTables);
}

const isEmptyParagraph = (node: ProseNode | null | undefined) =>
  node?.type.name === "paragraph" && node.content.size === 0;

/** `node` without its first child. Unchecked: only the serializer sees it. */
const withoutFirst = (node: ProseNode) => node.copy(node.content.cut(node.firstChild!.nodeSize));

/**
 * The list item to write. The parser gives an item that is empty, or that
 * starts with a heading, code block, quote or table, an empty paragraph
 * first, which Milkdown would write as `<br />`; leave it out. A task item
 * needs text after its box, so an empty one becomes the literal `[ ]` that
 * the file will read back as.
 */
export function listItemForMarkdown(item: ProseNode): ProseNode {
  if (!isEmptyParagraph(item.firstChild)) return item;
  if (item.attrs.checked == null) return withoutFirst(item);
  const { schema } = item.type;
  const box = schema.nodes.paragraph!.create(null, schema.text(item.attrs.checked ? "[x]" : "[ ]"));
  const rest: ProseNode[] = [];
  withoutFirst(item).forEach((child) => rest.push(child));
  return item.type.create({ ...item.attrs, checked: null }, [box, ...rest]);
}

/** The quote to write: one holding only the parser's empty paragraph is empty. */
export function blockquoteForMarkdown(quote: ProseNode): ProseNode {
  return quote.childCount === 1 && isEmptyParagraph(quote.firstChild) ? withoutFirst(quote) : quote;
}

/**
 * The table to write. A GFM table can be a header row alone, and `padTable`
 * adds the body row the schema needs; a lone, empty body row is left out.
 */
export function tableForMarkdown(table: ProseNode): ProseNode {
  if (table.childCount !== 2) return table;
  let empty = true;
  table.child(1).forEach((cell) => {
    if (cell.childCount > 1 || (cell.firstChild && !isEmptyParagraph(cell.firstChild))) empty = false;
  });
  return empty ? table.copy(table.content.cut(0, table.firstChild!.nodeSize)) : table;
}

/**
 * The HTML comment a paragraph consists of, if that is all it holds.
 * Milkdown wraps block HTML in a paragraph, and in a tight list item a
 * paragraph is written after a blank line, which loosens the list. A
 * comment can interrupt a paragraph, so it reads back the same without one.
 */
export function blockComment(paragraph: ProseNode): string | null {
  const only = paragraph.childCount === 1 ? paragraph.firstChild! : null;
  const value = only?.type.name === "html" ? String(only.attrs.value) : "";
  return value.startsWith("<!--") ? value : null;
}

type Runner = NodeSchema["toMarkdown"]["runner"];

/**
 * Wrap the serializer runner of a node schema. `rewrite` gets the node and
 * the original runner.
 */
function serializeWith(
  ctx: Ctx,
  schema: { key: SliceType<(ctx: Ctx) => NodeSchema> },
  rewrite: (state: SerializerState, node: ProseNode, runner: Runner) => void,
): void {
  ctx.update(schema.key, (prev) => (ctx) => {
    const spec = prev(ctx);
    const runner = spec.toMarkdown.runner;
    return { ...spec, toMarkdown: { ...spec.toMarkdown, runner: (state, node) => rewrite(state, node, runner) } };
  });
}

/**
 * Serialize `node`, or, if it has no children left, an empty mdast node of
 * `type` (the serializer would leave out `children`, which mdast handlers
 * need).
 */
function serializeContainer(state: SerializerState, node: ProseNode, runner: Runner, type: string, props = {}) {
  if (node.childCount > 0) runner(state, node);
  else state.addNode(type, [], undefined, props);
}

/** Install the parse and serialize fixes into a Milkdown editor's config. */
export function configureBlocks(ctx: Ctx): void {
  ctx.update(remarkPluginsCtx, (prev) => [
    ...prev,
    { plugin: remarkPadTables, options: {} } as unknown as (typeof prev)[number],
  ]);

  serializeWith(ctx, extendListItemSchemaForTask, (state, node, runner) =>
    serializeContainer(state, listItemForMarkdown(node), runner, "listItem", { spread: node.attrs.spread }),
  );
  serializeWith(ctx, blockquoteSchema, (state, node, runner) =>
    serializeContainer(state, blockquoteForMarkdown(node), runner, "blockquote"),
  );
  serializeWith(ctx, tableSchema, (state, node, runner) => runner(state, tableForMarkdown(node)));
  serializeWith(ctx, paragraphSchema, (state, node, runner) => {
    const comment = blockComment(node);
    if (comment == null) runner(state, node);
    else state.addNode("html", undefined, comment);
  });

  // A newline in a table cell (`&#10;` in the file) would end the row.
  // remark-gfm marks it unsafe there, so `safe` writes a character
  // reference, but Milkdown's text handler skips `safe` for whitespace.
  ctx.update(remarkStringifyOptionsCtx, (prev) => {
    const text = prev.handlers?.text;
    return {
      ...prev,
      handlers: {
        ...prev.handlers,
        text: (node, parent, state, info) =>
          (state.stack.includes("tableCell") && /[\r\n]/.test(node.value)) || !text
            ? state.safe(node.value, { ...info, encode: [] })
            : text(node, parent, state, info),
      },
    };
  });
}
