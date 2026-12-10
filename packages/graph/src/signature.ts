import { collapseWhitespace, maskCommentsAndStrings, splitCommands, stripLeanComments } from "@seshat/core";

/**
 * A statement in signature form (`(n : ℕ) {m : ℕ} : n ≤ m`) cut at its top-level colon. The graph
 * writes link lemmas and negations about statements without Lean: it needs the statement as one
 * proposition (`∀ (n : ℕ) {m : ℕ}, n ≤ m`) and the arguments that turn a proof of that proposition
 * into a proof of the goal that is left once the binders are introduced.
 */
export interface Signature {
  /** The binder groups as written, such as `(n : ℕ) {m : ℕ}`; empty when there are none. */
  binders: string;
  /** What follows the top-level colon. */
  type: string;
  /**
   * The explicit binders, in order: what a proof of the closed proposition is applied to. An
   * anonymous binder (`(_ : n > 0)`) is `‹_›`, which Lean fills with a hypothesis of the context.
   */
  args: string[];
}

const OPEN = "([{⟨⦃⟦⁅";
const CLOSE = ")]}⟩⦄⟧⁆";

/** Cuts a statement in signature form at its first colon outside brackets. */
export function parseSignature(statement: string): Signature {
  const text = collapseWhitespace(stripLeanComments(statement));
  const masked = maskCommentsAndStrings(text);
  let depth = 0;
  let colon = -1;
  for (let i = 0; i < masked.length; i++) {
    const c = masked[i] as string;
    if (OPEN.includes(c)) depth++;
    else if (CLOSE.includes(c)) depth--;
    else if (depth === 0 && c === ":" && masked[i + 1] !== "=") {
      colon = i;
      break;
    }
  }
  if (colon < 0) throw new Error(`not a statement in signature form (no ':' outside brackets): ${text.slice(0, 80)}`);
  const binders = text.slice(0, colon).trim();
  const type = text.slice(colon + 1).trim();
  if (type === "") throw new Error(`not a statement in signature form (nothing after the ':'): ${text.slice(0, 80)}`);
  return { binders, type, args: explicitBinders(binders) };
}

/** The names of the explicit binders: those in parentheses, and bare names outside any bracket. */
function explicitBinders(binders: string): string[] {
  const names: string[] = [];
  let depth = 0;
  let group = "";
  let bare = "";
  const flushBare = () => {
    for (const name of bare.split(/\s+/)) if (name !== "") names.push(name);
    bare = "";
  };
  for (const c of binders) {
    if (OPEN.includes(c)) {
      if (depth === 0) {
        flushBare();
        group = c;
      } else {
        group += c;
      }
      depth++;
    } else if (CLOSE.includes(c)) {
      depth--;
      group += c;
      if (depth === 0) {
        if (group.startsWith("(")) names.push(...parenthesizedNames(group.slice(1, -1)));
        group = "";
      }
    } else if (depth > 0) {
      group += c;
    } else {
      bare += c;
    }
  }
  flushBare();
  return names;
}

/** `a b : ℕ` gives a and b; a binder without a type (`h`) is its own name. */
function parenthesizedNames(inside: string): string[] {
  const masked = maskCommentsAndStrings(inside);
  let depth = 0;
  let end = inside.length;
  for (let i = 0; i < masked.length; i++) {
    const c = masked[i] as string;
    if (OPEN.includes(c)) depth++;
    else if (CLOSE.includes(c)) depth--;
    else if (depth === 0 && c === ":" && masked[i + 1] !== "=") {
      end = i;
      break;
    }
  }
  return inside
    .slice(0, end)
    .split(/\s+/)
    .filter((name) => name !== "")
    .map((name) => (name === "_" ? "‹_›" : name));
}

/** The statement as one proposition: `∀ section binders, type`, or the type alone when there are none. */
export function closedProp(signature: Signature, section = ""): string {
  const inner = signature.binders === "" ? signature.type : `∀ ${signature.binders}, ${signature.type}`;
  return section === "" ? inner : `∀ ${section}, ${inner}`;
}

/** The proposition in parentheses, as the link lemmas write it. */
export function paren(signature: Signature, section = ""): string {
  return `(${closedProp(signature, section)})`;
}

/** A binder group of a `variable` command: its text and the names it declares (none for an instance). */
interface VariableBinder {
  text: string;
  names: string[];
  type: string;
}

const BINDER_OPENERS = "([{⦃";
const BINDER_CLOSERS = ")]}⦄";

/**
 * Splits a `variable` command's binders into top-level groups (`{α : Type*}`, `[Fintype α]`,
 * `(G : SimpleGraph α)`), keeping each group's text as written.
 */
function binderGroups(text: string): string[] {
  const masked = maskCommentsAndStrings(text);
  const groups: string[] = [];
  let i = 0;
  while (i < masked.length) {
    while (i < masked.length && /\s/.test(masked[i] as string)) i++;
    if (i >= masked.length) break;
    const start = i;
    if (BINDER_OPENERS.includes(masked[i] as string)) {
      let depth = 0;
      for (; i < masked.length; i++) {
        const c = masked[i] as string;
        if (BINDER_OPENERS.includes(c)) depth++;
        else if (BINDER_CLOSERS.includes(c)) {
          depth--;
          if (depth === 0) {
            i++;
            break;
          }
        }
      }
      groups.push(text.slice(start, i));
    } else {
      while (i < masked.length && !/\s/.test(masked[i] as string) && !BINDER_OPENERS.includes(masked[i] as string)) i++;
      const word = text.slice(start, i);
      if (word !== "") groups.push(word);
    }
  }
  return groups;
}

/** What one binder group declares: `(a b : ℕ)` gives a and b; `[Fintype α]` declares no name. */
function binderOf(group: string): VariableBinder {
  const bracketed = BINDER_OPENERS.includes(group.charAt(0)) && BINDER_CLOSERS.includes(group.charAt(group.length - 1));
  const inside = bracketed ? group.slice(1, -1) : group;
  const masked = maskCommentsAndStrings(inside);
  let depth = 0;
  let colon = -1;
  for (let i = 0; i < masked.length; i++) {
    const c = masked[i] as string;
    if (OPEN.includes(c)) depth++;
    else if (CLOSE.includes(c)) depth--;
    else if (depth === 0 && c === ":" && masked[i + 1] !== "=") {
      colon = i;
      break;
    }
  }
  const head = (colon < 0 ? inside : inside.slice(0, colon)).trim();
  const type = (colon < 0 ? inside : inside.slice(colon + 1)).trim();
  const anonymousInstance = colon < 0 && (group.startsWith("[") || group.startsWith("⦃"));
  const names = anonymousInstance ? [] : head.split(/\s+/).filter((name) => name !== "" && name !== "_");
  return { text: group, names, type };
}

/** Whether `text` mentions `word` as a whole Lean identifier. */
function mentions(text: string, word: string): boolean {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\p{L}\\p{N}_'])${escaped}(?![\\p{L}\\p{N}_'])`, "u").test(text);
}

/** The identifiers in a type text (`Fintype α` gives Fintype and α). */
function identifiersOf(text: string): string[] {
  return [...maskCommentsAndStrings(text).matchAll(/[\p{L}_][\p{L}\p{N}_'!?]*/gu)].map((m) => m[0]);
}

/**
 * The section variables a statement depends on, as `variable` binders (`{α : Type*} [Fintype α]
 * (G : SimpleGraph α)`), in the order the header declares them. A problem's file may declare them
 * with `variable`, and the claim's statement then leaves them free, so Lean binds them around the
 * theorem; a negation the graph writes must bind them *inside* itself
 * (`negationStatement`), and a link lemma about that negation must name the same binders. The
 * binders the statement does not use are left out.
 */
export function sectionBinders(header: string | undefined, statement: string): string {
  if (header === undefined || header.trim() === "") return "";
  const own = new Set<string>();
  for (const group of binderGroups(parseSignature(statement).binders)) for (const name of binderOf(group).names) own.add(name);
  const groups: VariableBinder[] = [];
  for (const command of splitCommands(header)) {
    if (command.kind !== "code") continue;
    const text = stripLeanComments(command.text).trim();
    const match = /^(?:(?:@\[[^\]]*\]|public|private|protected|noncomputable)\s+)*variable\b/.exec(text);
    if (match === null) continue;
    for (const group of binderGroups(text.slice(match[0].length))) groups.push(binderOf(group));
  }
  if (groups.length === 0) return "";
  const included = new Set<number>();
  let needed = statement;
  let changed = true;
  while (changed) {
    changed = false;
    groups.forEach((group, k) => {
      if (included.has(k)) return;
      const named = group.names.some((name) => !own.has(name) && mentions(needed, name));
      const instance = (group.text.startsWith("[") || group.text.startsWith("⦃")) && identifiersOf(group.type).some((name) => mentions(needed, name));
      if (named || instance) {
        included.add(k);
        needed += `\n${group.text}`;
        changed = true;
      }
    });
  }
  return groups.filter((_, k) => included.has(k)).map((group) => group.text).join(" ");
}

/**
 * The statement of the negation of a statement, in signature form: `: ¬ (∀ section, binders, type)`.
 * The header's section variables go inside the negation, because `¬` of the whole statement is
 * taken over all of them (a graph, its vertex type and its instances): `∀ G, ¬ P` would be a
 * different, stronger statement.
 */
export function negationStatement(statement: string, header?: string): string {
  return `: ¬ ${paren(parseSignature(statement), sectionBinders(header, statement))}`;
}

/** A term applied to the explicit binders: what closes the goal that is left once they are introduced. */
export function applied(term: string, signature: Signature): string {
  return [term, ...signature.args].join(" ");
}
