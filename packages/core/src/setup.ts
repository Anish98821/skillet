import { CATALOG_FILE } from "./catalog.js";
import { CONFIG_FILE, isAdmin, parseConfig } from "./config.js";
import type { RepoInfo } from "./github.js";
import type { SkilletConfig } from "./types.js";

/** The workflow a skills repo runs the skillet action from. */
export const WORKFLOW_FILE = ".github/workflows/skillet.yml";

export type GitHubAccess = "admin" | "write" | "read";

/** What a person can do in a skills repo. Skillet admins come from skillet.json; GitHub access from the repo. */
export interface Role {
  login: string;
  github: GitHubAccess;
  /** Listed in skillet.json `admins`: can promote, and approve stage changes. */
  skilletAdmin: boolean;
}

export function githubAccess(p: RepoInfo["permissions"]): GitHubAccess {
  if (p?.admin) return "admin";
  if (p?.maintain || p?.push) return "write";
  return "read";
}

/** One word for the repo picker and reports. */
export function roleLabel(r: Pick<Role, "github" | "skilletAdmin">): "admin" | "member" | "read only" {
  if (r.skilletAdmin || r.github === "admin") return "admin";
  return r.github === "write" ? "member" : "read only";
}

/** Facts about a repo that setup checks. `null` means skillet couldn't read it (only GitHub admins can). */
export interface RepoFacts {
  configText: string | null;
  hasDiscussions: boolean;
  /** Whether the vote category exists; null when discussions are off or unreadable. */
  categoryExists: boolean | null;
  actionsEnabled: boolean | null;
  canApprovePulls: boolean | null;
  workflowPresent: boolean;
  catalogPresent: boolean;
}

/**
 * How a problem gets fixed.
 * - settings: a repo setting; needs GitHub admin.
 * - commit: a file change. Straight onto the default branch when allowed, else a pull request.
 * - dispatch: start the skillet workflow; needs write access.
 * - manual: skillet can't do it through the API.
 */
export type FixKind = "settings" | "commit" | "dispatch" | "manual";

export interface Finding {
  id: "not_skillet_repo" | "bad_config" | "no_admins" | "not_listed" | "discussions_off" | "no_category" | "actions_off" | "pulls_blocked" | "no_workflow" | "no_catalog" | "unreadable_settings";
  /** What's wrong, in a sentence. */
  message: string;
  /** What fixing it does, when it can be fixed. */
  fix: string | null;
  kind: FixKind;
  /** Whether this person can make the fix. */
  canFix: boolean;
  /** An offer rather than a problem: the repo works without it. */
  optional?: boolean;
}

export interface RepoReport {
  role: Role;
  config: SkilletConfig | null;
  findings: Finding[];
}

/** Check a skills repo for what stops skillet working, and who can fix each thing. */
export function inspectRepo(facts: RepoFacts, info: Pick<RepoInfo, "permissions">, login: string): RepoReport {
  const github = githubAccess(info.permissions);
  const ghAdmin = github === "admin";
  const canWrite = github !== "read";
  let config: SkilletConfig | null = null;
  const findings: Finding[] = [];

  if (facts.configText == null) {
    findings.push({ id: "not_skillet_repo", message: `there's no ${CONFIG_FILE}, so this isn't a skills repo yet`, fix: "add skillet's starter files and make you its admin", kind: "commit", canFix: ghAdmin });
  } else {
    try {
      config = parseConfig(facts.configText);
    } catch (e) {
      findings.push({ id: "bad_config", message: (e as Error).message, fix: null, kind: "manual", canFix: false });
    }
  }
  const role: Role = { login, github, skilletAdmin: !!config && isAdmin(config, login) };

  if (config && !config.admins.length) {
    findings.push({ id: "no_admins", message: `${CONFIG_FILE} lists no admins, so nobody can promote skills and the guard is off`, fix: `add ${login} to admins`, kind: "commit", canFix: ghAdmin });
  } else if (config && !role.skilletAdmin && ghAdmin) {
    findings.push({ id: "not_listed", message: `you're a GitHub admin but not in ${CONFIG_FILE} admins, so you can't promote`, fix: `open a pull request adding ${login} to admins; a listed admin approves it`, kind: "commit", canFix: true, optional: true });
  }

  if (!facts.hasDiscussions) {
    findings.push({ id: "discussions_off", message: "Discussions are off, so skills get no vote threads", fix: "turn Discussions on", kind: "settings", canFix: ghAdmin });
  } else if (facts.categoryExists === false && config) {
    findings.push({ id: "no_category", message: `there's no "${config.votes.category}" discussion category for votes`, fix: null, kind: "manual", canFix: false });
  }

  if (facts.actionsEnabled === null || facts.canApprovePulls === null) {
    if (!ghAdmin) findings.push({ id: "unreadable_settings", message: "only a GitHub admin can see whether Actions are set up right", fix: null, kind: "manual", canFix: false, optional: true });
  } else {
    if (!facts.actionsEnabled) findings.push({ id: "actions_off", message: "GitHub Actions are off, so nothing checks pull requests or counts votes", fix: "turn Actions on", kind: "settings", canFix: ghAdmin });
    if (!facts.canApprovePulls) findings.push({ id: "pulls_blocked", message: "Actions can't open pull requests, so promoting from the Actions tab fails", fix: 'allow "GitHub Actions to create and approve pull requests"', kind: "settings", canFix: ghAdmin });
  }

  if (facts.configText != null && !facts.workflowPresent) {
    findings.push({ id: "no_workflow", message: `there's no ${WORKFLOW_FILE}, so nothing checks pull requests or counts votes`, fix: `add ${WORKFLOW_FILE}`, kind: "commit", canFix: role.skilletAdmin || (ghAdmin && !config?.admins.length) });
  } else if (facts.workflowPresent && !facts.catalogPresent) {
    findings.push({ id: "no_catalog", message: `there's no ${CATALOG_FILE} yet: the workflow hasn't indexed the repo`, fix: "run the skillet workflow now", kind: "dispatch", canFix: canWrite });
  }
  return { role, config, findings };
}

/** Problems that still stop skillet working (offers and unreadable settings left out). */
export const blocking = (r: RepoReport) => r.findings.filter((f) => !f.optional);

/**
 * The starter files for a new skills repo, from the template folder, made out to this repo and admin.
 * `template` maps repo paths to text.
 */
export function fillTemplate(template: Record<string, string>, opts: { repo: string; admin: string; name: string }): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [path, text] of Object.entries(template)) {
    let t = text;
    if (path === CONFIG_FILE) {
      const cfg = JSON.parse(t);
      cfg.name = opts.name;
      cfg.admins = [opts.admin];
      t = JSON.stringify(cfg, null, 2) + "\n";
    } else if (path === ".github/CODEOWNERS") {
      t = t.replace(/@your-org\/skill-admins/g, `@${opts.admin}`);
    } else {
      t = t.replace(/OWNER\/REPO/g, opts.repo);
    }
    out[path] = t;
  }
  return out;
}

/** skillet.json with one more admin, keeping the rest of the file as written. */
export function addAdmin(configText: string, login: string): string {
  const raw = JSON.parse(configText);
  const admins: string[] = Array.isArray(raw.admins) ? raw.admins : [];
  if (!admins.some((a) => String(a).toLowerCase() === login.toLowerCase())) admins.push(login);
  raw.admins = admins;
  return JSON.stringify(raw, null, 2) + "\n";
}
