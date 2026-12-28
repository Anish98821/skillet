import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import {
  addAdmin,
  agentFolders,
  AGENTS,
  answersElsewhere,
  blocking,
  CATALOG_FILE,
  chosenAgents,
  clearFolder,
  CONFIG_FILE,
  countVotes,
  detectAgents,
  downloadSkill,
  fillTemplate,
  findAgent,
  findProject,
  findSkill,
  folderBlobs,
  GitHub,
  GitHubError,
  hasLock,
  InstallConflict,
  inspectRepo,
  installSkillIn,
  isAdmin,
  isProjectId,
  isStage,
  loadRemote,
  loadValues,
  LocalSkillError,
  missingFields,
  normalizeAnswer,
  ORG_SCOPE,
  otherFolders,
  parseConfig,
  parseRepo,
  placeNames,
  places,
  planSync,
  readAgents,
  readGlobalConfig,
  readLockIn,
  readLocalSkill,
  renderFiles,
  repoString,
  roleLabel,
  sameRepo,
  saveValues,
  SHARED_AGENT,
  skillDir,
  SkillNotFound,
  skillsForProject,
  stampAuthor,
  syncGitignoreIn,
  toQuestions,
  uninstallSkillIn,
  WORKFLOW_FILE,
  writeAgents,
  writeGlobalConfig,
  writeLockIn,
  writeProjectFile,
  type CatalogEntry,
  type Finding,
  type Folder,
  type FormField,
  type GlobalConfig,
  type Lock,
  type NewFile,
  type Place,
  type Project,
  type ProjectValues,
  type Question,
  type RemoteState,
  type RepoInfo,
  type RepoRef,
  type RepoReport,
  type SkillFile,
} from "@skillet/core";
import { CliError, EXIT, pad, truncate, usage, type Io } from "./io.js";
import { banner, M, out as c, rule, spin, stage, stageMark } from "./ui.js";

export interface Opts {
  json: boolean;
  yes: boolean;
  noInput: boolean;
  repo?: string;
  project?: string;
  ref?: string;
  org: boolean;
  all: boolean;
  remove: boolean;
  force: boolean;
  defaults: boolean;
  answers?: string;
  set: string[];
  /** setup: make this new repo. */
  newRepo?: string;
  /** setup: make the new repo public. */
  public: boolean;
  /** setup, init, sync: which agents to install for, comma separated. */
  agents?: string;
}

export type Result = Record<string, unknown> & { questions?: Question[]; failed?: unknown[] };

/**
 * Where skills get installed.
 * - global: the org skills, for this person everywhere. Set by `skillet setup`.
 * - project: one product repo's skills. Named by its .skillet file.
 * Each installs a full copy into every folder the person's agents read (~/.claude/skills, ~/.agents/skills, …).
 * A project whose repo is the one setup points at leaves the org skills to the global install.
 */
export interface Target {
  kind: "global" | "project";
  repo: string;
  ref?: string;
  /** Key for the lock and the answers: the project id, or "org" for the global install. */
  project: string;
  /** The skills folders, one per kind of agent. Each has its own lock; what the person tries and skips is the same in all. */
  folders: Folder[];
  /** Folders of agents no longer chosen that still hold skills from an earlier sync. */
  stale: Folder[];
  /** The org skills live in the global install, not here. */
  orgElsewhere: boolean;
}

const includeFor = (t: Target) => (e: CatalogEntry) => t.kind === "global" || !t.orgElsewhere || e.scope !== ORG_SCOPE;
const folderList = (list: { label: string }[]) => (list.length > 3 ? `${list.length} folders` : list.map((f) => f.label).join(", "));

/** The install's lock: the first folder that has one, so a newly added agent's folder follows the others. */
async function readChoices(t: Target): Promise<Lock> {
  const from = [...t.folders, ...t.stale].find(hasLock) ?? t.folders[0];
  return readLockIn(from.dir, t.repo, t.project);
}

/** Save what's tried and opted out to every folder's lock. */
async function writeChoices(t: Target, lock: Pick<Lock, "tried" | "optOut">) {
  for (const [i, f] of t.folders.entries()) {
    if (i > 0 && !hasLock(f)) continue;
    await writeLockIn(f.dir, { ...(await readLockIn(f.dir, t.repo, t.project)), tried: lock.tried, optOut: lock.optOut });
  }
}

export class Ctx {
  private client: GitHub | null = null;
  private projectCache: Project | null | undefined;
  private globalCache: GlobalConfig | null | undefined;
  constructor(
    readonly io: Io,
    readonly opts: Opts,
  ) {}

  gh(): GitHub {
    if (this.client) return this.client;
    let token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
    if (!token) {
      try {
        token = execFileSync("gh", ["auth", "token"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
      } catch {}
    }
    if (!token) throw new CliError("no_token", "no GitHub token: run `gh auth login` or set GITHUB_TOKEN");
    return (this.client = new GitHub(token));
  }

  async project(): Promise<Project | null> {
    if (this.projectCache === undefined) this.projectCache = await findProject();
    return this.projectCache;
  }

  async global(): Promise<GlobalConfig | null> {
    if (this.globalCache === undefined) this.globalCache = await readGlobalConfig();
    return this.globalCache;
  }

  forget() {
    this.projectCache = undefined;
    this.globalCache = undefined;
  }

  async globalTarget(): Promise<Target | null> {
    const g = await this.global();
    return g ? { kind: "global", repo: g.repo, ref: g.ref, project: ORG_SCOPE, ...(await this.folders(null)), orgElsewhere: false } : null;
  }

  private async folders(root: string | null): Promise<Pick<Target, "folders" | "stale">> {
    const agents = await chosenAgents();
    return { folders: agentFolders(agents, root), stale: otherFolders(agents, root).filter(hasLock) };
  }

  async projectTarget(p?: Project | null): Promise<Target | null> {
    p ??= await this.project();
    if (!p) return null;
    const g = await this.global();
    return { kind: "project", repo: p.repo, ref: p.ref, project: p.project, ...(await this.folders(p.root)), orgElsewhere: sameRepo(g?.repo, p.repo) };
  }

  /** The install a skill belongs in: org skills go global when this project leaves them there. */
  async targetFor(entry: CatalogEntry, repo: string): Promise<Target> {
    const [p, g] = [await this.projectTarget(), await this.globalTarget()];
    if (p && sameRepo(p.repo, repo) && !(entry.scope === ORG_SCOPE && p.orgElsewhere)) return p;
    if (g && sameRepo(g.repo, repo) && entry.scope === ORG_SCOPE) return g;
    if (p && sameRepo(p.repo, repo)) return p;
    if (entry.scope !== ORG_SCOPE && g && sameRepo(g.repo, repo)) {
      throw new CliError("not_initialized", `${entry.id} is a ${entry.scope} skill: run skillet init ${entry.scope} in that project's repo`);
    }
    throw notSetUp();
  }

  /** The org repo: --repo, else the project's, else setup's. */
  async repo(): Promise<{ repo: string; ref?: string }> {
    if (this.opts.repo) return { repo: repoString(parseRepo(this.opts.repo)), ref: this.opts.ref };
    const p = await this.project();
    if (p) return { repo: p.repo, ref: this.opts.ref ?? p.ref };
    const g = await this.global();
    if (g) return { repo: g.repo, ref: this.opts.ref ?? g.ref };
    throw notSetUp();
  }

  async state(repo: string, ref?: string): Promise<RemoteState> {
    try {
      return await spin(`reading ${repo}`, !this.opts.json, () => loadRemote(this.gh(), parseRepo(repo), ref));
    } catch (e) {
      if (e instanceof GitHubError && e.status === 404) throw new CliError("repo_not_found", `can't read ${repo}: it doesn't exist or your token can't see it`);
      throw e;
    }
  }
}

const notSetUp = () => new CliError("not_initialized", "skillet isn't pointed at a skills repo: run `skillet setup`, or `skillet init` in a repo with a .skillet file");

// ---- helpers ----

function resolveSkill(state: RemoteState, query: string, project?: string): CatalogEntry {
  try {
    if (project && !query.includes("/")) return findSkill(skillsForProject(state.skills, project), query);
    return findSkill(state.skills, query);
  } catch (e) {
    if (e instanceof SkillNotFound) throw new CliError("unknown_skill", `${e.message} in ${repoString(state.repo)}`);
    throw e;
  }
}

function parseSets(list: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const s of list) {
    const i = s.indexOf("=");
    if (i <= 0) throw usage(`--set takes key=value, got "${s}"`);
    out[s.slice(0, i).trim()] = s.slice(i + 1);
  }
  return out;
}

/** Validate answers for one skill and store them in `values`. */
function applyAnswers(values: ProjectValues, entry: CatalogEntry, answers: Record<string, string>) {
  const target = (values[entry.id] ??= {});
  for (const [key, raw] of Object.entries(answers)) {
    const field = entry.form.find((f) => f.key === key);
    if (!field) {
      throw new CliError("unknown_field", `${entry.id} has no question "${key}"${entry.form.length ? ` (it has ${entry.form.map((f) => f.key).join(", ")})` : ""}`, EXIT.error, { skill: entry.id, key });
    }
    const r = normalizeAnswer(field, String(raw));
    if ("error" in r) throw new CliError("invalid_answer", `${entry.id} ${key} ${r.error}`, EXIT.error, { skill: entry.id, key });
    target[key] = r.value;
  }
}

async function readAnswersArg(arg: string): Promise<Record<string, Record<string, string>>> {
  let text = arg.trim();
  if (!text.startsWith("{")) {
    try {
      text = await readFile(arg, "utf8");
    } catch {
      throw usage(`--answers takes a JSON file or inline JSON; can't read "${arg}"`);
    }
  }
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("expected an object");
    return parsed;
  } catch (e) {
    throw usage(`--answers: invalid JSON (${(e as Error).message})`);
  }
}

async function confirmOrStop(ctx: Ctx, action: string, plan: Record<string, unknown>): Promise<void> {
  if (ctx.opts.yes) return;
  if (ctx.io.interactive) {
    ctx.io.say(`${M}${c.warn("→")} ${action}`);
    if (await ctx.io.confirm("Go ahead?")) return;
    throw new CliError("cancelled", "cancelled");
  }
  throw new CliError("confirm_required", `${action}\nRerun with --yes to do it.`, EXIT.confirm, { plan });
}

// ---- sync ----

interface SyncReport extends Result {
  repo: string;
  project: string;
  /** "global" for the org skills, "project" for a repo's own. */
  scope: "global" | "project";
  /** Where they were installed. */
  folders: string[];
  /** Folders emptied because their agents aren't chosen any more. */
  cleared?: string[];
  installed: { id: string; name: string; reason: string }[];
  removed: { id: string; name: string; reason: string }[];
  unchanged: string[];
  questions: Question[];
  failed: { id: string; message: string }[];
}

/** Ask one skill's unanswered questions at the terminal, filling `answers`. */
async function askSkill(io: Io, t: Target, entry: CatalogEntry, fields: FormField[], answers: Record<string, string>) {
  io.say(`\n${M}${c.warn("┌")} ${c.bold(entry.id)} ${c.dim(`needs ${fields.length === 1 ? "an answer" : "a few answers"}`)}`);
  const qs = toQuestions(entry, fields, await answersElsewhere(t.repo, t.project, entry.id));
  for (let i = 0; i < fields.length; i++) answers[fields[i].key] = await io.ask(fields[i], qs[i]);
}

/**
 * First-time setup at a terminal, in two stages. Required (mandated) skills are listed and their
 * questions asked; then the optional ones (recommended, ticked by default, and proposals to try)
 * are picked from a checklist and theirs asked. Returns the lock and answers for runSync to apply.
 */
async function setupStages(ctx: Ctx, t: Target, state: RemoteState): Promise<{ lock: Lock; values: ProjectValues }> {
  const { io } = ctx;
  const lock = await readChoices(t);
  const values = await loadValues(t.repo, t.project);
  const offered = skillsForProject(state.skills, t.project).filter(includeFor(t));
  const required = offered.filter((e) => e.stage === "mandated");
  const optional = [
    ...offered.filter((e) => e.stage === "recommended"),
    ...offered.filter((e) => e.stage === "proposal").sort((a, b) => b.votes - a.votes),
  ];
  const cols = process.stdout.columns || 100;
  const askAll = async (entries: CatalogEntry[]) => {
    for (const e of entries) {
      const missing = missingFields(e.form, values[e.id]);
      if (missing.length) await askSkill(io, t, e, missing, (values[e.id] ??= {}));
    }
  };

  if (required.length) {
    const w = Math.max(...required.map((e) => e.id.length)) + 3;
    io.say(rule(c, `Required · ${required.length}`));
    for (const e of required) io.say(`${M}${c.mandated(stageMark.mandated)} ${pad(e.id, w)}${c.dim(truncate(e.description, Math.max(20, cols - w - 8)))}`);
    io.say("");
    await io.pause(`Installing ${required.length} required skill${required.length === 1 ? "" : "s"} · Enter to continue`);
    await askAll(required);
    io.say("");
  }

  if (optional.length) {
    io.say(rule(c, `Optional · ${optional.length}`));
    const w = Math.max(...optional.map((e) => e.id.length)) + 3;
    const picked = await io.checklist(
      "Which do you want?",
      optional.map((e) => ({
        label: e.id,
        note: truncate(`${e.stage === "proposal" ? `proposal ▲ ${e.votes} · ` : ""}${e.description}`, Math.max(20, cols - w - 14)),
        checked: e.stage === "recommended" ? !lock.optOut.includes(e.id) : lock.tried.includes(e.id),
      })),
    );
    optional.forEach((e, k) => {
      const list = e.stage === "recommended" ? lock.optOut : lock.tried;
      const listed = list.includes(e.id);
      // Recommended skills are on unless opted out; proposals are off unless tried.
      const wantListed = e.stage === "recommended" ? !picked[k] : picked[k];
      if (wantListed && !listed) list.push(e.id);
      if (!wantListed && listed) list.splice(list.indexOf(e.id), 1);
    });
    await askAll(optional.filter((_, k) => picked[k]));
    io.say("");
  }

  await saveValues(t.repo, t.project, values);
  return { lock, values };
}

const stagesWanted = (ctx: Ctx) => ctx.io.interactive && !ctx.opts.defaults && !ctx.opts.answers;

/** Bring one install in line with the repo. */
export async function runSync(ctx: Ctx, t: Target, opts: { state?: RemoteState; lock?: Lock; values?: ProjectValues } = {}): Promise<SyncReport> {
  const { io } = ctx;
  const state = opts.state ?? (await ctx.state(t.repo, ctx.opts.ref ?? t.ref));
  const lock = opts.lock ?? (await readChoices(t));
  const values = opts.values ?? (await loadValues(t.repo, t.project));
  const include = includeFor(t);

  let plan = planSync(state.skills, t.project, lock, values, include);
  if (plan.waiting.length && (io.interactive || ctx.opts.defaults)) {
    for (const w of plan.waiting) {
      const answers = (values[w.entry.id] ??= {});
      if (io.interactive) {
        await askSkill(io, t, w.entry, w.fields, answers);
      } else {
        for (const f of w.fields) {
          if (f.default === undefined && f.required) continue;
          const r = normalizeAnswer(f, f.default ?? "");
          if ("value" in r) answers[f.key] = r.value;
        }
      }
    }
    await saveValues(t.repo, t.project, values);
    plan = planSync(state.skills, t.project, lock, values, include);
  }

  const report: SyncReport = { repo: t.repo, project: t.project, scope: t.kind, folders: t.folders.map((f) => f.label), installed: [], removed: [], unchanged: [], questions: [], failed: [] };
  // Each folder is brought in line on its own, so one that was just added or fell behind catches up.
  const downloads = new Map<string, Promise<SkillFile[]>>();
  const download = (path: string) => {
    if (!downloads.has(path)) downloads.set(path, downloadSkill(ctx.gh(), state, path));
    return downloads.get(path)!;
  };
  const unchanged = new Set<string>();
  for (const f of t.folders) {
    const fl: Lock = { ...(await readLockIn(f.dir, t.repo, t.project)), tried: lock.tried, optOut: lock.optOut };
    const fp = planSync(state.skills, t.project, fl, values, include);
    for (const item of fp.install) {
      const { entry } = item;
      try {
        const files = renderFiles(await download(entry.path), item.answers);
        await installSkillIn(f.dir, fl, entry.name, files, { force: ctx.opts.force, label: `${f.label}/${entry.name}` });
        fl.skills[entry.name] = { id: entry.id, stage: entry.stage, sha: entry.sha, valuesHash: item.valuesHash, installedAt: new Date().toISOString() };
        if (!report.installed.some((i) => i.id === entry.id)) report.installed.push({ id: entry.id, name: entry.name, reason: item.reason });
      } catch (e) {
        const message = e instanceof InstallConflict ? `${e.message}; rename yours or rerun with --force to replace it` : (e as Error).message;
        report.failed.push({ id: entry.id, message });
      }
    }
    for (const r of fp.remove) {
      await uninstallSkillIn(f.dir, fl, r.name);
      if (!report.removed.some((x) => x.id === r.id)) report.removed.push({ id: r.id, name: r.name, reason: r.reason });
    }
    fp.unchanged.forEach((e) => unchanged.add(e.id));
    fl.tried = fp.tried;
    fl.optOut = fp.optOut;
    if (t.kind === "project") await syncGitignoreIn(f.dir, fl);
    await writeLockIn(f.dir, fl);
  }
  report.unchanged = [...unchanged].filter((id) => ![...report.installed, ...report.failed].some((x) => x.id === id));
  for (const f of t.stale) {
    await clearFolder(f.dir, await readLockIn(f.dir, t.repo, t.project));
    (report.cleared ??= []).push(f.label);
  }

  for (const w of plan.waiting) {
    report.questions.push(...toQuestions(w.entry, w.fields, await answersElsewhere(t.repo, t.project, w.entry.id)));
  }

  const head = t.kind === "global" ? "Your org skills" : t.project;
  io.say(`${M}${c.bold(head)} ${c.dim("·")} ${c.dim(t.repo)}${t.kind === "global" || t.folders.length > 1 ? ` ${c.dim("·")} ${c.dim(folderList(t.folders))}` : ""}`);
  const w = Math.max(0, ...report.installed.map((i) => i.id.length), ...report.removed.map((r) => r.id.length)) + 3;
  const why: Record<string, string> = { gone: "deleted from the repo", elsewhere: "moved to your global skills", "not-offered": "removed" };
  for (const i of report.installed) io.say(`${M}${c.ok("+")} ${pad(i.id, w)}${c.dim(i.reason === "new" ? "installed" : i.reason === "answers" ? "new answers" : "updated")}`);
  for (const r of report.removed) io.say(`${M}${c.bad("−")} ${pad(r.id, w)}${c.dim(why[r.reason] ?? "removed")}`);
  for (const l of report.cleared ?? []) io.say(`${M}${c.bad("−")} ${c.dim(`removed from ${l}`)}`);
  for (const f of report.failed) io.say(`${M}${c.bad("✗")} ${f.id}  ${c.bad(f.message)}`);
  if (report.unchanged.length) io.say(`${M}${c.ok("✓")} ${c.dim(`${report.unchanged.length} up to date`)}`);
  if (!report.installed.length && !report.removed.length && !report.unchanged.length && !plan.waiting.length) io.say(`${M}${c.dim(`○ No ${t.kind === "global" ? "org " : ""}skills ${t.kind === "global" ? "yet" : "for this project yet"}.`)}`);
  return report;
}

/**
 * A project's tried and opted-out org skills, and its answers for them, move to the global install
 * once setup points at the same repo. Its local copies are then removed by the project's sync.
 */
async function moveOrgToGlobal(p: Target, g: Target) {
  const pl = await readChoices(p);
  const org = (id: string) => id.startsWith(`${ORG_SCOPE}/`);
  const moving = [...pl.tried.filter(org), ...pl.optOut.filter(org)];
  const pv = await loadValues(p.repo, p.project);
  const orgAnswers = Object.entries(pv).filter(([id]) => org(id));
  if (!moving.length && !orgAnswers.length) return;
  const gl = await readChoices(g);
  const gv = await loadValues(g.repo, g.project);
  for (const id of pl.tried.filter(org)) if (!gl.tried.includes(id)) gl.tried.push(id);
  for (const id of pl.optOut.filter(org)) if (!gl.optOut.includes(id)) gl.optOut.push(id);
  for (const [id, a] of orgAnswers) gv[id] = { ...a, ...gv[id] };
  pl.tried = pl.tried.filter((id) => !org(id));
  pl.optOut = pl.optOut.filter((id) => !org(id));
  await writeChoices(g, gl);
  await saveValues(g.repo, g.project, gv);
  await writeChoices(p, pl);
}

/** Apply --answers to whichever install each skill belongs to. */
async function applyAnswersFile(ctx: Ctx, arg: string) {
  const given = await readAnswersArg(arg);
  const { repo, ref } = await ctx.repo();
  const state = await ctx.state(repo, ref);
  const p = await ctx.project();
  for (const [skill, answers] of Object.entries(given)) {
    const entry = resolveSkill(state, skill, sameRepo(p?.repo, repo) ? p!.project : undefined);
    const t = await ctx.targetFor(entry, repo);
    const values = await loadValues(t.repo, t.project);
    applyAnswers(values, entry, answers ?? {});
    await saveValues(t.repo, t.project, values);
  }
}

/** Merge the global and project reports into one result; the project's fields stay at the top. */
function merge(primary: SyncReport, other?: SyncReport): Result {
  if (!other) return primary;
  return { ...primary, questions: [...other.questions, ...primary.questions], failed: [...other.failed, ...primary.failed], global: { ...other, questions: undefined, failed: undefined } };
}

/** Sync the global install (when setup was run) and this project's (when in one). */
async function syncAll(ctx: Ctx, staged: { project?: { state: RemoteState; lock?: Lock; values?: ProjectValues } } = {}): Promise<Result> {
  if (ctx.opts.answers) await applyAnswersFile(ctx, ctx.opts.answers);
  const [g, p] = [await ctx.globalTarget(), await ctx.projectTarget()];
  if (!g && !p) throw notSetUp();
  if (p && g && !p.orgElsewhere) ctx.io.say(`${M}${c.warn("!")} ${c.dim(`This project uses ${p.repo}; your setup uses ${g.repo}. Its org skills install here.`)}\n`);
  if (p && g && p.orgElsewhere) {
    await moveOrgToGlobal(p, g);
    // A lock read before the move still lists the org skills it just handed over.
    const l = staged.project?.lock;
    if (l) {
      l.tried = l.tried.filter((id) => !id.startsWith(`${ORG_SCOPE}/`));
      l.optOut = l.optOut.filter((id) => !id.startsWith(`${ORG_SCOPE}/`));
    }
  }
  let gr: SyncReport | undefined;
  if (g) {
    const s = staged.project?.state;
    gr = await runSync(ctx, g, s && sameRepo(repoString(s.repo), g.repo) ? { state: s } : {});
    if (p) ctx.io.say("");
  }
  if (!p) return gr!;
  const pr = await runSync(ctx, p, staged.project ?? {});
  return merge(pr, gr);
}

// ---- agents ----

/** Agent ids from the command line, or an error naming the ones skillet doesn't know. */
function parseAgents(ids: string[]): string[] {
  const list = ids.flatMap((s) => s.split(",")).map((s) => s.trim()).filter(Boolean);
  const bad = list.filter((id) => !findAgent(id));
  if (bad.length) throw new CliError("unknown_agent", `skillet doesn't know ${bad.join(", ")}: run skillet agents --all for the list`, EXIT.usage, { unknown: bad });
  if (!list.length) throw usage("name at least one agent, like claude-code or codex");
  return [...new Set(list.map((id) => findAgent(id)!.id))];
}

/**
 * Tick folders at a terminal: Claude Code's, the shared one, and any other whose agent is detected or
 * already chosen. Agents that read the same folder are one row. Nothing ticked keeps what was there.
 */
async function pickAgents(ctx: Ctx): Promise<void> {
  const chosen = await readAgents();
  const found = detectAgents();
  const has = (ids: string[] | null, p: Place) => !!ids && p.agents.some((id) => ids.includes(id));
  const always = (p: Place) => p.agents.includes("claude-code") || p.agents.includes(SHARED_AGENT);
  const rows = places().filter((p) => always(p) || has(found, p) || has(chosen, p));
  const picked = await ctx.io.checklist(
    "Where should skills be installed?",
    rows.map((p) => ({ label: p.label, note: placeNames(p), checked: chosen ? has(chosen, p) : p.agents.includes("claude-code") || has(found, p) })),
    "Use",
  );
  // Agents already named in a ticked folder stay named.
  const next = rows.flatMap((p, i) => {
    if (!picked[i]) return [];
    const named = p.agents.filter((id) => chosen?.includes(id));
    return named.length ? named : [p.agents.includes(SHARED_AGENT) ? SHARED_AGENT : p.agents[0]];
  });
  await writeAgents(next.length ? next : await chosenAgents());
  ctx.io.say(`${M}  ${c.dim("Agent not listed?")} ${c.brand("skillet agents --all")}\n`);
}

/** --agents, or a question the first time (`always`: every time) someone is at a terminal. */
async function settleAgents(ctx: Ctx, always = false): Promise<void> {
  if (ctx.opts.agents !== undefined) await writeAgents(parseAgents([ctx.opts.agents]));
  else if (stagesWanted(ctx) && (always || !(await readAgents()))) await pickAgents(ctx);
}

export async function agents(ctx: Ctx, ids: string[]): Promise<Result> {
  const { io } = ctx;
  if (ids.length) {
    await writeAgents(parseAgents(ids));
  } else if (stagesWanted(ctx) && !ctx.opts.all) {
    await pickAgents(ctx);
  } else {
    const on = await chosenAgents();
    const mine = places().filter((p) => p.agents.some((id) => on.includes(id)));
    const lines = ctx.opts.all
      ? places().flatMap((p) => p.agents.map((id) => ({ on: mine.includes(p), head: id, note: p.label })))
      : mine.map((p) => ({ on: true, head: p.label, note: placeNames(p) }));
    const w = Math.max(...lines.map((l) => l.head.length)) + 3;
    for (const l of lines) io.say(`${M}${l.on ? c.ok("✓") : " "} ${c.bold(pad(l.head, w))}${c.dim(l.note)}`);
    if (!ctx.opts.all) io.say(`\n${M}${c.dim("Change them:")} ${c.brand("skillet agents <id> …")}  ${c.dim("· every id:")} ${c.brand("skillet agents --all")}`);
    return { agents: on, detected: detectAgents(), available: AGENTS.map((a) => ({ id: a.id, name: a.name, project: a.project, global: `~/${a.global}` })) };
  }
  const on = await chosenAgents();
  io.say(`${M}${c.ok("✓")} ${places().filter((p) => p.agents.some((id) => on.includes(id))).map((p) => c.bold(p.label)).join(", ")}`);
  io.say("");
  if (!(await ctx.global()) && !(await ctx.project())) return { agents: on };
  return { ...(await syncAll(ctx)), agents: on };
}

// ---- setup ----

/** Skills repos among this person's most recently pushed repos: ones with a skillet.json at the top. */
async function findSkillsRepos(gh: GitHub): Promise<{ repo: string; name: string; info: RepoInfo }[]> {
  const repos = (await gh.listRepos(100)).slice(0, 60);
  const found: { repo: string; name: string; info: RepoInfo }[] = [];
  for (let i = 0; i < repos.length; i += 10) {
    await Promise.all(
      repos.slice(i, i + 10).map(async (info) => {
        const text = await gh.getText(parseRepo(info.full_name), CONFIG_FILE).catch(() => null);
        if (text == null) return;
        let name = info.full_name;
        try {
          name = parseConfig(text).name;
        } catch {}
        found.push({ repo: info.full_name, name, info });
      }),
    );
  }
  const order = new Map(repos.map((r, i) => [r.full_name, i]));
  return found.sort((a, b) => order.get(a.repo)! - order.get(b.repo)!);
}

async function readRepo(ctx: Ctx, repo: string): Promise<{ r: RepoRef; info: RepoInfo }> {
  const r = parseRepo(repo);
  try {
    return { r, info: await ctx.gh().getRepo(r) };
  } catch (e) {
    if (e instanceof GitHubError && e.status === 404) throw new CliError("repo_not_found", `can't read ${repo}: it doesn't exist or your token can't see it`);
    throw e;
  }
}

/** Gather what inspectRepo checks. Settings only GitHub admins can read are left null for others. */
async function inspect(ctx: Ctx, r: RepoRef, info: RepoInfo, login: string): Promise<{ report: RepoReport; configText: string | null; paths: Set<string> }> {
  const gh = ctx.gh();
  const branch = info.default_branch;
  const [configText, tree] = await Promise.all([gh.getText(r, CONFIG_FILE, branch), gh.getTree(r, branch).catch(() => ({ entries: [] as { path: string }[] }))]);
  const paths = new Set(tree.entries.map((e) => e.path));
  let category: string | null = null;
  try {
    category = parseConfig(configText).votes.category;
  } catch {}
  const admin = !!info.permissions?.admin;
  const [categoryExists, actions, workflow] = await Promise.all([
    info.has_discussions && category && configText != null ? gh.discussionCategory(r, category).then((d) => d.categoryId != null, () => null) : Promise.resolve(null),
    admin ? gh.actionsPermissions(r).then((a) => a.enabled, () => null) : Promise.resolve(null),
    admin ? gh.workflowPermissions(r).then((w) => w.can_approve_pull_request_reviews, () => null) : Promise.resolve(null),
  ]);
  const report = inspectRepo(
    {
      configText,
      hasDiscussions: !!info.has_discussions,
      categoryExists,
      actionsEnabled: actions,
      canApprovePulls: workflow,
      workflowPresent: [...paths].some((p) => p.startsWith(".github/workflows/") && /skillet/i.test(basename(p))),
      catalogPresent: paths.has(CATALOG_FILE),
    },
    info,
    login,
  );
  return { report, configText, paths };
}

/** A commit straight onto the default branch, or a pull request when that's refused or `pull` is asked for. */
async function commitOrPull(ctx: Ctx, r: RepoRef, branch: string, title: string, body: string, files: Record<string, string>, pull: boolean): Promise<{ commit?: string; pr?: string }> {
  const gh = ctx.gh();
  const enc = new TextEncoder();
  const list: NewFile[] = Object.entries(files).map(([path, text]) => ({ path, content: enc.encode(text) }));
  const scopeHint = (e: unknown) => {
    if (e instanceof GitHubError && /workflow/i.test(e.message)) throw new CliError("needs_workflow_scope", "your GitHub token can't write workflow files: run `gh auth refresh -s workflow`, then skillet setup again");
    throw e;
  };
  if (!pull) {
    try {
      return { commit: await gh.commitToBranch(r, branch, title, list) };
    } catch (e) {
      if (!(e instanceof GitHubError) || ![403, 409, 422].includes(e.status) || /workflow/i.test(e.message)) scopeHint(e);
    }
  }
  const head = `skillet/setup-${Date.now().toString(36)}`;
  await gh.commitToNewBranch(r, branch, head, title, list).catch(scopeHint);
  const pr = await gh.createPull(r, head, branch, title, body);
  return { pr: pr.html_url };
}

/** Fix what this person can. Returns what was done, for the report. */
async function applyFixes(ctx: Ctx, r: RepoRef, info: RepoInfo, fixes: Finding[], configText: string | null, paths: Set<string>, login: string): Promise<{ fixed: string[]; pr?: string }> {
  const gh = ctx.gh();
  const branch = info.default_branch;
  const ids = new Set(fixes.map((f) => f.id));
  const fixed: string[] = [];
  let pr: string | undefined;

  if (ids.has("discussions_off")) {
    await gh.updateRepo(r, { has_discussions: true });
    fixed.push("discussions_off");
  }
  if (ids.has("actions_off")) {
    await gh.enableActions(r);
    fixed.push("actions_off");
  }
  if (ids.has("pulls_blocked")) {
    const now = await gh.workflowPermissions(r);
    await gh.setWorkflowPermissions(r, { default_workflow_permissions: now.default_workflow_permissions, can_approve_pull_request_reviews: true });
    fixed.push("pulls_blocked");
  }

  // File changes go in one commit.
  const files: Record<string, string> = {};
  if (ids.has("not_skillet_repo")) {
    const starter = fillTemplate(TEMPLATE, { repo: repoString(r), admin: login, name: `${r.owner} skills` });
    for (const [p, t] of Object.entries(starter)) if (!paths.has(p) || p === CONFIG_FILE) files[p] = t;
  }
  if (ids.has("no_admins") && configText != null) files[CONFIG_FILE] = addAdmin(configText, login);
  if (ids.has("no_workflow")) files[WORKFLOW_FILE] = TEMPLATE[WORKFLOW_FILE];
  if (Object.keys(files).length) {
    const res = await commitOrPull(ctx, r, branch, "Set up skillet", "Starter files and settings from `skillet setup`.", files, false);
    pr = res.pr;
    fixed.push(...[...ids].filter((id) => id === "not_skillet_repo" || id === "no_admins" || id === "no_workflow"));
  }

  // Adding yourself next to existing admins always goes through review.
  if (ids.has("not_listed") && configText != null) {
    const res = await commitOrPull(ctx, r, branch, `Add ${login} as a skillet admin`, `Opened by \`skillet setup\`. ${login} is a GitHub admin of this repo.`, { [CONFIG_FILE]: addAdmin(configText, login) }, true);
    pr = res.pr;
    fixed.push("not_listed");
  }

  // A fresh commit triggers the workflow anyway; otherwise start an index run.
  if (ids.has("no_catalog") && !Object.keys(files).length) {
    const wf = [...paths].find((p) => p.startsWith(".github/workflows/") && /skillet/i.test(basename(p)));
    if (wf) {
      await gh.dispatchWorkflow(r, basename(wf), branch, { command: "index" }).catch(() => undefined);
      fixed.push("no_catalog");
    }
  }
  return { fixed, pr };
}

function sayFindings(ctx: Ctx, repo: string, report: RepoReport) {
  const { io } = ctx;
  const label = roleLabel(report.role);
  const detail = [report.role.skilletAdmin ? "skillet admin" : "", `GitHub ${report.role.github}`].filter(Boolean).join(", ");
  io.say(`${M}${c.bold(repo)}  ${c.dim(`you're ${label === "read only" ? "read only" : `${label === "admin" ? "an" : "a"} ${label}`} (${detail})`)}`);
  const real = report.findings.filter((f) => !f.optional);
  if (!real.length) io.say(`${M}${c.ok("✓")} ${c.dim("Set up right")}`);
  for (const f of report.findings) io.say(`${M}${f.optional ? c.dim("·") : f.canFix ? c.warn("!") : c.bad("✗")} ${f.message}`);
}

async function setUpExisting(ctx: Ctx, repo: string, login: string): Promise<Result> {
  const { io } = ctx;
  const { r, info } = await readRepo(ctx, repo);
  repo = info.full_name;
  const { report, configText, paths } = await spin(`checking ${repo}`, !ctx.opts.json, () => inspect(ctx, r, info, login));
  sayFindings(ctx, repo, report);

  const fixes = report.findings.filter((f) => f.canFix && f.fix && !f.optional);
  let done: { fixed: string[]; pr?: string } = { fixed: [] };
  if (fixes.length) {
    io.say("");
    try {
      await confirmOrStop(ctx, `Fix ${fixes.length === 1 ? "this" : `these ${fixes.length}`} on ${repo}: ${fixes.map((f) => f.fix).join("; ")}.`, { action: "setup", repo, fixes: fixes.map((f) => ({ id: f.id, fix: f.fix })) });
      done = await applyFixes(ctx, r, info, fixes, configText, paths, login);
      io.say(`${M}${c.ok("✓")} Fixed ${done.fixed.length} thing${done.fixed.length === 1 ? "" : "s"}${done.pr ? `; review the pull request: ${c.url(done.pr)}` : ""}`);
    } catch (e) {
      // Saying no at a terminal still points skillet at the repo, unless it isn't a skills repo yet.
      if (!(e instanceof CliError && e.code === "cancelled") || report.findings.some((f) => f.id === "not_skillet_repo")) throw e;
    }
  }
  const offer = report.findings.find((f) => f.id === "not_listed");
  if (offer && io.interactive && !ctx.opts.yes) {
    if (await io.confirm(`Open a pull request adding you to ${CONFIG_FILE} admins?`)) {
      const more = await applyFixes(ctx, r, info, [offer], configText, paths, login);
      if (more.pr) io.say(`${M}${c.ok("✓")} ${c.url(more.pr)}`);
      done.fixed.push(...more.fixed);
    }
  }
  if (report.findings.some((f) => f.id === "not_skillet_repo") && !done.fixed.includes("not_skillet_repo")) {
    throw new CliError("not_skillet_repo", `${repo} has no ${CONFIG_FILE}: ask a GitHub admin of it to run skillet setup, or pick another repo`);
  }
  const left = blocking(report).filter((f) => !done.fixed.includes(f.id));
  if (left.length) {
    io.say(`${M}${c.dim(`Ask ${left.some((f) => f.kind === "settings") ? "a GitHub admin" : "an admin"} of ${repo} to run skillet setup, or to fix ${left.length === 1 ? "it" : "these"} in the repo's settings.`)}`);
  }
  return { repo, created: false, role: { ...report.role, label: roleLabel(report.role) }, findings: report.findings, fixed: done.fixed, ...(done.pr ? { pr: done.pr } : {}) };
}

/** GitHub can take a moment to create a repo's first branch. */
async function settle<T>(work: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await work();
    } catch (e) {
      if (i >= 5 || !(e instanceof GitHubError) || ![404, 409].includes(e.status)) throw e;
      await new Promise((res) => setTimeout(res, 1000 * (i + 1)));
    }
  }
}

async function setUpNew(ctx: Ctx, repo: string, login: string, isPrivate: boolean): Promise<Result> {
  const { io } = ctx;
  const gh = ctx.gh();
  const r = parseRepo(repo);
  const exists = await gh.getRepo(r).then(
    () => true,
    (e) => (e instanceof GitHubError && e.status === 404 ? false : Promise.reject(e)),
  );
  if (exists) throw new CliError("repo_exists", `${repoString(r)} already exists: run skillet setup --repo ${repoString(r)} to use it`);
  const mine = r.owner.toLowerCase() === login.toLowerCase();
  await confirmOrStop(ctx, `Make ${repoString(r)} on GitHub (${isPrivate ? "private" : "public"}) with skillet's starter files, Discussions and Actions turned on, and ${login} as its admin.`, {
    action: "setup",
    new: repoString(r),
    private: isPrivate,
    admin: login,
  });
  const info = await spin(`making ${repoString(r)}`, !ctx.opts.json, async () => {
    const made = await gh.createRepo(mine ? null : r.owner, r.repo, { private: isPrivate, description: "The team's Claude skills, managed with skillet" });
    const files = fillTemplate(TEMPLATE, { repo: made.full_name, admin: login, name: `${r.owner} skills` });
    const enc = new TextEncoder();
    await settle(() => gh.commitToBranch(r, made.default_branch, "Set up skillet", Object.entries(files).map(([path, t]) => ({ path, content: enc.encode(t) })))).catch((e) => {
      if (e instanceof GitHubError && /workflow/i.test(e.message)) throw new CliError("needs_workflow_scope", `made ${made.full_name}, but your token can't write workflow files: run \`gh auth refresh -s workflow\`, then skillet setup --repo ${made.full_name}`);
      throw e;
    });
    if (!made.has_discussions) await gh.updateRepo(r, { has_discussions: true });
    const wp = await gh.workflowPermissions(r);
    if (!wp.can_approve_pull_request_reviews) await gh.setWorkflowPermissions(r, { ...wp, can_approve_pull_request_reviews: true });
    return made;
  });
  io.say(`${M}${c.ok("✓")} Made ${c.bold(info.full_name)}  ${c.dim(isPrivate ? "private" : "public")}`);
  io.say(`${M}  ${c.url(info.html_url)}`);
  io.say(`${M}  ${c.dim("You're its admin. Add teammates as collaborators on GitHub; they run skillet setup and pick it.")}`);
  return { repo: info.full_name, created: true, private: isPrivate, role: { login, github: "admin", skilletAdmin: true, label: "admin" }, findings: [], fixed: [] };
}

export async function setup(ctx: Ctx): Promise<Result> {
  const { io, opts } = ctx;
  io.say(banner());
  let login: string;
  try {
    ({ login } = await spin("signing in to GitHub", !opts.json, () => ctx.gh().viewer()));
  } catch (e) {
    if (e instanceof CliError && e.code === "no_token") throw new CliError("needs_login", "not signed in to GitHub: run `gh auth login` (or set GITHUB_TOKEN), then skillet setup again");
    throw e;
  }
  io.say(`${M}${c.ok("✓")} Signed in to GitHub as ${c.bold(login)}`);
  const current = await ctx.global();
  if (current) io.say(`${M}${c.dim(`Using ${current.repo} now`)}`);
  io.say("");

  let result: Result;
  if (opts.newRepo || opts.repo) {
    if (opts.newRepo && opts.repo) throw usage("pass --repo for an existing skills repo or --new for a new one, not both");
    result = opts.newRepo ? await setUpNew(ctx, repoString(parseRepo(opts.newRepo)), login, !opts.public) : await setUpExisting(ctx, opts.repo!, login);
  } else if (!io.interactive) {
    throw usage("skillet setup needs --repo <owner/repo> for an existing skills repo, or --new <owner/repo> to make one");
  } else if ((await io.choose("Skills repo", ["Use an existing one", "Make a new one"])) === 0) {
    const found = await spin("looking for skills repos", true, () => findSkillsRepos(ctx.gh()));
    let repo: string;
    if (!found.length) {
      io.say(`${M}${c.dim("None of your recent repos has a skillet.json.")}`);
      repo = await io.text("Skills repo (owner/repo)");
    } else {
      const w = Math.max(...found.map((f) => f.repo.length)) + 3;
      const labels = [...found.map((f) => pad(f.repo, w)), "Type owner/repo…"];
      const notes = [...found.map((f) => `${f.name} · ${roleLabel({ github: f.info.permissions?.admin ? "admin" : f.info.permissions?.push ? "write" : "read", skilletAdmin: false })}${sameRepo(current?.repo, f.repo) ? " · current" : ""}`), ""];
      const start = Math.max(0, found.findIndex((f) => sameRepo(current?.repo, f.repo)));
      const i = await io.choose("Which repo?", labels, notes, start);
      repo = i < found.length ? found[i].repo : await io.text("Skills repo (owner/repo)");
    }
    result = await setUpExisting(ctx, repoString(parseRepo(repo)), login);
  } else {
    const orgs = await ctx.gh().listOrgs().catch(() => []);
    const owners = [login, ...orgs.map((o) => o.login)];
    const owner = owners[await io.choose("Owner", owners, ["you", ...orgs.map(() => "")])];
    const name = await io.text("Repo name", "skills");
    const isPrivate = opts.public ? false : (await io.choose("Visibility", ["Private", "Public"], ["recommended", ""])) === 0;
    result = await setUpNew(ctx, `${owner}/${name}`, login, isPrivate);
  }

  const repo = result.repo as string;
  await writeGlobalConfig({ repo, ...(opts.ref ? { ref: opts.ref } : {}) });
  ctx.forget();
  io.say("");
  await settleAgents(ctx, true);
  const g = (await ctx.globalTarget())!;
  const state = await ctx.state(g.repo, g.ref);
  const staged = stagesWanted(ctx) ? await setupStages(ctx, g, state) : {};
  const report = await runSync(ctx, g, { state, ...staged });
  const p = await ctx.project();
  io.say("");
  io.say(`${M}${c.dim("Next, in a project's repo:")} ${c.brand(p ? "skillet sync" : "skillet init <project>")}${state.projects.length && !p ? c.dim(`  (projects: ${state.projects.join(", ")})`) : ""}`);
  return { ...report, setup: result };
}

// ---- commands ----

export async function init(ctx: Ctx, projectArg?: string): Promise<Result> {
  const { io, opts } = ctx;
  const existing = await ctx.project();
  const g = await ctx.global();
  const cwd = process.cwd();
  if (existing) {
    const differs = (projectArg && projectArg !== existing.project) || (opts.repo && !sameRepo(repoString(parseRepo(opts.repo)), existing.repo));
    if (!differs) {
      // Re-running init at a terminal walks through the stages again, so skills can be re-picked.
      await settleAgents(ctx);
      const t = (await ctx.projectTarget(existing))!;
      const state = await ctx.state(existing.repo, opts.ref ?? existing.ref);
      const staged = stagesWanted(ctx) ? await setupStages(ctx, t, state) : {};
      const report = await syncAll(ctx, { project: { state, ...staged } });
      return { ...report, created: false, root: existing.root };
    }
    if (!opts.force) {
      throw new CliError("project_mismatch", `${join(existing.root, ".skillet")} says ${existing.project} from ${existing.repo}; pass --force to change it`);
    }
  }
  io.say(banner());
  let project = projectArg ?? existing?.project;
  const repo = opts.repo ? repoString(parseRepo(opts.repo)) : (existing?.repo ?? g?.repo);
  if (!repo) throw new CliError("not_initialized", "no skills repo yet: run `skillet setup`, or pass --repo <owner/repo>");
  if (!project && !io.interactive) throw new CliError("missing_args", "skillet init needs a project: skillet init <project>", EXIT.usage);
  const state = await ctx.state(repo, opts.ref);
  if (!project) {
    if (state.projects.length) io.say(`${M}${c.dim("Projects in")} ${repo}${c.dim(":")} ${state.projects.map((p) => c.brand(p)).join(c.dim(", "))}`);
    project = (await io.text("Project id")).trim();
  }
  if (!isProjectId(project)) throw new CliError("bad_project", `project "${project}" must be lowercase letters, digits and hyphens, and not "org"`);
  const root = existing && opts.force ? existing.root : cwd;
  await writeProjectFile(root, { repo, project, ...(opts.ref ? { ref: opts.ref } : {}) });
  ctx.forget();
  await settleAgents(ctx);
  const p: Project = { repo, project, root, ...(opts.ref ? { ref: opts.ref } : {}) };
  const t = (await ctx.projectTarget(p))!;
  const isNew = !state.projects.includes(project);
  io.say(`${M}${c.ok("✓")} Wrote ${c.bold(".skillet")}  ${c.dim(`${project} · ${repo}`)}`);
  io.say(`${M}  ${c.dim("Commit it so teammates get the same skills.")}`);
  if (isNew) io.say(`${M}${c.warn("!")} ${repo} has no ${c.bold(`projects/${project}/`)} yet, so this project gets the org skills only.`);
  if (t.orgElsewhere) io.say(`${M}  ${c.dim("Org skills come from your setup; this repo gets the project's own.")}`);
  io.say("");
  const staged = stagesWanted(ctx) ? await setupStages(ctx, t, state) : {};
  const report = await syncAll(ctx, { project: { state, ...staged } });
  return { ...report, created: true, root, newProject: isNew };
}

export async function sync(ctx: Ctx): Promise<Result> {
  if (ctx.opts.agents !== undefined) await settleAgents(ctx);
  return syncAll(ctx);
}

/** Installed, tried and opted-out skill ids across the global and project installs. */
async function installedState(ctx: Ctx, repo: string) {
  const out = { installed: new Set<string>(), tried: new Set<string>(), optOut: new Set<string>() };
  for (const t of [await ctx.globalTarget(), await ctx.projectTarget()]) {
    if (!t || !sameRepo(t.repo, repo)) continue;
    for (const f of t.folders) for (const s of Object.values((await readLockIn(f.dir, t.repo, t.project)).skills)) out.installed.add(s.id);
    const lock = await readChoices(t);
    lock.tried.forEach((id) => out.tried.add(id));
    lock.optOut.forEach((id) => out.optOut.add(id));
  }
  return out;
}

export async function list(ctx: Ctx): Promise<Result> {
  const { repo, ref } = await ctx.repo();
  const project = await ctx.project();
  const state = await ctx.state(repo, ref);
  const mine = await installedState(ctx, repo);
  const inProject = !!project && sameRepo(project.repo, repo) && !ctx.opts.all;
  const onlyOrg = !project && !ctx.opts.all;
  const shown = inProject ? skillsForProject(state.skills, project!.project) : onlyOrg ? skillsForProject(state.skills, ORG_SCOPE) : state.skills;
  const rows = shown.map((s) => ({
    id: s.id,
    name: s.name,
    scope: s.scope,
    stage: s.stage,
    description: s.description,
    author: s.author,
    votes: s.votes,
    ready: s.ready,
    discussion: s.discussion?.url ?? null,
    questions: s.form.map((f) => f.key),
    installed: mine.installed.has(s.id),
    tried: mine.tried.has(s.id),
    optedOut: mine.optOut.has(s.id),
  }));
  const { io } = ctx;
  io.say(`${M}${c.bold(state.config.name)} ${c.dim("·")} ${c.dim(repo)}${inProject ? ` ${c.dim("·")} ${c.brand(project!.project)}` : onlyOrg ? ` ${c.dim("·")} ${c.brand("org")}` : ""}`);
  io.say("");
  if (!rows.length) io.say(`${M}${c.dim("○ No skills yet.")}`);
  const w = Math.min(40, Math.max(0, ...rows.map((r) => r.id.length)) + 2);
  const cols = process.stdout.columns || 100;
  for (const r of rows) {
    const mark = r.installed ? c.ok("✓") : r.optedOut ? c.bad("×") : " ";
    const st = stage(c, r.stage) + " ".repeat(15 - r.stage.length - 2);
    const votes = r.stage === "proposal" ? `▲ ${r.votes}${r.ready ? " ready" : ""}` : "";
    const v = r.stage === "proposal" ? (r.ready ? c.ok(pad(votes, 9)) : c.warn(pad(votes, 9))) : pad("", 9);
    io.say(`${M}${mark} ${st}${c.bold(pad(r.id, w))}${v}${c.dim(truncate(r.description, Math.max(20, cols - w - 30)))}`);
  }
  if (rows.length) io.say(`\n${M}${c.dim(`✓ installed   × opted out   ▲ votes   ${stageMark.proposal} proposal   ${stageMark.recommended} recommended   ${stageMark.mandated} mandated`)}`);
  if (state.problems.length) io.say(`\n${M}${c.warn("!")} ${state.problems.length} skill folder(s) have problems and are hidden; the repo's check lists them.`);
  return { repo, project: inProject ? project!.project : null, skills: rows };
}

/** The project id to resolve bare skill names against, when the repo is the project's. */
async function projectFor(ctx: Ctx, repo: string): Promise<string | undefined> {
  const p = await ctx.project();
  return p && sameRepo(p.repo, repo) ? p.project : undefined;
}

export async function show(ctx: Ctx, query?: string): Promise<Result> {
  if (!query) throw usage("skillet show <skill>");
  const { repo, ref } = await ctx.repo();
  const state = await ctx.state(repo, ref);
  const entry = resolveSkill(state, query, await projectFor(ctx, repo));
  const md = await ctx.gh().getText(state.repo, `${entry.path}/SKILL.md`, state.ref);
  const { io } = ctx;
  io.say(`${M}${c.bold(entry.id)}  ${stage(c, entry.stage)}${entry.author ? `  ${c.dim("by")} ${entry.author}` : ""}${entry.discussion ? `  ${c.warn(`▲ ${entry.votes}`)}` : ""}`);
  if (entry.discussion) io.say(`${M}${c.url(entry.discussion.url)}`);
  if (entry.form.length) {
    io.say("");
    io.say(rule(c, "asks"));
    const kw = Math.max(...entry.form.map((f) => f.key.length)) + 2;
    for (const f of entry.form) io.say(`${M}${c.brand(pad(f.key, kw))}${f.question}${f.default !== undefined ? c.dim(` [${f.default}]`) : ""}`);
  }
  io.say("");
  io.say(rule(c, "SKILL.md"));
  io.say((md ?? "(SKILL.md not found)").replace(/\{\{\s*[\w.-]+\s*\}\}/g, (m) => c.brand(m)).replace(/^(#+ .*)$/gm, (m) => c.bold(m)).replace(/^---$/gm, (m) => c.dim(m)).replace(/^/gm, M));
  const { files: _f, ...rest } = entry;
  return { skill: { ...rest, discussion: entry.discussion?.url ?? null }, skillMd: md };
}

/** The skill, the install it belongs to, and that install's state. For try, opt-out, opt-in and config. */
async function resolveInstalled(ctx: Ctx, query: string) {
  const { repo, ref } = await ctx.repo();
  const state = await ctx.state(repo, ref);
  const entry = resolveSkill(state, query, await projectFor(ctx, repo));
  const t = await ctx.targetFor(entry, repo);
  const lock = await readChoices(t);
  const values = await loadValues(t.repo, t.project);
  return { state, entry, t, lock, values };
}

export async function tryCmd(ctx: Ctx, query?: string): Promise<Result> {
  if (!query) throw usage("skillet try <skill> [--remove]");
  const { state, entry, t, lock, values } = await resolveInstalled(ctx, query);
  if (ctx.opts.remove) {
    if (!lock.tried.includes(entry.id)) throw new CliError("not_tried", `you're not trying ${entry.id}`);
    lock.tried = lock.tried.filter((id) => id !== entry.id);
    const report = await runSync(ctx, t, { state, lock, values });
    if (entry.stage !== "proposal") ctx.io.say(`${M}${c.dim(`${entry.id} is ${entry.stage}, so it stays installed.`)}`);
    return { ...report, skill: entry.id, trying: false };
  }
  if (entry.stage === "mandated") throw new CliError("already_installed", `${entry.id} is mandated, so it's already installed`);
  if (entry.stage === "recommended" && !lock.optOut.includes(entry.id)) throw new CliError("already_installed", `${entry.id} is recommended, so it's already installed`);
  if (ctx.opts.set.length) {
    applyAnswers(values, entry, parseSets(ctx.opts.set));
    await saveValues(t.repo, t.project, values);
  }
  if (entry.stage === "recommended") lock.optOut = lock.optOut.filter((id) => id !== entry.id);
  else if (!lock.tried.includes(entry.id)) lock.tried.push(entry.id);
  const report = await runSync(ctx, t, { state, lock, values });
  if (entry.discussion && report.installed.some((i) => i.id === entry.id)) ctx.io.say(`\n${M}${c.warn("▲")} Like it? ${c.brand(`skillet vote ${entry.id}`)}`);
  return { ...report, skill: entry.id, trying: true };
}

export async function optOut(ctx: Ctx, query: string | undefined, out: boolean): Promise<Result> {
  if (!query) throw usage(`skillet ${out ? "opt-out" : "opt-in"} <skill>`);
  const { state, entry, t, lock } = await resolveInstalled(ctx, query);
  if (entry.stage === "mandated") throw new CliError("mandated", `${entry.id} is mandated: everyone in the project gets it`);
  if (entry.stage === "proposal") throw new CliError("not_recommended", `${entry.id} is a proposal; use skillet try${out ? " --remove" : ""}`);
  lock.optOut = out ? [...lock.optOut, entry.id] : lock.optOut.filter((id) => id !== entry.id);
  const report = await runSync(ctx, t, { state, lock });
  return { ...report, skill: entry.id, optedOut: out };
}

export async function config(ctx: Ctx, query?: string): Promise<Result> {
  if (!query) throw usage("skillet config <skill> [--set key=value ...]");
  const { state, entry, t, values } = await resolveInstalled(ctx, query);
  if (!entry.form.length) throw new CliError("no_questions", `${entry.id} has no questions`);
  const { io } = ctx;
  if (ctx.opts.set.length) {
    applyAnswers(values, entry, parseSets(ctx.opts.set));
  } else if (io.interactive) {
    const current = values[entry.id] ?? {};
    const qs = toQuestions(entry, entry.form, await answersElsewhere(t.repo, t.project, entry.id));
    const next: Record<string, string> = {};
    for (let i = 0; i < entry.form.length; i++) next[entry.form[i].key] = await io.ask(entry.form[i], qs[i], current[entry.form[i].key]);
    values[entry.id] = next;
  } else {
    const answers = values[entry.id] ?? {};
    const questions = toQuestions(entry, entry.form, await answersElsewhere(t.repo, t.project, entry.id));
    io.say(`${M}${c.bold(entry.id)}`);
    const kw = Math.max(...questions.map((q) => q.key.length)) + 2;
    for (const q of questions) io.say(`${M}${c.brand(pad(q.key, kw))}${answers[q.key] !== undefined ? c.bold(answers[q.key]) : c.warn("not answered")}  ${c.dim(q.question)}`);
    return { skill: entry.id, answers, questions: [], fields: questions };
  }
  await saveValues(t.repo, t.project, values);
  const report = await runSync(ctx, t, { state, values });
  return { ...report, skill: entry.id, answers: values[entry.id] };
}

export async function vote(ctx: Ctx, query?: string): Promise<Result> {
  if (!query) throw usage("skillet vote <skill> [--remove]");
  const { repo, ref } = await ctx.repo();
  const state = await ctx.state(repo, ref);
  const entry = resolveSkill(state, query, await projectFor(ctx, repo));
  if (!entry.discussion) throw new CliError("no_discussion", `${entry.id} has no discussion yet; it gets one on the repo's next index run`);
  const gh = ctx.gh();
  const d = await gh.getDiscussion(state.repo, entry.discussion.number);
  if (!d) throw new CliError("no_discussion", `discussion #${entry.discussion.number} for ${entry.id} is gone`);
  const on = !ctx.opts.remove;
  const { login } = await gh.viewer();
  if (on && entry.author === login.toLowerCase()) throw new CliError("own_skill", `${entry.id} is yours; votes from its author don't count`);
  if (d.viewerHasReacted === on) {
    ctx.io.say(`${M}${c.dim(on ? `You already voted for ${entry.id}.` : `You haven't voted for ${entry.id}.`)}`);
    return { skill: entry.id, voted: on, changed: false, votes: countVotes(d, [d.author, entry.author]), discussion: d.url };
  }
  await confirmOrStop(ctx, `${on ? "Add" : "Remove"} your 👍 ${on ? "on" : "from"} ${d.url} (${entry.id}).`, { action: on ? "vote" : "unvote", skill: entry.id, discussion: d.url });
  await gh.setThumbsUp(d.id, on);
  const after = (await gh.getDiscussion(state.repo, entry.discussion.number)) ?? d;
  const votes = countVotes(after, [after.author, entry.author]);
  ctx.io.say(`${M}${on ? c.ok("▲") : c.dim("▽")} ${c.bold(entry.id)}  ${c.warn(`${votes} vote${votes === 1 ? "" : "s"}`)}`);
  return { skill: entry.id, voted: on, changed: true, votes, discussion: d.url };
}

/** Refuse folders that skillet installed: they hold the user's filled-in answers. */
async function refuseRenderedCopy(ctx: Ctx, dir: string) {
  const abs = resolve(dir);
  for (const t of [await ctx.projectTarget(), await ctx.globalTarget()]) {
    const f = t && [...t.folders, ...t.stale].find((f) => dirname(abs) === resolve(f.dir));
    if (!t || !f) continue;
    const lock = await readLockIn(f.dir, t.repo, t.project);
    if (lock.skills[basename(abs)]) {
      throw new CliError("rendered_copy", `${dir} is your installed copy, with your answers filled in. Get the template with skillet source ${lock.skills[basename(abs)].id}, edit that, and use it instead`);
    }
  }
}

function localError(e: unknown): never {
  if (e instanceof LocalSkillError) throw new CliError("invalid_skill", e.message, EXIT.error, { problems: e.problems });
  throw e;
}

export async function propose(ctx: Ctx, folder?: string): Promise<Result> {
  if (!folder) throw usage("skillet propose <folder> [--org | --project <id>]");
  const { repo, ref } = await ctx.repo();
  const here = await projectFor(ctx, repo);
  let scope: string;
  if (ctx.opts.org) scope = ORG_SCOPE;
  else if (ctx.opts.project) scope = ctx.opts.project;
  else if (here) scope = here;
  else throw usage("say where it goes: --org for every project, or --project <id>");
  if (scope !== ORG_SCOPE && !isProjectId(scope)) throw new CliError("bad_project", `project "${scope}" must be lowercase letters, digits and hyphens`);
  await refuseRenderedCopy(ctx, folder);

  const state = await ctx.state(repo, ref);
  const local = await readLocalSkill(folder, state.config, scope).catch(localError);
  const id = `${scope}/${local.name}`;
  const clash = state.skills.find((s) => s.id === id);
  if (clash) throw new CliError("exists", `${id} already exists (${clash.stage}); to change it use skillet contribute ${id}`);
  const gh = ctx.gh();
  const [{ login }, info] = await Promise.all([gh.viewer(), gh.getRepo(state.repo)]);
  if (!info.permissions?.push) throw new CliError("no_write_access", `you need write access to ${repo} to propose`);

  const dir = skillDir(scope, "proposal", local.name);
  const files: NewFile[] = stampAuthor(local.files, login).map((f) => ({ path: `${dir}/${f.rel}`, content: f.content }));
  const orgTwin = scope !== ORG_SCOPE ? state.skills.find((s) => s.id === `${ORG_SCOPE}/${local.name}`) : undefined;
  const plan = { action: "propose", skill: id, repo, path: dir, files: files.map((f) => f.path), author: login.toLowerCase(), warnings: local.warnings.map((w) => w.message) };
  await confirmOrStop(ctx, `Open a pull request on ${repo} adding ${dir}/ (${files.length} file${files.length === 1 ? "" : "s"}), authored by ${login}.`, plan);

  const branch = `skillet/propose/${local.name}-${Date.now().toString(36)}`;
  const title = `Propose ${id}`;
  await gh.commitToNewBranch(state.repo, state.ref, branch, title, files);
  const body = [
    `> ${local.record.description}`,
    "",
    local.record.form.length ? `Asks each person: ${local.record.form.map((f) => `\`${f.key}\``).join(", ")}.` : "",
    orgTwin ? `Note: \`${orgTwin.id}\` has the same name; in ${scope} this one would win.` : "",
    "",
    "Opened with `skillet propose`.",
  ]
    .filter((l, i, a) => l || a[i - 1])
    .join("\n");
  const pr = await gh.createPull(state.repo, branch, state.ref, title, body);
  ctx.io.say(`${M}${c.ok("✓")} ${title}`);
  ctx.io.say(`${M}  ${c.url(pr.html_url)}`);
  ctx.io.say(`${M}  ${c.dim("It merges itself once the check passes. After that, teammates can")} ${c.brand("skillet try")} ${c.dim("it and vote.")}`);
  for (const w of local.warnings) ctx.io.say(`${M}${c.warn("!")} ${w.message}`);
  return { skill: id, pr: pr.html_url, branch, warnings: plan.warnings };
}

export async function source(ctx: Ctx, query?: string, folder?: string): Promise<Result> {
  if (!query) throw usage("skillet source <skill> [folder]");
  const { repo, ref } = await ctx.repo();
  const state = await ctx.state(repo, ref);
  const entry = resolveSkill(state, query, await projectFor(ctx, repo));
  const target = resolve(folder ?? entry.name);
  if (basename(target) !== entry.name) throw usage(`the folder must be named ${entry.name}, like the skill`);
  if (existsSync(target) && (await readdir(target)).length && !ctx.opts.force) {
    throw new CliError("folder_not_empty", `${target} isn't empty; pass --force to overwrite it`);
  }
  const files = await downloadSkill(ctx.gh(), state, entry.path, { includeForm: true });
  for (const f of files) {
    const p = resolve(target, f.rel);
    if (!p.startsWith(target + sep)) continue;
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, f.content);
  }
  ctx.io.say(`${M}${c.ok("✓")} ${c.bold(entry.id)} ${c.dim("template →")} ${target}`);
  ctx.io.say(`${M}  ${c.dim("Edit it, then:")} ${c.brand(`skillet contribute ${entry.id} ${relative(process.cwd(), target) || "."}`)}`);
  return { skill: entry.id, folder: target, files: files.map((f) => f.rel) };
}

export async function contribute(ctx: Ctx, query?: string, folder?: string): Promise<Result> {
  if (!query) throw usage("skillet contribute <skill> [folder]");
  const { repo, ref } = await ctx.repo();
  const state = await ctx.state(repo, ref);
  const entry = resolveSkill(state, query, await projectFor(ctx, repo));
  const dir = folder ?? entry.name;
  if (basename(resolve(dir)) !== entry.name) throw usage(`the folder must be named ${entry.name}, like the skill`);
  await refuseRenderedCopy(ctx, dir);
  const local = await readLocalSkill(dir, state.config, entry.scope, entry.stage).catch(localError);

  // Catch a copy with someone's answers filled in: the template's placeholders are gone.
  if (entry.form.length && !local.record.form.length) {
    throw new CliError("looks_rendered", `${dir} has no form.json but ${entry.id} has questions; start from skillet source ${entry.id}`);
  }

  const gh = ctx.gh();
  const remote = folderBlobs(state.tree, entry.path);
  const remoteFiles = await downloadSkill(gh, state, entry.path, { includeForm: true });
  const before = new Map(remoteFiles.map((f) => [f.rel, Buffer.from(f.content)]));
  const changed = local.files.filter((f) => !before.get(f.rel)?.equals(Buffer.from(f.content)));
  const removed = remote.filter((r) => !local.files.some((f) => f.rel === r.rel)).map((r) => `${entry.path}/${r.rel}`);
  if (!changed.length && !removed.length) throw new CliError("no_changes", `${dir} matches ${entry.id}; nothing to contribute`);

  const [{ login }, info] = await Promise.all([gh.viewer(), gh.getRepo(state.repo)]);
  if (!info.permissions?.push) throw new CliError("no_write_access", `you need write access to ${repo} to contribute`);
  const files: NewFile[] = changed.map((f) => ({ path: `${entry.path}/${f.rel}`, content: f.content }));
  const mine = entry.author === login.toLowerCase();
  const review = entry.stage !== "proposal" ? "an admin" : mine ? null : entry.author ? `@${entry.author}` : "a maintainer";
  const plan = { action: "contribute", skill: entry.id, repo, changed: files.map((f) => f.path), removed, review };
  await confirmOrStop(ctx, `Open a pull request on ${repo} changing ${files.length} and removing ${removed.length} file(s) in ${entry.path}/.`, plan);

  const branch = `skillet/contribute/${entry.name}-${Date.now().toString(36)}`;
  const title = `Update ${entry.id}`;
  await gh.commitToNewBranch(state.repo, state.ref, branch, title, files, removed);
  const body = [`Changes to \`${entry.id}\` (${entry.stage}) from @${login}.`, "", review ? `Needs review from ${review}.` : "", "", "Opened with `skillet contribute`."].filter(Boolean).join("\n");
  const pr = await gh.createPull(state.repo, branch, state.ref, title, body);
  ctx.io.say(`${M}${c.ok("✓")} ${title}`);
  ctx.io.say(`${M}  ${c.url(pr.html_url)}`);
  ctx.io.say(`${M}  ${c.dim(review ? `It needs review from ${review}.` : "It's your proposal, so it merges itself once the check passes.")}`);
  return { skill: entry.id, pr: pr.html_url, branch, review };
}

export async function promote(ctx: Ctx, query?: string, stageArg?: string): Promise<Result> {
  if (!query || !stageArg) throw usage("skillet promote <skill> <proposal|recommended|mandated>");
  if (!isStage(stageArg)) throw usage(`"${stageArg}" isn't a stage: proposal, recommended or mandated`);
  const { repo, ref } = await ctx.repo();
  const state = await ctx.state(repo, ref);
  const entry = resolveSkill(state, query, await projectFor(ctx, repo));
  if (entry.stage === stageArg) throw new CliError("same_stage", `${entry.id} is already ${stageArg}`);
  const gh = ctx.gh();
  const { login } = await gh.viewer();
  if (!isAdmin(state.config, login)) {
    throw new CliError("not_admin", `only admins in ${repo}'s skillet.json can promote (${state.config.admins.join(", ") || "none listed"})`);
  }
  const target = skillDir(entry.scope, stageArg, entry.name);
  const blobs = folderBlobs(state.tree, entry.path);
  const files: NewFile[] = blobs.map((b) => ({ path: `${target}/${b.rel}`, sha: b.sha }));
  const removed = blobs.map((b) => `${entry.path}/${b.rel}`);
  const up = ["proposal", "recommended", "mandated"].indexOf(stageArg) > ["proposal", "recommended", "mandated"].indexOf(entry.stage);
  const verb = up ? "Promote" : "Move";
  const plan = { action: "promote", skill: entry.id, repo, from: entry.path, to: target, votes: entry.votes };
  await confirmOrStop(ctx, `Open a pull request on ${repo} moving ${entry.path}/ to ${target}/.`, plan);

  const branch = `skillet/promote/${entry.name}-${stageArg}-${Date.now().toString(36)}`;
  const title = `${verb} ${entry.id} to ${stageArg}`;
  await gh.commitToNewBranch(state.repo, state.ref, branch, title, files, removed);
  const body = [
    `Moves \`${entry.path}/\` to \`${target}/\`.`,
    "",
    entry.stage === "proposal" ? `It has ${entry.votes} vote${entry.votes === 1 ? "" : "s"}${entry.discussion ? ` ([discussion](${entry.discussion.url}))` : ""}.` : "",
    stageArg === "mandated" ? "Everyone in scope will get it on their next `skillet sync`." : stageArg === "recommended" ? "Everyone in scope will get it on their next `skillet sync`, unless they opt out." : "",
    "",
    `Requested by @${login}.`,
  ]
    .filter((l, i, a) => l || a[i - 1])
    .join("\n");
  const pr = await gh.createPull(state.repo, branch, state.ref, title, body);
  ctx.io.say(`${M}${c.ok("✓")} ${title}  ${stage(c, entry.stage)} ${c.dim("→")} ${stage(c, stageArg)}`);
  ctx.io.say(`${M}  ${c.url(pr.html_url)}`);
  return { skill: entry.id, from: entry.stage, to: stageArg, pr: pr.html_url, branch };
}
