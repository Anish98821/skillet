import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { parseRepo } from "./github.js";
import type { FormField } from "./types.js";

/** Answers for one project: skill id → key → value. */
export type ProjectValues = Record<string, Record<string, string>>;

export function skilletHome(): string {
  return process.env.SKILLET_HOME ?? join(homedir(), ".skillet");
}

/** `~/.skillet/values/<owner>/<repo>/<project>.json`. Personal, never in a repo. */
export function valuesPath(repo: string, project: string): string {
  const r = parseRepo(repo);
  return join(skilletHome(), "values", r.owner.toLowerCase(), r.repo.toLowerCase(), `${project}.json`);
}

export async function loadValues(repo: string, project: string): Promise<ProjectValues> {
  try {
    return JSON.parse(await readFile(valuesPath(repo, project), "utf8")) as ProjectValues;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw e;
  }
}

export async function saveValues(repo: string, project: string, values: ProjectValues): Promise<void> {
  const p = valuesPath(repo, project);
  await mkdir(dirname(p), { recursive: true });
  const sorted = Object.fromEntries(
    Object.entries(values)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([id, v]) => [id, Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))]),
  );
  await writeFile(p, JSON.stringify(sorted, null, 2) + "\n");
}

/**
 * Answers this person gave for the same skill in their other projects, newest file first.
 * Shown as a suggestion only; they still answer for this project.
 */
export async function answersElsewhere(repo: string, project: string, skillId: string): Promise<Record<string, string>> {
  const dir = dirname(valuesPath(repo, project));
  if (!existsSync(dir)) return {};
  const out: Record<string, string> = {};
  for (const f of (await readdir(dir)).filter((f) => f.endsWith(".json") && f !== `${project}.json`).sort()) {
    try {
      const v = (JSON.parse(await readFile(join(dir, f), "utf8")) as ProjectValues)[skillId];
      if (v) for (const [k, val] of Object.entries(v)) out[k] ??= val;
    } catch {}
  }
  return out;
}

/** Hash of the answers a skill was rendered with, so a changed answer re-renders it. */
export function valuesHash(fields: FormField[], answers: Record<string, string> | undefined): string {
  const used = fields.map((f) => [f.key, answers?.[f.key] ?? null]).sort(([a], [b]) => String(a).localeCompare(String(b)));
  return createHash("sha256").update(JSON.stringify(used)).digest("hex").slice(0, 16);
}
