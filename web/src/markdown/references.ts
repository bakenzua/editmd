// Reference links (`[text][label]`, `[label][]`, `[label]`) and the
// definitions they point at (`[label]: url "title"`), on mdast trees.
//
// The editor keeps both as written. A reference resolves to its definition
// as the markdown is parsed, so the link knows where it goes. When the
// document is written back, a reference is kept only while a definition
// with that label still gives the same URL and title. A link whose URL was
// edited, or whose definition was deleted or changed, is written inline.

import { normalizeIdentifier } from "micromark-util-normalize-identifier";
import type { Definition, ImageReference, LinkReference, Nodes, Root } from "mdast";

/** A reference that knows what it resolved to. */
type Resolved<T> = T & { url?: string; title?: string | null };

/** The identifier markdown matches a label by, as mdast computes it. */
export function identify(label: string): string {
  return normalizeIdentifier(label).toLowerCase();
}

/** Resolve each reference in `tree` to the URL and title of its definition. */
export function resolveReferences(tree: Root): void {
  const definitions = definitionsOf(tree);
  visit(tree, (node) => {
    if (node.type !== "linkReference" && node.type !== "imageReference") return;
    const definition = definitions.get(identify(node.label ?? node.identifier));
    if (!definition) return;
    Object.assign(node, { url: definition.url, title: definition.title ?? null });
  });
}

/**
 * Prepare `tree` for writing out. Each reference with a `url` (and `title`)
 * stays a reference only if its definition still says the same; otherwise it
 * becomes an inline link or image. A shortcut (`[label]`) or collapsed
 * (`[label][]`) reference whose text no longer spells the label becomes a
 * full one (`[text][label]`).
 */
export function settleReferences(tree: Root): Root {
  const definitions = definitionsOf(tree);
  visit(tree, (node, parent, index) => {
    if (node.type !== "linkReference" && node.type !== "imageReference") return;
    const reference = node as Resolved<LinkReference | ImageReference>;
    const label = reference.label ?? reference.identifier;
    const definition = definitions.get(identify(label));
    const { url, title } = reference;
    if (!definition || url === undefined || definition.url !== url || (definition.title || null) !== (title || null)) {
      parent.children[index] =
        reference.type === "imageReference"
          ? { type: "image", url: url ?? "", title: title || null, alt: reference.alt ?? "" }
          : { type: "link", url: url ?? "", title: title || null, children: reference.children };
      return;
    }
    const text = reference.type === "imageReference" ? reference.alt ?? "" : plainText(reference.children);
    if (reference.referenceType !== "full" && (text === null || identify(text) !== identify(unescape(label)))) {
      reference.referenceType = "full";
    }
  });
  return tree;
}

/** Definitions by identifier. The first one for a label wins, as in markdown. */
function definitionsOf(tree: Root): Map<string, Definition> {
  const definitions = new Map<string, Definition>();
  visit(tree, (node) => {
    if (node.type !== "definition") return;
    const id = identify(node.label ?? node.identifier);
    if (!definitions.has(id)) definitions.set(id, node);
  });
  return definitions;
}

/** The text of phrasing content that is only text, or null. */
function plainText(nodes: readonly Nodes[]): string | null {
  if (nodes.length !== 1 || nodes[0]!.type !== "text") return null;
  return nodes[0]!.value;
}

/** A label with its backslash escapes removed, as the text it matches reads. */
function unescape(label: string): string {
  return label.replace(/\\([!-/:-@[-`{-~])/g, "$1");
}

type Parent = Extract<Nodes, { children: unknown }>;

/** Calls `visitor` on every node below `tree`, children after their parent. */
function visit(tree: Parent, visitor: (node: Nodes, parent: Parent, index: number) => void): void {
  tree.children.forEach((child, index) => {
    visitor(child, tree, index);
    const current = tree.children[index]!;
    if ("children" in current) visit(current, visitor);
  });
}
