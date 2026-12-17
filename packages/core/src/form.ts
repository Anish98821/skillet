import { homedir } from "node:os";
import { isAbsolute } from "node:path";
import type { FieldType, FormField } from "./types.js";

const KEY = /^[a-z][a-z0-9_]{0,63}$/;
const TYPES: FieldType[] = ["string", "path", "choice", "boolean"];
/** `{{key}}`, with optional spaces inside the braces. */
const PLACEHOLDER = /\{\{\s*([a-z][a-z0-9_]{0,63})\s*\}\}/g;

export interface ParsedForm {
  fields: FormField[];
  problems: string[];
}

/** Read a form.json. Problems are returned, not thrown, so a scan can report them all. */
export function parseForm(text: string): ParsedForm {
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^﻿/, ""));
  } catch (e) {
    return { fields: [], problems: [`invalid JSON (${(e as Error).message})`] };
  }
  const list = Array.isArray(raw) ? raw : (raw as { fields?: unknown } | null)?.fields;
  if (!Array.isArray(list)) return { fields: [], problems: ['expected { "fields": [ ... ] }'] };

  const fields: FormField[] = [];
  const problems: string[] = [];
  const seen = new Set<string>();
  list.forEach((f: any, i: number) => {
    const at = `field ${i + 1}`;
    if (f == null || typeof f !== "object") return problems.push(`${at}: expected an object`);
    const key = String(f.key ?? "");
    if (!KEY.test(key)) return problems.push(`${at}: "key" must be lowercase letters, digits and underscores, starting with a letter`);
    if (seen.has(key)) return problems.push(`${at}: duplicate key "${key}"`);
    seen.add(key);
    if (typeof f.question !== "string" || !f.question.trim()) return problems.push(`${key}: needs a "question"`);
    const type = (f.type ?? "string") as FieldType;
    if (!TYPES.includes(type)) return problems.push(`${key}: "type" must be one of ${TYPES.join(", ")}`);
    const field: FormField = { key, question: f.question.trim(), type, required: f.required !== false };
    if (typeof f.help === "string" && f.help.trim()) field.help = f.help.trim();
    if (type === "choice") {
      if (!Array.isArray(f.options) || !f.options.length || !f.options.every((o: unknown) => typeof o === "string" && o)) {
        return problems.push(`${key}: a choice needs "options", a list of strings`);
      }
      field.options = f.options;
    }
    if (f.default !== undefined && f.default !== null) {
      const d = normalizeAnswer(field, typeof f.default === "boolean" ? String(f.default) : String(f.default), { expandHome: false });
      if ("error" in d) return problems.push(`${key}: default ${d.error}`);
      field.default = d.value;
    }
    fields.push(field);
  });
  return { fields, problems };
}

/** Placeholder keys used in a text. */
export function placeholders(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(PLACEHOLDER)) out.add(m[1]);
  return out;
}

/** Problems between a form and the files it fills: unused fields, and placeholders with no field. */
export function checkFormUsage(fields: FormField[], texts: string[]): { problems: string[]; warnings: string[] } {
  const used = new Set<string>();
  for (const t of texts) for (const k of placeholders(t)) used.add(k);
  const declared = new Set(fields.map((f) => f.key));
  const problems = fields.filter((f) => !used.has(f.key)).map((f) => `form field "${f.key}" isn't used as {{${f.key}}} in any file`);
  const warnings = [...used].filter((k) => !declared.has(k)).map((k) => `{{${k}}} has no field in form.json and will be left as is`);
  return { problems, warnings };
}

const TRUE = new Set(["true", "yes", "y", "on", "1"]);
const FALSE = new Set(["false", "no", "n", "off", "0"]);

export function expandHome(p: string): string {
  if (p === "~") return homedir().replace(/\\/g, "/");
  if (p.startsWith("~/") || p.startsWith("~\\")) return homedir().replace(/\\/g, "/") + "/" + p.slice(2);
  return p;
}

/** Check and normalize one answer. Booleans become "true"/"false", choices the matching option's spelling (or the text as typed), paths lose `~`. */
export function normalizeAnswer(field: FormField, raw: string, opts: { expandHome?: boolean } = {}): { value: string } | { error: string } {
  const v = raw.trim();
  if (!v) return field.required ? { error: "can't be empty" } : { value: "" };
  switch (field.type) {
    case "boolean": {
      const l = v.toLowerCase();
      if (TRUE.has(l)) return { value: "true" };
      if (FALSE.has(l)) return { value: "false" };
      return { error: `must be yes or no, got "${v}"` };
    }
    case "choice": {
      // The options are suggestions: a match takes the option's spelling, anything else is kept as typed.
      const hit = field.options!.find((o) => o.toLowerCase() === v.toLowerCase());
      return { value: hit ?? v };
    }
    case "path": {
      const p = opts.expandHome === false ? v : expandHome(v);
      if (opts.expandHome !== false && !isAbsolute(p) && !/^[a-z]:[\\/]/i.test(p) && !p.startsWith("/")) {
        return { error: `must be a full path (or start with ~), got "${v}"` };
      }
      return { value: p };
    }
    default:
      return { value: v };
  }
}

/** Fill `{{key}}` placeholders for the given fields. Unknown placeholders are left alone. */
export function renderText(text: string, values: Record<string, string>): string {
  return text.replace(PLACEHOLDER, (whole, key: string) => (Object.prototype.hasOwnProperty.call(values, key) ? values[key] : whole));
}

/** True when bytes look like text we can safely fill in. */
export function isText(bytes: Uint8Array): boolean {
  if (bytes.includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

/** Questions that have no answer yet. */
export function missingFields(fields: FormField[], answers: Record<string, string> | undefined): FormField[] {
  return fields.filter((f) => answers?.[f.key] === undefined);
}
