# skillet

**Shared agent skills, shaped by your team.** Propose one, try each other's, and vote for the ones worth keeping. All in one GitHub repo.

Works with Claude Code, Codex, Cursor, Gemini CLI, GitHub Copilot and [many more](https://github.com/Anish98821/skillet#other-agents). There's no server: GitHub handles access, history, review and votes.

```bash
npm i -g @anish98821/skillet
skillet setup              # sign in to GitHub, pick or make the team's skills repo
skillet init <project>     # in a product repo: get that project's skills
```

Then:

```bash
skillet list                      # what's on offer
skillet try org/standup-notes     # install a teammate's proposal, just for you
skillet vote org/standup-notes
skillet propose ./my-skill --org  # share your own
skillet agents claude-code codex  # which agents get the skills
```

Needs Node 20 or later, and a GitHub token from `gh auth login` or `GITHUB_TOKEN`. Agents can drive every command with `--json`.

[Website](https://anish98821.github.io/skillet/) · [Full docs](https://github.com/Anish98821/skillet#readme) · MIT
