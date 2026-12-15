# Skillet: design (v2)

Agreed 2026-12-15. Replaces the v1 model (personal repos, following people, promotion PR into `org/`).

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
- Field types: `string`, `path`, `choice`, `boolean`. `path` expands `~` and is checked when you enter it.

## In a product repo

A `.skillet` file at the root holds the project id and gets committed:

```json
{ "project": "payments-api" }
```

The org repo URL lives in the user config (`~/.skillet/config.json`). It's set by the first `skillet init`, so one person can use skillet for several orgs.

Skills install into `.claude/skills/` in the project. `init` adds that folder to `.gitignore`, just like `node_modules`. A lockfile at `.claude/skills/.skillet-lock.json` (also ignored) records the commit each skill came from and which ones you've opted out of.

## Commands

| Command                       | What it does |
|-------------------------------|--------------|
| `skillet init [project-id]`   | Writes `.skillet` if missing, updates `.gitignore`, installs mandated and recommended skills, asks template questions. Safe to run again. |
| `skillet sync`                | Pulls updates, re-renders, asks only new questions. Removes skills that were deleted or demoted. |
| `skillet list`                | Skills for this project by stage, with vote counts, showing which are installed. |
| `skillet try <skill>`         | Installs a proposal skill (template questions included). `skillet try --remove <skill>` removes it. |
| `skillet vote <skill>`        | Adds your 👍 to the skill's discussion. `--remove` takes it back. |
| `skillet propose <path>`      | Opens a PR that adds a new skill under `proposal/` (org or project) and creates its discussion. Checks `form.json` against the placeholders. |
| `skillet contribute <skill>`  | Opens a PR against an existing skill from your local edits. |
| `skillet promote <skill> <stage>` | Admin only. Opens a PR that moves the folder up (or down) a stage. |
| `skillet config <skill>`      | Asks the template questions again. |
| `skillet opt-out <skill>`     | Skips a recommended skill in this project. |

Every command also takes `--json` and `--answers`; see "Agent use" below.

Later: usage hooks (`try` reports which skills actually get used), notifications (Slack/Teams webhooks from the Action), and the VS Code extension rebuilt on this CLI.

## Agent use

Most of the time, an agent runs skillet for the user, not the user at a terminal. So the CLI must never wait on a prompt an agent can't answer, and template questions have to reach the person.

**The CLI never blocks:**
- With no TTY, or with `--json`, skillet never prompts. If a command needs template answers, it installs everything that doesn't need them, then exits with code **3** ("needs input") and prints the open questions as JSON:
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
- It's installed at user level (`~/.claude/skills/skillet/`) the first time skillet runs, before `init`, so an agent can already use it to set up a project. `sync` updates it. This is the one skill that isn't project-local, because it's the same for every project.
- What it tells the agent:
  - **Ask the user every template question.** Show the question and default text exactly, and batch questions per skill. Never make up an answer or quietly accept a default. Use a default only if the user says to.
  - Don't vote, propose, contribute or promote without the user saying so, and say what will happen before passing `--yes`.
  - When the user wants something a skill might do, run `skillet list` first and suggest trying a match before writing a new skill.
  - After the user has used a skill they tried for a while, ask whether they want to vote for it.
  - In a repo with a `.skillet` file but no installed skills, offer to run `skillet init`.
- A one-line pointer in the README and in `skillet --help` ("agents: read ~/.claude/skills/skillet/SKILL.md") helps an agent that runs skillet before it ever sees the skill.

## Votes

- Each skill has one GitHub Discussion in the org repo, created by `propose`. Discussions work on private repos on every plan.
- A vote is a 👍 reaction. Reactions show who reacted, so the Action counts only org members and skips the skill's author.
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

**Skillet** (double l, decided 2026-12-15). The npm package is **`skilletcli`** (`npm i -g skilletcli`), because plain `skillet` is an unrelated package. The command is `skillet`. The VS Code extension id will be `anish98821.skillet`. The GitHub users `skillet` and `skillet-dev` are taken, which only matters if the repo moves to its own org. The rename happens as part of the v2 rework.
