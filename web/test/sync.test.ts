import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { diff, lines, type Hunk } from "../src/diff";
import { mergeText } from "../src/sync";

function apply<T>(a: readonly T[], b: readonly T[], hunks: Hunk[]): T[] {
  const out: T[] = [];
  let at = 0;
  for (const h of hunks) {
    out.push(...a.slice(at, h.aStart), ...b.slice(h.bStart, h.bEnd));
    at = h.aEnd;
  }
  return out.concat(a.slice(at));
}

const small = fc.array(fc.integer({ min: 0, max: 4 }), { maxLength: 30 });

describe("diff", () => {
  test("applying the hunks to a gives b", () => {
    fc.assert(fc.property(small, small, (a, b) => {
      expect(apply(a, b, diff(a, b))).toEqual(b);
    }));
  });

  test("hunks are ordered, non-empty and separated by unchanged items", () => {
    fc.assert(fc.property(small, small, (a, b) => {
      const hunks = diff(a, b);
      hunks.forEach((h, i) => {
        expect(h.aEnd - h.aStart + h.bEnd - h.bStart).toBeGreaterThan(0);
        const prev = hunks[i - 1];
        if (prev) {
          expect(h.aStart).toBeGreaterThan(prev.aEnd);
          expect(h.bStart - prev.bEnd).toBe(h.aStart - prev.aEnd);
        }
      });
    }));
  });

  test("what it keeps is a longest common subsequence", () => {
    const lcs = (a: number[], b: number[]): number => {
      const t = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
      for (let i = a.length - 1; i >= 0; i--)
        for (let j = b.length - 1; j >= 0; j--)
          t[i]![j] = a[i] === b[j] ? t[i + 1]![j + 1]! + 1 : Math.max(t[i + 1]![j]!, t[i]![j + 1]!);
      return t[0]![0]!;
    };
    fc.assert(fc.property(small, small, (a, b) => {
      const removed = diff(a, b).reduce((n, h) => n + h.aEnd - h.aStart, 0);
      expect(a.length - removed).toBe(lcs(a, b));
    }));
  });

  test("identical sequences have no hunks", () => {
    fc.assert(fc.property(small, (a) => expect(diff(a, [...a])).toEqual([])));
  });

  test("lines keep their breaks", () => {
    fc.assert(fc.property(fc.string({ unit: fc.constantFrom("a", "b", "\n", "\r") }), (text) => {
      expect(lines(text).join("")).toBe(text);
      expect(lines(text).slice(0, -1).every((line) => line.endsWith("\n"))).toBe(true);
    }));
  });
});

// A document of distinct lines, so every edit is unambiguous.
const doc = fc.uniqueArray(fc.stringMatching(/^[a-z]{1,6}$/), { minLength: 4, maxLength: 12 }).map((ws) => ws.map((w) => w + "\n"));
const replacement = fc.array(fc.stringMatching(/^[A-Z]{1,6}$/).map((w) => w + "\n"), { maxLength: 3 });

/** Two edits to separate parts of `base`: [start, end) replaced, with a kept line between them. */
const disjointEdits = doc.chain((base) =>
  fc
    .tuple(fc.nat(base.length), fc.nat(base.length), fc.nat(base.length), fc.nat(base.length), replacement, replacement)
    .map(([w, x, y, z, mine, theirs]) => {
      const [s1, e1, s2, e2] = [w, x, y, z].sort((p, q) => p - q) as [number, number, number, number];
      return { base, first: { start: s1, end: e1, lines: mine }, second: { start: s2, end: e2, lines: theirs } };
    })
    .filter(({ first, second }) => second.start > first.end),
);

const edit = (base: string[], e: { start: number; end: number; lines: string[] }) =>
  [...base.slice(0, e.start), ...e.lines, ...base.slice(e.end)].join("");

describe("mergeText", () => {
  const text = fc.string({ unit: fc.constantFrom("a", "b", " ", "\n"), maxLength: 40 });

  test("one side unchanged takes the other", () => {
    fc.assert(fc.property(text, text, (base, other) => {
      expect(mergeText(base, base, other).text).toBe(other);
      expect(mergeText(base, other, base).text).toBe(other);
      expect(mergeText(base, other, other).text).toBe(other);
    }));
  });

  test("edits to separate lines both land", () => {
    fc.assert(fc.property(disjointEdits, fc.boolean(), ({ base, first, second }, mineFirst) => {
      const [m, t] = mineFirst ? [first, second] : [second, first];
      const expected = [
        ...base.slice(0, first.start), ...first.lines,
        ...base.slice(first.end, second.start), ...second.lines,
        ...base.slice(second.end),
      ].join("");
      expect(mergeText(base.join(""), edit(base, m), edit(base, t)).text).toBe(expected);
    }));
  });

  test("edits to separate words of one line both land", () => {
    expect(mergeText("the quick brown fox\n", "the slow brown fox\n", "the quick brown cat\n").text).toBe("the slow brown cat\n");
  });

  test("nothing typed is lost, even when both sides edit the same spot", () => {
    fc.assert(fc.property(text, text, text, (base, mine, theirs) => {
      const merged = mergeText(base, mine, theirs).text;
      // Every character the user inserted (by multiset) is still there.
      const count = (s: string) => [...s].reduce((m, c) => m.set(c, (m.get(c) ?? 0) + 1), new Map<string, number>());
      const b = count(base), m = count(mine), r = count(merged);
      for (const [c, n] of m) expect(r.get(c) ?? 0).toBeGreaterThanOrEqual(n - (b.get(c) ?? 0));
    }));
  });

  test("the cursor stays with the text around it", () => {
    fc.assert(fc.property(disjointEdits, ({ base, first, second }) => {
      // The user edits the second region with the cursor after it; the other side edits the first.
      const mine = edit(base, second);
      const cursor = mine.length - base.slice(second.end).join("").length;
      const { text, cursor: mapped } = mergeText(base.join(""), mine, edit(base, first), cursor);
      expect(text.slice(mapped)).toBe(base.slice(second.end).join(""));
    }));
  });
});
