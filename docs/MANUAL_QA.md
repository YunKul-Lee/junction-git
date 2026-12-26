# Manual QA

- [ ] On a real company Bitbucket repository (Cloud and/or Data Center), click **Create Pull Request** and confirm the opened page has the source and target branches prefilled.
- [ ] Do the same on a github.com and a gitlab.com repository (and GitHub Enterprise / self-hosted GitLab if available), including a GitLab project in a nested group.
- [ ] On a plain git server, pick **No pull requests on this server** and confirm the menu disappears.
- [ ] In a repository with 300+ branches, the sidebar loads, filters and refreshes without noticeable lag.
- [ ] In a multi-root workspace, each repository shows its own section and commands act on the right one.
- [ ] Push a branch whose remote has new, non-conflicting commits: choose **Merge and Push** and confirm the merge commit is pushed.
- [ ] Do the same with a conflicting change: pick each file in the list, resolve it in the Merge Editor, press **Complete Merge**, then choose **Complete Merge and Push** and confirm the push.
- [ ] After a conflicting merge, finish it with a commit in Source Control and confirm Junction asks whether to push.
- [ ] Start a conflicting merge, restart VS Code with markers still in a file or the merge finished, and confirm Junction does not push markers and offers a push once the merge is finished.
- [ ] On a feature branch, run **Update from Base Branch** when the remote base has a conflicting commit, and confirm the conflict list opens and nothing is pushed.
- [ ] Create a modify/delete conflict (one side deleted the file), pick it in the conflict list, and confirm it opens in the normal editor with a note to edit or delete it and then stage it. Check on VS Code 1.88 and on stable.
- [ ] Edit a file and add a new one: the number on the Junction icon goes up by two, and disappears after committing. Restart VS Code with changes present and confirm the number shows without opening Junction.
- [ ] Check out a tag: the dialog recommends a new branch, and after **Check Out Tag** the tag is shown as current.
- [ ] Expand **Commit History** in a branch, then commit and push: the orange arrow on the new commit appears and disappears.
- [ ] With `"locale": "ko"` (Configure Display Language), the sidebar, notifications, Command Palette titles and settings descriptions appear in Korean.
- [ ] With uncommitted changes, run **Open as Worktree in New Window** on another branch: a new window opens on that branch and the changes stay in the first window. Run it again while that window is open and note whether VS Code focuses it or opens another.
- [ ] In the new window, confirm the first window's branch is marked **other worktree** and has no **Delete Worktree…**.
- [ ] Put an ignored file in the new worktree, close its window and run **Delete Worktree…**: the dialog names the worktree and warns about ignored files, the folder is gone and the branch is still there.
