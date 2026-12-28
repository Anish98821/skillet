import { existsSync, statSync } from "node:fs";
import { mkdir, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { parseRepo, repoString } from "./github.js";
import { isProjectId } from "./layout.js";

/** File at a product repo's root naming its project in the org skills repo. Committed. */
export const PROJECT_FILE = ".skillet";
/** Installed skills live here, per project, and are git-ignored. */
export const SKILLS_DIR = join(".claude", "skills");
export const LOCK_FILE = ".skillet-lock.json";
export const GITIGNORE = ".gitignore";

export interface ProjectFile {
  /** Org skills repo, `owner/repo`. */
  repo: string;
  project: string;
  /** Branch to read; the repo's default branch when missing. */
  ref?: string;
}

export interface Project extends ProjectFile {
  /** Folder holding the .skillet file. */
  root: string;
}

export class ProjectError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
  }
}

export function parseProjectFile(text: string, where = PROJECT_FILE): ProjectFile {
  let raw: any;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new ProjectError(`${where}: invalid JSON (${(e as Error).message})`, "bad_project_file");
  }
  if (!raw || typeof raw.project !== "string" || !isProjectId(raw.project)) {
    throw new ProjectError(`${where}: "project" must be lowercase letters, digits and hyphens`, "bad_project_file");
  }
  if (typeof raw.repo !== "string") throw new ProjectError(`${where}: "repo" must be owner/repo`, "bad_project_file");
  const out: ProjectFile = { repo: repoString(parseRepo(raw.repo)), project: raw.project };
  if (typeof raw.ref === "string" && raw.ref) out.ref = raw.ref;
  return out;
}

/** Find the nearest .skillet walking up from `from`. */
export async function findProject(from = process.cwd()): Promise<Project | null> {
  let dir = resolve(from);
  for (;;) {
    const p = join(dir, PROJECT_FILE);
    // Only a file counts: ~/.skillet is skillet's own folder of answers and settings.
    if (existsSync(p) && statSync(p).isFile()) return { ...parseProjectFile(await readFile(p, "utf8"), p), root: dir };
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

export async function writeProjectFile(root: string, pf: ProjectFile): Promise<void> {
  await writeFile(join(root, PROJECT_FILE), JSON.stringify(pf, null, 2) + "\n");
}

export const skillsRoot = (projectRoot: string) => join(projectRoot, SKILLS_DIR);

// ---- lockfile ----

export interface LockEntry {
  id: string;
  stage: string;
  /** Tree sha of the folder it was installed from. */
  sha: string | null;
  /** Hash of the answers it was rendered with. */
  valuesHash: string;
  installedAt: string;
}

export interface Lock {
  version: 1;
  repo: string;
  project: string;
  /** Installed skills by folder name. */
  skills: Record<string, LockEntry>;
  /** Proposal skills this person is trying, by id. */
  tried: string[];
  /** Recommended skills this person skips in this project, by id. */
  optOut: string[];
  /** Whether skillet created .claude/skills/.gitignore (and so ignores it too). */
  ownsGitignore?: boolean;
}

export function emptyLock(repo: string, project: string): Lock {
  return { version: 1, repo, project, skills: {}, tried: [], optOut: [] };
}

export async function readLock(projectRoot: string, repo: string, project: string): Promise<Lock> {
  return readLockIn(skillsRoot(projectRoot), repo, project);
}

/** Read the lock in a skills folder: a project's .claude/skills, or the user's ~/.claude/skills. */
export async function readLockIn(dir: string, repo: string, project: string): Promise<Lock> {
  try {
    const raw = JSON.parse(await readFile(join(dir, LOCK_FILE), "utf8")) as Lock;
    if (raw.version !== 1) return emptyLock(repo, project);
    // A different repo or project means none of the old entries apply, but keep them so sync can remove them.
    return { ...emptyLock(repo, project), ...raw, repo, project, tried: raw.repo === repo && raw.project === project ? raw.tried ?? [] : [], optOut: raw.repo === repo && raw.project === project ? raw.optOut ?? [] : [] };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return emptyLock(repo, project);
    throw e;
  }
}

export async function writeLock(projectRoot: string, lock: Lock): Promise<void> {
  return writeLockIn(skillsRoot(projectRoot), lock);
}

export async function writeLockIn(dir: string, lock: Lock): Promise<void> {
  await mkdir(dir, { recursive: true });
  const sorted: Lock = {
    ...lock,
    skills: Object.fromEntries(Object.entries(lock.skills).sort(([a], [b]) => a.localeCompare(b))),
    tried: [...new Set(lock.tried)].sort(),
    optOut: [...new Set(lock.optOut)].sort(),
  };
  await writeFile(join(dir, LOCK_FILE), JSON.stringify(sorted, null, 2) + "\n");
}

// ---- .gitignore ----

const BEGIN = "# >>> skillet: installed skills, managed by `skillet sync`";
const END = "# <<< skillet";

/** The managed block for a skills folder's .gitignore. */
export function gitignoreBlock(names: string[], ignoreSelf: boolean): string {
  const lines = [BEGIN];
  if (ignoreSelf) lines.push(`/${GITIGNORE}`);
  lines.push(`/${LOCK_FILE}`, "/.*.tmp-*/");
  for (const n of [...names].sort()) lines.push(`/${n}/`);
  lines.push(END);
  return lines.join("\n");
}

/** Replace the managed block in a .gitignore's text, or add it. */
export function updateGitignore(existing: string | null, block: string): string {
  if (existing == null || !existing.trim()) return block + "\n";
  const eol = existing.includes("\r\n") ? "\r\n" : "\n";
  const start = existing.indexOf(BEGIN);
  const end = existing.indexOf(END);
  if (start >= 0 && end > start) {
    return existing.slice(0, start) + block.replace(/\n/g, eol) + existing.slice(end + END.length);
  }
  return existing.replace(/\s*$/, "") + eol + eol + block.replace(/\n/g, eol) + eol;
}

/**
 * Keep installed skills out of git. Writes a managed block into .claude/skills/.gitignore,
 * so the repo's own committed skills in that folder are untouched.
 */
export async function syncGitignore(projectRoot: string, lock: Lock): Promise<void> {
  return syncGitignoreIn(skillsRoot(projectRoot), lock);
}

/** syncGitignore for any skills folder. */
export async function syncGitignoreIn(dir: string, lock: Lock): Promise<void> {
  await mkdir(dir, { recursive: true });
  const p = join(dir, GITIGNORE);
  const existing = existsSync(p) ? await readFile(p, "utf8") : null;
  if (lock.ownsGitignore === undefined) {
    // Ours if it doesn't exist yet, or if an earlier run already wrote it that way.
    lock.ownsGitignore = existing == null || existing.startsWith(`${BEGIN}\n/${GITIGNORE}`) || existing.startsWith(`${BEGIN}\r\n/${GITIGNORE}`);
  }
  const next = updateGitignore(existing, gitignoreBlock(Object.keys(lock.skills), lock.ownsGitignore));
  if (next !== existing) await writeFile(p, next);
}

/**
 * Remove what skillet put in a skills folder it no longer installs into: the skills in its lock, the
 * lock, and its .gitignore block. Everything else in the folder stays. Returns the skill names removed.
 */
export async function clearFolder(dir: string, lock: Lock): Promise<string[]> {
  const names = Object.keys(lock.skills);
  for (const n of names) await rm(join(dir, n), { recursive: true, force: true });
  const p = join(dir, GITIGNORE);
  const text = existsSync(p) ? await readFile(p, "utf8") : null;
  const start = text?.indexOf(BEGIN) ?? -1;
  const end = text?.indexOf(END) ?? -1;
  if (text != null && start >= 0 && end > start) {
    const rest = (text.slice(0, start).trimEnd() + text.slice(end + END.length)).trim();
    if (rest) await writeFile(p, rest + (text.includes("\r\n") ? "\r\n" : "\n"));
    else await rm(p);
  }
  await rm(join(dir, LOCK_FILE), { force: true });
  // Only goes if nothing else is in there.
  await rmdir(dir).then(() => rmdir(dirname(dir))).catch(() => undefined);
  return names;
}
