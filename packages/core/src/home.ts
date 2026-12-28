import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DEFAULT_AGENTS, knownAgents } from "./agents.js";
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

async function readRaw(): Promise<any> {
  let text: string;
  try {
    text = await readFile(globalConfigPath(), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new Error(`${globalConfigPath()}: invalid JSON (${(e as Error).message}); run skillet setup again`);
  }
}

export async function readGlobalConfig(): Promise<GlobalConfig | null> {
  const raw = await readRaw();
  if (!raw || typeof raw.repo !== "string") return null;
  const out: GlobalConfig = { repo: repoString(parseRepo(raw.repo)) };
  if (typeof raw.ref === "string" && raw.ref) out.ref = raw.ref;
  return out;
}

async function writeRaw(raw: object): Promise<void> {
  const p = globalConfigPath();
  await mkdir(dirname(p), { recursive: true });
  await writeFile(p, JSON.stringify(raw, null, 2) + "\n");
}

/** Point skillet at a repo, keeping the chosen agents. */
export async function writeGlobalConfig(cfg: GlobalConfig): Promise<void> {
  // A broken config is replaced: running setup again is how it gets fixed.
  const agents = knownAgents((await readRaw().catch(() => null))?.agents);
  await writeRaw({ ...cfg, ...(agents.length ? { agents } : {}) });
}

/** The agents this person installs skills for, or null when they haven't chosen. */
export async function readAgents(): Promise<string[] | null> {
  const ids = knownAgents((await readRaw())?.agents);
  return ids.length ? ids : null;
}

export const chosenAgents = async () => (await readAgents()) ?? DEFAULT_AGENTS;

/** Works before setup too, when there's no repo in the config yet. */
export async function writeAgents(agents: string[]): Promise<void> {
  await writeRaw({ ...(await readRaw()), agents: knownAgents(agents) });
}

/** Repos are compared without case, as GitHub does. */
export const sameRepo = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
