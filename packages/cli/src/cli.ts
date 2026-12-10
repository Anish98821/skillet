import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";
import {
  CONFIG_FILE,
  downloadSkill,
  findSkill,
  GitHub,
  installSkill,
  listInstalled,
  liveVotes,
  loadCatalog,
  loadUserConfig,
  parseConfig,
  parseRepo,
  publishPlan,
  readLocalSkill,
  removeSkill,
  repoString,
  saveUserConfig,
  searchSkills,
  SET_NAME,
  type CatalogEntry,
  type InstalledSkill,
  type RemoteCatalog,
  type Scope,
  type SetItem,
  type TreeEntry,
} from "@skilet/core";

declare const VERSION: string;

const HELP = `skilet — share and try Claude skills through a commons repo

  skilet follow <owner/repo>        add a commons repo (first one is the default)
  skilet unfollow <owner/repo>
  skilet repos                      list followed repos

  skilet list [--org|--community]   skills in the commons
  skilet search <words>
  skilet show <id>

  skilet try <id> [--project]       install a skill for you (or this project)
  skilet remove <name> [--project]
  skilet installed                  skills installed here and for you
  skilet update                     refresh installed commons skills

  skilet publish <folder>           open a PR adding your skill
  skilet vote <id> | skilet unvote <id>

  skilet set save <name> [--user]   save this project's commons skills as a set
  skilet set apply <name> [--replace] [--user]
  skilet set list | skilet set rm <name>

Options: --repo <owner/repo>, --json, --force
Auth: GITHUB_TOKEN, GH_TOKEN or \`gh auth token\`.`;

class UsageError extends Error {}

const { values: opts, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    repo: { type: "string" },
    project: { type: "boolean" },
    user: { type: "boolean" },
    org: { type: "boolean" },
    community: { type: "boolean" },
    replace: { type: "boolean" },
    json: { type: "boolean" },
    force: { type: "boolean" },
    help: { type: "boolean", short: "h" },
    version: { type: "boolean", short: "v" },
  },
});

// ---- helpers ----

let ghClient: GitHub | null = null;
function gh(): GitHub {
  if (ghClient) return ghClient;
  let token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (!token) {
    try {
      token = execFileSync("gh", ["auth", "token"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    } catch {}
  }
  if (!token) throw new UsageError("no GitHub token: run `gh auth login` or set GITHUB_TOKEN");
  return (ghClient = new GitHub(token));
}

async function repos(): Promise<string[]> {
  if (opts.repo) return [repoString(parseRepo(opts.repo))];
  const cfg = await loadUserConfig();
  if (!cfg.repos.length) throw new UsageError("follow a commons repo first: skilet follow <owner/repo>");
  return cfg.repos;
}

async function catalogs(): Promise<RemoteCatalog[]> {
  return Promise.all((await repos()).map((r) => loadCatalog(gh(), parseRepo(r))));
}

const voted = new Set<string>();

/** Replace catalog vote counts (updated by the index run) with live ones. */
async function refreshVotes(cat: RemoteCatalog): Promise<void> {
  const withThreads = cat.catalog.skills.filter((s) => s.tier === "community" && s.discussion);
  if (!withThreads.length) return;
  try {
    const live = await liveVotes(gh(), cat.repo, withThreads.map((s) => s.discussion!.number));
    for (const s of withThreads) {
      const v = live.get(s.discussion!.number);
      if (!v) continue;
      s.votes = v.votes;
      s.candidate = v.votes >= cat.catalog.promotion.minVotes;
      if (v.mine) voted.add(s.id);
    }
  } catch {
    // Catalog counts are fine as a fallback.
  }
}

/** Resolve an id across followed repos. `acme/commons:anish/tidy` pins the repo. */
async function resolve(query: string): Promise<{ cat: RemoteCatalog; entry: CatalogEntry }> {
  let q = query;
  let pinned: string | undefined;
  const colon = query.indexOf(":");
  if (colon > 0) {
    pinned = repoString(parseRepo(query.slice(0, colon)));
    q = query.slice(colon + 1);
  }
  const cats = pinned ? [await loadCatalog(gh(), parseRepo(pinned))] : await catalogs();
  const hits: { cat: RemoteCatalog; entry: CatalogEntry }[] = [];
  const errors: string[] = [];
  for (const cat of cats) {
    try {
      hits.push({ cat, entry: findSkill(cat.catalog, q) });
    } catch (e) {
      errors.push((e as Error).message);
    }
  }
  if (hits.length === 1) return hits[0];
  if (hits.length > 1) throw new UsageError(`"${q}" is in several repos; use ${hits.map((h) => `${repoString(h.cat.repo)}:${h.entry.id}`).join(" or ")}`);
  throw new UsageError(errors.find((e) => e.includes("ambiguous")) ?? `no skill "${q}"`);
}

const scope = (): Scope => (opts.project ? "project" : "user");

function pad(s: string, n: number) {
  return s.length >= n ? s : s + " ".repeat(n - s.length);
}

function truncate(s: string, n: number) {
  const one = s.replace(/\s+/g, " ");
  return one.length > n ? one.slice(0, n - 1) + "…" : one;
}

function printEntries(entries: CatalogEntry[], installedIds: Set<string>) {
  if (!entries.length) return console.log("No skills.");
  const w = Math.min(40, Math.max(...entries.map((e) => e.id.length)) + 2);
  const cols = process.stdout.columns || 100;
  for (const e of entries) {
    const mark = installedIds.has(e.id) ? "✓" : " ";
    const votes = e.tier === "org" ? "org" : `${voted.has(e.id) ? "▲" : "△"}${e.votes}`;
    console.log(`${mark} ${pad(e.id, w)}${pad(votes, 6)}${truncate(e.description, Math.max(20, cols - w - 10))}`);
  }
}

async function installedIds(): Promise<Set<string>> {
  const all = [...(await listInstalled("user")), ...(await listInstalled("project"))];
  return new Set(all.flatMap((s) => (s.provenance ? [s.provenance.id] : [])));
}

function out(json: unknown, text: () => void) {
  if (opts.json) console.log(JSON.stringify(json, null, 2));
  else text();
}

// ---- commands ----

async function follow(arg?: string) {
  if (!arg) throw new UsageError("skilet follow <owner/repo>");
  const r = parseRepo(arg);
  const { catalog } = await loadCatalog(gh(), r);
  const cfg = await loadUserConfig();
  const name = repoString(r);
  if (!cfg.repos.includes(name)) cfg.repos.push(name);
  await saveUserConfig(cfg);
  console.log(`Following ${catalog.displayName} (${name}), ${catalog.skills.length} skill${catalog.skills.length === 1 ? "" : "s"}.`);
}

async function unfollow(arg?: string) {
  if (!arg) throw new UsageError("skilet unfollow <owner/repo>");
  const cfg = await loadUserConfig();
  const name = repoString(parseRepo(arg));
  cfg.repos = cfg.repos.filter((r) => r !== name);
  await saveUserConfig(cfg);
}

async function list(query?: string) {
  const cats = await catalogs();
  await Promise.all(cats.map(refreshVotes));
  const ids = await installedIds();
  const all = cats.flatMap((c) => {
    let e = query ? searchSkills(c.catalog, query) : c.catalog.skills;
    if (opts.org) e = e.filter((s) => s.tier === "org");
    if (opts.community) e = e.filter((s) => s.tier === "community");
    return e.map((entry) => ({ repo: repoString(c.repo), entry }));
  });
  out(
    all.map(({ repo, entry }) => ({ repo, ...entry, installed: ids.has(entry.id) })),
    () => {
      for (const c of cats) {
        const mine = all.filter((a) => a.repo === repoString(c.repo)).map((a) => a.entry);
        if (cats.length > 1) console.log(`\n${c.catalog.displayName} (${repoString(c.repo)})`);
        printEntries(mine, ids);
      }
    },
  );
}

async function show(arg?: string) {
  if (!arg) throw new UsageError("skilet show <id>");
  const { cat, entry } = await resolve(arg);
  await refreshVotes(cat);
  const md = await gh().getText(cat.repo, `${entry.path}/SKILL.md`, cat.ref);
  out({ repo: repoString(cat.repo), ...entry, skillMd: md }, () => {
    console.log(`${entry.id}  ${entry.tier === "org" ? "org" : `${voted.has(entry.id) ? "▲" : "△"}${entry.votes}`}`);
    if (entry.discussion) console.log(entry.discussion.url);
    console.log("");
    console.log(md ?? "(SKILL.md not found)");
  });
}

async function tryCmd(arg?: string) {
  if (!arg) throw new UsageError("skilet try <id> [--project]");
  const { cat, entry } = await resolve(arg);
  const { sha, files } = await downloadSkill(gh(), cat.repo, cat.ref, entry);
  const dir = await installSkill(scope(), entry.name, files, { repo: repoString(cat.repo), id: entry.id, sha }, { force: opts.force });
  console.log(`Installed ${entry.id} → ${dir}`);
  if (entry.tier === "community" && entry.discussion) console.log(`Like it? skilet vote ${entry.id}`);
}

async function remove(arg?: string) {
  if (!arg) throw new UsageError("skilet remove <name> [--project]");
  const name = arg.includes("/") ? arg.split("/").pop()! : arg;
  const ok = await removeSkill(scope(), name, { force: opts.force });
  if (!ok) throw new UsageError(`no ${scope()} skill "${name}"`);
  console.log(`Removed ${name}.`);
}

async function installed() {
  const all = [...(await listInstalled("project")), ...(await listInstalled("user"))];
  out(all, () => {
    if (!all.length) return console.log("No skills installed.");
    const w = Math.max(...all.map((s) => s.name.length)) + 2;
    for (const s of all) {
      const from = s.provenance ? `${s.provenance.id}@${s.provenance.repo}` : "local";
      console.log(`${pad(s.scope, 9)}${pad(s.name, w)}${from}`);
    }
  });
}

async function update() {
  const scopes: Scope[] = opts.project ? ["project"] : ["project", "user"];
  const targets: InstalledSkill[] = [];
  for (const s of scopes) targets.push(...(await listInstalled(s)).filter((i) => i.provenance));
  if (!targets.length) return console.log("Nothing to update.");
  const cache = new Map<string, RemoteCatalog>();
  const treeCache = new Map<string, Promise<TreeEntry[]>>();
  let changed = 0;
  for (const t of targets) {
    const p = t.provenance!;
    try {
      let cat = cache.get(p.repo);
      if (!cat) cache.set(p.repo, (cat = await loadCatalog(gh(), parseRepo(p.repo))));
      let entry = cat.catalog.skills.find((s) => s.id === p.id);
      if (!entry) {
        // Promoted skills move from <author>/<name> to org/<name>.
        entry = cat.catalog.skills.find((s) => s.tier === "org" && s.name === t.name);
        if (!entry) {
          console.log(`- ${t.name}: ${p.id} is gone from ${p.repo}`);
          continue;
        }
      }
      let trees = treeCache.get(p.repo);
      if (!trees) treeCache.set(p.repo, (trees = gh().getTree(cat.repo, cat.ref).then((t) => t.entries)));
      const folderSha = (await trees).find((e) => e.type === "tree" && e.path === entry!.path)?.sha;
      if (folderSha === p.sha && entry.id === p.id) continue;
      const { sha, files } = await downloadSkill(gh(), cat.repo, cat.ref, entry);
      await installSkill(t.scope, t.name, files, { repo: p.repo, id: entry.id, sha }, { force: true });
      changed++;
      console.log(`↻ ${t.name}${entry.id !== p.id ? ` (now ${entry.id})` : ""}`);
    } catch (e) {
      console.log(`- ${t.name}: ${(e as Error).message}`);
    }
  }
  if (!changed) console.log("Up to date.");
}

async function publish(arg?: string) {
  if (!arg) throw new UsageError("skilet publish <folder>");
  const name = (await repos())[0];
  const repo = parseRepo(name);
  const g = gh();
  const [{ login }, info, cfgText] = await Promise.all([g.viewer(), g.getRepo(repo), g.getText(repo, CONFIG_FILE)]);
  const cfg = parseConfig(cfgText);
  const skill = await readLocalSkill(arg, cfg);
  if (!info.permissions?.push) throw new UsageError(`you need write access to ${name} to publish`);
  const { entries } = await g.getTree(repo, info.default_branch);
  const existing = entries.filter((e) => e.type === "blob").map((e) => e.path);
  const plan = publishPlan(skill, login, existing);
  const isUpdate = existing.some((p) => p.startsWith(plan.dir + "/"));
  const branch = `publish/${login}/${skill.name}-${Date.now().toString(36)}`;
  const title = `${isUpdate ? "Update" : "Publish"} ${login}/${skill.name}`;
  await g.commitToNewBranch(repo, info.default_branch, branch, title, plan.files, plan.remove);
  const pr = await g.createPull(repo, branch, info.default_branch, title, `> ${skill.description}`);
  console.log(`${title}: ${pr.html_url}`);
}

async function vote(arg: string | undefined, on: boolean) {
  if (!arg) throw new UsageError(`skilet ${on ? "vote" : "unvote"} <id>`);
  const { cat, entry } = await resolve(arg);
  if (entry.tier === "org") throw new UsageError(`${entry.id} is already an org skill`);
  if (!entry.discussion) throw new UsageError(`${entry.id} has no discussion yet; try again after the next index run`);
  const d = await gh().getDiscussion(cat.repo, entry.discussion.number);
  if (d.viewerHasUpvoted === on) return console.log(on ? "Already voted." : "No vote to remove.");
  await gh().setUpvote(d.id, on);
  console.log(`${on ? "▲" : "▽"} ${entry.id} (${d.upvoteCount + (on ? 1 : -1)})`);
}

async function setCmd(sub?: string, name?: string) {
  const cfg = await loadUserConfig();
  const from: Scope = opts.user ? "user" : "project";
  if (sub === "list" || !sub) {
    const names = Object.keys(cfg.sets).sort();
    return out(cfg.sets, () => {
      if (!names.length) return console.log("No sets.");
      for (const n of names) console.log(`${pad(n, 20)}${cfg.sets[n].map((i) => i.id).join(", ")}`);
    });
  }
  if (!name || !SET_NAME.test(name)) throw new UsageError(`skilet set ${sub} <name>`);
  if (sub === "save") {
    const items: SetItem[] = (await listInstalled(from)).flatMap((s) => (s.provenance ? [{ repo: s.provenance.repo, id: s.provenance.id }] : []));
    if (!items.length) throw new UsageError(`no commons skills installed (${from}) to save`);
    cfg.sets[name] = items;
    await saveUserConfig(cfg);
    return console.log(`Saved ${name}: ${items.map((i) => i.id).join(", ")}`);
  }
  if (sub === "rm") {
    delete cfg.sets[name];
    await saveUserConfig(cfg);
    return;
  }
  if (sub === "apply") {
    const items = cfg.sets[name];
    if (!items) throw new UsageError(`no set "${name}"`);
    const cache = new Map<string, RemoteCatalog>();
    const wanted = new Set<string>();
    for (const it of items) {
      let cat = cache.get(it.repo);
      if (!cat) cache.set(it.repo, (cat = await loadCatalog(gh(), parseRepo(it.repo))));
      const entry = cat.catalog.skills.find((s) => s.id === it.id) ?? cat.catalog.skills.find((s) => s.tier === "org" && s.name === it.id.split("/")[1]);
      if (!entry) {
        console.log(`- ${it.id}: gone from ${it.repo}`);
        continue;
      }
      wanted.add(entry.name);
      const { sha, files } = await downloadSkill(gh(), cat.repo, cat.ref, entry);
      await installSkill(from, entry.name, files, { repo: it.repo, id: entry.id, sha }, { force: opts.force });
      console.log(`✓ ${entry.id}`);
    }
    if (opts.replace) {
      for (const s of await listInstalled(from)) {
        if (s.provenance && !wanted.has(s.name)) {
          await removeSkill(from, s.name);
          console.log(`✗ ${s.provenance.id}`);
        }
      }
    }
    return;
  }
  throw new UsageError(`unknown: skilet set ${sub}`);
}

async function main() {
  const [cmd, ...args] = positionals;
  if (opts.version) return console.log(VERSION);
  if (!cmd || opts.help || cmd === "help") return console.log(HELP);
  switch (cmd) {
    case "follow":
      return follow(args[0]);
    case "unfollow":
      return unfollow(args[0]);
    case "repos": {
      const r = (await loadUserConfig()).repos;
      return out(r, () => console.log(r.join("\n") || "None."));
    }
    case "list":
    case "ls":
      return list();
    case "search":
      return list(args.join(" "));
    case "show":
      return show(args[0]);
    case "try":
    case "install":
      return tryCmd(args[0]);
    case "remove":
    case "rm":
      return remove(args[0]);
    case "installed":
      return installed();
    case "update":
      return update();
    case "publish":
      return publish(args[0]);
    case "vote":
      return vote(args[0], true);
    case "unvote":
      return vote(args[0], false);
    case "set":
      return setCmd(args[0], args[1]);
    default:
      throw new UsageError(`unknown command "${cmd}"\n\n${HELP}`);
  }
}

main().catch((e) => {
  console.error(e instanceof UsageError ? e.message : `error: ${(e as Error).message}`);
  process.exitCode = 1;
});
