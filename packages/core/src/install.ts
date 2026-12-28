import { existsSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { isText, renderText } from "./form.js";
import type { Lock } from "./project.js";
import { skillsRoot } from "./project.js";
import type { SkillFile } from "./remote.js";

export class InstallConflict extends Error {}

/** Fill placeholders in every text file. Binary files pass through. */
export function renderFiles(files: SkillFile[], values: Record<string, string>): SkillFile[] {
  if (!Object.keys(values).length) return files;
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  return files.map((f) => (isText(f.content) ? { rel: f.rel, content: enc.encode(renderText(dec.decode(f.content), values)) } : f));
}

/** Write files into `<root>/<name>/` through a temp folder, replacing what was there. */
async function writeFolder(root: string, name: string, files: SkillFile[]): Promise<string> {
  const dir = join(root, name);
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
  await rm(dir, { recursive: true, force: true });
  await rename(tmp, dir);
  return dir;
}

/**
 * Install a rendered skill into the project's .claude/skills/<name>/.
 * Refuses a folder skillet didn't install (the repo's own skill, say) unless `force`.
 */
export async function installSkill(projectRoot: string, lock: Lock, name: string, files: SkillFile[], opts: { force?: boolean } = {}): Promise<string> {
  return installSkillIn(skillsRoot(projectRoot), lock, name, files, { ...opts, label: `.claude/skills/${name}` });
}

/** installSkill for any skills folder; `label` is how the folder is named in a conflict. */
export async function installSkillIn(root: string, lock: Lock, name: string, files: SkillFile[], opts: { force?: boolean; label?: string } = {}): Promise<string> {
  if (existsSync(join(root, name)) && !lock.skills[name] && !opts.force) {
    throw new InstallConflict(`${opts.label ?? join(root, name)} already exists and wasn't installed by skillet`);
  }
  return writeFolder(root, name, files);
}

/** Remove an installed skill. Only touches folders in the lock. */
export async function uninstallSkill(projectRoot: string, lock: Lock, name: string): Promise<boolean> {
  return uninstallSkillIn(skillsRoot(projectRoot), lock, name);
}

export async function uninstallSkillIn(root: string, lock: Lock, name: string): Promise<boolean> {
  if (!lock.skills[name]) return false;
  await rm(join(root, name), { recursive: true, force: true });
  delete lock.skills[name];
  return true;
}

// ---- skillet's own skill ----

export const SELF_SKILL = "skillet";
const SELF_MARKER = ".skillet-self.json";

export function userSkillsRoot(): string {
  return join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), "skills");
}

/**
 * Put the bundled `skillet` skill in the user's skills folder, or refresh it when the CLI version changed.
 * Leaves alone a `skillet` folder the user made themselves. Returns the folder when it wrote something.
 */
export async function ensureSelfSkill(skillMd: string, version: string, root = userSkillsRoot()): Promise<string | null> {
  const dir = join(root, SELF_SKILL);
  const marker = join(dir, SELF_MARKER);
  if (existsSync(dir)) {
    if (!existsSync(marker)) return null;
    try {
      if (JSON.parse(await readFile(marker, "utf8")).version === version) return null;
    } catch {}
  }
  const enc = new TextEncoder();
  return writeFolder(root, SELF_SKILL, [
    { rel: "SKILL.md", content: enc.encode(skillMd) },
    { rel: SELF_MARKER, content: enc.encode(JSON.stringify({ version }) + "\n") },
  ]);
}

/** Take skillet's own skill out of a folder again. Leaves one the user made. */
export async function removeSelfSkill(root: string): Promise<boolean> {
  const dir = join(root, SELF_SKILL);
  if (!existsSync(join(dir, SELF_MARKER))) return false;
  await rm(dir, { recursive: true, force: true });
  return true;
}
