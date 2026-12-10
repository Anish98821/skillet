import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface SetItem {
  repo: string;
  id: string;
}

export interface UserConfig {
  /** Commons repos this user follows, `owner/repo`. The first is the default. */
  repos: string[];
  /** Named skill sets, applied per project. */
  sets: Record<string, SetItem[]>;
}

export function userConfigPath(): string {
  return join(process.env.SKILL_COMMONS_HOME ?? join(homedir(), ".skill-commons"), "config.json");
}

export async function loadUserConfig(): Promise<UserConfig> {
  try {
    const raw = JSON.parse(await readFile(userConfigPath(), "utf8")) as Partial<UserConfig>;
    return { repos: raw.repos ?? [], sets: raw.sets ?? {} };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { repos: [], sets: {} };
    throw e;
  }
}

export async function saveUserConfig(cfg: UserConfig): Promise<void> {
  const p = userConfigPath();
  await mkdir(dirname(p), { recursive: true });
  await writeFile(p, JSON.stringify(cfg, null, 2) + "\n");
}

export const SET_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
