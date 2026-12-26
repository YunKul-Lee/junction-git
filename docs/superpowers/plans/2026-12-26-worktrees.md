# Worktrees Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Open a branch in its own folder and window, show which branches are open in other folders, and delete those folders safely.

**Architecture:** `git worktree list --porcelain` is parsed into `RepoSnapshot.worktrees`. Pure flows in a new `src/flows/worktreeFlows.ts` create, open and remove folders; existing flows consult the snapshot before git refuses. Windows are opened through a new `Ui.openFolder`, so flows stay free of `vscode`.

**Tech Stack:** TypeScript, VS Code API 1.88, git CLI, vitest, @vscode/test-cli.

**Spec:** `docs/superpowers/specs/2026-12-26-worktrees-design.md`

## Global Constraints

- `src/git`, `src/model`, `src/flows` never import `vscode`.
- User messages are inline `{ key: 'English', args }` literals with a Korean entry in `l10n/bundle.l10n.ko.json`; `test/unit/l10n.test.ts` rejects missing and stale keys.
- Never pass `--force` to `git worktree add` or `git worktree remove`. Never delete a folder with `fs`.
- Never change files in another worktree's folder (no pull or merge there).
- Do not copy or link git-ignored files. No new settings.
- `engines.vscode` stays `^1.88.0`. The version stays `0.4.1`; releasing is separate.

## Review Focus

1. **Submodule:** git lists its main folder as `.git/modules/<name>`; new folders must go beside the submodule's working folder. → Task 1, `resolves the main folder of a submodule`.
2. **Folder deleted by hand:** git still calls the branch in use; opening must not show an empty window. → Task 2, `does not open a missing folder`.
3. **Leftover folder at the target path:** it is never overwritten or reused. → Task 2, `adds a number when the path is taken`.
4. **`main` is open in the original folder when syncing from a worktree window:** the fetch still counts, and the user learns why local `main` did not move. → Task 3, `sync fetches but leaves a base branch open elsewhere`.
5. **Deleting a branch open in the original folder:** the advice must not be to delete that folder. → Task 3, `delete explains a branch open in the main folder`.

---

### Task 1: Worktree list in the snapshot

**Files:**
- Modify: `src/git/types.ts`, `src/git/parse.ts`, `src/git/queries.ts`, `src/model/repoModel.ts`
- Create: `src/model/worktrees.ts`
- Test: `test/unit/parse.test.ts`, `test/unit/snapshotEqual.test.ts`, `test/unit/worktrees.test.ts` (new), `test/integration/worktrees.test.ts` (new)

**Interfaces — Produces:**
- `interface Worktree { path: string; branch?: string; isMain: boolean; missing: boolean }` in `types.ts`. `branch` is the short local name; undefined when detached or bare.
- `parseWorktrees(out: string): Omit<Worktree, 'missing'>[]` in `parse.ts`. The first record is main.
- `listWorktrees(git: Git): Promise<Worktree[]>` in `queries.ts`. `missing` is true when `path` does not exist (checked with `fs`, not git's `prunable`, which older git omits). For the main entry, when `git config --get core.worktree` has a value, `path` is that value resolved against the listed path.
- `RepoSnapshot.worktrees: Worktree[]`; `[]` when listing fails. `sameSnapshot` compares it with `sameList` and `sameRecord`.
- `openElsewhere(snap: RepoSnapshot, branch: string): Worktree | undefined` in `worktrees.ts`: the worktree holding local `branch`, or undefined when it is `snap.state.head`.
- `worktreePath(mainPath: string, branch: string, taken: (p: string) => boolean): string` in `worktrees.ts`: `<dirname>/<basename>.worktrees/<branch with / as ->`, then `-1`, `-2`, … while taken.

- [ ] **Step 1: Write the failing tests.**
  - `parse.test.ts`, `parseWorktrees`: main + `/tmp/a b` on `refs/heads/feature/x` + a detached entry + a locked one → paths keep spaces, branches `['main', 'feature/x', undefined, 'y']`, only the first `isMain`; empty output → `[]`; a `bare` first entry has no branch.
  - `worktrees.test.ts`: `worktreePath('/w/repo', 'feature/login', () => false)` is `/w/repo.worktrees/feature-login`; with the first two candidates taken it ends in `feature-login-2`. `openElsewhere` returns undefined for the current branch and for a branch without a worktree.
  - `snapshotEqual.test.ts`: add `worktrees: []` to `snap()`; a changed `missing` flag and an added entry each make `sameSnapshot` false.
  - `worktrees.test.ts` (integration, `makeRepo`): a worktree made with `git worktree add` appears in `loadSnapshot`; after `fs.rm` of its folder, `missing` is true; `resolves the main folder of a submodule`: add a submodule with `-c protocol.file.allow=always`, then `listWorktrees` in it returns the submodule's working folder first (compare with `fs.realpath`).
- [ ] **Step 2: Run** `npx vitest run test/unit test/integration/worktrees.test.ts` → FAIL, exports missing.
- [ ] **Step 3: Implement** the interfaces above. Load worktrees in the first `Promise.all` of `loadSnapshot`.
- [ ] **Step 4: Run** `npx vitest run && npm run typecheck` → PASS.
- [ ] **Step 5: Commit** `feat(worktree): list worktrees in the repository snapshot`

---

### Task 2: Open and remove flows

**Files:**
- Modify: `src/git/operations.ts`, `src/flows/ui.ts`, `src/vscode/vscodeUi.ts`, `test/helpers/fakeUi.ts`, `l10n/bundle.l10n.ko.json`
- Create: `src/flows/worktreeFlows.ts`
- Test: `test/integration/worktreeFlows.test.ts` (new)

**Interfaces:**
- Consumes: Task 1; `FlowCtx` from `branchFlows.ts` as a type-only import (`branchFlows.ts` will import this file).
- Produces:
  - `ops.addWorktree(git: Git, path: string, branch: string): Promise<void>` → `worktree add -- <path> <branch>`
  - `ops.addTrackingWorktree(git: Git, path: string, remoteBranch: string, localName: string): Promise<void>` → `worktree add --track -b <localName> -- <path> <remoteBranch>`
  - `ops.removeWorktree(git: Git, path: string): Promise<void>` → `worktree remove -- <path>`
  - `Ui.openFolder(path: string): Promise<void>`. `VscodeUi`: `vscode.openFolder` with `vscode.Uri.file(path)` and `{ forceNewWindow: true }`. `FakeUi`: pushes to `readonly openedFolders: string[]`.
  - `openInNewWindowFlow(c: FlowCtx, b: BranchRef): Promise<FlowResult>`
  - `openExisting(c: FlowCtx, branch: string, w: Worktree): Promise<FlowResult>`: opens `w.path`, or reports a missing folder.
  - `offerExisting(c: FlowCtx, branch: string, w: Worktree): Promise<FlowResult>`: a missing folder is reported without asking; otherwise a non-modal confirm, then `openExisting`.
  - `removeWorktreeFlow(c: FlowCtx, b: BranchRef): Promise<FlowResult>`

**Messages** (English key → Korean):

| Key | Korean | Via, result |
|---|---|---|
| `{0} is already open in this window.` | `{0}은(는) 이미 이 창에 열려 있습니다.` | info, `done` |
| `Could not open {0} in a new window.` | `{0}을(를) 새 창에서 열지 못했습니다.` | error, `failed` |
| `{0} is open in another folder.` | `{0}은(는) 다른 폴더에 열려 있습니다.` | confirm, action below |
| `Open in New Window` | `새 창에서 열기` | action |
| `The folder for {0} no longer exists. Use Delete Folder to clear its record first.` | `{0}의 폴더가 없습니다. 먼저 폴더 지우기로 남은 기록을 정리하세요.` | error, `failed` |
| `Delete the folder {0}?` | `{0} 폴더를 지울까요?` | modal confirm |
| `Files ignored by git, such as .env and node_modules, are deleted too and cannot be recovered. The branch is kept. Close the window that has this folder open first.` | `.env, node_modules처럼 git이 무시하는 파일도 함께 지워지며 되돌릴 수 없습니다. 브랜치는 남습니다. 이 폴더가 열린 창이 있으면 먼저 닫으세요.` | confirm detail |
| `Delete Folder` | `폴더 지우기` | action |
| `The folder for {0} has uncommitted changes, so it was kept.` | `{0}의 폴더에 커밋하지 않은 변경이 있어 지우지 않았습니다.` | error, `failed` |
| `Could not delete the folder for {0}.` | `{0}의 폴더를 지우지 못했습니다.` | error, `failed` |
| `{0} has no folder that can be deleted.` | `{0}에는 지울 수 있는 폴더가 없습니다.` | error, `failed` |

- [ ] **Step 1: Write the failing tests** with `makeRepo`, `FakeUi` and a fresh `loadSnapshot` before each flow.
  - `opens a local branch in a new folder`: branch `feature/x`, with `README.md` modified in the current folder → `'done'`; `openedFolders` is one path ending `work.worktrees/feature-x`; that folder's `rev-parse --abbrev-ref HEAD` is `feature/x`; the current branch and the modification are unchanged.
  - `creates a tracking branch for a remote branch`: only `origin/feature/r` exists → local `feature/r` with upstream `origin/feature/r`.
  - `uses the existing local branch of a remote branch`: local `feature/r` one commit ahead → the folder's HEAD is the local commit.
  - `opens the existing folder again`: run twice → the same path twice, `worktree list` has two entries.
  - `adds a number when the path is taken`: a non-worktree folder with a file at the target → opened path ends `feature-x-1`, the file is untouched.
  - `creates beside the main folder from a linked worktree`: run with `createGit` rooted in a linked worktree → path is under `work.worktrees`, not nested.
  - `works during a merge`: with a conflicted merge in progress → `'done'`.
  - `says when the branch is current`: `'done'`, info, `openedFolders` empty.
  - `does not open a missing folder`: `'failed'`, the no-longer-exists key, `openedFolders` empty, `offerExisting` makes no `confirm` call.
  - `opens nothing when git fails`: put a file at `work.worktrees` → `'failed'`, `openedFolders` empty.
  - `removes a clean folder and keeps the branch`: answers `[0]`, an ignored `.env` inside → `'done'`; the confirm is modal with the detail above; folder gone, branch exists.
  - `cancel keeps the folder`: answers `[undefined]` → `'cancelled'`.
  - `keeps a folder with changes`: one case with a modified file, one with an untracked file → `'failed'`, the uncommitted key, the file still exists.
  - `keeps a locked folder`: `git worktree lock` → `'failed'`, the could-not-delete key.
  - `clears the record of a missing folder without asking`: `'done'`, no `confirm`, `worktree list` has one entry.
  - `never removes the main folder`: from a linked worktree, target the main folder's branch → `'failed'`, the no-folder key, no `confirm`.
- [ ] **Step 2: Run** `npx vitest run test/integration/worktreeFlows.test.ts` → FAIL, module missing.
- [ ] **Step 3: Implement.** `openInNewWindowFlow` resolves the local target as `checkoutFlow` does, then: current, elsewhere (`openExisting`), create. `taken` is true for an existing path or a path already in `snap.worktrees`. With no worktrees in the snapshot, report the could-not-open error. Detect changes by `modified or untracked files` in `GitError.stderr` (git runs with `LC_ALL=C`).
- [ ] **Step 4: Run** `npx vitest run && npm run typecheck` → PASS.
- [ ] **Step 5: Commit** `feat(worktree): open a branch in its own folder and delete the folder`

---

### Task 3: Existing flows

**Files:**
- Modify: `src/flows/branchFlows.ts`, `src/flows/pushFlows.ts`, `l10n/bundle.l10n.ko.json`
- Test: `test/integration/worktreeExisting.test.ts` (new)

**Interfaces — Consumes:** `openElsewhere`, `openExisting`, `offerExisting`.

**Messages:**

| Key | Korean | Via, result |
|---|---|---|
| `{0} is open in another folder ({1}). Delete that folder first.` | `{0}은(는) 다른 폴더({1})에 열려 있습니다. 먼저 폴더를 지우세요.` | error, `failed` |
| `{0} is open in the main folder ({1}). Switch that folder to another branch first.` | `{0}은(는) 원래 폴더({1})에 열려 있습니다. 먼저 그 폴더를 다른 브랜치로 전환하세요.` | error, `failed` |
| `{0} is open in another folder. Pull it in that window.` | `{0}은(는) 다른 폴더에 열려 있습니다. 그 창에서 풀하세요.` | info, `failed` |
| `Fetched. Local {0} was not updated because it is open in another folder.` | `페치했습니다. 로컬 {0}은(는) 다른 폴더에 열려 있어 업데이트하지 않았습니다.` | info, `done` |

- [ ] **Step 1: Write the failing tests.** Setup: `feature/x` open in a linked worktree, HEAD on `develop`.
  - `checkout offers the other folder`: for local `feature/x` and for `origin/feature/x`, answers `[0]` → `'done'`, `openedFolders` has the folder, HEAD still `develop`; answers `[undefined]` → `'cancelled'`. With a dirty tree there is no stash question.
  - `delete explains a branch open elsewhere`: `'failed'`, args `['feature/x', <path>]`, branch exists.
  - `delete explains a branch open in the main folder`: run from the linked worktree on `develop` → the main-folder key.
  - `cleanup leaves out branches open elsewhere`: merged `feature/x` (elsewhere) and `feature/y` → `pickMany` items are `['feature/y']`; with only `feature/x` merged → `No merged branches to clean up.`
  - `pull points to the other window`: `'failed'`, info key, `feature/x` sha unchanged; with the folder missing → the no-longer-exists error.
  - `sync fetches but leaves a base branch open elsewhere`: from the linked worktree, after a remote commit on `develop` → `'done'`, `origin/develop` moved, local `develop` did not, info args `['develop']`, no error.
  - `a rejected push opens the other folder`: remote `feature/x` has a new commit; the dialog's first action is `Open in New Window`; answers `[0]` → `'done'`, folder opened, HEAD still `develop`, nothing merged or pushed. The force push option still works with answers `[1, 0]`.
- [ ] **Step 2: Run** `npx vitest run test/integration/worktreeExisting.test.ts` → FAIL.
- [ ] **Step 3: Implement.** In `checkoutFlow`, check before `inProgress`. In `pushFlow`, replace the `Checkout and Merge` action and call `openExisting` instead of `mergeRemote`. Leave rename and plain push unchanged.
- [ ] **Step 4: Run** `npx vitest run && npm run typecheck` → PASS.
- [ ] **Step 5: Commit** `feat(worktree): handle branches open in another folder`

---

### Task 4: Tree, commands and docs

**Files:**
- Modify: `src/views/nodes.ts`, `src/commands/register.ts`, `package.json`, `package.nls.json`, `package.nls.ko.json`, `l10n/bundle.l10n.ko.json`, `README.md`, `CHANGELOG.md`, `docs/MANUAL_QA.md`, `docs/TODO.md`
- Test: `test/unit/manifest.test.ts`, `test/extension/tree.test.ts`

**Interfaces:**
- Consumes: `openElsewhere`, `openInNewWindowFlow`, `removeWorktreeFlow`, `branchFlow` in `register.ts`.
- Produces: commands `junction.openInNewWindow` and `junction.removeWorktree`; context values `branch-local-worktree` and `branch-local-merged-worktree` for branches in a linked folder. A branch open in the main folder keeps its usual value, so it gets no delete item.

- [ ] **Step 1: Write the failing tests.**
  - `manifest.test.ts`, reusing `on(viewItem)`: `junction.openInNewWindow` is on `branch-local`, `branch-local-merged`, both `-worktree` values and `branch-remote`, not on `branch-local-head`. `junction.removeWorktree` is only on the two `-worktree` values. `on('branch-local-worktree')` without `junction.removeWorktree` equals `on('branch-local')`, and the same for merged. Both commands are hidden from the palette. README contains `Open in New Window`.
  - `tree.test.ts`, `marks a branch open in another folder`: `git worktree add` a new branch in the fixture, run `junction.refresh`, wait for the node: context value `branch-local-worktree`, icon id `multiple-windows`, description contains `other folder`, tooltip contains the path. Delete the folder with `fs`, refresh: description contains `folder missing`. Clean up the record and branch in `finally`.
- [ ] **Step 2: Run** `npx vitest run test/unit/manifest.test.ts` → FAIL.
- [ ] **Step 3: Implement.**
  - `BranchNode`: for local branches from `openElsewhere`, icon `multiple-windows`; append `other folder` (`다른 폴더`) or `folder missing` (`폴더 없음`) to the description with ` · `, keeping the existing badges; tooltip line `Folder: {0}` (`폴더: {0}`).
  - Widen every branch `viewItem` pattern in `view/item/context` to accept the `-worktree` suffix.
  - Menu groups: `junction.openInNewWindow` in `0_switch@3`, `junction.removeWorktree` in `3_manage@4`. Titles: `Open in New Window` / `새 창에서 열기`, `Delete Folder…` / `폴더 지우기…`.
  - Register both with `branchFlow`; progress titles `Opening folder…` (`폴더 여는 중…`) and `Deleting folder…` (`폴더 지우는 중…`).
- [ ] **Step 4: Update docs.** README: a Features bullet, a Known limitations line (ignored files such as `node_modules` and `.env` are not copied), a sentence in the Korean section. CHANGELOG: `## Unreleased` above `0.4.1`. `docs/MANUAL_QA.md`: open a branch in a new window with uncommitted changes present; open it again while that window is open and note what VS Code does; delete a folder with an ignored file. `docs/TODO.md`: remove section 1 and renumber.
- [ ] **Step 5: Run** `npm run lint` and `npx vitest run` → no errors, all PASS. Then `npm run test:ext`, and after it `npm run test:ext:min` (they share a fixture) → all PASS.
- [ ] **Step 6: Commit** `feat(worktree): show and manage branch folders in the tree`
