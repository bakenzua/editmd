// Links, images and references, kept as written.
//
// Milkdown's presets lose some of them once a document is re-serialized:
// a link around an image (and any mark on an image, a hard break or inline
// HTML) never reaches Yjs; a link with partly bold text is cut in pieces;
// `[](url)` has no text to hang a link mark on; and every reference is
// inlined, which drops the definitions nothing uses. This plugin fixes those
// in the schema and the serializer. The decisions live in `inline.ts` and
// `references.ts`.
//
// Use it after the commonmark and gfm presets, and use the commonmark preset
// through `withoutInlineLinks`, which takes out the remark plugin that turns
// references into inline links.

import {
  SerializerReady,
  remarkCtx,
  remarkStringifyOptionsCtx,
  schemaCtx,
  serializerCtx,
} from "@milkdown/kit/core";
import type { Ctx, MilkdownPlugin } from "@milkdown/kit/ctx";
import {
  hardbreakSchema,
  htmlSchema,
  imageAttr,
  imageSchema,
  linkAttr,
  linkSchema,
  remarkInlineLinkPlugin,
  sanitizeLinkHref,
} from "@milkdown/kit/preset/commonmark";
import { footnoteReferenceSchema } from "@milkdown/kit/preset/gfm";
import { Fragment, type Node as ProseNode, type Schema } from "@milkdown/kit/prose/model";
import { Plugin } from "@milkdown/kit/prose/state";
import {
  SerializerState,
  type MarkdownNode,
  type NodeSchema,
  type ParserState,
  type RemarkParser,
} from "@milkdown/kit/transformer";
import { $nodeSchema, $prose, $remark } from "@milkdown/kit/utils";
import { ySyncPluginKey } from "y-prosemirror";
import type { Root } from "mdast";
import { MARKS, arrangeInline, marksAttr, recordMarks, settleMarks } from "./inline";
import { identify, resolveReferences, settleReferences } from "./references";

const string = { default: "", validate: "string" } as const;

/** Reference attributes, shared by links and images: "" when inline. */
const referenceAttrs = { reference: string, referenceType: string };

/** Link mark attributes for an mdast link or link reference. */
function linkAttrs(node: MarkdownNode) {
  const isReference = node.type === "linkReference";
  return {
    href: (node.url as string | undefined) ?? "",
    title: (node.title as string | null | undefined) ?? null,
    reference: isReference ? ((node.label ?? node.identifier) as string) : "",
    referenceType: isReference ? (node.referenceType as string) : "",
  };
}

/** mdast props for a link, or a link reference, to `attrs`. */
function linkProps(attrs: ProseNode["attrs"]) {
  const { href, title, reference, referenceType } = attrs;
  const target = { url: href as string, title: (title as string | null) || null };
  return reference
    ? { type: "linkReference", props: { identifier: identify(reference), label: reference, referenceType, ...target } }
    : { type: "link", props: target };
}

/** `runner` with the marks of the node it adds copied into the node's attribute. */
function recorded(runner: NodeSchema["parseMarkdown"]["runner"]): NodeSchema["parseMarkdown"]["runner"] {
  return (state: ParserState, node, type) => {
    const top = state.top();
    const before = top?.content.length ?? 0;
    runner(state, node, type);
    if (top && top.content.length === before + 1) top.content[before] = recordMarks(top.content[before]!);
  };
}

/** `[](url)` and `[][label]`: a link with no text, which a mark cannot hold. */
export const emptyLinkSchema = $nodeSchema("empty_link", () => ({
  group: "inline",
  inline: true,
  atom: true,
  attrs: { href: string, title: string, ...referenceAttrs, [MARKS]: marksAttr },
  parseDOM: [
    {
      tag: "a.empty-link[href]",
      priority: 60,
      getAttrs: (dom) => ({ href: (dom as HTMLElement).getAttribute("href") ?? "", title: (dom as HTMLElement).title }),
    },
  ],
  toDOM: (node) => [
    "a",
    { class: "empty-link", href: sanitizeLinkHref(node.attrs.href), title: node.attrs.title || null },
  ],
  parseMarkdown: {
    match: (node) => (node.type === "link" || node.type === "linkReference") && !node.children?.length,
    runner: recorded((state, node, type) => {
      state.addNode(type, { ...linkAttrs(node), title: (node.title as string | null) ?? "" });
    }),
  },
  toMarkdown: {
    match: (node) => node.type.name === "empty_link",
    runner: (state, node) => {
      const { type, props } = linkProps(node.attrs);
      state.addNode(type, [], undefined, props);
    },
  },
}));

const DEFINITION = "definition";

/** `[label]: url "title"`, shown as the source line it is. */
export const definitionSchema = $nodeSchema(DEFINITION, () => ({
  group: "block",
  atom: true,
  selectable: true,
  attrs: { label: string, url: string, title: string },
  parseDOM: [
    {
      tag: 'div[data-type="definition"]',
      getAttrs: (dom) => {
        const { label = "", url = "", title = "" } = (dom as HTMLElement).dataset;
        return { label, url, title };
      },
    },
  ],
  toDOM: (node) => {
    const { label, url, title } = node.attrs;
    const source = `[${label}]: ${url || "<>"}${title ? ` "${title}"` : ""}`;
    return ["div", { "data-type": "definition", "data-label": label, "data-url": url, "data-title": title }, source];
  },
  parseMarkdown: {
    match: (node) => node.type === "definition",
    runner: (state, node, type) => {
      state.addNode(type, {
        label: (node.label ?? node.identifier) as string,
        url: node.url as string,
        title: (node.title as string | null) ?? "",
      });
    },
  },
  toMarkdown: {
    match: (node) => node.type.name === "definition",
    runner: (state, node) => {
      const { label, url, title } = node.attrs;
      state.addNode("definition", undefined, undefined, { identifier: identify(label), label, url, title: title || null });
    },
  },
}));

/** Resolves references as markdown is parsed (see `references.ts`). */
const remarkReferences = $remark("remarkReferences", () => () => resolveReferences);

/** Link, image and other inline schemas, extended in place. */
const schemaOverrides: MilkdownPlugin = (ctx) => {
  // A run of definitions, as at the end of a README, stays one block of lines.
  ctx.update(remarkStringifyOptionsCtx, (prev) => ({
    ...prev,
    join: [...(prev.join ?? []), (left, right) => (left.type === "definition" && right.type === "definition" ? 0 : undefined)],
  }));
  ctx.update(linkSchema.key, (prev) => (ctx) => {
    const spec = prev(ctx);
    return {
      ...spec,
      attrs: { ...spec.attrs, ...referenceAttrs },
      toDOM: (mark) => [
        "a",
        { ...ctx.get(linkAttr.key)(mark), href: sanitizeLinkHref(mark.attrs.href), title: mark.attrs.title },
      ],
      parseMarkdown: {
        match: (node) => node.type === "link" || node.type === "linkReference",
        runner: (state, node, markType) => {
          state.openMark(markType, linkAttrs(node));
          state.next(node.children);
          state.closeMark(markType);
        },
      },
      toMarkdown: {
        match: (mark) => mark.type.name === "link",
        runner: (state, mark) => {
          const { type, props } = linkProps(mark.attrs);
          state.withMark(mark, type, undefined, props);
        },
      },
    };
  });

  ctx.update(imageSchema.key, (prev) => (ctx) => {
    const spec = prev(ctx);
    return {
      ...spec,
      attrs: { ...spec.attrs, ...referenceAttrs, [MARKS]: marksAttr },
      // Only the attributes an <img> has; a link around it is drawn by its mark.
      toDOM: (node) => {
        const { src, alt, title } = node.attrs;
        return ["img", { ...ctx.get(imageAttr.key)(node), src, alt, title }];
      },
      parseMarkdown: {
        match: (node) => node.type === "image" || node.type === "imageReference",
        runner: recorded((state, node, type) => {
          const isReference = node.type === "imageReference";
          state.addNode(type, {
            src: (node.url as string | undefined) ?? "",
            alt: (node.alt as string | null) ?? "",
            title: (node.title as string | null) ?? "",
            reference: isReference ? ((node.label ?? node.identifier) as string) : "",
            referenceType: isReference ? (node.referenceType as string) : "",
          });
        }),
      },
      toMarkdown: {
        match: (node) => node.type.name === "image",
        runner: (state, node) => {
          const { src, alt, title, reference, referenceType } = node.attrs;
          const target = { url: src, title: title || null, alt };
          if (reference) {
            state.addNode("imageReference", undefined, undefined, {
              identifier: identify(reference),
              label: reference,
              referenceType,
              ...target,
            });
          } else state.addNode("image", undefined, undefined, target);
        },
      },
    };
  });

  for (const schema of [htmlSchema, hardbreakSchema, footnoteReferenceSchema]) {
    ctx.update(schema.key, (prev) => (ctx) => {
      const spec = prev(ctx);
      return {
        ...spec,
        attrs: { ...spec.attrs, [MARKS]: marksAttr },
        parseMarkdown: { ...spec.parseMarkdown, runner: recorded(spec.parseMarkdown.runner) },
      };
    });
  }
  return () => {};
};

/**
 * Keeps the marks of images and the like in step with their attribute after
 * every change (see `settleMarks`).
 */
const settleEditedMarks = $prose(
  () =>
    new Plugin({
      appendTransaction: (transactions, oldState, state) => {
        if (!transactions.some((tr) => tr.docChanged)) return null;
        const start = oldState.doc.content.findDiffStart(state.doc.content);
        if (start == null) return null;
        const end = Math.max(oldState.doc.content.findDiffEnd(state.doc.content)?.b ?? start, start);
        const origin = transactions.some((tr) => tr.getMeta(ySyncPluginKey)?.isChangeOrigin) ? "yjs" : "edit";
        const tr = state.tr;
        state.doc.nodesBetween(Math.max(start - 1, 0), Math.min(end + 1, state.doc.content.size), (node, pos) => {
          const settled = settleMarks(node, origin);
          if (settled) tr.setNodeMarkup(pos, undefined, settled.attrs, settled.marks);
        });
        return tr.docChanged ? tr : null;
      },
    }),
);

/**
 * Milkdown's serializer, seeing inline content arranged by `arrangeInline`
 * and writing references only while they still hold.
 */
export function createSerializer(schema: Schema, remark: RemarkParser) {
  const state = new SerializerState(schema);
  const next = state.next;
  state.next = (nodes) => next(nodes instanceof Fragment ? arrangeInline(nodes) : nodes);
  return (doc: ProseNode): string => {
    state.run(doc);
    return remark.stringify(settleReferences(state.build() as Root)) as string;
  };
}

const serializer: MilkdownPlugin = (ctx: Ctx) => async () => {
  await ctx.wait(SerializerReady);
  ctx.set(serializerCtx, createSerializer(ctx.get(schemaCtx), ctx.get(remarkCtx)));
};

/**
 * Whether `doc` holds a link reference definition. References settle against
 * every definition in the document, and neighbouring definitions are written
 * with no blank line between them, so where there are any, its blocks can't
 * be written one part at a time.
 */
export function hasDefinitions(doc: ProseNode): boolean {
  let found = false;
  doc.descendants((node) => {
    if (node.type.name === DEFINITION) found = true;
    return !found && !node.isTextblock;
  });
  return found;
}

/** `preset` without remark-inline-links, which would inline every reference. */
export function withoutInlineLinks(preset: MilkdownPlugin[]): MilkdownPlugin[] {
  return preset.filter((plugin) => plugin !== remarkInlineLinkPlugin.plugin);
}

export const links: MilkdownPlugin[] = [
  schemaOverrides,
  emptyLinkSchema,
  definitionSchema,
  remarkReferences,
  settleEditedMarks,
  serializer,
].flat();
