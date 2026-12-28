import { existsSync, readdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { LOCK_FILE } from "./project.js";

/** A coding agent, and the skills folders it reads. */
export interface Agent {
  id: string;
  name: string;
  /** Skills folder in a project, relative to its root. */
  project: string;
  /** Skills folder for the user, relative to their home. */
  global: string;
}

/** Stands for the shared folder itself, for people who don't name an agent that reads it. */
export const SHARED_AGENT = "universal";
export const DEFAULT_AGENTS = ["claude-code"];

const own = (id: string, name: string, project: string, global = project): Agent => ({ id, name, project, global });
const shared = (id: string, name: string): Agent => own(id, name, ".agents/skills");

/**
 * Paths follow the table in vercel-labs/skills (docs/agents.md), read 2026-12-28.
 * Its project-only agents (Eve, Replit, PromptScript) are left out: skillet installs per person and
 * keeps the copies out of git, so they would never reach those. "universal" is the shared folder.
 */
export const AGENTS: Agent[] = [
  own("claude-code", "Claude Code", ".claude/skills"),
  shared(SHARED_AGENT, "Universal"),
  shared("amp", "Amp"),
  shared("antigravity-cli", "Antigravity CLI"),
  shared("augment", "Augment"),
  shared("autohand-code", "Autohand Code CLI"),
  shared("cline", "Cline"),
  shared("codestudio", "Code Studio"),
  shared("codex", "Codex"),
  shared("command-code", "Command Code"),
  shared("crush", "Crush"),
  shared("cursor", "Cursor"),
  shared("deepagents", "Deep Agents"),
  shared("devin", "Devin for Terminal"),
  shared("dexto", "Dexto"),
  shared("droid", "Droid"),
  shared("firebender", "Firebender"),
  shared("fx", "fx"),
  shared("gemini-cli", "Gemini CLI"),
  shared("github-copilot", "GitHub Copilot"),
  shared("goose", "Goose"),
  shared("grok", "Grok Build"),
  shared("junie", "Junie"),
  shared("kilo", "Kilo Code"),
  shared("kimchi", "Kimchi"),
  shared("kimi-code-cli", "Kimi Code CLI"),
  shared("kiro-cli", "Kiro CLI"),
  shared("loaf", "Loaf"),
  shared("mcpjam", "MCPJam"),
  shared("minimax-code", "MiniMax Code"),
  shared("mistral-vibe", "Mistral Vibe"),
  shared("mux", "Mux"),
  shared("opencode", "OpenCode"),
  shared("openhands", "OpenHands"),
  shared("pi", "Pi"),
  shared("pochi", "Pochi"),
  shared("posit-assistant", "Posit Assistant"),
  shared("qoder", "Qoder"),
  shared("qoder-cn", "Qoder CN"),
  shared("qwen-code", "Qwen Code"),
  shared("reasonix", "Reasonix"),
  shared("roo", "Roo Code"),
  shared("rovodev", "Rovo Dev"),
  shared("sarvam-code", "Sarvam Code"),
  shared("tabnine-cli", "Tabnine CLI"),
  shared("warp", "Warp"),
  shared("windsurf", "Windsurf"),
  shared("zcode", "ZCode"),
  shared("zed", "Zed"),
  shared("zencoder", "Zencoder"),
  shared("zenflow", "Zenflow"),
  own("adal", "AdaL", ".adal/skills"),
  own("aider-desk", "AiderDesk", ".aider-desk/skills"),
  own("antigravity", "Antigravity", ".agents/skills", ".gemini/config/skills"),
  own("astrbot", "AstrBot", "data/skills", ".astrbot/data/skills"),
  own("bob", "IBM Bob", ".bob/skills"),
  own("codearts-agent", "CodeArts Agent", ".codeartsdoer/skills"),
  own("codebuddy", "CodeBuddy", ".codebuddy/skills"),
  own("codemaker", "Codemaker", ".codemaker/skills"),
  own("continue", "Continue", ".continue/skills"),
  own("cortex", "Cortex Code", ".agents/skills", ".snowflake/cortex/skills"),
  own("forgecode", "ForgeCode", ".forge/skills", ".agents/skills"),
  own("hermes-agent", "Hermes Agent", ".agents/skills", ".hermes/skills"),
  own("inference-sh", "inference.sh", ".inferencesh/skills"),
  own("jazz", "Jazz", ".jazz/skills", ".agents/skills"),
  own("kode", "Kode", ".kode/skills"),
  own("lingma", "Lingma", ".lingma/skills"),
  own("moxby", "Moxby", ".moxby/skills"),
  own("neovate", "Neovate", ".neovate/skills"),
  own("ona", "Ona", ".agents/skills", ".ona/skills"),
  own("openclaw", "OpenClaw", ".agents/skills", ".openclaw/skills"),
  own("terramind", "Terramind", ".terramind/skills"),
  own("tinycloud", "Tinycloud", ".tinycloud/skills"),
  own("trae", "Trae", ".trae/skills"),
  own("trae-cn", "Trae CN", ".trae/skills", ".trae-cn/skills"),
];

const byId = new Map(AGENTS.map((a) => [a.id, a]));
export const findAgent = (id: string) => byId.get(id.trim().toLowerCase());

/** Keep known ids, once each. */
export const knownAgents = (ids: unknown): string[] =>
  Array.isArray(ids) ? [...new Set(ids.flatMap((id) => (typeof id === "string" ? (findAgent(id)?.id ?? []) : [])))] : [];

/** A skills folder on disk, and how to name it to people. */
export interface Folder {
  dir: string;
  label: string;
}

function globalFolder(a: Agent): Folder {
  // Claude Code moves its whole folder with CLAUDE_CONFIG_DIR.
  const moved = a.id === "claude-code" && process.env.CLAUDE_CONFIG_DIR;
  return { dir: moved ? join(moved, "skills") : join(homedir(), a.global), label: `~/${a.global}` };
}

/** The same folder can be reached by two paths when one is a link to the other. */
function real(dir: string): string {
  let head = resolve(dir);
  let tail = "";
  for (;;) {
    try {
      return join(realpathSync(head), tail);
    } catch {
      const up = dirname(head);
      if (up === head) return resolve(dir);
      tail = join(head.slice(up.length).replace(/^[\\/]/, ""), tail);
      head = up;
    }
  }
}

function folders(list: Agent[], root: string | null): Folder[] {
  const out = new Map<string, Folder>();
  for (const a of list) {
    const f = root == null ? globalFolder(a) : { dir: join(root, a.project), label: a.project };
    const key = real(f.dir);
    if (!out.has(key)) out.set(key, f);
  }
  return [...out.values()];
}

/** Folders to install into for these agents: in a project, or the user's own when `root` is null. */
export function agentFolders(ids: string[], root: string | null): Folder[] {
  return folders(ids.flatMap((id) => findAgent(id) ?? []), root);
}

/** Every other known folder, for finding what skillet left behind for agents no longer chosen. */
export function otherFolders(ids: string[], root: string | null): Folder[] {
  const mine = new Set(agentFolders(ids, root).map((f) => real(f.dir)));
  return folders(AGENTS, root).filter((f) => !mine.has(real(f.dir)));
}

export const hasLock = (f: Folder) => existsSync(join(f.dir, LOCK_FILE));

/** Agents that get the same files, and so are one choice. */
export interface Place {
  /** The folder that tells it apart: the one in a project, unless only the user-level one is its own. */
  label: string;
  /** Agent ids, best known first. */
  agents: string[];
}

const WELL_KNOWN = ["codex", "cursor", "gemini-cli", "github-copilot", "opencode"];

export function places(): Place[] {
  const out = new Map<string, Place>();
  for (const a of AGENTS) {
    const label = a.global === ".agents/skills" ? a.project : a.global;
    const key = `${a.project} ${a.global}`;
    if (!out.has(key)) out.set(key, { label, agents: [] });
    out.get(key)!.agents.push(a.id);
  }
  const rank = (id: string) => (WELL_KNOWN.includes(id) ? WELL_KNOWN.indexOf(id) : WELL_KNOWN.length);
  for (const p of out.values()) p.agents.sort((a, b) => rank(a) - rank(b));
  return [...out.values()];
}

/** The agents that read a place, by name: the first five, then how many more. */
export function placeNames(p: Place): string {
  const names = p.agents.filter((id) => id !== SHARED_AGENT).map((id) => findAgent(id)!.name);
  return names.slice(0, 5).join(", ") + (names.length > 5 ? ` +${names.length - 5}` : "");
}

/** Home folders of agents that read the shared skills folder, which says nothing about who's installed. */
const HOMES: Record<string, string> = {
  codex: ".codex",
  cursor: ".cursor",
  "gemini-cli": ".gemini",
  "github-copilot": ".copilot",
  "kiro-cli": ".kiro",
  opencode: ".config/opencode",
  "qwen-code": ".qwen",
  windsurf: ".codeium/windsurf",
};

/** Agents that look installed: their home folder holds something besides skills, which any installer may have put there. */
export function detectAgents(): string[] {
  return AGENTS.filter((a) => {
    const home = HOMES[a.id] ? join(homedir(), HOMES[a.id]) : a.global === ".agents/skills" ? null : dirname(globalFolder(a).dir);
    if (!home) return false;
    try {
      return readdirSync(home).some((n) => n !== "skills");
    } catch {
      return false;
    }
  }).map((a) => a.id);
}
