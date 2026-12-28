import { mkdtemp, mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  agentFolders,
  AGENTS,
  buildCatalog,
  chosenAgents,
  clearFolder,
  detectAgents,
  otherFolders,
  placeNames,
  places,
  readAgents,
  removeSelfSkill,
  syncGitignoreIn,
  writeAgents,
  checkChange,
  countVotes,
  discussionMarker,
  emptyLock,
  ensureSelfSkill,
  findProject,
  findSkill,
  guardVerdict,
  installSkill,
  InstallConflict,
  locate,
  markerId,
  normalizeAnswer,
  parseConfig,
  parseForm,
  parseProjectFile,
  parseRepo,
  parseSkillMd,
  planSync,
  protectedChanges,
  readLocalSkill,
  renderFiles,
  scanRepo,
  skillAuthor,
  skillsForProject,
  stampAuthor,
  syncGitignore,
  toEntry,
  toQuestions,
  uninstallSkill,
  updateGitignore,
  gitignoreBlock,
  valuesHash,
  withAuthor,
  addAdmin,
  blocking,
  fillTemplate,
  inspectRepo,
  installSkillIn,
  readGlobalConfig,
  readLockIn,
  roleLabel,
  sameRepo,
  writeGlobalConfig,
  writeLockIn,
  type RepoFacts,
  type BaseSkill,
  type CatalogEntry,
  type RepoFile,
} from "@skillet/core";

const md = (name: string, extra = "", body = "") =>
  `---\nname: ${name}\ndescription: Does ${name} things\n${extra}---\n\n# ${name}\n${body}`;

const enc = new TextEncoder();
function repo(files: Record<string, string>) {
  const list: RepoFile[] = Object.entries(files).map(([path, text]) => ({ path, size: text.length }));
  return { list, read: async (p: string) => enc.encode(files[p]) };
}

const cfg = parseConfig(JSON.stringify({ name: "Acme", admins: ["Boss"], votes: { ready: 2 } }));

const demoForm = JSON.stringify({
  fields: [
    { key: "save_dir", question: "Where should demo videos be saved?", type: "path", default: "~/Videos" },
    { key: "quality", question: "Quality?", type: "choice", options: ["720p", "1080p"], default: "1080p" },
  ],
});
const demoMd = md("demo-video", "metadata:\n  author: Alice\n", "Save to {{save_dir}} at {{ quality }}.\n");

describe("frontmatter", () => {
  it("parses a skill file with a BOM", () => {
    expect(parseSkillMd("\uFEFF" + md("report-gen")).frontmatter.name).toBe("report-gen");
  });
  it("reads and writes metadata.author", () => {
    expect(skillAuthor(parseSkillMd(demoMd).frontmatter)).toBe("alice");
    const stamped = withAuthor(md("x"), "bob");
    expect(skillAuthor(parseSkillMd(stamped).frontmatter)).toBe("bob");
    expect(stamped).toContain("# x");
    const crlf = withAuthor(md("x").replace(/\n/g, "\r\n"), "bob");
    expect(crlf).toContain("\r\n");
    expect(skillAuthor(parseSkillMd(crlf).frontmatter)).toBe("bob");
  });
});

describe("config", () => {
  it("fills defaults and lowercases admins", () => {
    expect(cfg.admins).toEqual(["boss"]);
    expect(cfg.votes.category).toBe("Show and tell");
    expect(cfg.guard).toBe(true);
  });
  it("rejects a bad threshold", () => {
    expect(() => parseConfig('{"votes":{"ready":0}}')).toThrow(/ready/);
  });
});

describe("layout", () => {
  it("locates org and project skills", () => {
    expect(locate("org/mandated/tidy/SKILL.md")).toMatchObject({ kind: "skill", scope: "org", stage: "mandated", id: "org/tidy" });
    expect(locate("projects/api/proposal/x/a/b.md")).toMatchObject({ kind: "skill", scope: "api", stage: "proposal", dir: "projects/api/proposal/x" });
    expect(locate("projects/api/README.md").kind).toBe("readme");
    expect(locate("org/drafts/x/SKILL.md").kind).toBe("misplaced");
    expect(locate("projects/org/proposal/x/SKILL.md").kind).toBe("misplaced");
    expect(locate("projects/Bad_Name/proposal/x/SKILL.md").kind).toBe("misplaced");
    expect(locate("skillet.json").kind).toBe("repo");
  });
});

describe("forms", () => {
  it("parses fields and checks defaults", () => {
    const { fields, problems } = parseForm(demoForm);
    expect(problems).toEqual([]);
    expect(fields[0]).toMatchObject({ key: "save_dir", type: "path", required: true, default: "~/Videos" });
  });
  it("reports bad fields", () => {
    const { problems } = parseForm(JSON.stringify({ fields: [{ key: "Bad" }, { key: "a", question: "?", type: "choice" }, { key: "b", question: "?", type: "choice", options: ["x"], default: "y" }] }));
    expect(problems).toHaveLength(2);
  });
  it("normalizes answers", () => {
    const [path, choice] = parseForm(demoForm).fields;
    expect(normalizeAnswer(choice, "1080P")).toEqual({ value: "1080p" });
    expect(normalizeAnswer(choice, "4k")).toEqual({ value: "4k" });
    expect(normalizeAnswer(path, "~/x")).toMatchObject({ value: expect.stringMatching(/\/x$/) });
    expect("error" in normalizeAnswer(path, "relative/dir")).toBe(true);
    expect(normalizeAnswer({ key: "b", question: "?", type: "boolean", required: true }, "Yes")).toEqual({ value: "true" });
    expect(normalizeAnswer({ key: "s", question: "?", type: "string", required: false }, "  ")).toEqual({ value: "" });
  });
  it("renders text files only, leaving unknown placeholders", () => {
    const out = renderFiles(
      [
        { rel: "SKILL.md", content: enc.encode("a {{save_dir}} b {{ other }}") },
        { rel: "img.bin", content: new Uint8Array([0, 1, 2]) },
      ],
      { save_dir: "D:/clips" },
    );
    expect(new TextDecoder().decode(out[0].content)).toBe("a D:/clips b {{ other }}");
    expect(out[1].content).toEqual(new Uint8Array([0, 1, 2]));
  });
});

describe("scanRepo", () => {
  it("reads skills with forms, authors and stages", async () => {
    const r = repo({
      "org/mandated/demo-video/SKILL.md": demoMd,
      "org/mandated/demo-video/form.json": demoForm,
      "projects/api/proposal/notes/SKILL.md": md("notes"),
    });
    const { skills, problems } = await scanRepo(r.list, r.read, cfg);
    expect(problems).toEqual([]);
    expect(skills.map((s) => s.id)).toEqual(["org/demo-video", "api/notes"]);
    expect(skills[0]).toMatchObject({ stage: "mandated", author: "alice", form: [{ key: "save_dir" }, { key: "quality" }] });
  });
  it("rejects unused form fields and warns on undeclared placeholders", async () => {
    const r = repo({
      "org/proposal/a/SKILL.md": md("a", "", "{{x}}"),
      "org/proposal/a/form.json": JSON.stringify({ fields: [{ key: "y", question: "?" }] }),
      "org/proposal/b/SKILL.md": md("b", "", "{{x}}"),
    });
    const { skills, problems } = await scanRepo(r.list, r.read, cfg);
    expect(skills.map((s) => s.id)).toEqual(["org/b"]);
    expect(problems.find((p) => !p.warning)?.message).toMatch(/"y" isn't used/);
    expect(problems.find((p) => p.warning)?.message).toMatch(/\{\{x\}\} has no field/);
  });
  it("rejects a skill in two stages", async () => {
    const r = repo({ "org/proposal/a/SKILL.md": md("a"), "org/mandated/a/SKILL.md": md("a") });
    const { skills, problems } = await scanRepo(r.list, r.read, cfg);
    expect(skills).toEqual([]);
    expect(problems).toHaveLength(2);
  });
  it("rejects a name that doesn't match the folder", async () => {
    const r = repo({ "org/proposal/a/SKILL.md": md("b") });
    expect((await scanRepo(r.list, r.read, cfg)).problems[0].message).toMatch(/must match its folder/);
  });
});

function entry(id: string, stage: CatalogEntry["stage"], extra: Partial<CatalogEntry> = {}): CatalogEntry {
  const [scope, name] = id.split("/");
  return toEntry(
    { id, scope, name, stage, description: "d", author: null, path: `x/${id}`, sha: `sha-${id}`, files: [], form: [], ...extra },
    {},
    2,
  );
}

describe("catalog", () => {
  it("marks ready proposals and sorts org first, then stage", async () => {
    const r = repo({ "org/proposal/a/SKILL.md": md("a"), "org/mandated/b/SKILL.md": md("b"), "projects/api/recommended/c/SKILL.md": md("c") });
    const { skills } = await scanRepo(r.list, r.read, cfg);
    const cat = buildCatalog(skills, { "org/a": { votes: 2, discussion: { number: 1, url: "u" } } }, cfg, ["api"]);
    expect(cat.skills.map((s) => s.id)).toEqual(["org/b", "org/a", "api/c"]);
    expect(cat.skills.find((s) => s.id === "org/a")!.ready).toBe(true);
  });
  it("gives a project its own skill over the org's", () => {
    const list = [entry("org/x", "mandated"), entry("org/y", "mandated"), entry("api/x", "proposal"), entry("web/z", "mandated")];
    expect(skillsForProject(list, "api").map((e) => e.id)).toEqual(["org/y", "api/x"]);
    expect(findSkill(list, "web/z").id).toBe("web/z");
    expect(() => findSkill(list, "x")).toThrow(/ambiguous/);
  });
});

describe("votes", () => {
  it("counts distinct thumbs up without the author", () => {
    expect(countVotes({ thumbsUp: ["alice", "bob", "carol"], thumbsUpCount: 3 }, ["Alice", null])).toBe(2);
    expect(countVotes({ thumbsUp: ["bob"], thumbsUpCount: 150 }, [])).toBe(150);
    expect(countVotes({ thumbsUp: ["bob", "eve"], thumbsUpCount: 2 }, [], (l) => l !== "eve")).toBe(1);
  });
  it("round-trips discussion markers", () => {
    expect(markerId(`hi\n${discussionMarker("api/notes")}`)).toBe("api/notes");
  });
});

describe("planSync", () => {
  const form = parseForm(demoForm).fields;
  const skills = [
    entry("org/demo-video", "mandated", { form }),
    entry("org/tidy", "recommended"),
    entry("org/idea", "proposal"),
    entry("api/notes", "recommended"),
    entry("web/other", "mandated"),
  ];

  it("installs mandated and recommended, waits on questions", () => {
    const plan = planSync(skills, "api", emptyLock("a/b", "api"), {});
    expect(plan.install.map((i) => i.entry.id)).toEqual(["api/notes", "org/tidy"]);
    expect(plan.waiting.map((w) => [w.entry.id, w.fields.map((f) => f.key)])).toEqual([["org/demo-video", ["save_dir", "quality"]]]);
  });

  it("installs a templated skill once answered, and re-renders when answers change", () => {
    const values = { "org/demo-video": { save_dir: "D:/v", quality: "720p" } };
    const lock = emptyLock("a/b", "api");
    const plan = planSync(skills, "api", lock, values);
    const demo = plan.install.find((i) => i.entry.id === "org/demo-video")!;
    expect(demo.answers).toEqual({ save_dir: "D:/v", quality: "720p" });
    lock.skills["demo-video"] = { id: "org/demo-video", stage: "mandated", sha: "sha-org/demo-video", valuesHash: demo.valuesHash, installedAt: "" };
    expect(planSync(skills, "api", lock, values).unchanged.map((e) => e.id)).toContain("org/demo-video");
    const changed = planSync(skills, "api", lock, { "org/demo-video": { save_dir: "E:/v", quality: "720p" } });
    expect(changed.install.find((i) => i.entry.id === "org/demo-video")?.reason).toBe("answers");
  });

  it("honours opt-outs and tries, and removes what's no longer offered", () => {
    const lock = emptyLock("a/b", "api");
    lock.optOut = ["org/tidy"];
    lock.tried = ["org/idea", "org/deleted"];
    lock.skills["old"] = { id: "org/old", stage: "mandated", sha: "s", valuesHash: "h", installedAt: "" };
    const plan = planSync(skills, "api", lock, {});
    expect(plan.install.map((i) => i.entry.id)).toEqual(["org/idea", "api/notes"]);
    expect(plan.remove).toEqual([{ name: "old", id: "org/old", reason: "gone" }]);
    expect(plan.tried).toEqual(["org/idea"]);
  });

  it("forgets a try once the skill is promoted, so opting out removes it", () => {
    const lock = emptyLock("a/b", "api");
    lock.tried = ["org/tidy"];
    lock.optOut = ["org/tidy"];
    lock.skills["tidy"] = { id: "org/tidy", stage: "proposal", sha: "s", valuesHash: "h", installedAt: "" };
    const plan = planSync(skills, "api", lock, {});
    expect(plan.remove.map((r) => r.id)).toEqual(["org/tidy"]);
    expect(plan.tried).toEqual([]);
  });

  it("updates when the folder changed, and keeps an old install while waiting on new questions", () => {
    const lock = emptyLock("a/b", "api");
    lock.skills["tidy"] = { id: "org/tidy", stage: "recommended", sha: "old", valuesHash: valuesHash([], {}), installedAt: "" };
    lock.skills["demo-video"] = { id: "org/demo-video", stage: "mandated", sha: "old", valuesHash: "h", installedAt: "" };
    const plan = planSync(skills, "api", lock, { "org/demo-video": { save_dir: "D:/v" } });
    expect(plan.install.find((i) => i.entry.id === "org/tidy")?.reason).toBe("update");
    expect(plan.waiting[0]).toMatchObject({ installed: true, fields: [{ key: "quality" }] });
    expect(plan.remove).toEqual([]);
  });

  it("gives the global install the org skills only", () => {
    expect(skillsForProject(skills, "org").map((e) => e.id)).toEqual(["org/demo-video", "org/tidy", "org/idea"]);
    const plan = planSync(skills, "org", emptyLock("a/b", "org"), {});
    expect(plan.install.map((i) => i.entry.id)).toEqual(["org/tidy"]);
  });

  it("leaves org skills to the global install, and says where an old local copy went", () => {
    const lock = emptyLock("a/b", "api");
    lock.skills["tidy"] = { id: "org/tidy", stage: "recommended", sha: "sha-org/tidy", valuesHash: valuesHash([], {}), installedAt: "" };
    lock.tried = ["org/idea"];
    const plan = planSync(skills, "api", lock, {}, (e) => e.scope !== "org");
    expect(plan.install.map((i) => i.entry.id)).toEqual(["api/notes"]);
    expect(plan.waiting).toEqual([]);
    expect(plan.remove).toEqual([{ name: "tidy", id: "org/tidy", reason: "elsewhere" }]);
  });

  it("turns fields into questions with previous answers", () => {
    const q = toQuestions({ id: "org/demo-video" }, form, { save_dir: "C:/old" });
    expect(q[0]).toMatchObject({ skill: "org/demo-video", key: "save_dir", default: "~/Videos", previous: "C:/old" });
    expect(q[1].options).toEqual(["720p", "1080p"]);
  });
});

describe("checkChange", () => {
  const base = new Map<string, BaseSkill>([
    ["org/mine", { id: "org/mine", stage: "proposal", author: "alice" }],
    ["org/theirs", { id: "org/theirs", stage: "proposal", author: "bob" }],
    ["org/core", { id: "org/core", stage: "mandated", author: "bob" }],
  ]);
  const head = async (files: Record<string, string>) => {
    const r = repo(files);
    return scanRepo(r.list, r.read, cfg);
  };
  const authored = (name: string, who: string) => md(name, `metadata:\n  author: ${who}\n`);

  it("lets anyone add a proposal, and merges it", async () => {
    const h = await head({ "org/proposal/new/SKILL.md": authored("new", "alice") });
    const r = checkChange({ changed: ["org/proposal/new/SKILL.md"], author: "alice", cfg, base, head: h });
    expect(r.problems).toEqual([]);
    expect(r.selfServe).toBe(true);
  });
  it("refuses new skills outside proposal, and someone else's author name", async () => {
    const h = await head({ "org/mandated/new/SKILL.md": authored("new", "alice"), "org/proposal/x/SKILL.md": authored("x", "bob") });
    const r = checkChange({ changed: ["org/mandated/new/SKILL.md", "org/proposal/x/SKILL.md"], author: "alice", cfg, base, head: h });
    expect(r.problems.map((p) => p.message).join("\n")).toMatch(/start in proposal[\s\S]*metadata.author is "bob"/);
  });
  it("sends edits to someone else's proposal to review", async () => {
    const h = await head({ "org/proposal/theirs/SKILL.md": authored("theirs", "bob") });
    const r = checkChange({ changed: ["org/proposal/theirs/SKILL.md"], author: "alice", cfg, base, head: h });
    expect(r).toMatchObject({ problems: [], selfServe: false, reviewers: ["bob"], needsAdmin: false });
  });
  it("needs an admin for mandated edits and stage moves", async () => {
    const edit = checkChange({ changed: ["org/mandated/core/SKILL.md"], author: "alice", cfg, base, head: await head({ "org/mandated/core/SKILL.md": authored("core", "bob") }) });
    expect(edit).toMatchObject({ problems: [], needsAdmin: true, selfServe: false });
    const move = await head({ "org/recommended/mine/SKILL.md": authored("mine", "alice") });
    const changed = ["org/recommended/mine/SKILL.md", "org/proposal/mine/SKILL.md"];
    expect(checkChange({ changed, author: "alice", cfg, base, head: move }).problems[0].message).toMatch(/only admins move/);
    expect(checkChange({ changed, author: "boss", cfg, base, head: move })).toMatchObject({ problems: [], needsAdmin: true });
  });
  it("blocks repo files and misplaced files for non-admins", async () => {
    const r = checkChange({ changed: ["skillet.json", "org/stuff.md"], author: "alice", cfg, base, head: await head({}) });
    expect(r.problems.map((p) => p.path)).toEqual(["skillet.json", "org/stuff.md"]);
  });
  it("reports scan problems only for touched skills", async () => {
    const h = await head({ "org/proposal/mine/SKILL.md": "no header", "org/proposal/other/SKILL.md": "no header" });
    const r = checkChange({ changed: ["org/proposal/mine/SKILL.md"], author: "alice", cfg, base, head: h });
    expect(r.problems.map((p) => p.path)).toEqual(["org/proposal/mine/SKILL.md"]);
  });
});

describe("guard", () => {
  it("finds protected paths", () => {
    expect(protectedChanges(["catalog.json", "org/proposal/a/SKILL.md", "org/mandated/a/SKILL.md", ".github/workflows/x.yml", "projects/api/README.md"])).toEqual([
      "org/mandated/a/SKILL.md",
      ".github/workflows/x.yml",
    ]);
  });
  it("allows admin merges, approvals and pushes", () => {
    expect(guardVerdict(cfg, { viaPull: true, mergedBy: "Boss" })).toMatch(/merged/);
    expect(guardVerdict(cfg, { viaPull: true, mergedBy: "alice", approvedBy: ["boss"] })).toMatch(/approved/);
    expect(guardVerdict(cfg, { viaPull: true, mergedBy: "alice", approvedBy: ["bob"] })).toBeNull();
    expect(guardVerdict(cfg, { viaPull: false, pushedBy: "alice" })).toBeNull();
    expect(guardVerdict(cfg, { viaPull: false, pushedBy: "boss" })).toMatch(/pushed/);
  });
});

describe("project files", () => {
  it("parses .skillet", () => {
    expect(parseProjectFile('{"repo":"https://github.com/acme/skills","project":"api"}')).toEqual({ repo: "acme/skills", project: "api" });
    expect(() => parseProjectFile('{"repo":"a/b","project":"org"}')).toThrow(/project/);
    expect(parseRepo("acme/skills.git")).toEqual({ owner: "acme", repo: "skills" });
  });
  it("manages its own block in a .gitignore", () => {
    const block = gitignoreBlock(["b", "a"], true);
    expect(block).toMatch(/\/\.gitignore\n\/\.skillet-lock\.json\n\/\.\*\.tmp-\*\/\n\/a\/\n\/b\//);
    const mine = "my-skill/\n";
    const once = updateGitignore(mine, block);
    expect(once.startsWith(mine)).toBe(true);
    expect(updateGitignore(once, gitignoreBlock(["c"], false))).toBe(mine + "\n" + gitignoreBlock(["c"], false) + "\n");
  });
});

describe("on disk", () => {
  let dir: string;
  const prevHome = process.env.SKILLET_HOME;
  const prevClaude = process.env.CLAUDE_CONFIG_DIR;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "skillet-"));
    process.env.SKILLET_HOME = join(dir, "home");
    process.env.CLAUDE_CONFIG_DIR = join(dir, "claude");
  });
  afterEach(async () => {
    process.env.SKILLET_HOME = prevHome;
    process.env.CLAUDE_CONFIG_DIR = prevClaude;
    await rm(dir, { recursive: true, force: true });
  });

  it("finds the project walking up", async () => {
    await writeFile(join(dir, ".skillet"), '{"repo":"a/b","project":"api"}');
    await mkdir(join(dir, "src", "deep"), { recursive: true });
    expect(await findProject(join(dir, "src", "deep"))).toMatchObject({ project: "api", root: dir });
    // A .skillet folder (like ~/.skillet) isn't a project file.
    await mkdir(join(dir, "src", ".skillet"));
    expect(await findProject(join(dir, "src", "deep"))).toMatchObject({ root: dir });
  });

  it("installs, refuses foreign folders, uninstalls, and keeps them out of git", async () => {
    const lock = emptyLock("a/b", "api");
    const files = [{ rel: "SKILL.md", content: enc.encode(md("x")) }];
    await installSkill(dir, lock, "x", files);
    lock.skills["x"] = { id: "org/x", stage: "mandated", sha: "s", valuesHash: "h", installedAt: "" };
    expect(existsSync(join(dir, ".claude", "skills", "x", "SKILL.md"))).toBe(true);
    await mkdir(join(dir, ".claude", "skills", "mine"), { recursive: true });
    await expect(installSkill(dir, lock, "mine", files)).rejects.toBeInstanceOf(InstallConflict);
    await syncGitignore(dir, lock);
    const gi = await readFile(join(dir, ".claude", "skills", ".gitignore"), "utf8");
    expect(gi).toContain("/x/");
    expect(gi).toContain("/.gitignore");
    expect(await uninstallSkill(dir, lock, "x")).toBe(true);
    expect(existsSync(join(dir, ".claude", "skills", "x"))).toBe(false);
    expect(await uninstallSkill(dir, lock, "mine")).toBe(false);
  });

  it("reads a local skill as the repo check would, and stamps the author", async () => {
    const sk = join(dir, "demo-video");
    await mkdir(sk);
    await writeFile(join(sk, "SKILL.md"), md("demo-video", "", "{{save_dir}} {{quality}}"));
    await writeFile(join(sk, "form.json"), demoForm);
    const local = await readLocalSkill(sk, cfg, "org");
    expect(local.record).toMatchObject({ id: "org/demo-video", stage: "proposal" });
    const stamped = stampAuthor(local.files, "alice").find((f) => f.rel === "SKILL.md")!;
    expect(new TextDecoder().decode(stamped.content)).toContain("author: alice");
    await writeFile(join(sk, "SKILL.md"), md("demo-video"));
    await expect(readLocalSkill(sk, cfg, "org")).rejects.toThrow(/isn't used/);
  });

  it("keeps setup's repo in ~/.skillet/config.json", async () => {
    expect(await readGlobalConfig()).toBeNull();
    await writeGlobalConfig({ repo: "https://github.com/Acme/Skills.git" });
    expect(await readGlobalConfig()).toEqual({ repo: "Acme/Skills" });
    expect(sameRepo("acme/skills", "Acme/Skills")).toBe(true);
    expect(sameRepo("acme/skills", null)).toBe(false);
  });

  it("installs into any skills folder, with a lock beside it", async () => {
    const global = join(dir, "claude", "skills");
    const lock = await readLockIn(global, "a/b", "org");
    await installSkillIn(global, lock, "x", [{ rel: "SKILL.md", content: enc.encode(md("x")) }]);
    lock.skills["x"] = { id: "org/x", stage: "mandated", sha: "s", valuesHash: "h", installedAt: "" };
    await writeLockIn(global, lock);
    expect((await readLockIn(global, "a/b", "org")).skills.x.id).toBe("org/x");
    await mkdir(join(global, "mine"));
    await expect(installSkillIn(global, lock, "mine", [], { label: "~/.claude/skills/mine" })).rejects.toThrow("~/.claude/skills/mine already exists");
  });

  it("installs its own skill once per version and leaves a user's own alone", async () => {
    expect(await ensureSelfSkill(md("skillet"), "1.0.0")).toBeTruthy();
    expect(await ensureSelfSkill(md("skillet"), "1.0.0")).toBeNull();
    expect(await ensureSelfSkill(md("skillet"), "1.0.1")).toBeTruthy();
    await rm(join(dir, "claude", "skills", "skillet", ".skillet-self.json"));
    expect(await ensureSelfSkill(md("skillet"), "2.0.0")).toBeNull();
  });
});

describe("agents", () => {
  let dir: string;
  const keys = ["SKILLET_HOME", "CLAUDE_CONFIG_DIR", "HOME", "USERPROFILE"] as const;
  const prev = keys.map((k) => process.env[k]);
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "skillet-"));
    process.env.SKILLET_HOME = join(dir, ".skillet");
    process.env.HOME = process.env.USERPROFILE = dir;
    delete process.env.CLAUDE_CONFIG_DIR;
  });
  afterEach(async () => {
    keys.forEach((k, i) => (prev[i] === undefined ? delete process.env[k] : (process.env[k] = prev[i])));
    await rm(dir, { recursive: true, force: true });
  });
  const labels = (ids: string[], root: string | null) => agentFolders(ids, root).map((f) => f.label);

  it("gives every agent a unique id and one folder per path", () => {
    expect(new Set(AGENTS.map((a) => a.id)).size).toBe(AGENTS.length);
    expect(labels(["claude-code", "codex", "cursor", "openclaw"], dir)).toEqual([".claude/skills", ".agents/skills"]);
    expect(labels(["claude-code", "codex", "openclaw"], null)).toEqual(["~/.claude/skills", "~/.agents/skills", "~/.openclaw/skills"]);
    expect(agentFolders(["codex"], null)[0].dir).toBe(join(dir, ".agents", "skills"));
    expect(otherFolders(["codex"], dir).map((f) => f.label)).not.toContain(".agents/skills");
    expect(otherFolders(["codex"], dir).map((f) => f.label)).toContain(".claude/skills");
  });

  it("counts a linked skills folder once", async () => {
    await mkdir(join(dir, ".agents", "skills"), { recursive: true });
    await mkdir(join(dir, ".claude"));
    await symlink(join(dir, ".agents", "skills"), join(dir, ".claude", "skills"), "junction");
    expect(labels(["claude-code", "codex"], null)).toEqual(["~/.claude/skills"]);
    expect(otherFolders(["claude-code"], null).map((f) => f.label)).not.toContain("~/.agents/skills");
  });

  it("treats agents that get the same files as one place", () => {
    const all = places();
    const at = (id: string) => all.find((p) => p.agents.includes(id))!;
    expect(at("codex")).toBe(at("cursor"));
    expect(at("codex").label).toBe(".agents/skills");
    expect(placeNames(at("codex"))).toMatch(/^Codex, Cursor, Gemini CLI, GitHub Copilot, OpenCode \+\d+$/);
    // Own folder on one side only: named after that one.
    expect(at("openclaw").label).toBe(".openclaw/skills");
    expect(at("jazz").label).toBe(".jazz/skills");
    expect(new Set(all.map((p) => p.label)).size).toBe(all.length);
    expect(all.flatMap((p) => p.agents).length).toBe(AGENTS.length);
  });

  it("detects agents by what's in their home folder, not by skills alone", async () => {
    expect(detectAgents()).toEqual([]);
    await mkdir(join(dir, ".kiro", "skills"), { recursive: true });
    await mkdir(join(dir, ".trae", "skills"), { recursive: true });
    await mkdir(join(dir, ".agents", "skills"), { recursive: true });
    expect(detectAgents()).toEqual([]);
    await writeFile(join(dir, ".trae", "argv.json"), "{}");
    await mkdir(join(dir, ".codex"));
    await writeFile(join(dir, ".codex", "config.toml"), "");
    expect(detectAgents()).toEqual(["codex", "trae"]);
  });

  it("remembers the choice next to setup's repo, whichever comes first", async () => {
    expect(await readAgents()).toBeNull();
    expect(await chosenAgents()).toEqual(["claude-code"]);
    await writeAgents(["codex", "nope", "codex"]);
    expect(await readGlobalConfig()).toBeNull();
    await writeGlobalConfig({ repo: "a/b" });
    expect(await readAgents()).toEqual(["codex"]);
    await writeAgents(["claude-code"]);
    expect(await readGlobalConfig()).toEqual({ repo: "a/b" });
  });

  it("clears only its own things from a folder", async () => {
    const root = join(dir, ".agents", "skills");
    const lock = emptyLock("a/b", "api");
    await installSkillIn(root, lock, "x", [{ rel: "SKILL.md", content: enc.encode(md("x")) }]);
    lock.skills["x"] = { id: "org/x", stage: "mandated", sha: "s", valuesHash: "h", installedAt: "" };
    await mkdir(join(root, "mine"));
    await writeFile(join(root, ".gitignore"), "scratch/\n");
    await syncGitignoreIn(root, lock);
    await writeLockIn(root, lock);
    expect(await clearFolder(root, lock)).toEqual(["x"]);
    expect((await readdir(root)).sort()).toEqual([".gitignore", "mine"]);
    expect(await readFile(join(root, ".gitignore"), "utf8")).toBe("scratch/\n");
  });

  it("takes its own skill out again, but not a user's", async () => {
    const root = join(dir, ".agents", "skills");
    await ensureSelfSkill(md("skillet"), "1.0.0", root);
    expect(await removeSelfSkill(root)).toBe(true);
    await mkdir(join(root, "skillet"));
    expect(await removeSelfSkill(root)).toBe(false);
  });
});

describe("setup", () => {
  const good: RepoFacts = {
    configText: JSON.stringify({ name: "Acme", admins: ["Boss"] }),
    hasDiscussions: true,
    categoryExists: true,
    actionsEnabled: true,
    canApprovePulls: true,
    workflowPresent: true,
    catalogPresent: true,
  };
  const admin = { permissions: { admin: true, push: true } };
  const member = { permissions: { push: true } };
  const reader = { permissions: { pull: true } };
  const ids = (r: { findings: { id: string }[] }) => r.findings.map((f) => f.id);

  it("finds nothing wrong with a repo that's set up", () => {
    const r = inspectRepo(good, admin, "boss");
    expect(r.findings).toEqual([]);
    expect(r.role).toEqual({ login: "boss", github: "admin", skilletAdmin: true });
    expect(roleLabel(r.role)).toBe("admin");
  });

  it("tells skillet admins, GitHub admins, members and readers apart", () => {
    expect(roleLabel(inspectRepo(good, member, "boss").role)).toBe("admin");
    expect(roleLabel(inspectRepo(good, member, "dev").role)).toBe("member");
    expect(roleLabel(inspectRepo(good, reader, "dev").role)).toBe("read only");
    const ghAdmin = inspectRepo(good, admin, "owner");
    expect(ghAdmin.role.skilletAdmin).toBe(false);
    expect(ghAdmin.findings).toMatchObject([{ id: "not_listed", optional: true, canFix: true }]);
    expect(blocking(ghAdmin)).toEqual([]);
  });

  it("lets only GitHub admins fix settings, and says what others can't see", () => {
    const broken = { ...good, hasDiscussions: false, actionsEnabled: false, canApprovePulls: false };
    expect(inspectRepo(broken, admin, "boss").findings.map((f) => [f.id, f.canFix])).toEqual([
      ["discussions_off", true],
      ["actions_off", true],
      ["pulls_blocked", true],
    ]);
    const asMember = inspectRepo({ ...broken, actionsEnabled: null, canApprovePulls: null }, member, "boss");
    expect(asMember.findings.map((f) => [f.id, f.canFix])).toEqual([
      ["discussions_off", false],
      ["unreadable_settings", false],
    ]);
  });

  it("offers to turn a plain repo into a skills repo, or to add a first admin", () => {
    expect(ids(inspectRepo({ ...good, configText: null, workflowPresent: false, catalogPresent: false }, admin, "boss"))).toEqual(["not_skillet_repo"]);
    const empty = inspectRepo({ ...good, configText: '{"name":"Acme","admins":[]}' }, admin, "boss");
    expect(empty.findings[0]).toMatchObject({ id: "no_admins", canFix: true });
    expect(inspectRepo({ ...good, configText: '{"name":"Acme","admins":[]}' }, member, "boss").findings[0]).toMatchObject({ id: "no_admins", canFix: false });
  });

  it("asks for an index run when the workflow hasn't made a catalog", () => {
    expect(inspectRepo({ ...good, catalogPresent: false }, member, "dev").findings).toMatchObject([{ id: "no_catalog", kind: "dispatch", canFix: true }]);
    expect(inspectRepo({ ...good, workflowPresent: false, catalogPresent: false }, member, "boss").findings).toMatchObject([{ id: "no_workflow", canFix: true }]);
    expect(inspectRepo({ ...good, workflowPresent: false }, member, "dev").findings).toMatchObject([{ id: "no_workflow", canFix: false }]);
  });

  it("fills the template for a new repo and adds admins without losing settings", () => {
    const out = fillTemplate(
      {
        "skillet.json": '{ "name": "Acme skills", "admins": ["your-github-login"], "guard": true }',
        ".github/CODEOWNERS": "/skillet.json @your-org/skill-admins\n",
        "README.md": "skillet init x --repo OWNER/REPO",
      },
      { repo: "beta/skills", admin: "Ann", name: "beta skills" },
    );
    expect(JSON.parse(out["skillet.json"])).toEqual({ name: "beta skills", admins: ["Ann"], guard: true });
    expect(out[".github/CODEOWNERS"]).toBe("/skillet.json @Ann\n");
    expect(out["README.md"]).toBe("skillet init x --repo beta/skills");
    expect(JSON.parse(addAdmin('{"name":"A","admins":["boss"],"votes":{"ready":3}}', "ann"))).toEqual({ name: "A", admins: ["boss", "ann"], votes: { ready: 3 } });
    expect(JSON.parse(addAdmin('{"name":"A","admins":["Ann"]}', "ann")).admins).toEqual(["Ann"]);
  });
});