import { isAdmin } from "./config.js";
import { isProtectedPath, locate } from "./layout.js";
import type { Problem, SkillRecord, SkilletConfig, Stage } from "./types.js";

/** What the base branch knows about a skill. */
export interface BaseSkill {
  id: string;
  stage: Stage;
  author: string | null;
}

export interface ChangeCheck {
  /** Problems that block the change. */
  problems: Problem[];
  warnings: Problem[];
  /** Skill ids the change touches. */
  touched: string[];
  /** Passes and only adds or edits the author's own proposals, so it can merge itself. */
  selfServe: boolean;
  /** Touches recommended/, mandated/ or repo files: an admin has to review it. */
  needsAdmin: boolean;
  /** Authors of other people's proposals this change edits, who should review it. */
  reviewers: string[];
}

/**
 * Check a pull request against the repo rules.
 * - Anyone can add a skill to a proposal/ folder, and edit their own proposals (`metadata.author`).
 * - Edits to someone else's proposal wait for review.
 * - Only admins move skills between stages, add skills straight into recommended/ or mandated/,
 *   or change repo files. Edits inside recommended/ and mandated/ need an admin's review.
 */
export function checkChange(input: {
  changed: string[];
  author: string;
  cfg: SkilletConfig;
  base: Map<string, BaseSkill>;
  head: { skills: SkillRecord[]; problems: Problem[] };
}): ChangeCheck {
  const { changed, cfg, base, head } = input;
  const me = input.author.toLowerCase();
  const admin = isAdmin(cfg, me);
  const problems: Problem[] = [];
  const warnings: Problem[] = [];
  const touched = new Map<string, Set<string>>();
  const reviewers = new Set<string>();
  let selfServe = true;
  let needsAdmin = false;

  for (const path of changed) {
    const loc = locate(path);
    if (loc.kind === "misplaced") {
      problems.push({ path, message: loc.message });
      continue;
    }
    if (loc.kind === "readme") continue;
    if (loc.kind === "repo") {
      selfServe = false;
      needsAdmin = true;
      if (!admin) problems.push({ path, message: "only admins can change files outside skill folders" });
      continue;
    }
    let dirs = touched.get(loc.id);
    if (!dirs) touched.set(loc.id, (dirs = new Set()));
    dirs.add(loc.dir);
  }

  const headById = new Map(head.skills.map((s) => [s.id, s]));
  for (const [id, dirs] of touched) {
    const was = base.get(id);
    const now = headById.get(id);
    const where = [...dirs][0];
    if (now && !was) {
      // A new skill.
      if (now.stage !== "proposal") {
        selfServe = false;
        needsAdmin = true;
        if (!admin) problems.push({ path: now.path, message: `new skills start in proposal/; move it to ${now.path.replace(`/${now.stage}/`, "/proposal/")}` });
      }
      if (now.author && now.author !== me && !admin) {
        problems.push({ path: `${now.path}/SKILL.md`, message: `metadata.author is "${now.author}" but you're ${me}` });
      } else if (!now.author) {
        warnings.push({ path: `${now.path}/SKILL.md`, message: "add `metadata: { author: <your login> }` to the frontmatter so you can update it without review" });
      }
      continue;
    }
    if (!now && was) {
      // Deleted.
      if (was.stage !== "proposal") {
        selfServe = false;
        needsAdmin = true;
        if (!admin) problems.push({ path: where, message: `only admins can remove ${was.stage} skills` });
      } else if (was.author !== me) {
        selfServe = false;
        if (was.author) reviewers.add(was.author);
      }
      continue;
    }
    if (!now || !was) continue; // invalid at head: the scan problems below say why
    if (now.stage !== was.stage) {
      selfServe = false;
      needsAdmin = true;
      if (!admin) problems.push({ path: now.path, message: `only admins move skills between stages (${was.stage} → ${now.stage}); ask one to run skillet promote` });
      continue;
    }
    if (now.stage !== "proposal") {
      selfServe = false;
      needsAdmin = true;
      continue;
    }
    if (was.author !== me) {
      selfServe = false;
      if (was.author) reviewers.add(was.author);
    }
    if (now.author !== was.author && !admin) {
      problems.push({ path: `${now.path}/SKILL.md`, message: "only admins can change a skill's metadata.author" });
    }
  }

  const dirsTouched = [...touched.values()].flatMap((d) => [...d]);
  for (const p of head.problems) {
    if (!dirsTouched.some((dir) => p.path === dir || p.path.startsWith(dir + "/"))) continue;
    (p.warning ? warnings : problems).push(p);
  }
  if (problems.length || !touched.size) selfServe = false;
  return { problems, warnings, touched: [...touched.keys()].sort(), selfServe, needsAdmin, reviewers: [...reviewers].sort() };
}

export function formatProblems(problems: Problem[]): string {
  return problems.map((p) => `- \`${p.path}\`: ${p.message}`).join("\n");
}

// ---- guard ----

/** Paths in a commit that only admins may change. The bot's catalog update is exempt. */
export function protectedChanges(paths: string[]): string[] {
  return paths.filter((p) => p !== "catalog.json" && isProtectedPath(p));
}

/**
 * Whether a change that touched protected paths was allowed: an admin merged it, approved it, or pushed it.
 * Returns the reason it was allowed, or null when it should be reverted.
 */
export function guardVerdict(cfg: SkilletConfig, change: { pushedBy?: string | null; mergedBy?: string | null; approvedBy?: string[]; viaPull: boolean }): string | null {
  if (change.viaPull) {
    if (isAdmin(cfg, change.mergedBy)) return `merged by admin ${change.mergedBy}`;
    const ok = (change.approvedBy ?? []).find((l) => isAdmin(cfg, l));
    return ok ? `approved by admin ${ok}` : null;
  }
  return isAdmin(cfg, change.pushedBy) ? `pushed by admin ${change.pushedBy}` : null;
}
