import { isStage, ORG_SCOPE, type Scope, type Stage } from "./types.js";

export const ORG_DIR = "org";
export const PROJECTS_DIR = "projects";
export const SKILL_FILE = "SKILL.md";
export const FORM_FILE = "form.json";

export const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const MAX_PROJECT = 64;

export function isProjectId(s: string): boolean {
  return KEBAB.test(s) && s.length <= MAX_PROJECT && s !== ORG_SCOPE;
}

/** Where a repo path sits in the skills layout. */
export type Location =
  | { kind: "skill"; scope: Scope; stage: Stage; name: string; dir: string; id: string }
  /** Under org/ or projects/ but not inside a skill folder. `message` says why. */
  | { kind: "misplaced"; message: string }
  /** A README.md describing org/ or a project, or a .gitkeep. */
  | { kind: "readme" }
  /** Anything else: repo config, workflows, generated files. */
  | { kind: "repo" };

const WHERE = "skills go in org/<stage>/<skill>/ or projects/<project>/<stage>/<skill>/";

export function locate(path: string): Location {
  const parts = path.split("/");
  // Placeholders that keep empty stage folders in git.
  if ((parts[0] === ORG_DIR || parts[0] === PROJECTS_DIR) && parts[parts.length - 1] === ".gitkeep" && parts.length <= 4) return { kind: "readme" };
  if (parts[0] === ORG_DIR) {
    if (parts.length === 2 && parts[1] === "README.md") return { kind: "readme" };
    if (!isStage(parts[1] ?? "")) return { kind: "misplaced", message: `"${parts[1]}" is not a stage (proposal, recommended, mandated); ${WHERE}` };
    if (parts.length < 4) return { kind: "misplaced", message: WHERE };
    const stage = parts[1] as Stage;
    return { kind: "skill", scope: ORG_SCOPE, stage, name: parts[2], dir: parts.slice(0, 3).join("/"), id: `${ORG_SCOPE}/${parts[2]}` };
  }
  if (parts[0] === PROJECTS_DIR) {
    if (parts.length === 2 && parts[1] === "README.md") return { kind: "readme" };
    const project = parts[1] ?? "";
    if (!isProjectId(project)) return { kind: "misplaced", message: `project folder "${project}" must be lowercase letters, digits and hyphens, and not "org"` };
    if (parts.length === 3 && parts[2] === "README.md") return { kind: "readme" };
    if (!isStage(parts[2] ?? "")) return { kind: "misplaced", message: `"${parts[2]}" is not a stage (proposal, recommended, mandated); ${WHERE}` };
    if (parts.length < 5) return { kind: "misplaced", message: WHERE };
    const stage = parts[2] as Stage;
    return { kind: "skill", scope: project, stage, name: parts[3], dir: parts.slice(0, 4).join("/"), id: `${project}/${parts[3]}` };
  }
  return { kind: "repo" };
}

/** Repo folder for a skill. */
export function skillDir(scope: Scope, stage: Stage, name: string): string {
  return scope === ORG_SCOPE ? `${ORG_DIR}/${stage}/${name}` : `${PROJECTS_DIR}/${scope}/${stage}/${name}`;
}

export function splitId(id: string): { scope: Scope; name: string } {
  const i = id.indexOf("/");
  if (i <= 0 || i === id.length - 1) throw new Error(`expected <scope>/<skill>, got "${id}"`);
  return { scope: id.slice(0, i), name: id.slice(i + 1) };
}

/** Paths that only admins may change: anything in recommended/ or mandated/, and repo files. */
export function isProtectedPath(path: string): boolean {
  const loc = locate(path);
  if (loc.kind === "skill") return loc.stage !== "proposal";
  return loc.kind !== "readme";
}
