import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  buildCatalog,
  CATALOG_FILE,
  catalogFingerprint,
  checkChange,
  CONFIG_FILE,
  countVotes,
  discussionMarker,
  formatProblems,
  GitHub,
  guardVerdict,
  isAdmin,
  isStage,
  loadRemote,
  markerId,
  parseCatalog,
  parseConfig,
  parseRepo,
  projectsIn,
  protectedChanges,
  readyToPromote,
  scanRepo,
  skillDir,
  stableJson,
  type BaseSkill,
  type Catalog,
  type Discussion,
  type RepoRef,
  type SkillRecord,
  type SkilletConfig,
  type VoteMap,
} from "@skillet/core";

// ---- runner plumbing ----

const input = (name: string, fallback = "") => (process.env[`INPUT_${name.toUpperCase().replace(/ /g, "_")}`] ?? fallback).trim();
const log = (msg: string) => console.log(msg);
const warn = (msg: string) => console.log(`::warning::${msg.replace(/\n/g, "%0A")}`);
const fail = (msg: string) => {
  console.log(`::error::${msg.replace(/\n/g, "%0A")}`);
  process.exitCode = 1;
};
function setOutput(name: string, value: string) {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
}
function summary(md: string) {
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + "\n");
}

const workspace = process.env.GITHUB_WORKSPACE ?? process.cwd();
const git = (...args: string[]) => execFileSync("git", args, { cwd: workspace, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).trim();
const BOT_NAME = "github-actions[bot]";
const BOT_EMAIL = "41898282+github-actions[bot]@users.noreply.github.com";
function gitIdentity() {
  git("config", "user.name", BOT_NAME);
  git("config", "user.email", BOT_EMAIL);
}

function event(): any {
  const p = process.env.GITHUB_EVENT_PATH;
  return p && existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : {};
}

function loadConfig(): SkilletConfig {
  const p = join(workspace, CONFIG_FILE);
  return parseConfig(existsSync(p) ? readFileSync(p, "utf8") : null);
}

/** Tree shas of every folder at HEAD, so the catalog can tell clients which skills changed. */
function dirShas(): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of git("ls-tree", "-r", "-d", "HEAD").split("\n")) {
    const m = /^\d+ tree ([0-9a-f]+)\t(.+)$/.exec(line);
    if (m) out.set(m[2], m[1]);
  }
  return out;
}

async function scanWorkspace(cfg: SkilletConfig) {
  const paths = git("ls-files", "-z").split("\0").filter(Boolean);
  const files = paths.filter((p) => existsSync(join(workspace, p))).map((p) => ({ path: p, size: statSync(join(workspace, p)).size }));
  const result = await scanRepo(files, async (p) => readFileSync(join(workspace, p)), cfg, dirShas());
  return { ...result, projects: projectsIn(paths) };
}

// ---- check: pull requests ----

const CHECK_MARKER = "<!-- skillet:check -->";

async function upsertComment(gh: GitHub, repo: RepoRef, issue: number, body: string | null) {
  const comments = await gh.rest<{ id: number; body: string }[]>("GET", `/repos/${repo.owner}/${repo.repo}/issues/${issue}/comments?per_page=100`);
  const mine = comments.find((c) => c.body?.includes(CHECK_MARKER));
  if (body == null) {
    if (mine) await gh.rest("DELETE", `/repos/${repo.owner}/${repo.repo}/issues/comments/${mine.id}`);
    return;
  }
  const full = `${CHECK_MARKER}\n${body}`;
  if (mine) await gh.rest("PATCH", `/repos/${repo.owner}/${repo.repo}/issues/comments/${mine.id}`, { body: full });
  else await gh.rest("POST", `/repos/${repo.owner}/${repo.repo}/issues/${issue}/comments`, { body: full });
}

async function changedFiles(gh: GitHub, repo: RepoRef, pr: number): Promise<string[]> {
  const out: string[] = [];
  for (let page = 1; ; page++) {
    const batch = await gh.rest<{ filename: string; previous_filename?: string }[]>("GET", `/repos/${repo.owner}/${repo.repo}/pulls/${pr}/files?per_page=100&page=${page}`);
    for (const f of batch) {
      out.push(f.filename);
      if (f.previous_filename) out.push(f.previous_filename);
    }
    if (batch.length < 100) return out;
  }
}

async function check(gh: GitHub, repo: RepoRef, cfg: SkilletConfig) {
  const pr = event().pull_request;
  if (!pr) return fail("check runs on pull_request events");
  const author: string = pr.user.login;
  const changed = await changedFiles(gh, repo, pr.number);
  const head = await scanWorkspace(cfg);
  // Rules come from the base branch, so a PR can't make its own author an admin.
  const baseState = await loadRemote(gh, repo, pr.base.ref);
  const rules = baseState.config;
  const base = new Map<string, BaseSkill>(baseState.skills.map((s) => [s.id, { id: s.id, stage: s.stage, author: s.author }]));
  const result = checkChange({ changed, author, cfg: rules, base, head });

  setOutput("self-serve", String(result.selfServe));
  const notes: string[] = [];
  if (result.needsAdmin) notes.push(`This touches recommended/, mandated/ or repo files, so it needs an admin's review (${rules.admins.map((a) => `@${a}`).join(", ") || "no admins listed in skillet.json"}).`);
  if (result.reviewers.length) notes.push(`This edits someone else's proposal; ${result.reviewers.map((r) => `@${r}`).join(", ")} should review it.`);
  if (result.warnings.length) notes.push(`Notes:\n\n${formatProblems(result.warnings)}`);

  if (result.problems.length) {
    const body = [`This change can't go in yet:`, "", formatProblems(result.problems), ...(notes.length ? ["", ...notes] : [])].join("\n");
    await upsertComment(gh, repo, pr.number, body).catch((e) => warn(`could not comment: ${e.message}`));
    summary(body);
    return fail(formatProblems(result.problems));
  }
  await upsertComment(gh, repo, pr.number, notes.length ? notes.join("\n\n") : null).catch(() => {});
  log(`ok: ${result.touched.join(", ") || "no skills touched"}`);
  summary(`Checked ${result.touched.length} skill(s): ${result.touched.map((t) => `\`${t}\``).join(", ")}`);

  if (input("auto-merge", "true") !== "true" || !result.selfServe) return;
  if (pr.draft) return log("draft PR, not merging");
  if (pr.head.repo?.full_name !== `${repo.owner}/${repo.repo}`) return log("PR from a fork, not merging");
  try {
    await gh.rest("PUT", `/repos/${repo.owner}/${repo.repo}/pulls/${pr.number}/merge`, { merge_method: "squash", sha: pr.head.sha });
    log(`merged #${pr.number}`);
    setOutput("merged", "true");
  } catch (e) {
    return warn(`could not merge #${pr.number}: ${(e as Error).message}`);
  }
  // Merges made with GITHUB_TOKEN don't trigger push workflows, so ask for an index run.
  const workflow = input("workflow", "skillet.yml");
  try {
    const { default_branch } = await gh.getRepo(repo);
    await gh.rest("POST", `/repos/${repo.owner}/${repo.repo}/actions/workflows/${workflow}/dispatches`, { ref: default_branch, inputs: { command: "index" } });
  } catch (e) {
    warn(`merged, but could not start the index workflow (${workflow}): ${(e as Error).message}`);
  }
}

// ---- index: catalog, discussions, votes ----

function discussionBody(s: SkillRecord, repo: RepoRef): string {
  return [
    `> ${s.description}`,
    "",
    s.author ? `By @${s.author}.` : "",
    `👍 this post to vote for it. Votes help admins decide what becomes recommended or mandated.`,
    "",
    "```",
    `skillet try ${s.id}`,
    "```",
    "",
    `[Source](https://github.com/${repo.owner}/${repo.repo}/tree/HEAD/${s.path})`,
    "",
    discussionMarker(s.id),
  ]
    .filter((l, i, a) => l || a[i - 1])
    .join("\n");
}

/** On a public repo, only people with access to the repo count. Private repos are already limited to them. */
async function voterFilter(gh: GitHub, repo: RepoRef): Promise<((login: string) => boolean) | undefined> {
  const info = await gh.rest<{ private: boolean }>("GET", `/repos/${repo.owner}/${repo.repo}`);
  if (info.private) return undefined;
  try {
    const members = new Set<string>();
    for (let page = 1; ; page++) {
      const batch = await gh.rest<{ login: string }[]>("GET", `/repos/${repo.owner}/${repo.repo}/collaborators?per_page=100&page=${page}`);
      for (const m of batch) members.add(m.login.toLowerCase());
      if (batch.length < 100) break;
    }
    return (l) => members.has(l);
  } catch (e) {
    warn(`couldn't list collaborators, so every 👍 counts: ${(e as Error).message}`);
    return undefined;
  }
}

async function syncDiscussions(gh: GitHub, repo: RepoRef, cfg: SkilletConfig, skills: SkillRecord[], previous: Catalog | null): Promise<VoteMap> {
  const votes: VoteMap = {};
  const { repoId, categoryId } = await gh.discussionCategory(repo, cfg.votes.category);
  if (!categoryId) {
    warn(`no discussion category "${cfg.votes.category}"; votes are off until you create it (Settings → Discussions) or set votes.category in ${CONFIG_FILE}`);
    return votes;
  }
  const allowed = await voterFilter(gh, repo);
  const existing = await gh.listDiscussions(repo, categoryId);
  const byId = new Map<string, Discussion>();
  for (const d of existing) {
    const id = markerId(d.body);
    if (!id) continue;
    const prev = byId.get(id);
    if (!prev || (prev.closed && !d.closed)) byId.set(id, d);
  }
  const before = new Map((previous?.skills ?? []).map((s) => [s.id, s]));
  for (const s of skills) {
    const d = byId.get(s.id);
    if (!d) {
      const made = await gh.createDiscussion(repoId, categoryId, s.id, discussionBody(s, repo));
      log(`opened discussion #${made.number} for ${s.id}`);
      votes[s.id] = { votes: 0, discussion: { number: made.number, url: made.url } };
      continue;
    }
    if (d.closed) {
      await gh.reopenDiscussion(d.id).catch((e) => warn(`could not reopen #${d.number}: ${e.message}`));
    }
    const was = before.get(s.id);
    if (was && was.stage !== s.stage) {
      const note = s.stage === "proposal" ? `Moved back to **proposal**.` : `Now **${s.stage}**: everyone in ${s.scope === "org" ? "every project" : s.scope} gets it on their next \`skillet sync\`${s.stage === "recommended" ? ", unless they opt out" : ""}. 🎉`;
      await gh.commentDiscussion(d.id, note).catch((e) => warn(`could not comment on #${d.number}: ${e.message}`));
    }
    votes[s.id] = { votes: countVotes(d, [d.author, s.author], allowed), discussion: { number: d.number, url: d.url } };
  }
  // Close threads for skills that were in the last catalog and are gone now.
  const live = new Set(skills.map((s) => s.id));
  for (const [id, d] of byId) {
    if (live.has(id) || d.closed || !before.has(id)) continue;
    try {
      await gh.commentDiscussion(d.id, "This skill was removed from the repo.");
      await gh.closeDiscussion(d.id);
      log(`closed discussion #${d.number} (${id})`);
    } catch (e) {
      warn(`could not close discussion #${d.number}: ${(e as Error).message}`);
    }
  }
  return votes;
}

const READY_LABEL = "skillet";
const READY_TITLE = "Ready to promote";

async function updateReadyIssue(gh: GitHub, repo: RepoRef, catalog: Catalog) {
  const p = `/repos/${repo.owner}/${repo.repo}`;
  const ready = readyToPromote(catalog);
  const issues = await gh.rest<{ number: number; title: string; state: string; body: string | null }[]>("GET", `${p}/issues?labels=${READY_LABEL}&state=all&per_page=50`);
  const issue = issues.find((i) => i.title === READY_TITLE);
  const body = ready.length
    ? [
        `Proposals with at least ${catalog.votes.ready} votes:`,
        "",
        "| Skill | Votes | Author | Discussion |",
        "| --- | --- | --- | --- |",
        ...ready.map((c) => `| \`${c.id}\` | ${c.votes} | ${c.author ? `@${c.author}` : ""} | ${c.discussion ? `#${c.discussion.number}` : ""} |`),
        "",
        "An admin can promote one with `skillet promote <skill> recommended`, or from **Actions → skillet → Run workflow**.",
      ].join("\n")
    : "Nothing is ready right now.";
  if (!issue && !ready.length) return;
  if (!issue) {
    await gh.rest("POST", `${p}/labels`, { name: READY_LABEL, color: "c2410c" }).catch(() => {});
    await gh.rest("POST", `${p}/issues`, { title: READY_TITLE, body, labels: [READY_LABEL] });
    return;
  }
  const state = ready.length ? "open" : "closed";
  if (issue.body !== body || issue.state !== state) await gh.rest("PATCH", `${p}/issues/${issue.number}`, { body, state });
}

function writeIfChanged(rel: string, text: string): boolean {
  const p = join(workspace, rel);
  if (existsSync(p) && readFileSync(p, "utf8") === text) return false;
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text);
  return true;
}

async function index(gh: GitHub, repo: RepoRef, cfg: SkilletConfig) {
  const { skills, problems, projects } = await scanWorkspace(cfg);
  for (const p of problems) (p.warning ? log : warn)(`${p.path}: ${p.message}`);
  const catPath = join(workspace, CATALOG_FILE);
  const previous = existsSync(catPath) ? parseCatalog(readFileSync(catPath, "utf8")) : null;
  let votes: VoteMap = {};
  if (input("discussions", "true") === "true") {
    try {
      votes = await syncDiscussions(gh, repo, cfg, skills, previous);
    } catch (e) {
      warn(`discussions sync failed, building the catalog without votes: ${(e as Error).message}`);
      // Keep the last known counts rather than dropping everyone to zero.
      for (const s of previous?.skills ?? []) if (s.discussion) votes[s.id] = { votes: s.votes, discussion: s.discussion };
    }
  }
  const catalog = buildCatalog(skills, votes, cfg, projects);
  // Keep the old timestamp when nothing else changed, so scheduled runs don't commit noise.
  if (previous && catalogFingerprint(previous) === catalogFingerprint(catalog)) catalog.generatedAt = previous.generatedAt;
  const changed = writeIfChanged(CATALOG_FILE, stableJson(catalog));

  if (input("ready-issue", "true") === "true") {
    await updateReadyIssue(gh, repo, catalog).catch((e) => warn(`ready issue: ${(e as Error).message}`));
  }
  const by = (st: string) => catalog.skills.filter((s) => s.stage === st).length;
  summary(`**${catalog.skills.length} skills**: ${by("mandated")} mandated, ${by("recommended")} recommended, ${by("proposal")} proposals (${readyToPromote(catalog).length} ready). ${problems.filter((p) => !p.warning).length} problem(s).`);
  setOutput("changed", String(changed));
  if (!changed) return log("catalog up to date");
  if (input("commit", "true") !== "true") return log(`updated ${CATALOG_FILE} (not committing)`);
  gitIdentity();
  git("add", CATALOG_FILE);
  git("commit", "-m", "Update skill catalog [skip ci]");
  git("push");
  log(`committed ${CATALOG_FILE}`);
}

// ---- guard: undo protected changes no admin let in ----

async function guard(gh: GitHub, repo: RepoRef) {
  const ev = event();
  const before: string = ev.before;
  const after: string = ev.after ?? git("rev-parse", "HEAD");
  if (!before || /^0+$/.test(before)) return log("no previous commit to compare with");
  // Admins come from before the push, so a push can't make its own author an admin.
  let cfgText: string | null = null;
  try {
    cfgText = execFileSync("git", ["show", `${before}:${CONFIG_FILE}`], { cwd: workspace, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {}
  const cfg = parseConfig(cfgText);
  if (!cfg.guard) return log("guard is off in skillet.json");
  if (!cfg.admins.length) return warn(`guard is on but ${CONFIG_FILE} lists no admins, so it can't tell who may change protected paths; doing nothing`);
  const pusher: string = ev.sender?.login ?? ev.pusher?.name ?? "";
  const shas = git("rev-list", "--reverse", "--no-merges", `${before}..${after}`).split("\n").filter(Boolean);
  const bad: { sha: string; paths: string[]; who: string }[] = [];
  for (const sha of shas) {
    const author = git("log", "-1", "--format=%ae", sha);
    const paths = git("diff-tree", "--no-commit-id", "--name-only", "-r", sha).split("\n").filter(Boolean);
    const touched = protectedChanges(paths);
    if (!touched.length) continue;
    if (author === BOT_EMAIL && paths.every((p) => p === CATALOG_FILE)) continue;
    const pulls = (await gh.commitPulls(repo, sha).catch(() => [])).filter((p) => p.merged_at);
    let verdict: string | null = null;
    let who = pusher;
    if (pulls.length) {
      for (const p of pulls) {
        const full = await gh.getPull(repo, p.number);
        const reviews = await gh.pullReviews(repo, p.number);
        const approvedBy = reviews.filter((r) => r.state === "APPROVED" && r.user).map((r) => r.user!.login);
        who = full.merged_by?.login ?? who;
        verdict = guardVerdict(cfg, { viaPull: true, mergedBy: full.merged_by?.login, approvedBy });
        if (verdict) break;
      }
    } else {
      verdict = guardVerdict(cfg, { viaPull: false, pushedBy: pusher });
    }
    if (verdict) log(`${sha.slice(0, 7)}: ${verdict}`);
    else bad.push({ sha, paths: touched, who });
  }
  if (!bad.length) return log("no unapproved changes to protected paths");

  gitIdentity();
  const reverted: string[] = [];
  for (const b of [...bad].reverse()) {
    try {
      git("revert", "--no-edit", b.sha);
      reverted.push(b.sha);
    } catch (e) {
      try {
        git("revert", "--abort");
      } catch {}
      warn(`could not revert ${b.sha.slice(0, 7)} cleanly: ${(e as Error).message}`);
    }
  }
  if (reverted.length) git("push");
  const lines = bad.map((b) => `- ${b.sha.slice(0, 7)} by @${b.who || "unknown"}${reverted.includes(b.sha) ? " (reverted)" : " (**could not revert**; fix by hand)"}: ${b.paths.map((p) => `\`${p}\``).join(", ")}`);
  const body = [
    `These commits changed recommended/, mandated/ or repo files without an admin merging or approving them:`,
    "",
    ...lines,
    "",
    `Admins (${cfg.admins.map((a) => `@${a}`).join(", ")}): if a change was fine, revert the revert. On GitHub Team or Enterprise, branch protection with CODEOWNERS stops this before merge.`,
  ].join("\n");
  await gh.rest("POST", `/repos/${repo.owner}/${repo.repo}/issues`, { title: "Skillet guard reverted unapproved changes", body, labels: [READY_LABEL] }).catch((e) => warn(`could not open an issue: ${e.message}`));
  summary(body);
  warn(`reverted ${reverted.length} commit(s)`);
}

// ---- promote (workflow_dispatch) ----

async function promote(gh: GitHub, repo: RepoRef, cfg: SkilletConfig) {
  const actor = process.env.GITHUB_ACTOR ?? "";
  if (!isAdmin(cfg, actor)) return fail(`${actor} is not an admin in ${CONFIG_FILE}`);
  const id = input("skill").toLowerCase();
  const stage = input("stage", "recommended");
  if (!isStage(stage)) return fail(`"${stage}" isn't a stage: proposal, recommended or mandated`);
  const { skills } = await scanWorkspace(cfg);
  const skill = skills.find((s) => s.id === id);
  if (!skill) return fail(`no skill "${id}"`);
  if (skill.stage === stage) return fail(`${id} is already ${stage}`);
  const target = skillDir(skill.scope, stage, skill.name);

  const branch = `skillet/promote/${skill.name}-${stage}-${Date.now().toString(36)}`;
  const base = git("rev-parse", "--abbrev-ref", "HEAD");
  gitIdentity();
  git("checkout", "-b", branch);
  mkdirSync(dirname(join(workspace, target)), { recursive: true });
  git("mv", skill.path, target);
  const title = `Move ${skill.id} to ${stage}`;
  git("commit", "-m", title);
  git("push", "-u", "origin", branch);
  const body = `Moves \`${skill.path}/\` to \`${target}/\`.\n\nRequested by @${actor}.`;
  try {
    const pr = await gh.createPull(repo, branch, base, title, body);
    log(`opened ${pr.html_url}`);
    summary(`Opened [#${pr.number}](${pr.html_url}).`);
  } catch (e) {
    const url = `https://github.com/${repo.owner}/${repo.repo}/compare/${base}...${encodeURIComponent(branch)}?expand=1&title=${encodeURIComponent(title)}`;
    warn(`pushed ${branch} but could not open the pull request (${(e as Error).message}). Open it here: ${url}`);
    summary(`Pushed \`${branch}\`. [Open the pull request](${url}).\n\nTo let the workflow open it, turn on **Settings → Actions → General → Allow GitHub Actions to create and approve pull requests**.`);
  }
}

// ---- entry ----

async function main() {
  const token = input("token") || process.env.GITHUB_TOKEN;
  if (!token) return fail("no token: pass `token: ${{ github.token }}`");
  const repo = parseRepo(process.env.GITHUB_REPOSITORY ?? "");
  const gh = new GitHub(token, { apiUrl: process.env.GITHUB_API_URL });
  const cfg = loadConfig();
  const ev = event();
  const command = input("command") || (ev.pull_request ? "check" : "index");
  log(`skillet ${command} on ${repo.owner}/${repo.repo}`);
  if (command === "check") return check(gh, repo, cfg);
  if (command === "index") return index(gh, repo, cfg);
  if (command === "guard") return guard(gh, repo);
  if (command === "promote") return promote(gh, repo, cfg);
  fail(`unknown command "${command}" (check, index, guard or promote)`);
}

main().catch((e) => fail((e as Error).stack ?? String(e)));
