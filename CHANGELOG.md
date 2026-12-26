# Changelog

## 0.5.0

- Added: **Open as Worktree in New Window** opens a branch in its own git worktree and window without touching your current changes. Branches open in another worktree are marked in the tree, and **Delete Worktree…** removes the worktree while keeping the branch. It refuses while there are uncommitted changes, but files ignored by git, such as `.env`, are deleted with it.
- Changed: switching to, deleting or pulling a branch that is open in another worktree now explains what to do instead of showing git's error. Cleaning up merged branches skips it, syncing still fetches, and a rejected push offers to open its worktree instead of **Checkout and Merge**.

## 0.4.1

- Changed: the extension's internal name is now `junction-for-git` (was `junction`), because the old name is taken on the Marketplace. If you installed a `.vsix` from GitHub Releases, uninstall it before installing this version, or both will run.
- Added: screenshot, repository links and keywords for the Marketplace page.

## 0.4.0

The first version on GitHub Releases. 0.3.0 was not released; its changes are listed here.

- Added: when a push is rejected, **Merge and Push** (first option) merges the remote branch and pushes; **Checkout and Merge** when the branch is not checked out. It stops if the working tree has uncommitted changes.
- Added: conflict file list for merges and rebases, opening each file in the Merge Editor, with bulk "take mine" / "take incoming" and abort; notices for files left and for all conflicts resolved.
- Added: after resolving, **Complete Merge and Push** or **Complete Merge Only**; Junction also offers to push after a merge finished in Source Control or before a VS Code restart, and refuses to push leftover conflict markers.
- Added: **Update from Base Branch** fetches the base branch and merges its new commits into the current branch, with a commit count before merging. Conflicts open the conflict list; nothing is pushed.
- Added: the checked-out branch stands out with a green check icon, a green name and "current".
- Added: the Junction icon in the Activity Bar shows the number of uncommitted files. Junction now starts with VS Code so the number is always there.
- Added: **Commit History** inside every branch: all of its commits, with branch and tag names, a marker on commits not pushed yet, and per-file diffs.
- Added: **Tags** in the tree, with their commits, checkout, new branch, compare and copy name.
- Added: **expected conflicts**: the current branch shows how many files would conflict with the base branch, lists them with diffs, and **Update from Base Branch** names them before merging. Needs Git 2.38 or later.
- Changed: new icon, a J with a branch, in the extension list and the Activity Bar.
- Changed: without `develop`, `main` or `master`, the base branch is now the remote's default branch.
- Changed: commit lists show 10 commits before **Load more…** instead of 50 (`junction.commitLimit`).
- Changed: **Open Conflicts** now opens the conflict list instead of the first conflicted file.
- Changed: force push (with lease) after a rejected push now has to be chosen in the rejection dialog; Merge and Push is the first option.

## 0.2.0

- Changed: minimum VS Code version is now 1.88 (was 1.90); extension tests also run on 1.88 (`npm run test:ext:min`).
- Added: Create Pull Request for GitHub (github.com, GitHub Enterprise) and GitLab (gitlab.com, self-hosted, nested groups).
- Added: `"none"` server type to hide the pull request menu on servers without pull requests; offered in the first-use prompt.
- Changed: github.com, gitlab.com and bitbucket.org open without a prompt or a settings entry.
- Changed (breaking, pre-release): setting `junction.bitbucket.servers` is now `junction.pullRequest.servers`, with types `bitbucket-cloud`, `bitbucket-datacenter`, `github`, `gitlab`, `none`; command `junction.bitbucket.changeWebUrl` is now `junction.pullRequest.changeWebUrl`.

## 0.1.0

- Branch sidebar with local and remote branches, folders, ahead/behind and merged badges.
- Checkout, create, rename, delete, push, pull, merge and rebase from the tree.
- Quick checkout command in the Command Palette.
- Branch comparison and per-file diffs.
- Create Pull Request for Bitbucket Cloud and Data Center.
- Korean localization.
