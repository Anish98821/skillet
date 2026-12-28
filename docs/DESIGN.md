# Skillet: design (v2)

Agreed 2026-12-15. Built the same day on branch `v2`. Replaces the v1 model (personal repos, following people, promotion PR into `org/`). Where the build differs from the first draft, this doc now describes what was built. Those changes are listed under "Changed while building" at the end.

## The idea

An org keeps every Claude skill in **one repo**. Skills move through stages as people try and vote on them. Each person installs a skill locally and fills in their own preferences, so a shared skill still fits the way they work.

## Repo layout

```
<org skills repo>/
  skillet.json                 org config: admins, vote threshold, discussion category
  org/                         skills for everyone, across all projects
    proposal/
    recommended/
    mandated/
  projects/
    <project-id>/
      proposal/
      recommended/
      mandated/
  .github/
    CODEOWNERS                 */mandated/ and */recommended/ -> admins
    workflows/skillet.yml      check, index, votes, guard
```

Each skill is a folder: `<stage>/<skill-name>/`

```
demo-video/
  SKILL.md        the skill, with {{placeholders}}
  form.json       the questions that fill the placeholders
  ...             any other files the skill ships (scripts, references)
```

## Stages

| Stage         | What `init` / `sync` does                 | How a skill gets here                  |
|---------------|-------------------------------------------|----------------------------------------|
| `proposal`    | Nothing. Install it with `skillet try`.   | `skillet propose`                      |
| `recommended` | Installs it. You can opt out per project. | `skillet promote`, merged by an admin  |
| `mandated`    | Always installs it.                       | `skillet promote`, merged by an admin  |

A project gets every `org/` skill plus its own `projects/<id>/` skills. If both have a skill with the same name, the project one wins.

## Templates

`SKILL.md` and the other text files can contain `{{key}}` placeholders. `form.json` lists the questions:

```json
{
  "fields": [
    { "key": "save_dir", "question": "Where should demo videos be saved?", "type": "path", "default": "~/Videos/demos" },
    { "key": "resolution", "question": "Recording resolution", "type": "choice", "options": ["720p", "1080p", "4k"], "default": "1080p" }
  ]
}
```

- Answers are **per person, per project**. They're stored outside the repo at `~/.skillet/values/<project-id>/<skill>.json`, so they're never committed.
- On install, skillet asks the questions and renders the files into the install folder.
- On update, it re-renders from the stored answers and only asks the **new** questions. A removed field's answer is dropped.
- `skillet config <skill>` asks the questions again.
- Field types: `string`, `path`, `choice`, `boolean`. `path` expands `~` and is checked when you enter it. A `choice`'s `options` are suggestions: in a terminal they're picked with the arrow keys, and the last entry, **Custom…**, takes any text.

## In a product repo

A `.skillet` file at the root holds the project id and the org repo, and gets committed:

```json
{ "repo": "acme/skills", "project": "payments-api" }
```

Skills install into `.claude/skills/` in the project and are git-ignored, like `node_modules`. Skillet writes its own block into `.claude/skills/.gitignore` rather than the root `.gitignore`. That way skills the repo commits itself stay tracked, and adding a skill never changes a committed file. A lockfile at `.claude/skills/.skillet-lock.json` (also ignored) records each skill's folder sha and answers hash, what you're trying, and what you've opted out of.

## Commands

| Command                       | What it does |
|-------------------------------|--------------|
| `skillet init [project-id]`   | Writes `.skillet` if missing, updates `.gitignore`, installs mandated and recommended skills, asks template questions. Safe to run again. |
| `skillet sync`                | Pulls updates, re-renders, asks only new questions. Removes skills that were deleted or demoted. |
| `skillet list`                | Skills for this project by stage, with vote counts, showing which are installed. |
| `skillet try <skill>`         | Installs a proposal skill (template questions included). `skillet try --remove <skill>` removes it. |
| `skillet vote <skill>`        | Adds your 👍 to the skill's discussion. `--remove` takes it back. |
| `skillet propose <path>`      | Opens a PR that adds a new skill under `proposal/` (org or project), with you as `metadata.author`. Checks `form.json` against the placeholders first. |
| `skillet contribute <skill>`  | Opens a PR against an existing skill from your local edits. |
| `skillet promote <skill> <stage>` | Admin only. Opens a PR that moves the folder up (or down) a stage. |
| `skillet config <skill>`      | Asks the template questions again. |
| `skillet opt-out <skill>`     | Skips a recommended skill in this project. |

Every command also takes `--json` and `--answers`; see "Agent use" below.

Later: usage hooks (`try` reports which skills actually get used), notifications (Slack/Teams webhooks from the Action), and the VS Code extension rebuilt on this CLI.

## Agent use

Most of the time, an agent runs skillet for the user, not the user at a terminal. So the CLI must never wait on a prompt an agent can't answer, and template questions have to reach the person.

**The CLI never blocks:**
- With no TTY, or with `--json`, skillet never prompts. If a command needs template answers, it installs everything that doesn't need them, then exits with code **3** ("needs input") and prints the open questions (as JSON with `--json`):
  ```json
  { "status": "needs_input",
    "questions": [
      { "skill": "demo-video", "key": "save_dir", "question": "Where should demo videos be saved?",
        "type": "path", "default": "~/Videos/demos" } ] }
  ```
- The agent passes the answers back with `skillet config demo-video --set save_dir=D:/clips`, or for many at once, `skillet init --answers answers.json` (`{ "demo-video": { "save_dir": "D:/clips" } }`).
- Each command's `--json` output is stable and documented. Errors are JSON too, with a `code` an agent can branch on (`not_initialized`, `not_admin`, `unknown_skill`, `needs_input`, …).
- Any command that opens a PR or casts a vote prints what it will do, then does it only with `--yes`. Without `--yes` and with no TTY, it stops with `confirm_required`.

**The `skillet` skill** teaches agents all of this:
- It ships inside the CLI package, so it always matches the installed version. It isn't stored in the org repo.
- It's installed at user level (`~/.claude/skills/skillet/`) the first time skillet runs, before `init`, so an agent can already use it to set up a project. `sync` updates it. Like the org skills since `setup` (below), it lives at user level because it's the same for every project.
- What it tells the agent:
  - **Ask the user every template question.** Show the question and default text exactly, and batch questions per skill. Never make up an answer or quietly accept a default. Use a default only if the user says to.
  - Don't vote, propose, contribute or promote without the user saying so, and say what will happen before passing `--yes`.
  - When the user wants something a skill might do, run `skillet list` first and suggest trying a match before writing a new skill.
  - After the user has used a skill they tried for a while, ask whether they want to vote for it.
  - In a repo with a `.skillet` file but no installed skills, offer to run `skillet init`.
- A one-line pointer in the README and in `skillet --help` ("agents: read ~/.claude/skills/skillet/SKILL.md") helps an agent that runs skillet before it ever sees the skill.

## Votes

- Each skill has one GitHub Discussion in the org repo. The `index` run creates it once the skill is merged, so a rejected PR leaves no orphan thread. Discussions work on private repos on every plan.
- A vote is a 👍 reaction. Reactions show who reacted, so the Action skips the skill's author (`metadata.author`) and whoever opened the thread. On a public repo it counts only collaborators; on a private one, everyone who can react already has access.
- The thread stays with the skill through every stage.
- The Action writes the totals into the generated catalog (`catalog.json`), so `list` needs no extra API calls.
- Votes are a signal for admins. Nothing promotes automatically. `skillet.json` sets the count at which `list` marks a skill "ready to promote".

## Who can promote

- **GitHub Team or Enterprise, or a public repo:** CODEOWNERS on `*/recommended/` and `*/mandated/`, plus branch protection that requires code-owner review. GitHub enforces it.
- **GitHub Free with a private repo:** branch protection isn't available, so there's only a soft guard. `skillet promote` refuses anyone not in `admins`, and a workflow reverts any merged change to `recommended/` or `mandated/` by a non-admin and opens an issue about it. Anyone with write access can still get around it. The docs will call it a guard, not security.

## What carries over from v1

- **Kept:** the core library (skill scanning, installer, GitHub client), the Action's check and index steps, the vote and discussion code (switched to reactions), and v1's `skilet` skill (`template/org/skilet/`) as the starting point for the new `skillet` skill, which moves into the CLI package.
- **Changed:** the repo layout (stages and projects), promotion (now a folder move), and install (project-local and templated).
- **Dropped:** personal repos and `follow`.
- **Later:** the VS Code extension.

## Name

**Skillet** (double l, decided 2026-12-15). The npm package is **`@anish98821/skillet`** (`npm i -g @anish98821/skillet`), because plain `skillet` is an unrelated package. The command is `skillet`. The VS Code extension id will be `anish98821.skillet`. The GitHub users `skillet` and `skillet-dev` are taken, which only matters if the repo moves to its own org. The rename happens as part of the v2 rework.

## Changed while building (2026-12-15)

- **`.skillet` holds the repo as well as the project.** A new joiner needs no setup beyond `skillet init`, and one person can work with several orgs. (Since 2026-12-17 there is a user config file again, written by `setup`; `.skillet` still wins inside a project.)
- **The gitignore block lives in `.claude/skills/.gitignore`**, not the root `.gitignore`, so the repo's own committed skills are untouched.
- **Discussions are opened by `index` after merge**, not by `propose`, so closed PRs don't leave threads behind. The author is known from `metadata.author`, which `propose` stamps into SKILL.md.
- **The default vote category is "Show and tell"**, which every repo has. GitHub's API can't create categories, so a custom "Skills" category would be a manual step.
- **New commands:** `show` and `source` (download a template to edit, since `contribute` must never send a filled-in copy). `opt-in` undoes `opt-out`.
- **The guard reverts whole commits.** A commit that touches a protected path and an unprotected one is reverted entirely, and the issue it opens lists the commit. It reads admins from the commit before the push, so a push can't make its own author an admin. The `check` step likewise reads rules from the PR's base branch.
- **The Claude Code plugin marketplace file is gone.** Plugins can't fill in per-person templates, so installs go through the CLI only.
- **The VS Code extension** is parked at `legacy/vscode-v1/` until it's rebuilt on the CLI.
- **Exit code 4** is `confirm_required`, and exit 2 is `usage`.

## Changed while building (2026-12-17): `skillet setup`

- **One first command for everyone.** `skillet setup` signs in (through `gh` or `GITHUB_TOKEN`), then offers two choices: use an existing skills repo, or make a new one. It saves the choice to `~/.skillet/config.json`. `init` no longer needs `--repo` once setup has run.
- **Org skills install globally.** Setup installs the org skills into `~/.claude/skills/`, with their own lock there and their answers in `~/.skillet/values/<owner>/<repo>/org.json`. A project whose `.skillet` names the same repo installs only its own `projects/<id>/` skills. A project on a different repo still installs that repo's org skills locally, and `sync` warns that the two differ.
- **Moving an existing project over is automatic.** The first `sync` after setup moves the project's tried and opted-out org skills, and its answers for them, to the global install. It then removes the local copies, reported as "moved to ~/.claude/skills".
- **Two kinds of admin.** A *skillet admin* is listed in `skillet.json` and can promote; the check and the guard go by this list. A *GitHub admin* can change repo settings. Setup reads both, shows the person's role in the repo picker, and only offers fixes they're allowed to make. Settings go through the API. File changes are committed straight to the default branch, or opened as a pull request when that's refused. Adding yourself next to existing admins is always a pull request. An empty admin list already turns the guard off, so a GitHub admin can add the first admin directly; the guard needed no change.
- **What setup checks:** `skillet.json` exists and parses, admins are listed, Discussions are on and the vote category exists, Actions are on and allowed to open pull requests, the skillet workflow exists, and `catalog.json` has been written (if not, setup starts an index run). It doesn't check "Read and write permissions" for the workflow token: the template's workflow asks for the permissions it needs.
- **Login is `gh` or a token for now.** GitHub's device login (show a code, enter it at github.com/login/device) would need a registered OAuth App for its client id. Until one is registered, setup without a token stops with `needs_login` and says to run `gh auth login`.
- **Open:** when an org skill (global) and a project skill (local) share a name, it isn't tested which one Claude Code uses. Skillet installs both.

## Changed while building (2026-12-28): other agents

- **Skills install for any agent, not only Claude Code.** `skillet agents` picks them. The table is in `packages/core/src/agents.ts`, copied from vercel-labs/skills. Most agents share `.agents/skills/`.
- **It's a personal setting**, in `~/.skillet/config.json`. `.skillet` is committed, and one teammate's agent shouldn't fill another's checkout with folders.
- **Copies, not links.** Vercel's CLI keeps one copy and links the others to it. Skillet re-renders on every sync anyway, so copies can't drift, and they need no fallback where links fail.
- **Each folder has its own lock** and is synced on its own, so a newly added folder catches up without a migration. What a person tries and skips is written to every lock.
- **Dropped agents are found by their lock.** Sync looks for a lockfile in every known folder that isn't chosen, and removes what it lists.
- **The picker asks where, not who.** Each row is a folder, with its agents as a note: choosing Codex or Codex and Cursor would install the same files. `universal` (Vercel's name) stands for `.agents/skills`. Rows other than Claude Code's and the shared one show when their agent is detected (its home folder holds more than skills) or already chosen.
- **Project-only agents are left out** (Eve, Replit, PromptScript): installs are per person and git-ignored, so they'd never reach those.
- **Open:** some agents may read both `.claude/skills/` and `.agents/skills/`, and would then list a skill twice. Not tested in any agent.
