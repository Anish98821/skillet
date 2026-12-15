import { parse as parseYaml, parseDocument } from "yaml";

export interface SkillDoc {
  frontmatter: Record<string, unknown>;
  body: string;
}

const FENCE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

/** Split a SKILL.md into YAML frontmatter and body. Throws on a missing or broken header. */
export function parseSkillMd(text: string): SkillDoc {
  const src = text.replace(/^﻿/, "");
  const m = FENCE.exec(src);
  if (!m) throw new Error("missing YAML frontmatter (--- ... ---)");
  let data: unknown;
  try {
    data = parseYaml(m[1]);
  } catch (e) {
    throw new Error(`invalid YAML frontmatter: ${(e as Error).message.split("\n")[0]}`);
  }
  if (data == null || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("frontmatter must be a YAML mapping");
  }
  return { frontmatter: data as Record<string, unknown>, body: m[2] };
}

export const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const MAX_NAME = 64;
export const MAX_DESCRIPTION = 1024;

/** Problems with a skill's frontmatter, given the folder name it lives in. */
export function checkFrontmatter(fm: Record<string, unknown>, folder: string): string[] {
  const out: string[] = [];
  const name = fm.name;
  const desc = fm.description;
  if (typeof name !== "string" || !name) out.push('frontmatter needs a "name"');
  else {
    if (!SKILL_NAME.test(name) || name.length > MAX_NAME) {
      out.push(`name "${name}" must be lowercase letters, digits and hyphens (max ${MAX_NAME})`);
    }
    if (name !== folder) out.push(`name "${name}" must match its folder "${folder}"`);
  }
  if (typeof desc !== "string" || !desc.trim()) out.push('frontmatter needs a "description"');
  else if (desc.length > MAX_DESCRIPTION) out.push(`description is over ${MAX_DESCRIPTION} characters`);
  return out;
}

/** `metadata.author` from a skill's frontmatter, lowercased, or null. */
export function skillAuthor(fm: Record<string, unknown>): string | null {
  const meta = fm.metadata;
  if (meta == null || typeof meta !== "object" || Array.isArray(meta)) return null;
  const a = (meta as Record<string, unknown>).author;
  return typeof a === "string" && a.trim() ? a.trim().toLowerCase() : null;
}

/** Set `metadata.author` in a SKILL.md, keeping the rest of the file as written. */
export function withAuthor(text: string, login: string): string {
  const src = text.replace(/^\uFEFF/, "");
  const m = FENCE.exec(src);
  if (!m) throw new Error("missing YAML frontmatter (--- ... ---)");
  const doc = parseDocument(m[1]);
  doc.setIn(["metadata", "author"], login);
  const eol = src.includes("\r\n") ? "\r\n" : "\n";
  const yaml = String(doc).replace(/\n$/, "").replace(/\r?\n/g, eol);
  return `---${eol}${yaml}${eol}---${eol}${m[2]}`;
}
