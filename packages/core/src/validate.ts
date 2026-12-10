import { isMaintainer } from "./config.js";
import { locate } from "./scan.js";
import type { CommonsConfig, Problem } from "./types.js";

export interface ChangeCheck {
  /** Problems that block the change. */
  problems: Problem[];
  /** Skill folders the change touches. */
  touched: string[];
  /** True when the change only touches the author's own community skills. */
  selfServe: boolean;
}

/**
 * Check a pull request against the commons rules: authors may change only
 * `skills/<their-login>/`, maintainers may change anything. `scanProblems`
 * comes from scanning the PR head; only problems in touched folders count.
 */
export function checkChange(changed: string[], author: string, cfg: CommonsConfig, scanProblems: Problem[]): ChangeCheck {
  const problems: Problem[] = [];
  const touched = new Set<string>();
  const maintainer = isMaintainer(cfg, author);
  let selfServe = true;
  const me = author.toLowerCase();

  for (const path of changed) {
    const loc = locate(path);
    if (loc.kind === "other") {
      selfServe = false;
      if (!maintainer) problems.push({ path, message: `only maintainers can change files outside skills/${author}/` });
      continue;
    }
    touched.add(loc.dir);
    if (loc.kind === "org") {
      selfServe = false;
      if (!maintainer) problems.push({ path, message: "only maintainers can change org skills; ask for a promotion instead" });
      continue;
    }
    if (loc.author.toLowerCase() !== me) {
      selfServe = false;
      if (!maintainer) problems.push({ path, message: `this is ${loc.author}'s skill; you can publish under skills/${author}/` });
    }
  }

  for (const p of scanProblems) {
    for (const dir of touched) {
      if (p.path === dir || p.path.startsWith(dir + "/")) problems.push(p);
    }
  }
  return { problems, touched: [...touched].sort(), selfServe: selfServe && touched.size > 0 };
}

export function formatProblems(problems: Problem[]): string {
  return problems.map((p) => `- \`${p.path}\`: ${p.message}`).join("\n");
}
