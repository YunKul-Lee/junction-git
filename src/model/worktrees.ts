import * as path from 'path';
import { Worktree } from '../git/types';
import type { RepoSnapshot } from './repoModel';

/** The other folder that has local `branch` checked out, if any. */
export function openElsewhere(snap: RepoSnapshot, branch: string): Worktree | undefined {
  return branch === snap.state.head ? undefined : snap.worktrees.find((w) => w.branch === branch);
}

/** Where a new folder for `branch` goes, following VS Code: `<repo>.worktrees/<branch>` beside the main folder. */
export function worktreePath(mainPath: string, branch: string, taken: (p: string) => boolean): string {
  const base = path.join(path.dirname(mainPath), `${path.basename(mainPath)}.worktrees`, branch.replace(/\//g, '-'));
  let candidate = base;
  for (let i = 1; taken(candidate); i++) {
    candidate = `${base}-${i}`;
  }
  return candidate;
}
