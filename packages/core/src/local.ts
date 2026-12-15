import { readdir, readFile, stat } from "node:fs/promises";
import { basename, join, relative, resolve, sep } from "node:path";
import { withAuthor } from "./frontmatter.js";
import { LOCK_FILE } from "./project.js";
import { skillDir, SKILL_FILE } from "./layout.js";
import { scanSkill } from "./scan.js";
import type { Problem, SkillRecord, SkilletConfig, Scope, Stage } from "./types.js";

const SKIP = new Set([".git", "node_modules", ".DS_Store", LOCK_FILE, ".skillet-self.json"]);

export interface LocalSkill {
  name: string;
  record: SkillRecord;
  /** Files relative to the skill folder. */
  files: { rel: string; content: Uint8Array }[];
  warnings: Problem[];
}

export class LocalSkillError extends Error {
  constructor(message: string, readonly problems: Problem[]) {
    super(message);
  }
}

async function walk(root: string): Promise<{ rel: string; content: Uint8Array }[]> {
  const files: { rel: string; content: Uint8Array }[] = [];
  const go = async (d: string) => {
    for (const e of await readdir(d, { withFileTypes: true })) {
      if (SKIP.has(e.name)) continue;
      const p = join(d, e.name);
      if (e.isDirectory()) await go(p);
      else if (e.isFile()) files.push({ rel: relative(root, p).split(sep).join("/"), content: await readFile(p) });
    }
  };
  await go(root);
  return files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
}

/**
 * Read a skill folder from disk and check it exactly as the repo check will, as if it sat at
 * `<scope>/<stage>/<name>/`. Throws LocalSkillError listing every problem.
 */
export async function readLocalSkill(dir: string, cfg: SkilletConfig, scope: Scope, stage: Stage = "proposal"): Promise<LocalSkill> {
  const root = resolve(dir);
  if (!(await stat(root).catch(() => null))?.isDirectory()) throw new LocalSkillError(`${dir} is not a folder`, []);
  const name = basename(root);
  const files = await walk(root);
  const at = skillDir(scope, stage, name);
  const byPath = new Map(files.map((f) => [`${at}/${f.rel}`, f.content]));
  const { skill, problems } = await scanSkill(
    { scope, stage, name, id: `${scope}/${name}`, dir: at, files: files.map((f) => ({ path: `${at}/${f.rel}`, size: f.content.byteLength })) },
    async (p) => byPath.get(p)!,
    cfg,
  );
  const errors = problems.filter((p) => !p.warning);
  if (!skill || errors.length) {
    const list = errors.map((p) => `${p.path.replace(at, dir)}: ${p.message}`);
    throw new LocalSkillError(`${dir} isn't ready:\n  ${list.join("\n  ")}`, errors);
  }
  return { name, record: skill, files, warnings: problems.filter((p) => p.warning) };
}

/** The skill's files with `metadata.author` set in SKILL.md. */
export function stampAuthor(files: LocalSkill["files"], login: string): LocalSkill["files"] {
  return files.map((f) => (f.rel === SKILL_FILE ? { rel: f.rel, content: new TextEncoder().encode(withAuthor(new TextDecoder().decode(f.content), login)) } : f));
}
