import { existsSync } from 'fs';
import * as ops from '../git/operations';
import { listWorktrees } from '../git/queries';
import { BranchRef, GitError, Worktree } from '../git/types';
import { openElsewhere, worktreePath, worktreesDir } from '../model/worktrees';
import type { FlowCtx } from './branchFlows';
import type { FlowResult } from './ui';

// Messages are inline `{ key, args }` literals on purpose; see branchFlows.ts.

/** Opens `b` in a new window from its own folder, creating the folder when no other one has the branch. */
export async function openInNewWindowFlow(c: FlowCtx, b: BranchRef): Promise<FlowResult> {
  const { git, ui, snap } = c;
  const name = b.shortName;
  const local = snap.branches.find((x) => x.kind === 'local' && x.name === name);
  if (local?.isHead) {
    ui.info({ key: '{0} is already open in this window.', args: [name] });
    return 'done';
  }
  const elsewhere = openElsewhere(snap, name);
  if (elsewhere) {
    return openExisting(c, name, elsewhere);
  }
  try {
    if (snap.worktrees.length === 0) {
      throw new Error('git worktree list failed');
    }
    // git refuses a path it still has on record, even when the folder is gone.
    const taken = (p: string): boolean => existsSync(p) || snap.worktrees.some((w) => w.path === p);
    const dir = worktreePath(worktreesDir(snap.worktrees[0], git.root), name, taken);
    if (local) {
      await ops.addWorktree(git, dir, name);
    } else {
      await ops.addTrackingWorktree(git, dir, b.name, name);
    }
    await ui.openFolder(dir);
    return 'done';
  } catch (e) {
    // A failing post-checkout hook makes git report an error after the worktree is complete.
    const made = e instanceof GitError && (await listWorktrees(git).catch(() => [])).find((w) => w.branch === name && !w.missing);
    if (made) {
      ui.error({ key: 'The worktree for {0} was created, but git reported a problem.', args: [name] }, e);
      return openExisting(c, name, made);
    }
    ui.error({ key: 'Could not open {0} in a new window.', args: [name] }, e);
    return 'failed';
  }
}

export function reportMissing(c: FlowCtx, branch: string, w: Worktree): FlowResult {
  if (w.isMain) {
    c.ui.error({ key: 'git does not know where the main worktree with {0} is. Open its folder yourself.', args: [branch] });
    return 'failed';
  }
  c.ui.error({ key: 'The worktree folder for {0} no longer exists. Use Delete Worktree to clear its record first.', args: [branch] });
  return 'failed';
}

/** Opens the folder that already has `branch`. */
export async function openExisting(c: FlowCtx, branch: string, w: Worktree): Promise<FlowResult> {
  if (w.missing) {
    return reportMissing(c, branch, w);
  }
  try {
    await c.ui.openFolder(w.path);
    return 'done';
  } catch (e) {
    c.ui.error({ key: 'Could not open {0} in a new window.', args: [branch] }, e);
    return 'failed';
  }
}

/** For actions git refuses because another folder has `branch`: offers that folder instead. */
export async function offerExisting(c: FlowCtx, branch: string, w: Worktree): Promise<FlowResult> {
  if (w.missing) {
    return reportMissing(c, branch, w);
  }
  const choice = await c.ui.confirm({ key: '{0} is open in another worktree.', args: [branch] }, [{ key: 'Open Worktree in New Window' }]);
  return choice === undefined ? 'cancelled' : openExisting(c, branch, w);
}

/** Deletes the folder that has `b`, keeping the branch. git itself refuses when work would be lost. */
export async function removeWorktreeFlow(c: FlowCtx, b: BranchRef): Promise<FlowResult> {
  const { git, ui, snap } = c;
  const w = openElsewhere(snap, b.name);
  if (!w || w.isMain) {
    ui.error({ key: '{0} has no worktree that can be deleted.', args: [b.name] });
    return 'failed';
  }
  if (w.busy) {
    ui.error({ key: 'The worktree for {0} has a rebase or bisect in progress, so it was kept.', args: [b.name] });
    return 'failed';
  }
  if (!w.missing) {
    const choice = await ui.confirm({ key: 'Delete the worktree {0}?', args: [w.path] }, [{ key: 'Delete Worktree' }], {
      modal: true,
      detail: {
        key: 'The worktree folder is deleted, including files ignored by git such as .env and node_modules. They cannot be recovered. The branch is kept. Close the window that has this worktree open first.',
      },
    });
    if (choice === undefined) {
      return 'cancelled';
    }
  }
  try {
    if (w.missing && existsSync(w.path)) {
      // git refuses to remove a folder without its .git file, so clear the record and leave the files.
      await ops.pruneWorktrees(git);
    } else {
      await ops.removeWorktree(git, w.path);
    }
    return 'done';
  } catch (e) {
    if (e instanceof GitError && e.stderr.includes('modified or untracked files')) {
      ui.error({ key: 'The worktree for {0} has uncommitted changes, so it was kept.', args: [b.name] });
    } else if (e instanceof GitError && e.stderr.includes('containing submodules')) {
      ui.error({
        key: 'The worktree for {0} contains submodules, so git cannot delete it. Delete its folder yourself, then use Delete Worktree to clear the record.',
        args: [b.name],
      });
    } else {
      ui.error({ key: 'Could not delete the worktree for {0}.', args: [b.name] }, e);
    }
    return 'failed';
  }
}
