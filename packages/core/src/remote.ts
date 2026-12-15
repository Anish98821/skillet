import { CATALOG_FILE, parseCatalog, sortEntries, toEntry } from "./catalog.js";
import { CONFIG_FILE, parseConfig } from "./config.js";
import { GitHub, repoString, type RepoRef, type TreeEntry } from "./github.js";
import { FORM_FILE } from "./layout.js";
import { groupSkillDirs, projectsIn, scanSkill } from "./scan.js";
import type { Catalog, CatalogEntry, Problem, SkilletConfig, VoteMap } from "./types.js";

export interface RemoteState {
  repo: RepoRef;
  /** Branch the state was read from. */
  ref: string;
  config: SkilletConfig;
  /** Every valid skill, fresh from the tree. Vote counts come from catalog.json. */
  skills: CatalogEntry[];
  projects: string[];
  /** Problems in skills that had to be read from the tree. */
  problems: Problem[];
  tree: TreeEntry[];
}

/**
 * Read the org repo. catalog.json is used for every skill folder whose tree sha still matches;
 * folders that changed since the last index run are read directly, so the result is never stale.
 */
export async function loadRemote(gh: GitHub, repo: RepoRef, ref?: string): Promise<RemoteState> {
  const branch = ref ?? (await gh.getRepo(repo)).default_branch;
  const [{ entries }, catalogText, configText] = await Promise.all([
    gh.getTree(repo, branch),
    gh.getText(repo, CATALOG_FILE, branch),
    gh.getText(repo, CONFIG_FILE, branch),
  ]);
  const config = parseConfig(configText);
  const catalog: Catalog | null = catalogText ? parseCatalog(catalogText) : null;
  const byPath = new Map((catalog?.skills ?? []).map((s) => [s.path, s]));
  const votes: VoteMap = {};
  for (const s of catalog?.skills ?? []) if (s.discussion) votes[s.id] = { votes: s.votes, discussion: s.discussion };

  const blobs = entries.filter((e) => e.type === "blob");
  const shas = new Map(blobs.map((b) => [b.path, b.sha]));
  const dirShas = new Map(entries.filter((e) => e.type === "tree").map((e) => [e.path, e.sha]));
  const dirs = groupSkillDirs(blobs.map((b) => ({ path: b.path, size: b.size ?? 0 })));

  const ids = new Map<string, number>();
  for (const d of dirs.values()) ids.set(d.id, (ids.get(d.id) ?? 0) + 1);

  const skills: CatalogEntry[] = [];
  const problems: Problem[] = [];
  const blobCache = new Map<string, Promise<Uint8Array>>();
  const read = (p: string) => {
    let b = blobCache.get(p);
    if (!b) blobCache.set(p, (b = gh.getBlob(repo, shas.get(p)!)));
    return b;
  };
  await Promise.all(
    [...dirs.values()].map(async (info) => {
      if ((ids.get(info.id) ?? 0) > 1) {
        problems.push({ path: info.dir, message: `${info.id} is in more than one stage` });
        return;
      }
      const sha = dirShas.get(info.dir) ?? null;
      const cached = byPath.get(info.dir);
      if (cached && sha && cached.sha === sha) {
        skills.push({ ...cached, ...toEntry(cached, votes, config.votes.ready) });
        return;
      }
      const r = await scanSkill(info, read, config, sha);
      problems.push(...r.problems.filter((p) => !p.warning));
      if (r.skill) skills.push(toEntry(r.skill, votes, config.votes.ready));
    }),
  );
  return { repo, ref: branch, config, skills: sortEntries(skills), projects: projectsIn(blobs.map((b) => b.path)), problems, tree: entries };
}

export interface SkillFile {
  /** Path inside the skill folder, POSIX separators. */
  rel: string;
  content: Uint8Array;
}

/** Download a skill's files from a tree read by loadRemote. form.json is left out: it's for skillet, not Claude. */
export async function downloadSkill(gh: GitHub, state: Pick<RemoteState, "repo" | "tree">, path: string, opts: { includeForm?: boolean } = {}): Promise<SkillFile[]> {
  const prefix = path + "/";
  const wanted = state.tree.filter((e) => e.type === "blob" && e.path.startsWith(prefix) && (opts.includeForm || e.path !== prefix + FORM_FILE));
  if (!wanted.length) throw new Error(`${path} not found in ${repoString(state.repo)}`);
  return Promise.all(wanted.map(async (e) => ({ rel: e.path.slice(prefix.length), content: await gh.getBlob(state.repo, e.sha) })));
}

/** Blob shas of a skill folder's files, for moving it without downloading. */
export function folderBlobs(tree: TreeEntry[], path: string): { rel: string; sha: string }[] {
  const prefix = path + "/";
  return tree.filter((e) => e.type === "blob" && e.path.startsWith(prefix)).map((e) => ({ rel: e.path.slice(prefix.length), sha: e.sha }));
}
