# Open questions

Decisions I made to keep going, and things only you can decide. The v2 design (2026-12-15) is in DESIGN.md and supersedes items 4, 7 and 8.

1. **Name.** Changed to **Skillet** (double l) on 2026-12-15. Still open: the npm package name (`skillet` is taken; `skilletcli`, `claude-skillet` and scoped `@<scope>/skillet` are free). See DESIGN.md.
2. **Going public.** Everything is private. Other orgs can't use the action while the repo is private (only your own repos can, because Actions access is set to "user"). Distribution needs: a public repo, an npm publish of `skilet`, a VS Code Marketplace publisher (`anish98821` is assumed) plus Open VSX.
3. **License.** I assumed MIT, the same as taskdir.
4. **Self-votes.** Settled in v2: votes are 👍 reactions, which list users, so the author's vote is skipped.
5. **People without write access** can't publish. A fork-based flow isn't built, and PRs from forks are never auto-merged (by design).
6. **Usage signal.** Only votes so far. Counting real use would need a hook plus somewhere to send counts, which is the first piece that needs a server, so it's also the natural paid tier.
7. **Name clashes.** `alice/tidy` and `bob/tidy` can't both be installed in the same scope, because the skills folder is keyed by name. The CLI refuses and says why. In Claude Code plugins it's fine, since they're namespaced.
8. **Votes on promotion.** Settled in v2: one discussion follows the skill through every stage.
9. **Demo repo.** `Anish98821/skill-commons-demo` (private) was used for the end-to-end test. Keep it as a playground or delete it.
