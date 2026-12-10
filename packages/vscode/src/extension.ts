import * as vscode from "vscode";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  CONFIG_FILE,
  downloadSkill,
  GitHub,
  installSkill,
  InstallConflict,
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
  skillsRoot,
  SET_NAME,
  type CatalogEntry,
  type InstalledSkill,
  type RemoteCatalog,
  type Scope,
  type SetItem,
} from "@skill-commons/core";

// ---- GitHub session ----

let client: { token: string; gh: GitHub } | null = null;

async function gh(): Promise<GitHub> {
  const session = await vscode.authentication.getSession("github", ["repo"], { createIfNone: true });
  if (!client || client.token !== session.accessToken) client = { token: session.accessToken, gh: new GitHub(session.accessToken) };
  return client.gh;
}

const projectDir = () => vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;

// ---- state ----

interface SkillState {
  cat: RemoteCatalog;
  entry: CatalogEntry;
  voted: boolean;
}

let catalogs: RemoteCatalog[] = [];
let voted = new Set<string>();
let installed: InstalledSkill[] = [];
let loadError: string | null = null;

const key = (repo: string, id: string) => `${repo}:${id}`;

async function loadInstalled() {
  const dir = projectDir();
  installed = [...(dir ? await listInstalled("project", dir) : []), ...(await listInstalled("user"))];
}

async function loadCatalogs() {
  const cfg = await loadUserConfig();
  await vscode.commands.executeCommand("setContext", "skillCommons.noRepos", cfg.repos.length === 0);
  if (!cfg.repos.length) {
    catalogs = [];
    return;
  }
  const g = await gh();
  const next: RemoteCatalog[] = [];
  const nextVoted = new Set<string>();
  loadError = null;
  for (const r of cfg.repos) {
    try {
      const cat = await loadCatalog(g, parseRepo(r));
      const threads = cat.catalog.skills.filter((s) => s.tier === "community" && s.discussion);
      if (threads.length) {
        const live = await liveVotes(g, cat.repo, threads.map((s) => s.discussion!.number)).catch(() => new Map());
        for (const s of threads) {
          const v = live.get(s.discussion!.number);
          if (!v) continue;
          s.votes = v.votes;
          if (v.mine) nextVoted.add(key(r, s.id));
        }
      }
      next.push(cat);
    } catch (e) {
      loadError = `${r}: ${(e as Error).message}`;
    }
  }
  catalogs = next;
  voted = nextVoted;
}

// ---- trees ----

type CatalogNode =
  | { kind: "repo"; cat: RemoteCatalog }
  | { kind: "group"; cat: RemoteCatalog; tier: "org" | "community" }
  | { kind: "skill"; state: SkillState }
  | { kind: "error"; message: string };

class CatalogTree implements vscode.TreeDataProvider<CatalogNode> {
  private emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.emitter.event;
  refresh() {
    this.emitter.fire();
  }

  getChildren(node?: CatalogNode): CatalogNode[] {
    if (!node) {
      const top: CatalogNode[] = loadError ? [{ kind: "error", message: loadError }] : [];
      if (catalogs.length === 1) return [...top, ...this.groups(catalogs[0])];
      return [...top, ...catalogs.map((cat) => ({ kind: "repo" as const, cat }))];
    }
    if (node.kind === "repo") return this.groups(node.cat);
    if (node.kind === "group") {
      const repo = repoString(node.cat.repo);
      return node.cat.catalog.skills
        .filter((s) => s.tier === node.tier)
        .sort((a, b) => b.votes - a.votes || a.id.localeCompare(b.id))
        .map((entry) => ({ kind: "skill" as const, state: { cat: node.cat, entry, voted: voted.has(key(repo, entry.id)) } }));
    }
    return [];
  }

  private groups(cat: RemoteCatalog): CatalogNode[] {
    const tiers = (["org", "community"] as const).filter((t) => cat.catalog.skills.some((s) => s.tier === t));
    return tiers.map((tier) => ({ kind: "group" as const, cat, tier }));
  }

  getTreeItem(node: CatalogNode): vscode.TreeItem {
    if (node.kind === "error") {
      const item = new vscode.TreeItem(node.message);
      item.iconPath = new vscode.ThemeIcon("warning");
      return item;
    }
    if (node.kind === "repo") {
      const item = new vscode.TreeItem(node.cat.catalog.displayName, vscode.TreeItemCollapsibleState.Expanded);
      item.description = repoString(node.cat.repo);
      item.iconPath = new vscode.ThemeIcon("repo");
      return item;
    }
    if (node.kind === "group") {
      const item = new vscode.TreeItem(node.tier === "org" ? "Org" : "Community", vscode.TreeItemCollapsibleState.Expanded);
      item.iconPath = new vscode.ThemeIcon(node.tier === "org" ? "organization" : "people");
      return item;
    }
    const { entry, voted: mine, cat } = node.state;
    const repo = repoString(cat.repo);
    const isInstalled = installed.some((i) => i.provenance?.repo === repo && i.provenance.id === entry.id);
    const item = new vscode.TreeItem(entry.name);
    item.description = entry.tier === "org" ? "" : `${entry.author} · ${mine ? "▲" : "△"}${entry.votes}`;
    item.tooltip = new vscode.MarkdownString(`**${entry.id}**\n\n${entry.description}`);
    item.iconPath = new vscode.ThemeIcon(isInstalled ? "pass-filled" : entry.candidate ? "star-full" : "symbol-event");
    item.contextValue = ["skill", entry.tier, mine && "voted", isInstalled && "installed"].filter(Boolean).join(" ");
    item.command = { command: "skillCommons.show", title: "Open", arguments: [node] };
    return item;
  }
}

type InstalledNode = { kind: "scope"; scope: Scope } | { kind: "installed"; skill: InstalledSkill };

class InstalledTree implements vscode.TreeDataProvider<InstalledNode> {
  private emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.emitter.event;
  refresh() {
    this.emitter.fire();
  }
  getChildren(node?: InstalledNode): InstalledNode[] {
    if (!node) {
      return (["project", "user"] as const).filter((s) => installed.some((i) => i.scope === s)).map((scope) => ({ kind: "scope" as const, scope }));
    }
    if (node.kind === "scope") return installed.filter((i) => i.scope === node.scope).map((skill) => ({ kind: "installed" as const, skill }));
    return [];
  }
  getTreeItem(node: InstalledNode): vscode.TreeItem {
    if (node.kind === "scope") {
      const item = new vscode.TreeItem(node.scope === "project" ? "Project" : "Personal", vscode.TreeItemCollapsibleState.Expanded);
      item.iconPath = new vscode.ThemeIcon(node.scope === "project" ? "folder" : "account");
      return item;
    }
    const s = node.skill;
    const item = new vscode.TreeItem(s.name);
    item.description = s.provenance ? s.provenance.id : "";
    item.tooltip = new vscode.MarkdownString(`${s.description}\n\n\`${s.dir}\``);
    item.iconPath = new vscode.ThemeIcon(s.provenance ? "cloud" : "file-code");
    item.contextValue = `installed ${s.provenance ? "managed" : "local"}`;
    item.resourceUri = vscode.Uri.file(join(s.dir, "SKILL.md"));
    item.command = { command: "vscode.open", title: "Open", arguments: [item.resourceUri] };
    return item;
  }
}

// ---- SKILL.md preview ----

const SCHEME = "skill-commons";

class SkillDocs implements vscode.TextDocumentContentProvider {
  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const [owner, repo, ...rest] = uri.path.replace(/^\//, "").split("/");
    const ref = new URLSearchParams(uri.query).get("ref") ?? undefined;
    const text = await (await gh()).getText({ owner, repo }, rest.join("/"), ref);
    return text ?? "Not found.";
  }
}

// ---- commands ----

async function withProgress<T>(title: string, fn: () => Promise<T>): Promise<T | undefined> {
  try {
    return await vscode.window.withProgress({ location: { viewId: "skillCommons.catalog" }, title }, fn);
  } catch (e) {
    vscode.window.showErrorMessage((e as Error).message);
    return undefined;
  }
}

async function pickSkill(node?: CatalogNode): Promise<SkillState | undefined> {
  if (node?.kind === "skill") return node.state;
  const items = catalogs.flatMap((cat) =>
    cat.catalog.skills.map((entry) => ({
      label: entry.name,
      description: entry.id,
      detail: entry.description,
      state: { cat, entry, voted: voted.has(key(repoString(cat.repo), entry.id)) },
    })),
  );
  return (await vscode.window.showQuickPick(items, { matchOnDescription: true, matchOnDetail: true }))?.state;
}

async function tryIt(node: CatalogNode | undefined, scope: Scope) {
  const s = await pickSkill(node);
  if (!s) return;
  const dir = projectDir();
  if (scope === "project" && !dir) return void vscode.window.showWarningMessage("Open a folder first.");
  await withProgress(`Installing ${s.entry.name}`, async () => {
    const g = await gh();
    const { sha, files } = await downloadSkill(g, s.cat.repo, s.cat.ref, s.entry);
    const prov = { repo: repoString(s.cat.repo), id: s.entry.id, sha };
    try {
      await installSkill(scope, s.entry.name, files, prov, { projectDir: dir });
    } catch (e) {
      if (!(e instanceof InstallConflict)) throw e;
      const ok = await vscode.window.showWarningMessage(e.message, { modal: true }, "Replace");
      if (ok !== "Replace") return;
      await installSkill(scope, s.entry.name, files, prov, { projectDir: dir, force: true });
    }
    vscode.window.setStatusBarMessage(`$(check) ${s.entry.name}`, 3000);
  });
  await reloadInstalled();
}

async function vote(node: CatalogNode | undefined, on: boolean) {
  const s = await pickSkill(node);
  if (!s?.entry.discussion) return;
  await withProgress("Voting", async () => {
    const g = await gh();
    const d = await g.getDiscussion(s.cat.repo, s.entry.discussion!.number);
    if (d.viewerHasUpvoted !== on) await g.setUpvote(d.id, on);
    const k = key(repoString(s.cat.repo), s.entry.id);
    if (on) voted.add(k);
    else voted.delete(k);
    s.entry.votes = d.upvoteCount + (d.viewerHasUpvoted === on ? 0 : on ? 1 : -1);
  });
  catalogTree.refresh();
}

async function publish(target?: vscode.Uri | InstalledNode) {
  let dir: string | undefined;
  if (target instanceof vscode.Uri) dir = target.fsPath;
  else if (target && "skill" in target) dir = target.skill.dir;
  else {
    const picked = await vscode.window.showOpenDialog({
      canSelectFolders: true,
      canSelectFiles: false,
      defaultUri: vscode.Uri.file(skillsRoot("user")),
      openLabel: "Publish",
    });
    dir = picked?.[0]?.fsPath;
  }
  if (!dir) return;
  if (!existsSync(join(dir, "SKILL.md"))) return void vscode.window.showWarningMessage("No SKILL.md in that folder.");
  const cfg = await loadUserConfig();
  let repoName = cfg.repos[0];
  if (cfg.repos.length > 1) repoName = (await vscode.window.showQuickPick(cfg.repos, { placeHolder: "Publish to" })) ?? "";
  if (!repoName) return void vscode.window.showWarningMessage("Follow a commons repo first.");
  const url = await withProgress("Publishing", async () => {
    const g = await gh();
    const repo = parseRepo(repoName);
    const [{ login }, info, cfgText] = await Promise.all([g.viewer(), g.getRepo(repo), g.getText(repo, CONFIG_FILE)]);
    const skill = await readLocalSkill(dir!, parseConfig(cfgText));
    if (!info.permissions?.push) throw new Error(`You need write access to ${repoName}.`);
    const { entries } = await g.getTree(repo, info.default_branch);
    const existing = entries.filter((e) => e.type === "blob").map((e) => e.path);
    const plan = publishPlan(skill, login, existing);
    const title = `${existing.some((p) => p.startsWith(plan.dir + "/")) ? "Update" : "Publish"} ${login}/${skill.name}`;
    const branch = `publish/${login}/${skill.name}-${Date.now().toString(36)}`;
    await g.commitToNewBranch(repo, info.default_branch, branch, title, plan.files, plan.remove);
    return (await g.createPull(repo, branch, info.default_branch, title, `> ${skill.description}`)).html_url;
  });
  if (!url) return;
  const open = await vscode.window.showInformationMessage("Pull request opened.", "Open");
  if (open) vscode.env.openExternal(vscode.Uri.parse(url));
}

async function update() {
  await withProgress("Updating", async () => {
    const g = await gh();
    const cache = new Map<string, RemoteCatalog>();
    let n = 0;
    for (const t of installed.filter((i) => i.provenance)) {
      const p = t.provenance!;
      let cat = cache.get(p.repo);
      if (!cat) cache.set(p.repo, (cat = await loadCatalog(g, parseRepo(p.repo))));
      const entry = cat.catalog.skills.find((s) => s.id === p.id) ?? cat.catalog.skills.find((s) => s.tier === "org" && s.name === t.name);
      if (!entry) continue;
      const { sha, files } = await downloadSkill(g, cat.repo, cat.ref, entry);
      if (sha === p.sha && entry.id === p.id) continue;
      await installSkill(t.scope, t.name, files, { repo: p.repo, id: entry.id, sha }, { projectDir: projectDir(), force: true });
      n++;
    }
    vscode.window.setStatusBarMessage(n ? `$(sync) ${n} updated` : "$(check) Up to date", 3000);
  });
  await reloadInstalled();
}

async function saveSet() {
  const dir = projectDir();
  if (!dir) return;
  const items: SetItem[] = (await listInstalled("project", dir)).flatMap((s) => (s.provenance ? [{ repo: s.provenance.repo, id: s.provenance.id }] : []));
  if (!items.length) return void vscode.window.showWarningMessage("No commons skills in this project.");
  const name = await vscode.window.showInputBox({
    prompt: "Set name",
    validateInput: (v) => (SET_NAME.test(v) ? null : "Letters, digits, dots, dashes"),
  });
  if (!name) return;
  const cfg = await loadUserConfig();
  cfg.sets[name] = items;
  await saveUserConfig(cfg);
  vscode.window.setStatusBarMessage(`$(save) ${name}`, 3000);
}

async function applySet() {
  const dir = projectDir();
  if (!dir) return void vscode.window.showWarningMessage("Open a folder first.");
  const cfg = await loadUserConfig();
  const names = Object.keys(cfg.sets).sort();
  if (!names.length) return void vscode.window.showInformationMessage("No sets yet.");
  const pick = await vscode.window.showQuickPick(
    names.map((n) => ({ label: n, description: cfg.sets[n].map((i) => i.id.split("/")[1]).join(", ") })),
    { placeHolder: "Apply set" },
  );
  if (!pick) return;
  const mode = await vscode.window.showQuickPick(["Add to project", "Replace project skills"], { placeHolder: pick.label });
  if (!mode) return;
  await withProgress(`Applying ${pick.label}`, async () => {
    const g = await gh();
    const cache = new Map<string, RemoteCatalog>();
    const wanted = new Set<string>();
    for (const it of cfg.sets[pick.label]) {
      let cat = cache.get(it.repo);
      if (!cat) cache.set(it.repo, (cat = await loadCatalog(g, parseRepo(it.repo))));
      const entry = cat.catalog.skills.find((s) => s.id === it.id) ?? cat.catalog.skills.find((s) => s.tier === "org" && s.name === it.id.split("/")[1]);
      if (!entry) continue;
      wanted.add(entry.name);
      const { sha, files } = await downloadSkill(g, cat.repo, cat.ref, entry);
      await installSkill("project", entry.name, files, { repo: it.repo, id: entry.id, sha }, { projectDir: dir, force: true });
    }
    if (mode.startsWith("Replace")) {
      for (const s of await listInstalled("project", dir)) {
        if (s.provenance && !wanted.has(s.name)) await removeSkill("project", s.name, { projectDir: dir });
      }
    }
  });
  await reloadInstalled();
}

// ---- wiring ----

const catalogTree = new CatalogTree();
const installedTree = new InstalledTree();

async function reloadInstalled() {
  await loadInstalled();
  installedTree.refresh();
  catalogTree.refresh();
}

async function reloadAll() {
  await withProgress("Loading", async () => {
    await Promise.all([loadCatalogs(), loadInstalled()]);
  });
  catalogTree.refresh();
  installedTree.refresh();
}

export async function activate(ctx: vscode.ExtensionContext) {
  const reg = (id: string, fn: (...a: any[]) => unknown) => ctx.subscriptions.push(vscode.commands.registerCommand(id, fn));

  ctx.subscriptions.push(
    vscode.window.createTreeView("skillCommons.catalog", { treeDataProvider: catalogTree }),
    vscode.window.createTreeView("skillCommons.installed", { treeDataProvider: installedTree }),
    vscode.workspace.registerTextDocumentContentProvider(SCHEME, new SkillDocs()),
  );

  reg("skillCommons.refresh", reloadAll);
  reg("skillCommons.follow", async () => {
    const v = await vscode.window.showInputBox({ prompt: "Commons repo", placeHolder: "owner/repo" });
    if (!v) return;
    const ok = await withProgress("Following", async () => {
      const r = parseRepo(v);
      await loadCatalog(await gh(), r);
      const cfg = await loadUserConfig();
      if (!cfg.repos.includes(repoString(r))) cfg.repos.push(repoString(r));
      await saveUserConfig(cfg);
      return true;
    });
    if (ok) await reloadAll();
  });
  reg("skillCommons.unfollow", async () => {
    const cfg = await loadUserConfig();
    const pick = await vscode.window.showQuickPick(cfg.repos, { placeHolder: "Unfollow" });
    if (!pick) return;
    cfg.repos = cfg.repos.filter((r) => r !== pick);
    await saveUserConfig(cfg);
    await reloadAll();
  });
  reg("skillCommons.show", async (node?: CatalogNode) => {
    const s = await pickSkill(node);
    if (!s) return;
    const uri = vscode.Uri.from({
      scheme: SCHEME,
      path: `/${s.cat.repo.owner}/${s.cat.repo.repo}/${s.entry.path}/SKILL.md`,
      query: `ref=${encodeURIComponent(s.cat.ref)}`,
    });
    const doc = await vscode.workspace.openTextDocument(uri);
    await vscode.languages.setTextDocumentLanguage(doc, "markdown");
    await vscode.window.showTextDocument(doc, { preview: true });
  });
  reg("skillCommons.try", (n?: CatalogNode) => tryIt(n, "user"));
  reg("skillCommons.tryProject", (n?: CatalogNode) => tryIt(n, "project"));
  reg("skillCommons.remove", async (n?: InstalledNode) => {
    if (n?.kind !== "installed") return;
    const s = n.skill;
    try {
      await removeSkill(s.scope, s.name, { projectDir: projectDir(), force: !s.provenance });
    } catch (e) {
      vscode.window.showErrorMessage((e as Error).message);
    }
    await reloadInstalled();
  });
  reg("skillCommons.vote", (n?: CatalogNode) => vote(n, true));
  reg("skillCommons.unvote", (n?: CatalogNode) => vote(n, false));
  reg("skillCommons.discussion", async (n?: CatalogNode) => {
    const s = await pickSkill(n);
    if (s?.entry.discussion) vscode.env.openExternal(vscode.Uri.parse(s.entry.discussion.url));
  });
  reg("skillCommons.publish", publish);
  reg("skillCommons.update", update);
  reg("skillCommons.saveSet", saveSet);
  reg("skillCommons.applySet", applySet);

  // Keep the installed view in step with the skills folders.
  const patterns = [new vscode.RelativePattern(vscode.Uri.file(skillsRoot("user")), "*/SKILL.md")];
  const dir = projectDir();
  if (dir) patterns.push(new vscode.RelativePattern(vscode.Uri.file(join(dir, ".claude", "skills")), "*/SKILL.md"));
  let pending: NodeJS.Timeout | undefined;
  for (const p of patterns) {
    const w = vscode.workspace.createFileSystemWatcher(p);
    const bump = () => {
      clearTimeout(pending);
      pending = setTimeout(reloadInstalled, 300);
    };
    w.onDidCreate(bump);
    w.onDidDelete(bump);
    ctx.subscriptions.push(w);
  }
  ctx.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(reloadInstalled));

  const cfg = await loadUserConfig();
  await vscode.commands.executeCommand("setContext", "skillCommons.noRepos", cfg.repos.length === 0);
  await loadInstalled();
  installedTree.refresh();
  // Ask for GitHub only once there is something to load.
  if (cfg.repos.length) void reloadAll();
}

export function deactivate() {}
