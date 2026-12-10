import { readdir, readFile, stat } from "node:fs/promises";
import { basename, join, relative, resolve, sep } from "node:path";
import { checkFrontmatter, parseSkillMd } from "./frontmatter.js";
import { PROVENANCE_FILE } from "./installer.js";
import type { NewFile } from "./github.js";
import type { CommonsConfig } from "./types.js";
import { COMMUNITY_DIR } from "./scan.js";

const SKIP = new Set([".git", "node_modules", ".DS_Store", PROVENANCE_FILE]);

export interface LocalSkill {
  name: string;
  description: string;
  files: { rel: string; content: Uint8Array }[];
}

/** Read a skill folder from disk and check it the same way the commons does. */
export async function readLocalSkill(dir: string, cfg?: CommonsConfig): Promise<LocalSkill> {
  const root = resolve(dir);
  const name = basename(root);
  const files: LocalSkill["files"] = [];
  const walk = async (d: string) => {
    for (const e of await readdir(d, { withFileTypes: true })) {
      if (SKIP.has(e.name)) continue;
      const p = join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else if (e.isFile()) files.push({ rel: relative(root, p).split(sep).join("/"), content: await readFile(p) });
    }
  };
  if (!(await stat(root)).isDirectory()) throw new Error(`${dir} is not a folder`);
  await walk(root);
  const md = files.find((f) => f.rel === "SKILL.md");
  if (!md) throw new Error(`${dir} has no SKILL.md`);
  const { frontmatter } = parseSkillMd(Buffer.from(md.content).toString("utf8"));
  const problems = checkFrontmatter(frontmatter, name);
  if (cfg) {
    if (files.length > cfg.limits.maxFilesPerSkill) problems.push(`has ${files.length} files, the limit is ${cfg.limits.maxFilesPerSkill}`);
    const bytes = files.reduce((n, f) => n + f.content.byteLength, 0);
    if (bytes > cfg.limits.maxBytesPerSkill) problems.push(`is ${bytes} bytes, the limit is ${cfg.limits.maxBytesPerSkill}`);
  }
  if (problems.length) throw new Error(`${dir}:\n  ${problems.join("\n  ")}`);
  return { name, description: String(frontmatter.description).trim(), files: files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0)) };
}

/** Repo files for publishing a local skill under `skills/<login>/<name>/`, plus stale files to delete. */
export function publishPlan(skill: LocalSkill, login: string, existingPaths: string[]): { dir: string; files: NewFile[]; remove: string[] } {
  const dir = `${COMMUNITY_DIR}/${login}/${skill.name}`;
  const files = skill.files.map((f) => ({ path: `${dir}/${f.rel}`, content: f.content }));
  const keep = new Set(files.map((f) => f.path));
  const remove = existingPaths.filter((p) => p.startsWith(dir + "/") && !keep.has(p));
  return { dir, files, remove };
}
