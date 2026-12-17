import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import {
  answersElsewhere,
  downloadSkill,
  findProject,
  findSkill,
  folderBlobs,
  FORM_FILE,
  GitHub,
  GitHubError,
  InstallConflict,
  installSkill,
  isAdmin,
  isProjectId,
  isStage,
  loadRemote,
  loadValues,
  LocalSkillError,
  missingFields,
  normalizeAnswer,
  ORG_SCOPE,
  parseRepo,
  planSync,
  readLocalSkill,
  readLock,
  renderFiles,
  repoString,
  saveValues,
  skillDir,
  SkillNotFound,
  skillsForProject,
  skillsRoot,
  stampAuthor,
  syncGitignore,
  toQuestions,
  uninstallSkill,
  writeLock,
  writeProjectFile,
  countVotes,
  type CatalogEntry,
  type FormField,
  type Lock,
  type NewFile,
  type Project,
  type ProjectValues,
  type Question,
  type RemoteState,
  type Stage,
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
}

export type Result = Record<string, unknown> & { questions?: Question[]; failed?: unknown[] };

export class Ctx {
  private client: GitHub | null = null;
  private projectCache: Project | null | undefined;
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

  async requireProject(): Promise<Project> {
    const p = await this.project();
    if (!p) throw new CliError("not_initialized", "no .skillet file here or in any parent folder: run `skillet init <project> --repo <owner/repo>`");
    return p;
  }

  /** The org repo: --repo, else the project's. */
  async repo(): Promise<{ repo: string; ref?: string }> {
    if (this.opts.repo) return { repo: repoString(parseRepo(this.opts.repo)), ref: this.opts.ref };
    const p = await this.project();
    if (!p) throw new CliError("not_initialized", "no .skillet file here: run `skillet init`, or pass --repo <owner/repo>");
    return { repo: p.repo, ref: this.opts.ref ?? p.ref };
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
  installed: { id: string; name: string; reason: string }[];
  removed: { id: string; name: string; reason: string }[];
  unchanged: string[];
  questions: Question[];
  failed: { id: string; message: string }[];
}

/** Ask one skill's unanswered questions at the terminal, filling `answers`. */
async function askSkill(io: Io, project: Project, entry: CatalogEntry, fields: FormField[], answers: Record<string, string>) {
  io.say(`\n${M}${c.warn("┌")} ${c.bold(entry.id)} ${c.dim(`needs ${fields.length === 1 ? "an answer" : "a few answers"}`)}`);
  const qs = toQuestions(entry, fields, await answersElsewhere(project.repo, project.project, entry.id));
  for (let i = 0; i < fields.length; i++) answers[fields[i].key] = await io.ask(fields[i], qs[i]);
}

/**
 * First-time setup at a terminal, in two stages. Required (mandated) skills are listed and their
 * questions asked; then the optional ones (recommended, ticked by default, and proposals to try)
 * are picked from a checklist and theirs asked. Returns the lock and answers for runSync to apply.
 */
async function setupStages(ctx: Ctx, p: Project, state: RemoteState): Promise<{ lock: Lock; values: ProjectValues }> {
  const { io } = ctx;
  const lock = await readLock(p.root, p.repo, p.project);
  const values = await loadValues(p.repo, p.project);
  const offered = skillsForProject(state.skills, p.project);
  const required = offered.filter((e) => e.stage === "mandated");
  const optional = [
    ...offered.filter((e) => e.stage === "recommended"),
    ...offered.filter((e) => e.stage === "proposal").sort((a, b) => b.votes - a.votes),
  ];
  const cols = process.stdout.columns || 100;
  const askAll = async (entries: CatalogEntry[]) => {
    for (const e of entries) {
      const missing = missingFields(e.form, values[e.id]);
      if (missing.length) await askSkill(io, p, e, missing, (values[e.id] ??= {}));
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

  await saveValues(p.repo, p.project, values);
  return { lock, values };
}

const stagesWanted = (ctx: Ctx) => ctx.io.interactive && !ctx.opts.defaults && !ctx.opts.answers;

/** Bring the project's installed skills in line with the repo. */
export async function runSync(ctx: Ctx, project: Project, opts: { state?: RemoteState; lock?: Lock; values?: ProjectValues } = {}): Promise<SyncReport> {
  const { io } = ctx;
  const state = opts.state ?? (await ctx.state(project.repo, ctx.opts.ref ?? project.ref));
  const lock = opts.lock ?? (await readLock(project.root, project.repo, project.project));
  const values = opts.values ?? (await loadValues(project.repo, project.project));

  if (ctx.opts.answers) {
    const given = await readAnswersArg(ctx.opts.answers);
    for (const [skill, answers] of Object.entries(given)) applyAnswers(values, resolveSkill(state, skill, project.project), answers ?? {});
    await saveValues(project.repo, project.project, values);
  }

  let plan = planSync(state.skills, project.project, lock, values);
  if (plan.waiting.length && (io.interactive || ctx.opts.defaults)) {
    for (const w of plan.waiting) {
      const answers = (values[w.entry.id] ??= {});
      if (io.interactive) {
        await askSkill(io, project, w.entry, w.fields, answers);
      } else {
        for (const f of w.fields) {
          if (f.default === undefined && f.required) continue;
          const r = normalizeAnswer(f, f.default ?? "");
          if ("value" in r) answers[f.key] = r.value;
        }
      }
    }
    await saveValues(project.repo, project.project, values);
    plan = planSync(state.skills, project.project, lock, values);
  }

  const report: SyncReport = { repo: project.repo, project: project.project, installed: [], removed: [], unchanged: plan.unchanged.map((e) => e.id), questions: [], failed: [] };
  for (const item of plan.install) {
    const { entry } = item;
    try {
      const files = renderFiles(await downloadSkill(ctx.gh(), state, entry.path), item.answers);
      await installSkill(project.root, lock, entry.name, files, { force: ctx.opts.force });
      lock.skills[entry.name] = { id: entry.id, stage: entry.stage, sha: entry.sha, valuesHash: item.valuesHash, installedAt: new Date().toISOString() };
      report.installed.push({ id: entry.id, name: entry.name, reason: item.reason });
    } catch (e) {
      const message = e instanceof InstallConflict ? `${e.message}; rename yours or rerun with --force to replace it` : (e as Error).message;
      report.failed.push({ id: entry.id, message });
    }
  }
  for (const r of plan.remove) {
    await uninstallSkill(project.root, lock, r.name);
    report.removed.push({ id: r.id, name: r.name, reason: r.reason });
  }
  lock.tried = plan.tried;
  lock.optOut = plan.optOut;
  await syncGitignore(project.root, lock);
  await writeLock(project.root, lock);

  for (const w of plan.waiting) {
    report.questions.push(...toQuestions(w.entry, w.fields, await answersElsewhere(project.repo, project.project, w.entry.id)));
  }

  io.say(`${M}${c.bold(project.project)} ${c.dim("·")} ${c.dim(project.repo)}`);
  const w = Math.max(0, ...report.installed.map((i) => i.id.length), ...report.removed.map((r) => r.id.length)) + 3;
  for (const i of report.installed) io.say(`${M}${c.ok("+")} ${pad(i.id, w)}${c.dim(i.reason === "new" ? "installed" : i.reason === "answers" ? "new answers" : "updated")}`);
  for (const r of report.removed) io.say(`${M}${c.bad("−")} ${pad(r.id, w)}${c.dim(r.reason === "gone" ? "deleted from the repo" : "removed")}`);
  for (const f of report.failed) io.say(`${M}${c.bad("✗")} ${f.id}  ${c.bad(f.message)}`);
  if (report.unchanged.length) io.say(`${M}${c.ok("✓")} ${c.dim(`${report.unchanged.length} up to date`)}`);
  if (!report.installed.length && !report.removed.length && !report.unchanged.length && !plan.waiting.length) io.say(`${M}${c.dim("○ No skills for this project yet.")}`);
  return report;
}

// ---- commands ----

export async function init(ctx: Ctx, projectArg?: string): Promise<Result> {
  const { io, opts } = ctx;
  const existing = await ctx.project();
  const cwd = process.cwd();
  if (existing) {
    const differs = (projectArg && projectArg !== existing.project) || (opts.repo && repoString(parseRepo(opts.repo)) !== existing.repo);
    if (!differs) {
      // Re-running init at a terminal walks through the stages again, so skills can be re-picked.
      const state = await ctx.state(existing.repo, opts.ref ?? existing.ref);
      const staged = stagesWanted(ctx) ? await setupStages(ctx, existing, state) : {};
      const report = await runSync(ctx, existing, { state, ...staged });
      return { ...report, created: false, root: existing.root };
    }
    if (!opts.force) {
      throw new CliError("project_mismatch", `${join(existing.root, ".skillet")} says ${existing.project} from ${existing.repo}; pass --force to change it`);
    }
  }
  io.say(banner());
  let project = projectArg ?? existing?.project;
  let repo = opts.repo ? repoString(parseRepo(opts.repo)) : existing?.repo;
  if ((!project || !repo) && !io.interactive) {
    throw new CliError("missing_args", "skillet init needs a project and a repo: skillet init <project> --repo <owner/repo>", EXIT.usage);
  }
  if (!repo) repo = repoString(parseRepo(await ask(io, "Org skills repo (owner/repo)")));
  const state = await ctx.state(repo, opts.ref);
  if (!project) {
    if (state.projects.length) io.say(`${M}${c.dim("Projects in")} ${repo}${c.dim(":")} ${state.projects.map((p) => c.brand(p)).join(c.dim(", "))}`);
    project = (await ask(io, "Project id")).trim();
  }
  if (!isProjectId(project)) throw new CliError("bad_project", `project "${project}" must be lowercase letters, digits and hyphens, and not "org"`);
  const root = existing && opts.force ? existing.root : cwd;
  await writeProjectFile(root, { repo, project, ...(opts.ref ? { ref: opts.ref } : {}) });
  const p: Project = { repo, project, root, ...(opts.ref ? { ref: opts.ref } : {}) };
  const isNew = !state.projects.includes(project);
  io.say(`${M}${c.ok("✓")} Wrote ${c.bold(".skillet")}  ${c.dim(`${project} · ${repo}`)}`);
  io.say(`${M}  ${c.dim("Commit it so teammates get the same skills.")}`);
  if (isNew) io.say(`${M}${c.warn("!")} ${repo} has no ${c.bold(`projects/${project}/`)} yet, so this project gets the org skills only.`);
  io.say("");
  const staged = stagesWanted(ctx) ? await setupStages(ctx, p, state) : {};
  const report = await runSync(ctx, p, { state, ...staged });
  return { ...report, created: true, root, newProject: isNew };
}

async function ask(io: Io, question: string): Promise<string> {
  return io.ask({ key: "x", question, type: "string", required: true }, { skill: "", key: "x", question, type: "string", required: true });
}

export async function sync(ctx: Ctx): Promise<Result> {
  return runSync(ctx, await ctx.requireProject());
}

export async function list(ctx: Ctx): Promise<Result> {
  const { repo, ref } = await ctx.repo();
  const project = await ctx.project();
  const state = await ctx.state(repo, ref);
  const lock = project ? await readLock(project.root, project.repo, project.project) : null;
  const inProject = project && project.repo === repo && !ctx.opts.all;
  const shown = inProject ? skillsForProject(state.skills, project.project) : state.skills;
  const installed = new Set(Object.values(lock?.skills ?? {}).map((s) => s.id));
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
    installed: installed.has(s.id),
    tried: !!lock?.tried.includes(s.id),
    optedOut: !!lock?.optOut.includes(s.id),
  }));
  const { io } = ctx;
  io.say(`${M}${c.bold(state.config.name)} ${c.dim("·")} ${c.dim(repo)}${inProject ? ` ${c.dim("·")} ${c.brand(project!.project)}` : ""}`);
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

export async function show(ctx: Ctx, query?: string): Promise<Result> {
  if (!query) throw usage("skillet show <skill>");
  const { repo, ref } = await ctx.repo();
  const project = await ctx.project();
  const state = await ctx.state(repo, ref);
  const entry = resolveSkill(state, query, project?.repo === repo ? project.project : undefined);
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

export async function tryCmd(ctx: Ctx, query?: string): Promise<Result> {
  if (!query) throw usage("skillet try <skill> [--remove]");
  const project = await ctx.requireProject();
  const state = await ctx.state(project.repo, ctx.opts.ref ?? project.ref);
  const entry = resolveSkill(state, query, project.project);
  const lock = await readLock(project.root, project.repo, project.project);
  const values = await loadValues(project.repo, project.project);
  if (ctx.opts.remove) {
    if (!lock.tried.includes(entry.id)) throw new CliError("not_tried", `you're not trying ${entry.id}`);
    lock.tried = lock.tried.filter((id) => id !== entry.id);
    const report = await runSync(ctx, project, { state, lock, values });
    if (entry.stage !== "proposal") ctx.io.say(`${M}${c.dim(`${entry.id} is ${entry.stage}, so it stays installed.`)}`);
    return { ...report, skill: entry.id, trying: false };
  }
  if (entry.stage === "mandated") throw new CliError("already_installed", `${entry.id} is mandated, so it's already installed`);
  if (entry.stage === "recommended" && !lock.optOut.includes(entry.id)) throw new CliError("already_installed", `${entry.id} is recommended, so it's already installed`);
  if (ctx.opts.set.length) {
    applyAnswers(values, entry, parseSets(ctx.opts.set));
    await saveValues(project.repo, project.project, values);
  }
  if (entry.stage === "recommended") lock.optOut = lock.optOut.filter((id) => id !== entry.id);
  else if (!lock.tried.includes(entry.id)) lock.tried.push(entry.id);
  const report = await runSync(ctx, project, { state, lock, values });
  if (entry.discussion && report.installed.some((i) => i.id === entry.id)) ctx.io.say(`\n${M}${c.warn("▲")} Like it? ${c.brand(`skillet vote ${entry.id}`)}`);
  return { ...report, skill: entry.id, trying: true };
}

export async function optOut(ctx: Ctx, query: string | undefined, out: boolean): Promise<Result> {
  if (!query) throw usage(`skillet ${out ? "opt-out" : "opt-in"} <skill>`);
  const project = await ctx.requireProject();
  const state = await ctx.state(project.repo, ctx.opts.ref ?? project.ref);
  const entry = resolveSkill(state, query, project.project);
  if (entry.stage === "mandated") throw new CliError("mandated", `${entry.id} is mandated: everyone in the project gets it`);
  if (entry.stage === "proposal") throw new CliError("not_recommended", `${entry.id} is a proposal; use skillet try${out ? " --remove" : ""}`);
  const lock = await readLock(project.root, project.repo, project.project);
  lock.optOut = out ? [...lock.optOut, entry.id] : lock.optOut.filter((id) => id !== entry.id);
  const report = await runSync(ctx, project, { state, lock });
  return { ...report, skill: entry.id, optedOut: out };
}

export async function config(ctx: Ctx, query?: string): Promise<Result> {
  if (!query) throw usage("skillet config <skill> [--set key=value ...]");
  const project = await ctx.requireProject();
  const state = await ctx.state(project.repo, ctx.opts.ref ?? project.ref);
  const entry = resolveSkill(state, query, project.project);
  if (!entry.form.length) throw new CliError("no_questions", `${entry.id} has no questions`);
  const values = await loadValues(project.repo, project.project);
  const { io } = ctx;
  if (ctx.opts.set.length) {
    applyAnswers(values, entry, parseSets(ctx.opts.set));
  } else if (io.interactive) {
    const current = values[entry.id] ?? {};
    const qs = toQuestions(entry, entry.form, await answersElsewhere(project.repo, project.project, entry.id));
    const next: Record<string, string> = {};
    for (let i = 0; i < entry.form.length; i++) next[entry.form[i].key] = await io.ask(entry.form[i], qs[i], current[entry.form[i].key]);
    values[entry.id] = next;
  } else {
    const answers = values[entry.id] ?? {};
    const questions = toQuestions(entry, entry.form, await answersElsewhere(project.repo, project.project, entry.id));
    io.say(`${M}${c.bold(entry.id)}`);
    const kw = Math.max(...questions.map((q) => q.key.length)) + 2;
    for (const q of questions) io.say(`${M}${c.brand(pad(q.key, kw))}${answers[q.key] !== undefined ? c.bold(answers[q.key]) : c.warn("not answered")}  ${c.dim(q.question)}`);
    return { skill: entry.id, answers, questions: [], fields: questions };
  }
  await saveValues(project.repo, project.project, values);
  const report = await runSync(ctx, project, { state, values });
  return { ...report, skill: entry.id, answers: values[entry.id] };
}

export async function vote(ctx: Ctx, query?: string): Promise<Result> {
  if (!query) throw usage("skillet vote <skill> [--remove]");
  const { repo, ref } = await ctx.repo();
  const project = await ctx.project();
  const state = await ctx.state(repo, ref);
  const entry = resolveSkill(state, query, project?.repo === repo ? project.project : undefined);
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
  const project = await ctx.project();
  if (!project) return;
  const root = resolve(skillsRoot(project.root));
  if (dirname(abs) !== root) return;
  const lock = await readLock(project.root, project.repo, project.project);
  if (lock.skills[basename(abs)]) {
    throw new CliError("rendered_copy", `${dir} is your installed copy, with your answers filled in. Get the template with skillet source ${lock.skills[basename(abs)].id}, edit that, and use it instead`);
  }
}

function localError(e: unknown): never {
  if (e instanceof LocalSkillError) throw new CliError("invalid_skill", e.message, EXIT.error, { problems: e.problems });
  throw e;
}

export async function propose(ctx: Ctx, folder?: string): Promise<Result> {
  if (!folder) throw usage("skillet propose <folder> [--org | --project <id>]");
  const { repo, ref } = await ctx.repo();
  const project = await ctx.project();
  let scope: string;
  if (ctx.opts.org) scope = ORG_SCOPE;
  else if (ctx.opts.project) scope = ctx.opts.project;
  else if (project && project.repo === repo) scope = project.project;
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
  const project = await ctx.project();
  const state = await ctx.state(repo, ref);
  const entry = resolveSkill(state, query, project?.repo === repo ? project.project : undefined);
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
  const project = await ctx.project();
  const state = await ctx.state(repo, ref);
  const entry = resolveSkill(state, query, project?.repo === repo ? project.project : undefined);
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
  const project = await ctx.project();
  const state = await ctx.state(repo, ref);
  const entry = resolveSkill(state, query, project?.repo === repo ? project.project : undefined);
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
