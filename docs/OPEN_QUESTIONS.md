# Open questions

Decisions I made to keep going, and things only you can decide. The v2 design (2026-12-15) is in DESIGN.md and supersedes items 4, 7 and 8.

1. **Name.** Changed to **Skillet** (double l) on 2026-12-15. npm package: `@anish98821/skillet`. The GitHub repo is now `Anish98821/skillet` (renamed 2026-12-15; GitHub redirects the old name). The action is tagged `v1`. The local folder is still `C:\Projects\skill-commons`.
2. **Going public.** Done 2026-12-16: the repo is public and the site is on GitHub Pages. Still open from the original note: Other orgs can't use the action while the repo is private (only your own repos can, because Actions access is set to "user"). Distribution needs: a public repo, an npm publish of `skilet`, a VS Code Marketplace publisher (`anish98821` is assumed) plus Open VSX.
3. **License.** I assumed MIT, the same as taskdir.
4. **Self-votes.** Settled in v2: votes are 👍 reactions, which list users, so the author's vote is skipped.
5. **People without write access** can't publish. A fork-based flow isn't built, and PRs from forks are never auto-merged (by design).
6. **Usage signal.** Only votes so far. Counting real use would need a hook plus somewhere to send counts, which is the first piece that needs a server, so it's also the natural paid tier.
7. **Name clashes.** `alice/tidy` and `bob/tidy` can't both be installed in the same scope, because the skills folder is keyed by name. The CLI refuses and says why. In Claude Code plugins it's fine, since they're namespaced.
8. **Votes on promotion.** Settled in v2: one discussion follows the skill through every stage.
9. **Demo repo.** `Anish98821/skill-commons-demo` (private) was used for the end-to-end test. Keep it as a playground or delete it.

## New with v2 (2026-12-15)

10. **Publishing to npm.** `@anish98821/skillet` builds, but it isn't published. That needs your npm account, and the repo going public first if the action is to be used by other orgs.
11. **Interactive prompts** (a person at a terminal) weren't exercised in the end-to-end test, because the test ran without a TTY. Every agent path (`--json`, exit 3/4, `--set`, `--answers`, `--defaults`) was. Try `skillet init` in a real terminal once.
12. **Guard granularity.** It reverts whole commits. A squash merge mixing a proposal edit with a mandated edit gets fully reverted. Is that fine, or should it restore only the protected paths?
13. **Moving a skill between org and a project** isn't supported (promote only changes the stage). It can be done by hand: propose it in the new scope, then remove the old one.
14. **Should a project be able to block an org skill?** Right now a project can only shadow it with a skill of the same name.
