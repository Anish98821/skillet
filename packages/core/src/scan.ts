import { checkFrontmatter, parseSkillMd, skillAuthor, SKILL_NAME } from "./frontmatter.js";
import { checkFormUsage, isText, parseForm } from "./form.js";
import { FORM_FILE, locate, SKILL_FILE } from "./layout.js";
import type { FormField, Problem, SkillRecord, SkilletConfig, Scope, Stage } from "./types.js";

export interface RepoFile {
  path: string;
  size: number;
}

export type ReadBytes = (path: string) => Promise<Uint8Array>;

export interface SkillDirInfo {
  scope: Scope;
  stage: Stage;
  name: string;
  id: string;
  dir: string;
  files: RepoFile[];
}

/** Skill folders in the layout, with their files. */
export function groupSkillDirs(files: RepoFile[]): Map<string, SkillDirInfo> {
  const dirs = new Map<string, SkillDirInfo>();
  for (const f of files) {
    const loc = locate(f.path);
    if (loc.kind !== "skill") continue;
    let entry = dirs.get(loc.dir);
    if (!entry) dirs.set(loc.dir, (entry = { scope: loc.scope, stage: loc.stage, name: loc.name, id: loc.id, dir: loc.dir, files: [] }));
    entry.files.push(f);
  }
  return dirs;
}

const decode = (b: Uint8Array) => new TextDecoder().decode(b);

/**
 * Read one skill folder. Returns the record, or null with problems when it is invalid.
 * Warnings may come back alongside a valid record.
 */
export async function scanSkill(info: SkillDirInfo, read: ReadBytes, cfg: SkilletConfig, sha: string | null = null): Promise<{ skill: SkillRecord | null; problems: Problem[] }> {
  const problems: Problem[] = [];
  const bad = (message: string, path = info.dir) => {
    problems.push({ path, message });
    return { skill: null, problems };
  };
  if (!SKILL_NAME.test(info.name)) return bad(`folder "${info.name}" must be lowercase letters, digits and hyphens`);
  const skillMd = info.files.find((f) => f.path === `${info.dir}/${SKILL_FILE}`);
  if (!skillMd) return bad(`missing ${SKILL_FILE}`);
  if (info.files.length > cfg.limits.maxFilesPerSkill) return bad(`has ${info.files.length} files, the limit is ${cfg.limits.maxFilesPerSkill}`);
  const bytes = info.files.reduce((n, f) => n + f.size, 0);
  if (bytes > cfg.limits.maxBytesPerSkill) return bad(`is ${bytes} bytes, the limit is ${cfg.limits.maxBytesPerSkill}`);

  let fm: Record<string, unknown>;
  try {
    fm = parseSkillMd(decode(await read(skillMd.path))).frontmatter;
  } catch (e) {
    return bad((e as Error).message, skillMd.path);
  }
  const fmProblems = checkFrontmatter(fm, info.name);
  if (fmProblems.length) {
    for (const message of fmProblems) problems.push({ path: skillMd.path, message });
    return { skill: null, problems };
  }

  let form: FormField[] = [];
  const formFile = info.files.find((f) => f.path === `${info.dir}/${FORM_FILE}`);
  if (formFile) {
    const parsed = parseForm(decode(await read(formFile.path)));
    if (parsed.problems.length) {
      for (const message of parsed.problems) problems.push({ path: formFile.path, message });
      return { skill: null, problems };
    }
    form = parsed.fields;
  }
  // Placeholders can sit in any text file, so read them all when there is something to check.
  const texts: string[] = [];
  for (const f of info.files) {
    if (f.path === formFile?.path) continue;
    const b = await read(f.path);
    if (isText(b)) texts.push(decode(b));
  }
  const usage = checkFormUsage(form, texts);
  if (usage.problems.length) {
    for (const message of usage.problems) problems.push({ path: formFile?.path ?? info.dir, message });
    return { skill: null, problems };
  }
  for (const message of usage.warnings) problems.push({ path: info.dir, message, warning: true });

  return {
    skill: {
      id: info.id,
      scope: info.scope,
      name: info.name,
      stage: info.stage,
      description: String(fm.description).trim(),
      author: skillAuthor(fm),
      path: info.dir,
      sha,
      files: info.files.map((f) => f.path).sort(),
      form,
    },
    problems,
  };
}

export interface ScanResult {
  skills: SkillRecord[];
  problems: Problem[];
}

/** Read every skill in the repo. Invalid skills are reported and left out. */
export async function scanRepo(files: RepoFile[], read: ReadBytes, cfg: SkilletConfig, dirShas?: Map<string, string>): Promise<ScanResult> {
  const skills: SkillRecord[] = [];
  const problems: Problem[] = [];
  const dirs = [...groupSkillDirs(files).values()].sort((a, b) => a.dir.localeCompare(b.dir));

  // A name can only be used once per scope, whatever the stage.
  const byId = new Map<string, SkillDirInfo[]>();
  for (const d of dirs) byId.set(d.id, [...(byId.get(d.id) ?? []), d]);
  const clash = new Set<string>();
  for (const [id, list] of byId) {
    if (list.length < 2) continue;
    for (const d of list) {
      clash.add(d.dir);
      problems.push({ path: d.dir, message: `${id} is in more than one stage (${list.map((x) => x.stage).join(", ")}); keep one` });
    }
  }

  for (const info of dirs) {
    if (clash.has(info.dir)) continue;
    const r = await scanSkill(info, read, cfg, dirShas?.get(info.dir) ?? null);
    problems.push(...r.problems);
    if (r.skill) skills.push(r.skill);
  }
  return { skills, problems };
}

/** Project ids with a folder under projects/, from repo paths. */
export function projectsIn(paths: string[]): string[] {
  const out = new Set<string>();
  for (const p of paths) {
    const parts = p.split("/");
    if (parts[0] === "projects" && parts.length >= 3) out.add(parts[1]);
  }
  return [...out].sort();
}
