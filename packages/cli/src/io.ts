import { emitKeypressEvents } from "node:readline";
import { createInterface } from "node:readline/promises";
import { normalizeAnswer, type FormField, type Question } from "@skillet/core";
import { M, out } from "./ui.js";

export const EXIT = { ok: 0, error: 1, usage: 2, needsInput: 3, confirm: 4 } as const;

/** An error with a stable code that agents can branch on. */
export class CliError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly exit: number = EXIT.error,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export const usage = (message: string) => new CliError("usage", message, EXIT.usage);

export interface Io {
  json: boolean;
  /** A person is at a terminal and can answer prompts. */
  interactive: boolean;
  /** Progress for people. Silent in --json mode so stdout stays one JSON document. */
  say(line?: string): void;
  /** Ask one form question until the answer is valid. */
  ask(field: FormField, q: Question, current?: string): Promise<string>;
  confirm(message: string): Promise<boolean>;
  /** Pick one of a fixed list with the arrow keys; returns its index. Only call when interactive. */
  choose(question: string, labels: string[], notes?: string[], start?: number): Promise<number>;
  /** Free text, with a default taken on Enter. Only call when interactive. */
  text(question: string, def?: string): Promise<string>;
  /** Tick items in a list. Only call when interactive. */
  checklist(head: string, items: CheckItem[], action?: string): Promise<boolean[]>;
  /** Wait for Enter. Only call when interactive. */
  pause(message: string): Promise<void>;
  close(): void;
}

export function makeIo(opts: { json: boolean; noInput: boolean }): Io {
  const interactive = !opts.json && !opts.noInput && !!process.stdin.isTTY && !!process.stdout.isTTY;
  let rl: ReturnType<typeof createInterface> | null = null;
  const line = () => (rl ??= createInterface({ input: process.stdin, output: process.stdout }));
  return {
    json: opts.json,
    interactive,
    say: (l = "") => {
      if (!opts.json) console.log(l);
    },
    async ask(field, q, current) {
      const def = current ?? q.previous ?? q.default;
      if (field.help) console.log(`${M}  ${out.dim(field.help)}`);
      const head = `${M}${out.brand("?")} ${out.bold(q.question)}`;
      const done = (v: string, shown = v) => (console.log(`${head} ${out.brand("›")} ${shown === "" ? out.dim("(blank)") : shown}`), v);

      // Choices and yes/no are picked with the arrow keys; a choice ends with Custom… for free text.
      if (field.options || field.type === "boolean") {
        const values = field.type === "boolean" ? ["true", "false"] : [...field.options!];
        if (field.type !== "boolean" && def && !values.some((o) => o.toLowerCase() === def.toLowerCase())) values.push(def);
        const labels = field.type === "boolean" ? ["yes", "no"] : [...values];
        const custom = field.type !== "boolean";
        if (custom) labels.push("Custom…");
        const notes = values.map((v) => [v === q.default ? "default" : "", q.previous === v && q.previous !== q.default ? "last time" : ""].filter(Boolean).join(", "));
        const start = Math.max(0, def === undefined ? 0 : values.findIndex((v) => v.toLowerCase() === def.toLowerCase()));
        for (;;) {
          rl?.close();
          rl = null;
          const i = await pick(head, labels, notes, start);
          if (i < values.length) return done(values[i], labels[i]);
          // Custom: free text, validated like any other answer. Empty goes back to the list.
          for (;;) {
            const raw = (await line().question(`${head} ${out.brand("›")} `)).trim();
            if (!raw) break;
            const r = normalizeAnswer(field, raw);
            if ("value" in r) return r.value;
            console.log(`${M}  ${out.bad("✗")} ${r.error}`);
          }
        }
      }

      const hints: string[] = [];
      if (q.previous !== undefined && q.previous !== def) hints.push(`last time: ${q.previous}`);
      for (;;) {
        const prompt = `${head}${hints.length ? `  ${hints.join(out.dim("; "))}` : ""}${def !== undefined && def !== "" ? out.dim(` [${def}]`) : ""} ${out.brand("›")} `;
        let raw = (await line().question(prompt)).trim();
        if (!raw && def !== undefined) raw = def;
        const r = normalizeAnswer(field, raw);
        if ("value" in r) return r.value;
        console.log(`${M}  ${out.bad("✗")} ${r.error}`);
      }
    },
    async confirm(message) {
      const a = (await line().question(`${M}${out.brand("?")} ${out.bold(message)} ${out.dim("[y/N]")} ${out.brand("›")} `)).trim().toLowerCase();
      return a === "y" || a === "yes";
    },
    async choose(question, labels, notes = [], start = 0) {
      rl?.close();
      rl = null;
      const head = `${M}${out.brand("?")} ${out.bold(question)}`;
      const i = await pick(head, labels, notes, start);
      console.log(`${head} ${out.brand("›")} ${labels[i]}`);
      return i;
    },
    async text(question, def) {
      const a = (await line().question(`${M}${out.brand("?")} ${out.bold(question)}${def ? out.dim(` [${def}]`) : ""} ${out.brand("›")} `)).trim();
      return a || def || "";
    },
    async checklist(head, items, action = "Install") {
      rl?.close();
      rl = null;
      const picked = await checklist(`${M}${out.brand("?")} ${out.bold(head)}`, items, action);
      const n = picked.filter(Boolean).length;
      console.log(`${M}${out.brand("?")} ${out.bold(head)} ${out.brand("›")} ${n ? `${n} selected` : out.dim("none")}`);
      return picked;
    },
    async pause(message) {
      rl?.close();
      rl = null;
      await interact<void>(() => [`${M}${out.dim(message)}`], (_ch, key, done) => isEnter(key) && done());
    },
    close: () => rl?.close(),
  };
}

type Key = { name?: string; ctrl?: boolean };

/**
 * Raw-keyboard loop: draws `render()` in place, hands each key to `onKey`, and redraws after it.
 * `onKey` calls `done` to finish; the drawing is then erased so the caller can print a summary line.
 */
function interact<T>(render: () => string[], onKey: (ch: string | undefined, key: Key, done: (v: T) => void) => void): Promise<T> {
  const { stdin, stdout } = process;
  return new Promise((resolve) => {
    let drawn = 0;
    let finished = false;
    const draw = () => {
      if (drawn) stdout.write(`\x1b[${drawn}A`);
      const lines = render();
      stdout.write(lines.map((l) => `\r\x1b[2K${l}`).join("\n") + "\n\x1b[J");
      drawn = lines.length;
    };
    const finish = () => {
      stdin.off("keypress", handler);
      stdin.setRawMode(false);
      stdin.pause();
      stdout.write(`\x1b[${drawn}A\r\x1b[J\x1b[?25h`);
    };
    const shownAt = Date.now();
    const handler = (ch: string | undefined, key: Key = {}) => {
      if (key.ctrl && key.name === "c") {
        finish();
        process.exit(130);
      }
      // Keys buffered from the previous prompt (like the \n after a \r) arrive at once; drop them.
      if (Date.now() - shownAt < 150) return;
      onKey(ch, key, (v) => {
        finished = true;
        finish();
        resolve(v);
      });
      if (!finished) draw();
    };
    emitKeypressEvents(stdin);
    stdin.setRawMode(true);
    stdin.resume();
    stdout.write("\x1b[?25l");
    stdin.on("keypress", handler);
    draw();
  });
}

const isEnter = (k: Key) => k.name === "return" || k.name === "enter";
const isUp = (k: Key) => k.name === "up" || k.name === "k";
const isDown = (k: Key) => k.name === "down" || k.name === "j" || k.name === "tab";

/** Arrow-key list under a heading: ↑/↓ (or k/j) to move, a digit to jump, Enter to choose. Returns the index. */
function pick(head: string, labels: string[], notes: string[], start: number): Promise<number> {
  let i = start;
  const n = labels.length;
  return interact(
    () => [
      `${head}  ${out.dim("↑↓ enter")}`,
      ...labels.map((l, k) => {
        const note = notes[k] ? out.dim(`  ${notes[k]}`) : "";
        return k === i ? `${M}  ${out.brand("❯")} ${out.bold(l)}${note}` : `${M}    ${l}${note}`;
      }),
    ],
    (ch, key, done) => {
      if (isUp(key)) i = (i - 1 + n) % n;
      else if (isDown(key)) i = (i + 1) % n;
      else if (ch && /^[1-9]$/.test(ch) && Number(ch) <= n) i = Number(ch) - 1;
      else if (isEnter(key)) done(i);
    },
  );
}

export interface CheckItem {
  label: string;
  note?: string;
  checked: boolean;
}

/**
 * Checkbox list: an "All" row, the items, then an action row ("Install 3 →"). Enter or space ticks the row under
 * the cursor (all of them on "All"); Enter on the action confirms. `a` toggles all from anywhere.
 */
function checklist(head: string, items: CheckItem[], action: string): Promise<boolean[]> {
  const on = items.map((it) => it.checked);
  const n = items.length + 2; // All, items, Install
  const last = n - 1;
  let i = 1;
  const w = Math.max(...items.map((it) => it.label.length)) + 3;
  const box = (b: boolean) => (b ? out.brand("◉") : out.dim("○"));
  const cursor = (k: number) => (k === i ? out.brand("❯") : " ");
  const toggleAll = () => on.fill(!on.every(Boolean));
  return interact(
    () => {
      const count = on.filter(Boolean).length;
      return [
        `${head}  ${out.dim("↑↓ move · enter/space tick · a all")}`,
        `${M}  ${cursor(0)} ${box(on.every(Boolean))} ${i === 0 ? out.bold("All") : "All"}`,
        ...items.map((it, k) => {
          const label = pad(it.label, w);
          return `${M}  ${cursor(k + 1)} ${box(on[k])} ${i === k + 1 ? out.bold(label) : label}${it.note ? out.dim(it.note) : ""}`;
        }),
        `${M}  ${cursor(last)} ${i === last ? out.brand(out.bold(`${action} ${count} →`)) : out.dim(`${action} ${count} →`)}`,
      ];
    },
    (ch, key, done) => {
      if (isUp(key)) i = (i - 1 + n) % n;
      else if (isDown(key)) i = (i + 1) % n;
      else if (key.name === "a") toggleAll();
      else if (isEnter(key) && i === last) done([...on]);
      else if (isEnter(key) || key.name === "space") {
        if (i === 0) toggleAll();
        else if (i < last) on[i - 1] = !on[i - 1];
      }
    },
  );
}

export function pad(s: string, n: number) {
  return s.length >= n ? s : s + " ".repeat(n - s.length);
}

export function truncate(s: string, n: number) {
  const one = s.replace(/\s+/g, " ");
  return one.length > n ? one.slice(0, n - 1) + "…" : one;
}

/** Questions as text, with the command that answers them. */
export function describeQuestions(questions: Question[]): string[] {
  const p = out;
  const out_: string[] = [];
  const bar = p.warn("│");
  out_.push(`${M}${p.warn("┌")} ${p.warn("needs your answers")}`);
  let last = "";
  for (const q of questions) {
    if (q.skill !== last) {
      if (last) out_.push(`${M}${bar}`);
      out_.push(`${M}${bar} ${p.bold(q.skill)}`);
      last = q.skill;
    }
    const bits: string[] = [q.type];
    if (q.options) bits.push(`e.g. ${q.options.join(", ")} (or your own)`);
    if (q.default !== undefined) bits.push(`default ${q.default}`);
    if (q.previous !== undefined) bits.push(`last time ${q.previous}`);
    if (!q.required) bits.push("optional");
    out_.push(`${M}${bar}   ${p.brand(q.key)}  ${q.question}`);
    out_.push(`${M}${bar}   ${" ".repeat(q.key.length)}  ${p.dim(bits.join(" · "))}`);
  }
  const bySkill = new Map<string, string[]>();
  for (const q of questions) bySkill.set(q.skill, [...(bySkill.get(q.skill) ?? []), q.key]);
  out_.push(`${M}${bar}`);
  for (const [skill, keys] of bySkill) out_.push(`${M}${bar} ${p.dim("$")} skillet config ${skill} ${keys.map((k) => `--set ${k}=…`).join(" ")}`);
  out_.push(`${M}${p.warn("└")} ${p.dim("or rerun in a terminal, or with --defaults to take every default")}`);
  return out_;
}
