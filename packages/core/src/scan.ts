import { checkFrontmatter, parseSkillMd, SKILL_NAME } from "./frontmatter.js";
import type { CommonsConfig, Problem, SkillRecord } from "./types.js";

export const COMMUNITY_DIR = "skills";
export const ORG_DIR = "org";
export const SKILL_FILE = "SKILL.md";

export interface RepoFile {
  path: string;
  size: number;
}

export type ReadText = (path: string) => Promise<string>;

const LOGIN = /^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,38}$/i;

/** Where a repo path sits in the commons layout. */
export type Location =
  | { kind: "community"; author: string; skill: string; dir: string }
  | { kind: "org"; skill: string; dir: string }
  | { kind: "other" };

export function locate(path: string): Location {
  const parts = path.split("/");
  if (parts[0] === COMMUNITY_DIR && parts.length >= 4) {
    return { kind: "community", author: parts[1], skill: parts[2], dir: parts.slice(0, 3).join("/") };
  }
  if (parts[0] === ORG_DIR && parts.length >= 3) {
    return { kind: "org", skill: parts[1], dir: parts.slice(0, 2).join("/") };
  }
  return { kind: "other" };
}

export function skillId(loc: Exclude<Location, { kind: "other" }>): string {
  return loc.kind === "org" ? `org/${loc.skill}` : `${loc.author.toLowerCase()}/${loc.skill}`;
}

/** Folders in the commons layout that hold skill files, with their files. */
export function groupSkillDirs(files: RepoFile[]): Map<string, { loc: Exclude<Location, { kind: "other" }>; files: RepoFile[] }> {
  const dirs = new Map<string, { loc: Exclude<Location, { kind: "other" }>; files: RepoFile[] }>();
  for (const f of files) {
    const loc = locate(f.path);
    if (loc.kind === "other") continue;
    let entry = dirs.get(loc.dir);
    if (!entry) dirs.set(loc.dir, (entry = { loc, files: [] }));
    entry.files.push(f);
  }
  return dirs;
}

export interface ScanResult {
  skills: SkillRecord[];
  problems: Problem[];
}

/** Read every skill in a commons repo. Invalid skills are reported and left out. */
export async function scanRepo(files: RepoFile[], read: ReadText, cfg: CommonsConfig): Promise<ScanResult> {
  const skills: SkillRecord[] = [];
  const problems: Problem[] = [];
  const dirs = groupSkillDirs(files);

  for (const [dir, { loc, files: skillFiles }] of [...dirs].sort(([a], [b]) => a.localeCompare(b))) {
    const bad = (message: string) => problems.push({ path: dir, message });
    if (loc.kind === "community" && !LOGIN.test(loc.author)) {
      bad(`"${loc.author}" is not a valid GitHub login`);
      continue;
    }
    if (!SKILL_NAME.test(loc.skill)) {
      bad(`folder "${loc.skill}" must be lowercase letters, digits and hyphens`);
      continue;
    }
    const skillMd = skillFiles.find((f) => f.path === `${dir}/${SKILL_FILE}`);
    if (!skillMd) {
      bad(`missing ${SKILL_FILE}`);
      continue;
    }
    if (skillFiles.length > cfg.limits.maxFilesPerSkill) {
      bad(`has ${skillFiles.length} files, the limit is ${cfg.limits.maxFilesPerSkill}`);
      continue;
    }
    const bytes = skillFiles.reduce((n, f) => n + f.size, 0);
    if (bytes > cfg.limits.maxBytesPerSkill) {
      bad(`is ${bytes} bytes, the limit is ${cfg.limits.maxBytesPerSkill}`);
      continue;
    }
    let fm: Record<string, unknown>;
    try {
      fm = parseSkillMd(await read(skillMd.path)).frontmatter;
    } catch (e) {
      problems.push({ path: skillMd.path, message: (e as Error).message });
      continue;
    }
    const fmProblems = checkFrontmatter(fm, loc.skill);
    if (fmProblems.length) {
      for (const message of fmProblems) problems.push({ path: skillMd.path, message });
      continue;
    }
    skills.push({
      id: skillId(loc),
      tier: loc.kind,
      author: loc.kind === "org" ? "org" : loc.author.toLowerCase(),
      name: loc.skill,
      description: String(fm.description).trim(),
      path: dir,
      files: skillFiles.map((f) => f.path).sort(),
      frontmatter: fm,
    });
  }
  return { skills, problems };
}
