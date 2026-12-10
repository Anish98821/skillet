import { buildCatalog, CATALOG_FILE } from "./catalog.js";
import { CONFIG_FILE, parseConfig } from "./config.js";
import { GitHub, repoString, type RepoRef } from "./github.js";
import { scanRepo } from "./scan.js";
import type { Catalog, CatalogEntry } from "./types.js";

export interface RemoteCatalog {
  repo: RepoRef;
  ref: string;
  catalog: Catalog;
  /** True when catalog.json was missing and the catalog was built from the tree. */
  live: boolean;
}

/** Read a commons repo's catalog; builds one from the tree if catalog.json is not there yet. */
export async function loadCatalog(gh: GitHub, repo: RepoRef, ref?: string): Promise<RemoteCatalog> {
  const branch = ref ?? (await gh.getRepo(repo)).default_branch;
  const text = await gh.getText(repo, CATALOG_FILE, branch);
  if (text) {
    const catalog = JSON.parse(text) as Catalog;
    if (catalog.version !== 1) throw new Error(`${repoString(repo)}: unsupported catalog version ${catalog.version}`);
    return { repo, ref: branch, catalog, live: false };
  }
  const { entries } = await gh.getTree(repo, branch);
  const blobs = entries.filter((e) => e.type === "blob");
  const cfg = parseConfig(await gh.getText(repo, CONFIG_FILE, branch));
  const shas = new Map(blobs.map((b) => [b.path, b.sha]));
  const { skills } = await scanRepo(
    blobs.map((b) => ({ path: b.path, size: b.size ?? 0 })),
    async (p) => Buffer.from(await gh.getBlob(repo, shas.get(p)!)).toString("utf8"),
    cfg,
  );
  return { repo, ref: branch, catalog: buildCatalog(skills, {}, cfg), live: true };
}

export interface SkillFile {
  /** Path inside the skill folder, POSIX separators. */
  rel: string;
  content: Uint8Array;
}

/** Download every file of a skill. `sha` is the skill folder's tree sha, which changes only when its files do. */
export async function downloadSkill(gh: GitHub, repo: RepoRef, ref: string, entry: Pick<CatalogEntry, "path">): Promise<{ sha: string; files: SkillFile[] }> {
  const { entries } = await gh.getTree(repo, ref);
  const folder = entries.find((e) => e.type === "tree" && e.path === entry.path);
  const prefix = entry.path + "/";
  const wanted = entries.filter((e) => e.type === "blob" && e.path.startsWith(prefix));
  if (!folder || !wanted.length) throw new Error(`${entry.path} not found in ${repoString(repo)}@${ref}`);
  const files: SkillFile[] = [];
  for (const e of wanted) files.push({ rel: e.path.slice(prefix.length), content: await gh.getBlob(repo, e.sha) });
  return { sha: folder.sha, files };
}

export function findSkill(catalog: Catalog, query: string): CatalogEntry {
  const q = query.toLowerCase();
  const exact = catalog.skills.find((s) => s.id === q);
  if (exact) return exact;
  const byName = catalog.skills.filter((s) => s.name === q);
  if (byName.length === 1) return byName[0];
  if (byName.length > 1) {
    throw new Error(`"${query}" is ambiguous: ${byName.map((s) => s.id).join(", ")}`);
  }
  throw new Error(`no skill "${query}" in ${catalog.displayName}`);
}

export function searchSkills(catalog: Catalog, query: string): CatalogEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return catalog.skills.filter((s) => {
    const hay = `${s.id} ${s.description}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/** Current upvotes for discussions, by number. Missing discussions are left out. */
export async function liveVotes(gh: GitHub, repo: RepoRef, numbers: number[]): Promise<Map<number, { votes: number; mine: boolean }>> {
  const out = new Map<number, { votes: number; mine: boolean }>();
  for (let i = 0; i < numbers.length; i += 50) {
    const chunk = numbers.slice(i, i + 50);
    const fields = chunk.map((n) => `d${n}:discussion(number:${n}){upvoteCount viewerHasUpvoted}`).join(" ");
    const d = await gh.graphql<{ repository: Record<string, { upvoteCount: number; viewerHasUpvoted: boolean } | null> }>(
      `query($owner:String!,$repo:String!){repository(owner:$owner,name:$repo){${fields}}}`,
      { owner: repo.owner, repo: repo.repo },
    );
    for (const n of chunk) {
      const v = d.repository[`d${n}`];
      if (v) out.set(n, { votes: v.upvoteCount, mine: v.viewerHasUpvoted });
    }
  }
  return out;
}
