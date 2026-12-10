import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  buildCatalog,
  buildMarketplace,
  CATALOG_FILE,
  catalogFingerprint,
  checkChange,
  CONFIG_FILE,
  discussionMarker,
  formatProblems,
  GitHub,
  isMaintainer,
  MARKETPLACE_FILE,
  markerId,
  parseConfig,
  parseRepo,
  promotionCandidates,
  scanRepo,
  stableJson,
  type Catalog,
  type CommonsConfig,
  type RepoRef,
  type SkillRecord,
  type VoteMap,
} from "@skill-commons/core";

// ---- runner plumbing ----

const input = (name: string, fallback = "") => (process.env[`INPUT_${name.toUpperCase().replace(/ /g, "_")}`] ?? fallback).trim();
const log = (msg: string) => console.log(msg);
const warn = (msg: string) => console.log(`::warning::${msg}`);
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
const git = (...args: string[]) => execFileSync("git", args, { cwd: workspace, encoding: "utf8" }).trim();

function event(): any {
  const p = process.env.GITHUB_EVENT_PATH;
  return p && existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : {};
}

function loadConfig(): CommonsConfig {
  const p = join(workspace, CONFIG_FILE);
  return parseConfig(existsSync(p) ? readFileSync(p, "utf8") : null);
}

async function scanWorkspace(cfg: CommonsConfig) {
  const paths = git("ls-files", "-z").split("\0").filter(Boolean);
  const files = paths.filter((p) => existsSync(join(workspace, p))).map((p) => ({ path: p, size: statSync(join(workspace, p)).size }));
  return scanRepo(files, async (p) => readFileSync(join(workspace, p), "utf8"), cfg);
}

// ---- check: pull requests ----

const CHECK_MARKER = "<!-- skill-commons:check -->";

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
    const batch = await gh.rest<{ filename: string; previous_filename?: string }[]>(
      "GET",
      `/repos/${repo.owner}/${repo.repo}/pulls/${pr}/files?per_page=100&page=${page}`,
    );
    for (const f of batch) {
      out.push(f.filename);
      if (f.previous_filename) out.push(f.previous_filename);
    }
    if (batch.length < 100) return out;
  }
}

async function check(gh: GitHub, repo: RepoRef, cfg: CommonsConfig) {
  const ev = event();
  const pr = ev.pull_request;
  if (!pr) return fail("check runs on pull_request events");
  const author: string = pr.user.login;
  const changed = await changedFiles(gh, repo, pr.number);
  const { problems: scanProblems } = await scanWorkspace(cfg);
  const result = checkChange(changed, author, cfg, scanProblems);

  setOutput("self-serve", String(result.selfServe));
  if (result.problems.length) {
    const body = `This change can't go in yet:\n\n${formatProblems(result.problems)}`;
    await upsertComment(gh, repo, pr.number, body).catch((e) => warn(`could not comment: ${e.message}`));
    summary(body);
    return fail(formatProblems(result.problems));
  }
  await upsertComment(gh, repo, pr.number, null).catch(() => {});
  log(`ok: ${result.touched.join(", ") || "no skills touched"}`);
  summary(`Checked ${result.touched.length} skill(s): ${result.touched.map((t) => `\`${t}\``).join(", ")}`);

  if (input("auto-merge", "true") !== "true" || !result.selfServe) return;
  if (pr.draft) return log("draft PR, not merging");
  if (pr.head.repo?.full_name !== `${repo.owner}/${repo.repo}`) return log("PR from a fork, not merging");
  try {
    await gh.rest("PUT", `/repos/${repo.owner}/${repo.repo}/pulls/${pr.number}/merge`, {
      merge_method: "squash",
      sha: pr.head.sha,
    });
    log(`merged #${pr.number}`);
    setOutput("merged", "true");
  } catch (e) {
    return warn(`could not merge #${pr.number}: ${(e as Error).message}`);
  }
  // Merges made with GITHUB_TOKEN don't trigger push workflows, so ask for an index run.
  const workflow = input("index-workflow", "commons.yml");
  try {
    const { default_branch } = await gh.getRepo(repo);
    await gh.rest("POST", `/repos/${repo.owner}/${repo.repo}/actions/workflows/${workflow}/dispatches`, {
      ref: default_branch,
      inputs: { command: "index" },
    });
  } catch (e) {
    warn(`merged, but could not start the index workflow (${workflow}): ${(e as Error).message}`);
  }
}

// ---- index: catalog, marketplace, discussions, votes ----

function discussionBody(s: SkillRecord, cfg: CommonsConfig, repo: RepoRef): string {
  const install =
    s.tier === "org"
      ? `/plugin install org@${cfg.name}`
      : `skc try ${s.id}\n# or, in Claude Code:\n/plugin install ${s.author}--${s.name}@${cfg.name}`;
  return [
    `> ${s.description}`,
    "",
    s.tier === "org" ? "Adopted by the org." : `By @${s.author}. Upvote this discussion if it helps your work.`,
    "",
    "```",
    install,
    "```",
    "",
    `[Source](https://github.com/${repo.owner}/${repo.repo}/tree/HEAD/${s.path})`,
    "",
    discussionMarker(s.id),
  ].join("\n");
}

async function syncDiscussions(gh: GitHub, repo: RepoRef, cfg: CommonsConfig, skills: SkillRecord[]): Promise<VoteMap> {
  const votes: VoteMap = {};
  const { repoId, categoryId } = await gh.discussionCategory(repo, cfg.discussions.category);
  if (!categoryId) {
    warn(`no discussion category "${cfg.discussions.category}"; votes are off until you create it (Settings → Discussions)`);
    return votes;
  }
  const existing = await gh.listDiscussions(repo, categoryId);
  const byId = new Map<string, (typeof existing)[number]>();
  for (const d of existing) {
    const id = markerId(d.body);
    if (!id) continue;
    // Prefer an open thread if there are several.
    const prev = byId.get(id);
    if (!prev || (prev.closed && !d.closed)) byId.set(id, d);
  }
  const live = new Set(skills.map((s) => s.id));
  for (const s of skills) {
    let d = byId.get(s.id);
    if (!d) {
      const made = await gh.createDiscussion(repoId, categoryId, s.id, discussionBody(s, cfg, repo));
      log(`opened discussion #${made.number} for ${s.id}`);
      votes[s.id] = { votes: 0, discussion: { number: made.number, url: made.url } };
      continue;
    }
    votes[s.id] = { votes: d.upvoteCount, discussion: { number: d.number, url: d.url } };
  }
  for (const [id, d] of byId) {
    if (live.has(id) || d.closed) continue;
    const promoted = skills.find((s) => s.tier === "org" && s.name === id.split("/")[1]);
    const note = promoted ? `Promoted to the org set: ${promoted.id}. 🎉` : "This skill was removed from the commons.";
    try {
      await gh.commentDiscussion(d.id, note);
      await gh.closeDiscussion(d.id);
      log(`closed discussion #${d.number} (${id})`);
    } catch (e) {
      warn(`could not close discussion #${d.number}: ${(e as Error).message}`);
    }
  }
  return votes;
}

const PROMO_LABEL = "skill-commons";
const PROMO_TITLE = "Promotion candidates";

async function updatePromotionIssue(gh: GitHub, repo: RepoRef, catalog: Catalog) {
  const p = `/repos/${repo.owner}/${repo.repo}`;
  const candidates = promotionCandidates(catalog);
  const issues = await gh.rest<{ number: number; title: string; state: string }[]>("GET", `${p}/issues?labels=${PROMO_LABEL}&state=all&per_page=50`);
  const issue = issues.find((i) => i.title === PROMO_TITLE);
  const body = candidates.length
    ? [
        `Skills with at least ${catalog.promotion.minVotes} votes:`,
        "",
        "| Skill | Votes | Discussion |",
        "| --- | --- | --- |",
        ...candidates.map((c) => `| \`${c.id}\` | ${c.votes} | ${c.discussion ? `#${c.discussion.number}` : ""} |`),
        "",
        "A maintainer can promote one from **Actions → commons → Run workflow**, with command `promote` and the skill id.",
      ].join("\n")
    : "No candidates right now.";
  if (!issue && !candidates.length) return;
  if (!issue) {
    await gh.rest("POST", `${p}/labels`, { name: PROMO_LABEL, color: "6e56cf" }).catch(() => {});
    await gh.rest("POST", `${p}/issues`, { title: PROMO_TITLE, body, labels: [PROMO_LABEL] });
    return;
  }
  await gh.rest("PATCH", `${p}/issues/${issue.number}`, { body, state: candidates.length ? "open" : "closed" });
}

function writeIfChanged(rel: string, text: string): boolean {
  const p = join(workspace, rel);
  if (existsSync(p) && readFileSync(p, "utf8") === text) return false;
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text);
  return true;
}

async function index(gh: GitHub, repo: RepoRef, cfg: CommonsConfig) {
  const { skills, problems } = await scanWorkspace(cfg);
  for (const p of problems) warn(`${p.path}: ${p.message}`);
  let votes: VoteMap = {};
  if (input("discussions", "true") === "true") {
    try {
      votes = await syncDiscussions(gh, repo, cfg, skills);
    } catch (e) {
      warn(`discussions sync failed, building the catalog without votes: ${(e as Error).message}`);
    }
  }
  const catalog = buildCatalog(skills, votes, cfg);

  // Keep the old timestamp when nothing else changed, so scheduled runs don't commit noise.
  const catPath = join(workspace, CATALOG_FILE);
  if (existsSync(catPath)) {
    try {
      const old = JSON.parse(readFileSync(catPath, "utf8")) as Catalog;
      if (catalogFingerprint(old) === catalogFingerprint(catalog)) catalog.generatedAt = old.generatedAt;
    } catch {}
  }
  const changed = [
    writeIfChanged(CATALOG_FILE, stableJson(catalog)) && CATALOG_FILE,
    writeIfChanged(MARKETPLACE_FILE, stableJson(buildMarketplace(skills, cfg))) && MARKETPLACE_FILE,
  ].filter(Boolean) as string[];

  if (input("promotion-issue", "true") === "true") {
    await updatePromotionIssue(gh, repo, catalog).catch((e) => warn(`promotion issue: ${(e as Error).message}`));
  }

  summary(
    `**${catalog.skills.length} skills** (${catalog.skills.filter((s) => s.tier === "org").length} org), ` +
      `${promotionCandidates(catalog).length} promotion candidate(s), ${problems.length} problem(s).`,
  );
  setOutput("changed", String(changed.length > 0));
  if (!changed.length) return log("catalog up to date");
  if (input("commit", "true") !== "true") return log(`updated ${changed.join(", ")} (not committing)`);
  git("config", "user.name", "github-actions[bot]");
  git("config", "user.email", "41898282+github-actions[bot]@users.noreply.github.com");
  git("add", ...changed);
  git("commit", "-m", "Update skill catalog [skip ci]");
  git("push");
  log(`committed ${changed.join(", ")}`);
}

// ---- promote ----

async function promote(gh: GitHub, repo: RepoRef, cfg: CommonsConfig) {
  const actor = process.env.GITHUB_ACTOR ?? "";
  if (!isMaintainer(cfg, actor)) return fail(`${actor} is not a maintainer in ${CONFIG_FILE}`);
  const id = input("skill").toLowerCase();
  const { skills } = await scanWorkspace(cfg);
  const skill = skills.find((s) => s.id === id && s.tier === "community");
  if (!skill) return fail(`no community skill "${id}"`);
  const target = `org/${skill.name}`;
  if (existsSync(join(workspace, target))) return fail(`${target} already exists`);

  const branch = `promote/${skill.author}-${skill.name}`;
  const base = git("rev-parse", "--abbrev-ref", "HEAD");
  git("config", "user.name", "github-actions[bot]");
  git("config", "user.email", "41898282+github-actions[bot]@users.noreply.github.com");
  git("checkout", "-b", branch);
  mkdirSync(join(workspace, "org"), { recursive: true });
  git("mv", skill.path, target);
  git("commit", "-m", `Promote ${skill.id} to the org set`);
  git("push", "--force", "-u", "origin", branch);
  const title = `Promote ${skill.id} to the org set`;
  const body = [
    `Moves \`${skill.path}\` to \`${target}\`, so it ships in the \`org\` plugin for everyone.`,
    "",
    `Requested by @${actor}. Original author: @${skill.author}.`,
  ].join("\n");
  try {
    const pr = await gh.createPull(repo, branch, base, title, body);
    log(`opened ${pr.html_url}`);
    summary(`Opened [#${pr.number}](${pr.html_url}) to promote \`${skill.id}\`.`);
  } catch (e) {
    // Repos can forbid Actions from opening PRs; the branch is pushed, so hand over a link.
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
  const command = input("command") || (event().pull_request ? "check" : "index");
  log(`skill-commons ${command} on ${repo.owner}/${repo.repo}`);
  if (command === "check") return check(gh, repo, cfg);
  if (command === "index") return index(gh, repo, cfg);
  if (command === "promote") return promote(gh, repo, cfg);
  fail(`unknown command "${command}" (check, index or promote)`);
}

main().catch((e) => fail((e as Error).stack ?? String(e)));
