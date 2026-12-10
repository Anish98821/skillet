# Open questions

Decisions I made to keep going, and things only you can decide.

1. **Name.** Settled: **skilet** (npm `skilet`, CLI `skilet`, extension `anish98821.skilet`). The repo stays at `Anish98821/skilet` for now. The GitHub user `skilet` is taken, and `skilet-dev` is free if it moves to an org later. Moving means changing the action reference in every team's workflow.
2. **Going public.** Everything is private. Other orgs can't use the action while the repo is private (only your own repos can, because Actions access is set to "user"). Distribution needs: a public repo, an npm publish of `skilet`, a VS Code Marketplace publisher (`anish98821` is assumed) plus Open VSX.
3. **License.** I assumed MIT, the same as taskdir.
4. **Self-votes.** Authors can upvote their own skill's discussion. GitHub's API doesn't list who upvoted, so the action can't subtract it. One option: count 👍 reactions instead, since those do list users. That's more API calls.
5. **People without write access** can't publish. A fork-based flow isn't built, and PRs from forks are never auto-merged (by design).
6. **Usage signal.** Only votes so far. Counting real use would need a hook plus somewhere to send counts, which is the first piece that needs a server, so it's also the natural paid tier.
7. **Name clashes.** `alice/tidy` and `bob/tidy` can't both be installed in the same scope, because the skills folder is keyed by name. The CLI refuses and says why. In Claude Code plugins it's fine, since they're namespaced.
8. **Votes on promotion.** A promoted skill gets a fresh org discussion, and the old thread is closed with a note. Votes don't carry over, because org skills don't need them.
9. **Demo repo.** `Anish98821/skill-commons-demo` (private) was used for the end-to-end test. Keep it as a playground or delete it.
