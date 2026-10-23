// Highlights on the changes other programs make to the file, colored by the
// agent that made them.
//
// A merge replaces the whole ProseMirror document, so positions in it do not
// survive one. Each highlight is anchored in the Yjs document instead, with
// relative positions, and the decorations are rebuilt from those whenever
// Yjs changes the document (a merge, undo or redo). Between rebuilds they are
// mapped through the user's own edits like any other decorations.

import { Plugin, PluginKey, type EditorState } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet, type EditorView } from "@milkdown/kit/prose/view";
import * as Y from "yjs";
import { absolutePositionToRelativePosition, relativePositionToAbsolutePosition, ySyncPluginKey } from "y-prosemirror";
import type { Change } from "./changes";

/** Who made a change, as the app reports it. */
export type Author = { id: string; name: string };

/** An author as the page shows it: a unique name, a color slot, and its place in arrival order. */
export type Agent = { id: string; name: string; color: number; index: number };

/** How many distinct agent colors the stylesheet defines. */
const COLORS = 6;

/** The agent for changes nobody reported. */
const UNKNOWN: Agent = { id: "", name: "Outside edit", color: -1, index: Infinity };

type Highlight =
  | { kind: "text"; agent: Agent; time: Date; from: Y.RelativePosition; to: Y.RelativePosition }
  | { kind: "block"; agent: Agent; time: Date; at: Y.RelativePosition }
  | { kind: "deleted"; agent: Agent; time: Date; at: Y.RelativePosition; text: string };

const key = new PluginKey<DecorationSet>("agent-highlights");

/**
 * The agents seen in this window, which keep their colors for its lifetime,
 * and the legend that lists the ones with highlights.
 */
export class Agents {
  private readonly known = new Map<string, Agent>();
  readonly legend: Legend;

  constructor(doc: Document, actions: LegendActions) {
    this.legend = new Legend(doc, actions);
  }

  /** Call the agent with this id `name` from now on. False if it is not one seen here. */
  rename(id: string, name: string): boolean {
    const agent = this.known.get(id);
    if (!agent) return false;
    agent.name = name;
    return true;
  }

  /** The agent for `author`, named apart from any other with the same name. */
  agent(author: Author | null): Agent {
    if (!author?.id) return UNKNOWN;
    const existing = this.known.get(author.id);
    if (existing) return existing;
    const others = [...this.known.values()].filter((a) => a.name === author.name || a.name.startsWith(`${author.name} (`));
    const name = others.length === 0 ? author.name : `${author.name} (${others.length + 1})`;
    const agent = { id: author.id, name, color: this.known.size % COLORS, index: this.known.size };
    this.known.set(author.id, agent);
    return agent;
  }
}

export type LegendActions = {
  /** Scroll to the next change by `agent`. */
  reveal(agent: Agent): void;
  /** The user gave `agent` a new name. */
  rename(agent: Agent, name: string): void;
  /** Remove `agent`'s highlights, or every highlight. */
  clear(agent: Agent | null): void;
};

/**
 * The highlights in one rich editor. Created with the editor's Yjs document
 * and dropped with it.
 */
export class AgentHighlights {
  private highlights: Highlight[] = [];
  /** Where `reveal` got to, per agent. */
  private readonly revealed = new Map<string, number>();

  constructor(private readonly ydoc: Y.Doc, private readonly onChange: (counts: Map<Agent, number>) => void) {}

  readonly plugin = new Plugin<DecorationSet>({
    key,
    state: {
      init: () => DecorationSet.empty,
      apply: (tr, set, _old, state) => {
        if (tr.getMeta(key) || tr.getMeta(ySyncPluginKey)?.isChangeOrigin) return this.build(state);
        return set.map(tr.mapping, tr.doc);
      },
    },
    props: { decorations: (state) => key.getState(state) },
  });

  /** Highlight `changes`, positions in `view`'s current document, as `agent`'s. */
  add(view: EditorView, agent: Agent, changes: Change[]): void {
    if (changes.length === 0) return;
    const { type, binding } = ySyncPluginKey.getState(view.state);
    const anchor = (pos: number, assoc = 0) => {
      const relative = absolutePositionToRelativePosition(pos, type, binding.mapping);
      if (assoc === 0) return relative;
      // Ends hold on to the character before them, so typing just after an
      // agent's text is not counted as theirs.
      const absolute = Y.createAbsolutePositionFromRelativePosition(relative, this.ydoc);
      return absolute ? Y.createRelativePositionFromTypeIndex(absolute.type, absolute.index, assoc) : relative;
    };
    const time = new Date();
    for (const change of changes) {
      if (change.kind === "text") {
        this.highlights.push({ kind: "text", agent, time, from: anchor(change.from), to: anchor(change.to, -1) });
      } else if (change.kind === "block") {
        this.highlights.push({ kind: "block", agent, time, at: anchor(change.at) });
      } else {
        this.highlights.push({ kind: "deleted", agent, time, at: anchor(change.at), text: change.text });
      }
    }
    this.refresh(view);
  }

  /** Remove `agent`'s highlights, or all of them. */
  clear(view: EditorView, agent: Agent | null): void {
    this.highlights = agent ? this.highlights.filter((h) => h.agent !== agent) : [];
    this.refresh(view);
  }

  /** Scroll to `agent`'s next highlight, cycling back to the first. */
  reveal(view: EditorView, agent: Agent): void {
    const positions = this.positions(view.state)
      .filter(({ highlight }) => highlight.agent === agent)
      .map(({ at }) => at)
      .sort((a, b) => a - b);
    if (positions.length === 0) return;
    const index = ((this.revealed.get(agent.id) ?? -1) + 1) % positions.length;
    this.revealed.set(agent.id, index);
    const { top } = view.coordsAtPos(positions[index]!);
    window.scrollBy({ top: top - window.innerHeight / 2, behavior: "smooth" });
  }

  /** Draw the highlights again, after an agent's name changed. */
  refresh(view: EditorView): void {
    view.dispatch(view.state.tr.setMeta(key, true).setMeta("addToHistory", false));
    const counts = new Map<Agent, number>();
    for (const { highlight } of this.positions(view.state)) counts.set(highlight.agent, (counts.get(highlight.agent) ?? 0) + 1);
    this.onChange(counts);
  }

  /** Each highlight that still resolves, with where it starts now. */
  private positions(state: EditorState): { highlight: Highlight; at: number; to: number }[] {
    const sync = ySyncPluginKey.getState(state);
    if (!sync?.binding) return [];
    const resolve = (relative: Y.RelativePosition) => {
      try {
        return relativePositionToAbsolutePosition(this.ydoc, sync.type, relative, sync.binding.mapping);
      } catch {
        return null; // anchored in content the mapping no longer has
      }
    };
    const size = state.doc.content.size;
    const out: { highlight: Highlight; at: number; to: number }[] = [];
    for (const highlight of this.highlights) {
      const at = resolve(highlight.kind === "text" ? highlight.from : highlight.at);
      if (at == null || at > size) continue;
      if (highlight.kind === "text") {
        const to = resolve(highlight.to);
        if (to != null && to > at && to <= size) out.push({ highlight, at, to });
      } else if (highlight.kind === "block") {
        const node = state.doc.nodeAt(at);
        if (node) out.push({ highlight, at, to: at + node.nodeSize });
      } else {
        out.push({ highlight, at, to: at });
      }
    }
    return out;
  }

  private build(state: EditorState): DecorationSet {
    const decorations: Decoration[] = [];
    for (const { highlight, at, to } of this.positions(state)) {
      const attrs = { class: `agent-change ${colorClass(highlight.agent)}`, title: tooltip(highlight) };
      if (highlight.kind === "text") {
        decorations.push(Decoration.inline(at, to, attrs));
      } else if (highlight.kind === "block") {
        decorations.push(Decoration.node(at, to, { ...attrs, class: `agent-block ${colorClass(highlight.agent)}` }));
      } else {
        const inline = state.doc.resolve(at).parent.inlineContent;
        decorations.push(Decoration.widget(at, () => deletionMarker(inline, highlight), {
          side: -1,
          ignoreSelection: true,
          key: `deleted-${at}-${highlight.time.getTime()}`,
        }));
      }
    }
    return DecorationSet.create(state.doc, decorations);
  }
}

function deletionMarker(inline: boolean, highlight: Highlight): HTMLElement {
  const marker = document.createElement(inline ? "span" : "div");
  marker.className = `agent-deleted ${inline ? "inline" : "between"} ${colorClass(highlight.agent)}`;
  marker.title = tooltip(highlight);
  marker.contentEditable = "false";
  return marker;
}

function colorClass(agent: Agent): string {
  return agent.color < 0 ? "agent-unknown" : `agent-${agent.color}`;
}

function tooltip(highlight: Highlight): string {
  const time = highlight.time.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (highlight.kind !== "deleted") return `${highlight.agent.name}, ${time}`;
  const text = highlight.text.length > 300 ? `${highlight.text.slice(0, 300)}…` : highlight.text;
  return `Deleted by ${highlight.agent.name}, ${time}:\n${text}`;
}

const MINIMIZED = "agent-legend-minimized";

function remembered(): boolean {
  try {
    return localStorage.getItem(MINIMIZED) === "1";
  } catch {
    return false;
  }
}

/** The floating list of agents with highlights in the document. */
class Legend {
  readonly element: HTMLElement;
  /** Shrunk to a pill of colored dots. Remembered across windows where storage allows. */
  private minimized = remembered();
  private counts = new Map<Agent, number>();

  constructor(private readonly doc: Document, private readonly actions: LegendActions) {
    this.element = doc.createElement("aside");
    this.element.className = "agent-legend";
    this.element.hidden = true;
  }

  show(counts: Map<Agent, number>): void {
    this.counts = counts;
    // In order of arrival, with changes nobody reported last.
    const agents = [...counts.keys()].sort((a, b) => a.index - b.index);
    this.element.hidden = agents.length === 0;
    this.element.classList.toggle("minimized", this.minimized);
    if (this.minimized) {
      const pill = this.doc.createElement("button");
      pill.className = "agent-pill";
      pill.title = "Show agents";
      for (const agent of agents) {
        const dot = this.doc.createElement("span");
        dot.className = `agent-dot ${colorClass(agent)}`;
        dot.title = agent.name;
        pill.append(dot);
      }
      const total = this.doc.createElement("span");
      total.className = "agent-count";
      total.textContent = String([...counts.values()].reduce((sum, n) => sum + n, 0));
      pill.append(total);
      pill.addEventListener("click", () => this.minimize(false));
      this.element.replaceChildren(pill);
      return;
    }
    const header = this.doc.createElement("div");
    header.className = "agent-header";
    const title = this.doc.createElement("span");
    title.textContent = "Agents";
    const minimize = this.doc.createElement("button");
    minimize.className = "agent-minimize";
    minimize.title = "Minimize";
    minimize.setAttribute("aria-label", "Minimize");
    minimize.textContent = "–";
    minimize.addEventListener("click", () => this.minimize(true));
    header.append(title, minimize);
    const rows: HTMLElement[] = agents.map((agent) => {
      const row = this.doc.createElement("div");
      row.className = `agent-row ${colorClass(agent)}`;
      const name = this.doc.createElement("button");
      name.className = "agent-name";
      name.title = "Show the next change";
      name.textContent = agent.name;
      const count = this.doc.createElement("span");
      count.className = "agent-count";
      count.textContent = String(counts.get(agent));
      name.append(count);
      name.addEventListener("click", (event) => {
        if (event.detail < 2) this.actions.reveal(agent);
      });
      // Changes nobody reported have no agent to rename.
      if (agent.id) {
        name.title = "Show the next change. Double-click to rename.";
        name.addEventListener("dblclick", () => this.edit(row, name, agent));
      }
      const clear = this.doc.createElement("button");
      clear.className = "agent-clear";
      clear.title = `Clear ${agent.name}'s highlights`;
      clear.textContent = "×";
      clear.addEventListener("click", () => this.actions.clear(agent));
      row.append(name, clear);
      return row;
    });
    if (agents.length > 1) {
      const all = this.doc.createElement("button");
      all.className = "agent-clear-all";
      all.textContent = "Clear all";
      all.addEventListener("click", () => this.actions.clear(null));
      rows.push(all);
    }
    this.element.replaceChildren(header, ...rows);
  }

  private minimize(minimized: boolean): void {
    this.minimized = minimized;
    try {
      localStorage.setItem(MINIMIZED, minimized ? "1" : "");
    } catch {
      // No storage: it just isn't remembered.
    }
    this.show(this.counts);
  }

  /** Swap the name for a field to rename the agent: Return keeps it, Escape doesn't. */
  private edit(row: HTMLElement, name: HTMLElement, agent: Agent): void {
    const field = this.doc.createElement("input");
    field.className = "agent-rename";
    field.value = agent.name;
    field.setAttribute("aria-label", "Agent name");
    let done = false;
    const finish = (keep: boolean) => {
      if (done) return;
      done = true;
      const value = field.value.trim();
      if (keep && value && value !== agent.name) this.actions.rename(agent, value);
      else field.replaceWith(name);
    };
    field.addEventListener("keydown", (event) => {
      if (event.key === "Enter") finish(true);
      else if (event.key === "Escape") finish(false);
      event.stopPropagation();
    });
    field.addEventListener("blur", () => finish(true));
    name.replaceWith(field);
    field.focus();
    field.select();
  }
}
