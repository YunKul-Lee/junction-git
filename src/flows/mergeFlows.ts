import * as ops from '../git/operations';
import { expectedConflicts, repoState } from '../git/queries';
import { BranchRef, Git, GitError } from '../git/types';
import type { FlowCtx } from './branchFlows';
import type { FlowResult, Msg } from './ui';

/** `'conflicts'`: the operation stopped on conflicts and is still in progress. */
export type MergeResult = FlowResult | 'conflicts';

const fullRef = (b: BranchRef): string => (b.kind === 'local' ? `refs/heads/${b.name}` : `refs/remotes/${b.name}`);

const MAX_LISTED_FILES = 10;

/** Names the files that will conflict; undefined when there are none or git cannot tell. */
async function conflictDetail(git: Git, ours: string, theirs: string): Promise<Msg | undefined> {
  const files = (await expectedConflicts(git, ours, theirs)) ?? [];
  if (files.length === 0) {
    return undefined;
  }
  const listed = files.slice(0, MAX_LISTED_FILES);
  if (files.length > listed.length) {
    listed.push('…');
  }
  return { key: 'Expected conflicts ({0}): {1}', args: [files.length, listed.join(', ')] };
}

async function stoppedOnConflicts(git: Git): Promise<boolean> {
  const state = await repoState(git);
  return state.merging || state.rebase !== undefined;
}

export async function mergeIntoCurrentFlow(c: FlowCtx, b: BranchRef, opts: { confirm: boolean }): Promise<MergeResult> {
  const { git, ui, snap } = c;
  if (snap.state.rebase || snap.state.merging) {
    ui.error({ key: 'A rebase or merge is in progress.' });
    return 'failed';
  }
  if (snap.state.dirty) {
    ui.error({ key: 'Commit or stash your changes first.' });
    return 'failed';
  }
  const current = snap.state.head ?? 'HEAD';
  if (opts.confirm) {
    const choice = await ui.confirm({ key: 'Merge {0} into {1}?', args: [b.name, current] }, [{ key: 'Merge' }], {
      modal: true,
    });
    if (choice === undefined) {
      return 'cancelled';
    }
  }
  try {
    // The short name (`topic`, `origin/topic`) keeps git's default merge message readable.
    await ops.merge(git, b.name);
    return 'done';
  } catch (e) {
    if (e instanceof GitError && (await stoppedOnConflicts(git))) {
      return 'conflicts';
    }
    ui.error({ key: 'Could not merge {0}.', args: [b.name] }, e);
    return 'failed';
  }
}

/** Fetches the base branch and merges it into the current branch. Never pushes or moves the local base branch. */
export async function updateFromBaseFlow(c: FlowCtx, opts: { confirm: boolean }): Promise<MergeResult> {
  const { git, ui, snap } = c;
  if (snap.state.rebase || snap.state.merging) {
    ui.error({ key: 'A rebase or merge is in progress.' });
    return 'failed';
  }
  const head = snap.state.head;
  if (head === undefined) {
    ui.error({ key: 'Switch to a branch first.' });
    return 'failed';
  }
  const base = snap.base;
  const from = base?.remoteRef
    ? snap.branches.find((b) => b.kind === 'remote' && b.name === base.remoteRef)
    : snap.branches.find((b) => b.kind === 'local' && b.name === base?.local);
  if (!base || !from) {
    ui.error({ key: 'No base branch found. Set junction.baseBranch in Settings.' });
    return 'failed';
  }
  if (head === base.local) {
    ui.info({ key: '{0} is the base branch. Use Sync Base Branch to update it.', args: [head] });
    return 'done';
  }
  if (snap.state.dirty) {
    ui.error({ key: 'Commit or stash your changes first.' });
    return 'failed';
  }
  if (from.remote) {
    try {
      await ops.fetchBranch(git, from.remote, from.shortName);
    } catch (e) {
      ui.error({ key: 'Fetch failed.' }, e);
      return 'failed';
    }
  }
  const count = await ops.countNotIn(git, fullRef(from), head);
  if (count === 0) {
    ui.info({ key: '{0} is already up to date with {1}.', args: [head, from.name] });
    return 'done';
  }
  if (opts.confirm) {
    const choice = await ui.confirm(
      { key: 'Merge {1} new commits from {0} into {2}?', args: [from.name, count, head] },
      [{ key: 'Merge' }],
      { modal: true, detail: await conflictDetail(git, `refs/heads/${head}`, fullRef(from)) },
    );
    if (choice === undefined) {
      return 'cancelled';
    }
  }
  // The fetch and the dialog take time: check again that this is still the branch the user agreed to change.
  const state = await repoState(git);
  if (state.head !== head) {
    ui.error({ key: '{0} is no longer checked out. Nothing was merged.', args: [head] });
    return 'failed';
  }
  return mergeIntoCurrentFlow({ ...c, snap: { ...snap, state } }, from, { confirm: false });
}

export async function rebaseCurrentOntoFlow(c: FlowCtx, b: BranchRef, opts: { confirm: boolean }): Promise<MergeResult> {
  const { git, ui, snap } = c;
  if (snap.state.rebase || snap.state.merging) {
    ui.error({ key: 'A rebase or merge is in progress.' });
    return 'failed';
  }
  if (snap.state.dirty) {
    ui.error({ key: 'Commit or stash your changes first.' });
    return 'failed';
  }
  const current = snap.state.head ?? 'HEAD';
  if (opts.confirm) {
    const head = snap.branches.find((x) => x.kind === 'local' && x.isHead);
    const pushed = head !== undefined && head.upstream !== undefined && !head.upstreamGone;
    const choice = await ui.confirm(
      { key: 'Rebase {0} onto {1}?', args: [current, b.name] },
      [{ key: 'Rebase' }],
      {
        modal: true,
        detail: pushed
          ? { key: 'This branch is already pushed. You will need to force push after rebasing.' }
          : undefined,
      },
    );
    if (choice === undefined) {
      return 'cancelled';
    }
  }
  try {
    await ops.rebase(git, fullRef(b));
    return 'done';
  } catch (e) {
    if (e instanceof GitError && (await stoppedOnConflicts(git))) {
      return 'conflicts';
    }
    ui.error({ key: 'Could not rebase onto {0}.', args: [b.name] }, e);
    return 'failed';
  }
}

export async function continueFlow(c: FlowCtx): Promise<MergeResult> {
  const { git, ui, snap } = c;
  if (!snap.state.rebase && !snap.state.merging) {
    ui.error({ key: 'No rebase or merge is in progress.' });
    return 'failed';
  }
  try {
    if (snap.state.rebase) {
      await ops.rebaseContinue(git);
    } else {
      await ops.mergeContinue(git);
    }
    // A rebase can stop again on the next commit and still exit non-zero; either way re-check below.
    return (await stoppedOnConflicts(git)) ? 'conflicts' : 'done';
  } catch (e) {
    if (e instanceof GitError && (await stoppedOnConflicts(git))) {
      return 'conflicts';
    }
    ui.error({ key: 'Could not continue.' }, e);
    return 'failed';
  }
}

export async function abortFlow(c: FlowCtx): Promise<FlowResult> {
  const { git, ui, snap } = c;
  const rebasing = snap.state.rebase !== undefined;
  if (!rebasing && !snap.state.merging) {
    ui.error({ key: 'No rebase or merge is in progress.' });
    return 'failed';
  }
  const choice = await ui.confirm(
    rebasing
      ? { key: 'Abort the rebase? Commits already replayed and your conflict resolutions will be lost.' }
      : { key: 'Abort the merge? Conflict resolutions you made will be lost.' },
    [{ key: 'Abort' }],
    { modal: true },
  );
  if (choice === undefined) {
    return 'cancelled';
  }
  try {
    await (rebasing ? ops.rebaseAbort(git) : ops.mergeAbort(git));
    return 'done';
  } catch (e) {
    ui.error({ key: 'Could not abort.' }, e);
    return 'failed';
  }
}
