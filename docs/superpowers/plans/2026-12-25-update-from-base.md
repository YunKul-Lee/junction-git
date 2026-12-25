# Update from Base Branch Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One command that fetches the base branch and merges it into the current branch.

**Architecture:** A pure flow `updateFromBaseFlow` in `src/flows/mergeFlows.ts` does its own checks, fetch and confirmation, then delegates to the existing `mergeIntoCurrentFlow` with `confirm: false`. `register.ts` runs it through `runFlow`, which already opens the conflict list on `'conflicts'`.

**Tech Stack:** TypeScript, VS Code API 1.88, git CLI, vitest, @vscode/test-cli.

**Spec:** `docs/superpowers/specs/2026-12-25-update-from-base-design.md`

## Global Constraints

- `src/git`, `src/model`, `src/flows` never import `vscode`.
- User messages are inline `{ key: 'English', args }` literals with a Korean entry in `l10n/bundle.l10n.ko.json`; `test/unit/l10n.test.ts` rejects missing and stale keys.
- Merge only: no rebase, no push, no auto-stash, local base branch untouched.
- `engines.vscode` stays `^1.88.0`. Version becomes `0.4.0`.

## Review Focus

1. **Remote moved since the last fetch:** the count and the merge use the newly fetched commit. → `fetches, then merges the new remote commits`.
2. **Base deleted on the remote but still tracked locally:** report a failed fetch, never merge the stale ref. → `does not merge a base branch deleted on the remote`.
3. **Unpushed commits on local develop:** they are not pulled in, and local develop does not move. → `ignores and keeps the local base branch`.
4. **Another remote is unreachable:** the update still works. → `works when another remote is unreachable`.
5. **Remote not named `origin`, base with a slash (`release/1.0`):** the right remote and branch are fetched. → `handles another remote name and a base with a slash`.

---

### Task 1: The flow

**Files:**
- Modify: `src/git/operations.ts`, `src/flows/mergeFlows.ts`, `l10n/bundle.l10n.ko.json`
- Test: `test/integration/updateFromBase.test.ts` (new)

**Interfaces:**
- Consumes: `ops.countNotIn(git, sha, branch)`, `mergeIntoCurrentFlow(c, b, { confirm })`, `fullRef(b)`, `FlowCtx`, `MergeResult`.
- Produces:
  - `fetchBranch(git: Git, remote: string, branch: string): Promise<void>` runs `git fetch -- <remote> refs/heads/<branch>`; it fails if the branch is gone and updates the tracking ref through the configured refspec.
  - `updateFromBaseFlow(c: FlowCtx, opts: { confirm: boolean }): Promise<MergeResult>`

**Messages** (English key → Korean):

| Key | Korean | Via, result |
|---|---|---|
| `Switch to a branch first.` | `먼저 브랜치로 전환하세요.` | error, `failed` |
| `No base branch found. Set junction.baseBranch in Settings.` | `기준 브랜치를 찾지 못했습니다. 설정에서 junction.baseBranch를 지정하세요.` | error, `failed` |
| `{0} is the base branch. Use Sync Base Branch to update it.` | `{0}은(는) 기준 브랜치입니다. 기준 브랜치 동기화로 업데이트하세요.` | info, `done` |
| `{0} is already up to date with {1}.` | `{0}은(는) 이미 {1}의 최신 내용을 포함합니다.` | info, `done` |
| `Merge {1} new commits from {0} into {2}?` | `{0}의 새 커밋 {1}개를 {2}에 병합할까요?` | modal confirm, action `Merge`; dismissed → `cancelled` |

Reuse the existing `A rebase or merge is in progress.`, `Commit or stash your changes first.` and `Fetch failed.` errors.

- [ ] **Step 1: Write the failing tests.** Use `makeRepo`, `FakeUi`, `loadSnapshot(repo.git, { baseBranch })`. Setup unless stated: HEAD on `feature/x` with one own commit; `advance(branch)` adds a commit to the remote branch without updating the tracking ref (second clone, as `pushFromOtherClone` in `branchFlows.test.ts`) and returns its sha.
  - `fetches, then merges the new remote commits`: `advance('develop')` twice, answers `[0]` → `'done'`; confirm msg `toEqual({ key: 'Merge {1} new commits from {0} into {2}?', args: ['origin/develop', 2, 'feature/x'] })` and `opts.modal` is true; the last sha is an ancestor of HEAD; subject is `Merge remote-tracking branch 'origin/develop' into feature/x`; `ls-remote origin feature/x` is empty (nothing pushed).
  - `cancel leaves the branch alone`: answers `[undefined]` → `'cancelled'`, HEAD sha unchanged.
  - `confirm: false skips the dialog`: `'done'`, no `confirm` calls.
  - `says when there is nothing new`: `'done'`, one info `args: ['feature/x', 'origin/develop']`, no confirm, HEAD unchanged.
  - `conflicts are handed off`: both sides edit `README.md` → `'conflicts'`, `repoState().merging` is true.
  - `stops on a dirty tree before fetching`: modify `README.md` → `'failed'`; error key `Commit or stash your changes first.`; `origin/develop` sha unchanged after `advance`.
  - `stops on a detached HEAD` → `'failed'`, `Switch to a branch first.`
  - `stops while a merge is in progress` → `'failed'`, `A rebase or merge is in progress.`
  - `stops without a base branch`: `baseBranch: 'nope'` → `'failed'`, the no-base key.
  - `points to sync on the base branch`: HEAD on `develop` → `'done'`, info args `['develop']`, HEAD unchanged after `advance`.
  - `merges the local base when there is no remote`: `makeRepo({ withRemote: false })`, new commit on `develop` → `'done'`; confirm args `['develop', 1, 'feature/x']`.
  - `does not merge a base branch deleted on the remote`: `advance('develop')`, `git fetch`, then delete the ref with `git -C <remoteDir> update-ref -d refs/heads/develop` → `'failed'`, `Fetch failed.`, HEAD unchanged.
  - `ignores and keeps the local base branch`: local unpushed commit on `develop`, then `advance('develop')` → `'done'`; the local commit is not an ancestor of HEAD; `develop` sha unchanged.
  - `works when another remote is unreachable`: `git remote add broken /nonexistent` → `'done'`.
  - `handles another remote name and a base with a slash`: `makeRepo({ remoteName: 'company', initialBranch: 'release/1.0' })`, `baseBranch: 'release/1.0'` → `'done'`; confirm args `['company/release/1.0', 1, 'feature/x']`.
- [ ] **Step 2: Run** `npx vitest run test/integration/updateFromBase.test.ts` → FAIL (`updateFromBaseFlow` is not exported).
- [ ] **Step 3: Implement** `fetchBranch`, `updateFromBaseFlow` and the Korean entries. Check order: in progress, detached, no base, on base (`state.head === base.local`), dirty, fetch, count, confirm, merge. Take the branch to merge from `snap.branches` by `base.remoteRef` (kind `remote`), else `base.local` (kind `local`); fetch with that ref's `remote` and `shortName`, not by splitting its name. Count with `countNotIn(git, fullRef(b), head)`.
- [ ] **Step 4: Run** `npx vitest run test/integration/updateFromBase.test.ts test/unit/l10n.test.ts` → PASS.
- [ ] **Step 5: Commit** `feat(merge): update the current branch from the base branch`

---

### Task 2: Command, menus, docs and version

**Files:**
- Modify: `src/commands/register.ts`, `package.json`, `package-lock.json`, `package.nls.json`, `package.nls.ko.json`, `README.md`, `CHANGELOG.md`
- Test: `test/unit/manifest.test.ts`, `test/extension/commands.test.ts`

**Interfaces:**
- Consumes: `mergeFlows.updateFromBaseFlow(c, { confirm })`, and `repoOf`, `runFlow`, `readSettings` in `register.ts`.
- Produces: command `junction.updateFromBase`.

- [ ] **Step 1: Write the failing tests.**
  - `manifest.test.ts`: version is `0.4.0`; `view/item/context` has `junction.updateFromBase` with `when` `view == junction.branches && viewItem == branch-local-head`, group `1_merge@3`; `view/title` has it with `when` `view == junction.branches`, group `1_actions@2`; `commandPalette` has no entry hiding it; README contains `Update from Base Branch`.
  - `commands.test.ts`, `junction.updateFromBase merges the remote base branch`: set `junction.confirmMerge` to false (`ConfigurationTarget.Global`); on `topic`, create `sha` with `git commit-tree develop^{tree} -p develop -m remote-work` and `git push origin <sha>:refs/heads/develop`; execute the command without arguments; `git merge-base --is-ancestor <sha> topic` succeeds. In `finally`, restore the setting, `topic` (`reset --hard` to its old sha) and the remote (`push --force origin develop:develop`).
- [ ] **Step 2: Run** `npx vitest run test/unit/manifest.test.ts` → FAIL on version and menus.
- [ ] **Step 3: Implement.** Register after `repoOf`: resolve the repo with `repoOf(node)`, then `runFlow(repo, { key: 'Merging…' }, …)` with `confirm: readSettings(repo.root).confirmMerge`. Title key `junction.cmd.updateFromBase`: `Update from Base Branch` / `기준 브랜치 가져오기`; category `Junction`; icon `$(git-merge)`. Set the version with `npm version 0.4.0 --no-git-tag-version`.
- [ ] **Step 4: Update docs.** CHANGELOG `## 0.4.0` with one Added line; README: one Features bullet (fetches, asks, merges, does not push), one Manual QA item (conflicting base update opens the conflict list), one sentence in the Korean section.
- [ ] **Step 5: Run** `npm run lint` and `npx vitest run` (independent, run together) → no errors, all PASS. Then `npm run test:ext` and `npm run test:ext:min` → all PASS. These two share `.vscode-test/fixture` and `user-data`: run them one after the other, or one of them in a separate copy of the repository.
- [ ] **Step 6: Commit** `feat(merge): Update from Base Branch command, v0.4.0`
