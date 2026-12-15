# Competitors

Research from 2026-12-10. The CLI was still called `skc` then; it's now `skilet`.

## Summary

- Lots of tools let a team share skills. None of them do the pipeline from personal skill to team standard: try, vote, promote.
- The biggest threat is Anthropic's own org skills. Team and Enterprise customers get "share my skill, browse the team's skills" for free.
- The installer space is crowded, and `npx skills` (Vercel) is the de facto standard. Work with it instead of competing.
- Positioning: Cloudskill is top-down and paid, Anthropic's directory is a flat list, and skilet is the bottom-up layer that decides what goes into either.

## Hosted platforms

### Anthropic org skills (Claude Team and Enterprise)

The real threat.

- Admins can push skills to the whole org.
- Members can use "Share with organization" to publish a skill to an org directory that anyone can browse and install from.
- Enterprise can limit skills to groups by bundling them in a plugin.
- Skills shared in the Claude app sync to Claude Code.
- For a company already on Team or Enterprise, sharing and browsing need zero setup and come with a UI.

Not covered: Pro and Max users, API users, and people who also use Cursor, Codex or Copilot.

### Cloudskill

Top-down governance, paid (about £15 per seat per month, private beta). Admin review and approval, versioning, rollback, access policies, audit trail. The opposite of skilet's bottom-up approach.

### Glen (Y Combinator)

Hosted shared memory. Turns finished work into skills automatically and suggests them to teammates' agents. Hosted only; installs with one npm command.

## Self-hosted registries with a web UI

| Project | What it is |
| --- | --- |
| iflytek/skillhub | Enterprise registry: publish and version skills, roles and permissions, audit logs, Docker or Kubernetes. The most serious one, with many forks. |
| luna-prompts/skillnote | MIT, Notion-style editor, works with Claude Code, Cursor, Codex and others. No login by default, so only safe on a trusted network. |
| ai-pipes/skills-registry | Built for Claude Code: version history, semantic search, MCP, web UI and CLI. |
| bacnh85/skills-hub | Admin portal, per-user visibility, imports from `npx skills`, SQLite. |
| cobibean/shared-skills-registry-mcp | Small pip install: registry, browse page and MCP. |
| Xlinlin/skillhub | One Go binary serving registry, web UI and CLI. |

What they share: a server and a database you run, and an admin who manages skills. None have votes, promotion, install-time variables or publishable groups, and none use GitHub as the backend.

## Installers and package managers

- **`vercel-labs/skills`** (`npx skills`, MIT). Installs skills from any GitHub repo that has a `SKILL.md` into 75+ agents and pins versions in a lockfile. Authors keep skills in their own repos; there's no central store. The skills.sh leaderboard ranks skills by installs, from anonymous telemetry.
- Others: paks, Skillkit, Athenaeum, my-skills, AI Skills Manager, antfu's skills-cli.
- These overlap heavily with `skilet try`, `remove` and `update`.

## Public directories

Skills Hub (16k+ skills), ClaudeCodeSkill, agentskill.sh and others. Public, not team-private.

## Claude Code plugin marketplaces

Not a product, but the official way to share. A git repo with `.claude-plugin/marketplace.json` works as a private team marketplace. A commons repo already produces that file.

## What nobody does

- **Bottom-up promotion:** personal skill, teammates try it, votes, promoted to the team set. Everyone else is "admin pushes" or "anyone shares into a flat list".
- **Install-time variables.** The closest is a community skill that looks for `[YOUR_*]` markers and asks you to replace them.
- **Groups anyone can publish**, mixing skills from different authors and installable into any project.
- **Everything in the team's own GitHub repo**, with PR review and history, no server, and no vendor holding the skills.
- **Coverage beyond Claude Team plans.**

## What it means for skilet

- Don't compete on "a place to share skills with your team". Anthropic gives that away.
- Make every commons work with `npx skills` (`npx skills add acme/skills` should just work). That brings Cursor, Codex and Copilot for free. Keep `skilet` as a thin layer for publish, vote, variables and groups.
- Feed into Anthropic's system instead of fighting it: skills that win in the commons get pushed into the org's official Claude skills.
- Usage signal: skills.sh ranks by installs. Installs plus votes within a team is a stronger signal, and installs could be counted through GitHub without telemetry.
- The UI should be built around what's rising (trending skills, promotion candidates, forks, variables, groups), not plain browsing.
- Self-hosted hubs show teams will run a Docker container for this. Skilet's edge is that they don't have to.

## Sources

- [Skills for organizations, partners, the ecosystem (Anthropic)](https://claude.com/blog/organization-skills-and-directory)
- [Provision and manage skills for your organization (Claude Help)](https://support.claude.com/en/articles/13119606-provision-and-manage-skills-for-your-organization)
- [Use skills in Claude (Claude Help)](https://support.claude.com/en/articles/12512180-use-skills-in-claude)
- [Share Claude skills with your team: Git, plugin, or registry (AIPM)](https://www.aipm-registry.com/guides/share-claude-skills-with-team)
- [Cloudskill on Product Hunt](https://www.producthunt.com/products/cloudskill)
- [Cloudskill on ToolRadar](https://toolradar.com/tools/cloudskill)
- [Cloudskill site](https://cloudskill-site.pages.dev/)
- [Glen on Y Combinator](https://www.ycombinator.com/companies/glen)
- [How to share agent skills with your team (Glen)](https://tryglen.com/blog/share-agent-skills-with-your-team)
- [iflytek/skillhub](https://github.com/iflytek/skillhub)
- [luna-prompts/skillnote](https://github.com/luna-prompts/skillnote)
- [ai-pipes/skills-registry](https://github.com/ai-pipes/skills-registry)
- [bacnh85/skills-hub](https://github.com/bacnh85/skills-hub)
- [cobibean/shared-skills-registry-mcp](https://github.com/cobibean/shared-skills-registry-mcp)
- [Xlinlin/skillhub](https://github.com/Xlinlin/skillhub)
- [vercel-labs/skills README](https://raw.githubusercontent.com/vercel-labs/skills/HEAD/README.md)
- [Introducing skills (Vercel)](https://vercel.com/changelog/introducing-skills-the-open-agent-skills-ecosystem)
- [Building a self-driving skills.sh leaderboard](https://vercel.com/blog/building-a-self-driving-skills-sh-leaderboard)
- [Managing skills with npx skills (DEV)](https://dev.to/toyama0919/managing-ai-agent-skills-with-npx-skills-a-practical-guide-2an8)
- [antfu/skills-cli](https://github.com/antfu/skills-cli)
- [paks](https://github.com/stakpak/paks)
- [Skillkit on Product Hunt](https://www.producthunt.com/products/skillkit-2)
- [Athenaeum skill manager](https://github.com/DevanshSharmaT-T/AI-Skill-Manager)
- [my-skills](https://curiouslycory.com/blog/my-skills-package-manager-for-ai-agent-skills)
- [AI Skills Manager](https://ai-skills-manager.app/)
- [Skills Hub](https://skills-hub.ai/)
- [ClaudeCodeSkill](https://claudecodeskill.org/)
- [agentskill.sh on Product Hunt](https://www.producthunt.com/products/agent-skills-3)
- [personalize-skills (skills.lc)](https://skills.lc/dazuck/operator-skills/dazuck-operator-skills-skills-personalize-skills-skill-md)
- [An agent skills registry for your team](https://agentskillsmarketplace.dev/team-skills-registry/)
- [Host and maintain a marketplace (Claude Code Docs)](https://code.claude.com/docs/en/plugins/host-marketplace)
- [Create a marketplace (Claude Code Docs)](https://code.claude.com/docs/en/plugin-marketplaces)
- [How to build a private Claude Code plugin marketplace (localskills.sh)](https://localskills.sh/blog/private-claude-plugin-marketplace)
