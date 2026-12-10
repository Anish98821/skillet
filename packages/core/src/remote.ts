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

/** Download every file of a skill. Returns the files and the commit sha they came from. */
export async function downloadSkill(gh: GitHub, repo: RepoRef, ref: string, entry: Pick<CatalogEntry, "path">): Promise<{ sha: string; files: SkillFile[] }> {
  const { entries } = await gh.getTree(repo, ref);
  const commit = await gh.rest<{ sha: string }>("GET", `/repos/${repo.owner}/${repo.repo}/commits/${encodeURIComponent(ref)}`);
  const prefix = entry.path + "/";
  const wanted = entries.filter((e) => e.type === "blob" && e.path.startsWith(prefix));
  if (!wanted.length) throw new Error(`${entry.path} not found in ${repoString(repo)}@${ref}`);
  const files: SkillFile[] = [];
  for (const e of wanted) files.push({ rel: e.path.slice(prefix.length), content: await gh.getBlob(repo, e.sha) });
  return { sha: commit.sha, files };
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
