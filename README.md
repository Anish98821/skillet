# skilet

How each person works with Claude is personal. A team's shared skills repo shouldn't fill up with one person's favourites, and good personal skills shouldn't stay hidden either.

Skilet gives a team one place to try each other's skills, with GitHub as the whole backend:

1. **Publish.** `skilet publish ./my-skill` opens a PR adding `skills/<you>/my-skill/`. It merges itself once the check passes.
2. **Discover.** Everyone sees it in `skilet list`, in the VS Code extension, or with `/plugin install` in Claude Code.
3. **Try.** `skilet try you/my-skill` installs it for you only. `skilet remove` takes it out.
4. **Vote.** Each skill gets a GitHub Discussion, and an upvote there is a vote.
5. **Promote.** Skills with enough votes are listed in a "Promotion candidates" issue. A maintainer promotes one with a single workflow run, which opens a PR moving it to `org/`. From then on it ships to everyone in the `org` plugin.

There is no server and no database. GitHub handles org membership, permissions, history and votes.

## Pieces

| Path | What |
| --- | --- |
| `template/` | What an org copies to start its commons repo |
| `action.yml`, `action/` | Reusable GitHub Action: `check` (PRs), `index` (catalog, marketplace, discussions, votes), `promote` |
| `packages/core` | Shared library: skill scanning, catalog and marketplace generation, rules, GitHub client, installer |
| `packages/cli` | `skilet`, the CLI |
| `packages/vscode` | VS Code extension |

## A commons repo

```
commons.json                       name, maintainers, promotion threshold
org/<skill>/SKILL.md               adopted skills → the "org" plugin
skills/<login>/<skill>/SKILL.md    published skills, one plugin each
catalog.json                       generated
.claude-plugin/marketplace.json    generated; a normal Claude Code marketplace
.github/workflows/commons.yml      calls the action
```

Rules the `check` step enforces on PRs:

- Authors may only change `skills/<their-login>/`. Maintainers (from `commons.json`) may change anything.
- Every touched skill needs a valid `SKILL.md`, a `name` that matches its folder, and a description, and must stay under the size limits.
- A PR that passes and only touches the author's own skills is squash-merged automatically. Any other PR waits for review.

To roll the org set out to everyone, add the marketplace to managed settings and turn on `org@<name>`.

## Set up a commons

1. Create a repo from `template/`. Set `name`, `displayName` and `maintainers` in `commons.json`.
2. **Settings → General → Features → Discussions**: on. Votes use the "Show and tell" category by default.
3. **Settings → Actions → General → Workflow permissions**: tick "Allow GitHub Actions to create and approve pull requests" (for `promote`).
4. Push. The first index run writes `catalog.json` and the marketplace file.

## CLI

```bash
skilet follow acme/skills
skilet list                       # △ = votes, ▲ = you voted
skilet try anish/standup-notes    # --project for this repo only
skilet vote anish/standup-notes
skilet publish ~/.claude/skills/my-skill
skilet set save frontend          # remember this project's commons skills
skilet set apply frontend --replace
skilet update                     # refresh installed skills, follows promotions
```

The token comes from `GITHUB_TOKEN`, `GH_TOKEN` or `gh auth token`. Settings and sets live in `~/.skilet/config.json`, which the CLI and the extension share.

## Development

```bash
pnpm install
pnpm test        # vitest
pnpm typecheck
pnpm build       # action bundle, CLI, extension
cd packages/vscode && npx vsce package --no-dependencies
```

`action/index.cjs` is committed, because the action runs from the repo. Rebuild it before tagging. The workflow in `template/` points at `Anish98821/skilet@v0`.
