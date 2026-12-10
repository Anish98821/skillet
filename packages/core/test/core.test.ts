import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildCatalog,
  buildMarketplace,
  checkChange,
  findSkill,
  installSkill,
  InstallConflict,
  listInstalled,
  markerId,
  discussionMarker,
  parseConfig,
  parseRepo,
  parseSkillMd,
  publishPlan,
  readLocalSkill,
  removeSkill,
  scanRepo,
  searchSkills,
  type RepoFile,
} from "@skill-commons/core";

const md = (name: string, description = `Does ${name} things`) => `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`;

function repo(files: Record<string, string>) {
  const list: RepoFile[] = Object.entries(files).map(([path, text]) => ({ path, size: text.length }));
  return { list, read: async (p: string) => files[p] };
}

const cfg = parseConfig(JSON.stringify({ name: "acme", displayName: "Acme", maintainers: ["Boss"], promotion: { minVotes: 2 } }));

describe("frontmatter", () => {
  it("parses a skill file", () => {
    const d = parseSkillMd("﻿" + md("report-gen"));
    expect(d.frontmatter.name).toBe("report-gen");
    expect(d.body).toContain("# report-gen");
  });
  it("rejects a file without a header", () => {
    expect(() => parseSkillMd("# hi")).toThrow(/frontmatter/);
  });
  it("handles CRLF", () => {
    expect(parseSkillMd(md("a").replace(/\n/g, "\r\n")).frontmatter.name).toBe("a");
  });
});

describe("config", () => {
  it("fills defaults and lowercases maintainers", () => {
    expect(cfg.maintainers).toEqual(["boss"]);
    expect(cfg.discussions.category).toBe("Show and tell");
  });
  it("rejects a bad name", () => {
    expect(() => parseConfig('{"name":"Not Kebab"}')).toThrow(/kebab/);
  });
});

describe("scanRepo", () => {
  it("finds org and community skills and reports bad ones", async () => {
    const { list, read } = repo({
      "README.md": "x",
      "org/report-gen/SKILL.md": md("report-gen"),
      "skills/Anish/tidy/SKILL.md": md("tidy"),
      "skills/Anish/tidy/scripts/run.sh": "echo",
      "skills/anish/broken/SKILL.md": "no header",
      "skills/anish/mismatch/SKILL.md": md("other"),
      "skills/anish/nomd/notes.txt": "x",
      "skills/stray.md": "ignored",
    });
    const { skills, problems } = await scanRepo(list, read, cfg);
    expect(skills.map((s) => s.id)).toEqual(["org/report-gen", "anish/tidy"]);
    expect(skills[1].files).toEqual(["skills/Anish/tidy/SKILL.md", "skills/Anish/tidy/scripts/run.sh"]);
    expect(problems.map((p) => p.path).sort()).toEqual([
      "skills/anish/broken/SKILL.md",
      "skills/anish/mismatch/SKILL.md",
      "skills/anish/nomd",
    ]);
  });
  it("enforces size limits", async () => {
    const small = parseConfig('{"limits":{"maxBytesPerSkill":10}}');
    const { list, read } = repo({ "skills/a/b/SKILL.md": md("b") });
    const { problems } = await scanRepo(list, read, small);
    expect(problems[0].message).toMatch(/limit/);
  });
});

describe("catalog and marketplace", async () => {
  const { list, read } = repo({
    "org/report-gen/SKILL.md": md("report-gen"),
    "skills/anish/tidy/SKILL.md": md("tidy"),
    "skills/bo/tidy/SKILL.md": md("tidy", "Another tidy"),
    "skills/bo/lint/SKILL.md": md("lint"),
  });
  const { skills } = await scanRepo(list, read, cfg);
  const votes = {
    "anish/tidy": { votes: 3, discussion: { number: 1, url: "u1" } },
    "bo/lint": { votes: 1, discussion: { number: 2, url: "u2" } },
  };

  it("orders org first, then by votes, and flags candidates", () => {
    const c = buildCatalog(skills, votes, cfg, new Date(0));
    expect(c.skills.map((s) => s.id)).toEqual(["org/report-gen", "anish/tidy", "bo/lint", "bo/tidy"]);
    expect(c.skills.filter((s) => s.candidate).map((s) => s.id)).toEqual(["anish/tidy"]);
    expect(c.skills[0].plugin).toBe("org");
    expect(c.skills[1].plugin).toBe("anish--tidy");
  });

  it("builds a marketplace with an org bundle and one plugin per community skill", () => {
    const m = buildMarketplace(skills, cfg);
    expect(m.name).toBe("acme");
    expect(m.plugins[0]).toMatchObject({ name: "org", source: "./org", skills: ["./report-gen"], strict: false });
    expect(m.plugins.find((p) => p.name === "bo--lint")).toMatchObject({ source: "./skills/bo", skills: ["./lint"] });
    expect(m.plugins).toHaveLength(4);
  });

  it("finds and searches skills", () => {
    const c = buildCatalog(skills, votes, cfg);
    expect(findSkill(c, "lint").id).toBe("bo/lint");
    expect(() => findSkill(c, "tidy")).toThrow(/ambiguous/);
    expect(findSkill(c, "BO/TIDY").id).toBe("bo/tidy");
    expect(searchSkills(c, "another").map((s) => s.id)).toEqual(["bo/tidy"]);
  });
});

describe("checkChange", () => {
  it("lets authors change only their own folder", () => {
    const ok = checkChange(["skills/anish/tidy/SKILL.md"], "Anish", cfg, []);
    expect(ok.problems).toEqual([]);
    expect(ok.selfServe).toBe(true);

    const bad = checkChange(["skills/bo/lint/SKILL.md", "org/x/SKILL.md", "README.md"], "anish", cfg, []);
    expect(bad.problems).toHaveLength(3);
    expect(bad.selfServe).toBe(false);
  });
  it("lets maintainers change anything, but not self-serve", () => {
    const r = checkChange(["org/x/SKILL.md", "README.md"], "boss", cfg, []);
    expect(r.problems).toEqual([]);
    expect(r.selfServe).toBe(false);
  });
  it("includes scan problems only for touched skills", () => {
    const r = checkChange(["skills/anish/a/SKILL.md"], "anish", cfg, [
      { path: "skills/anish/a/SKILL.md", message: "bad" },
      { path: "skills/anish/ab", message: "other skill" },
    ]);
    expect(r.problems.map((p) => p.message)).toEqual(["bad"]);
  });
});

describe("github helpers", () => {
  it("parses repo refs", () => {
    expect(parseRepo("https://github.com/acme/skills.git")).toEqual({ owner: "acme", repo: "skills" });
    expect(parseRepo("acme/skills")).toEqual({ owner: "acme", repo: "skills" });
    expect(() => parseRepo("nope")).toThrow();
  });
  it("round-trips the discussion marker", () => {
    expect(markerId(`hello\n${discussionMarker("anish/tidy")}`)).toBe("anish/tidy");
    expect(markerId("nothing")).toBeNull();
  });
});

describe("installer and local skills", () => {
  let home: string;
  let project: string;
  const prev = process.env.CLAUDE_CONFIG_DIR;
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "skc-home-"));
    project = await mkdtemp(join(tmpdir(), "skc-proj-"));
    process.env.CLAUDE_CONFIG_DIR = home;
  });
  afterEach(async () => {
    if (prev === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = prev;
    await rm(home, { recursive: true, force: true });
    await rm(project, { recursive: true, force: true });
  });

  const files = [
    { rel: "SKILL.md", content: Buffer.from(md("tidy")) },
    { rel: "scripts/run.sh", content: Buffer.from("echo hi") },
  ];
  const prov = { repo: "acme/commons", id: "anish/tidy", sha: "abc" };

  it("installs, lists, reinstalls and removes", async () => {
    const dir = await installSkill("user", "tidy", files, prov);
    expect(existsSync(join(dir, "scripts/run.sh"))).toBe(true);
    const listed = await listInstalled("user");
    expect(listed).toHaveLength(1);
    expect(listed[0].provenance?.id).toBe("anish/tidy");
    await installSkill("user", "tidy", files.slice(0, 1), prov);
    expect(existsSync(join(dir, "scripts/run.sh"))).toBe(false);
    expect(await removeSkill("user", "tidy")).toBe(true);
    expect(await listInstalled("user")).toEqual([]);
  });

  it("refuses to clobber skills it did not install", async () => {
    await mkdir(join(project, ".claude/skills/tidy"), { recursive: true });
    await writeFile(join(project, ".claude/skills/tidy/SKILL.md"), md("tidy"));
    await expect(installSkill("project", "tidy", files, prov, { projectDir: project })).rejects.toBeInstanceOf(InstallConflict);
    await expect(removeSkill("project", "tidy", { projectDir: project })).rejects.toBeInstanceOf(InstallConflict);
    const other = { ...prov, id: "bo/tidy" };
    await installSkill("user", "tidy", files, prov);
    await expect(installSkill("user", "tidy", files, other)).rejects.toThrow(/holds anish\/tidy/);
  });

  it("refuses paths that escape the skill folder", async () => {
    await expect(installSkill("user", "evil", [{ rel: "../../x", content: Buffer.from("") }], prov)).rejects.toThrow(/outside/);
  });

  it("reads a local skill and plans a publish", async () => {
    const dir = join(project, "tidy");
    await mkdir(join(dir, "scripts"), { recursive: true });
    await writeFile(join(dir, "SKILL.md"), md("tidy"));
    await writeFile(join(dir, "scripts/run.sh"), "echo");
    await writeFile(join(dir, ".skill-commons.json"), "{}");
    const s = await readLocalSkill(dir, cfg);
    expect(s.files.map((f) => f.rel)).toEqual(["SKILL.md", "scripts/run.sh"]);
    const plan = publishPlan(s, "anish", ["skills/anish/tidy/old.md", "skills/anish/tidy/SKILL.md", "skills/anish/tidyx/SKILL.md"]);
    expect(plan.files.map((f) => f.path)).toEqual(["skills/anish/tidy/SKILL.md", "skills/anish/tidy/scripts/run.sh"]);
    expect(plan.remove).toEqual(["skills/anish/tidy/old.md"]);
    expect((await readFile(join(dir, "SKILL.md"), "utf8")).length).toBeGreaterThan(0);
  });

  it("rejects a local skill whose name does not match its folder", async () => {
    const dir = join(project, "wrong");
    await mkdir(dir);
    await writeFile(join(dir, "SKILL.md"), md("right"));
    await expect(readLocalSkill(dir)).rejects.toThrow(/must match/);
  });
});
