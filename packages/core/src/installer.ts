import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile, rename } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { parseSkillMd } from "./frontmatter.js";
import type { SkillFile } from "./remote.js";

/** File written into each installed skill folder so we know where it came from. */
export const PROVENANCE_FILE = ".skill-commons.json";

export type Scope = "user" | "project";

export interface Provenance {
  repo: string;
  id: string;
  /** Tree sha of the skill folder it was installed from. */
  sha: string;
  installedAt: string;
}

export interface InstalledSkill {
  name: string;
  scope: Scope;
  dir: string;
  description: string;
  provenance: Provenance | null;
}

export function skillsRoot(scope: Scope, projectDir = process.cwd()): string {
  return scope === "user" ? join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), "skills") : join(projectDir, ".claude", "skills");
}

async function readProvenance(dir: string): Promise<Provenance | null> {
  try {
    return JSON.parse(await readFile(join(dir, PROVENANCE_FILE), "utf8")) as Provenance;
  } catch {
    return null;
  }
}

export async function listInstalled(scope: Scope, projectDir?: string): Promise<InstalledSkill[]> {
  const root = skillsRoot(scope, projectDir);
  if (!existsSync(root)) return [];
  const out: InstalledSkill[] = [];
  for (const d of await readdir(root, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    const dir = join(root, d.name);
    let description = "";
    try {
      description = String(parseSkillMd(await readFile(join(dir, "SKILL.md"), "utf8")).frontmatter.description ?? "");
    } catch {
      continue;
    }
    out.push({ name: d.name, scope, dir, description, provenance: await readProvenance(dir) });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export class InstallConflict extends Error {}

/**
 * Write a skill into `<root>/<name>/`, replacing an earlier install of the same skill.
 * Refuses to overwrite a folder that is not ours, or ours but a different skill, unless `force`.
 */
export async function installSkill(
  scope: Scope,
  name: string,
  files: SkillFile[],
  prov: Omit<Provenance, "installedAt">,
  opts: { projectDir?: string; force?: boolean } = {},
): Promise<string> {
  const root = skillsRoot(scope, opts.projectDir);
  const dir = join(root, name);
  if (existsSync(dir) && !opts.force) {
    const existing = await readProvenance(dir);
    if (!existing) throw new InstallConflict(`${dir} already exists and was not installed by skill-commons`);
    if (existing.id !== prov.id || existing.repo !== prov.repo) {
      throw new InstallConflict(`${dir} holds ${existing.id} from ${existing.repo}`);
    }
  }
  await mkdir(root, { recursive: true });
  const tmp = join(root, `.${name}.tmp-${process.pid}`);
  await rm(tmp, { recursive: true, force: true });
  const base = resolve(tmp) + sep;
  for (const f of files) {
    const target = resolve(tmp, f.rel);
    if (!target.startsWith(base)) throw new Error(`refusing to write outside the skill folder: ${f.rel}`);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, f.content);
  }
  const full: Provenance = { ...prov, installedAt: new Date().toISOString() };
  await writeFile(join(tmp, PROVENANCE_FILE), JSON.stringify(full, null, 2) + "\n");
  await rm(dir, { recursive: true, force: true });
  await rename(tmp, dir);
  return dir;
}

/** Remove an installed skill. Only removes folders skill-commons installed, unless `force`. */
export async function removeSkill(scope: Scope, name: string, opts: { projectDir?: string; force?: boolean } = {}): Promise<boolean> {
  const dir = join(skillsRoot(scope, opts.projectDir), name);
  if (!existsSync(dir)) return false;
  if (!opts.force && !(await readProvenance(dir))) {
    throw new InstallConflict(`${dir} was not installed by skill-commons; pass force to remove it anyway`);
  }
  await rm(dir, { recursive: true, force: true });
  return true;
}
