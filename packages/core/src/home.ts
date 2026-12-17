import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parseRepo, repoString } from "./github.js";
import { skilletHome } from "./values.js";

/** What `skillet setup` points the CLI at, for this person on this machine. */
export interface GlobalConfig {
  /** The team's skills repo, `owner/repo`. */
  repo: string;
  /** Branch to read; the repo's default branch when missing. */
  ref?: string;
}

/** `~/.skillet/config.json`. */
export const globalConfigPath = () => join(skilletHome(), "config.json");

export async function readGlobalConfig(): Promise<GlobalConfig | null> {
  let text: string;
  try {
    text = await readFile(globalConfigPath(), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
  let raw: any;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new Error(`${globalConfigPath()}: invalid JSON (${(e as Error).message}); run skillet setup again`);
  }
  if (!raw || typeof raw.repo !== "string") return null;
  const out: GlobalConfig = { repo: repoString(parseRepo(raw.repo)) };
  if (typeof raw.ref === "string" && raw.ref) out.ref = raw.ref;
  return out;
}

export async function writeGlobalConfig(cfg: GlobalConfig): Promise<void> {
  const p = globalConfigPath();
  await mkdir(dirname(p), { recursive: true });
  await writeFile(p, JSON.stringify(cfg, null, 2) + "\n");
}

/** Repos are compared without case, as GitHub does. */
export const sameRepo = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
