import { createInterface } from "node:readline/promises";
import { normalizeAnswer, type FormField, type Question } from "@skillet/core";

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
      const hints: string[] = [];
      if (field.options) hints.push(field.options.map((o, i) => `${i + 1}) ${o}`).join("  "));
      if (field.type === "boolean") hints.push("yes / no");
      if (q.previous !== undefined && q.previous !== def) hints.push(`last time: ${q.previous}`);
      if (field.help) console.log(`  ${field.help}`);
      for (;;) {
        const prompt = `${q.question}${hints.length ? ` (${hints.join("; ")})` : ""}${def !== undefined && def !== "" ? ` [${def}]` : ""}: `;
        let raw = (await line().question(prompt)).trim();
        if (!raw && def !== undefined) raw = def;
        if (field.options && /^\d+$/.test(raw)) raw = field.options[Number(raw) - 1] ?? raw;
        const r = normalizeAnswer(field, raw);
        if ("value" in r) return r.value;
        console.log(`  ${r.error}`);
      }
    },
    async confirm(message) {
      const a = (await line().question(`${message} [y/N] `)).trim().toLowerCase();
      return a === "y" || a === "yes";
    },
    close: () => rl?.close(),
  };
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
  const out: string[] = [];
  let last = "";
  for (const q of questions) {
    if (q.skill !== last) {
      out.push(`${q.skill}:`);
      last = q.skill;
    }
    const bits: string[] = [q.type];
    if (q.options) bits.push(`one of ${q.options.join(", ")}`);
    if (q.default !== undefined) bits.push(`default ${q.default}`);
    if (q.previous !== undefined) bits.push(`last time ${q.previous}`);
    if (!q.required) bits.push("optional");
    out.push(`  ${q.key}: ${q.question} (${bits.join("; ")})`);
  }
  const bySkill = new Map<string, string[]>();
  for (const q of questions) bySkill.set(q.skill, [...(bySkill.get(q.skill) ?? []), q.key]);
  out.push("", "Answer with:");
  for (const [skill, keys] of bySkill) out.push(`  skillet config ${skill} ${keys.map((k) => `--set ${k}=...`).join(" ")}`);
  out.push("or run this again in a terminal, or with --defaults to take every default.");
  return out;
}
