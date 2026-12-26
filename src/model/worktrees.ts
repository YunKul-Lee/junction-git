import * as path from 'path';
import { Worktree } from '../git/types';
import type { RepoSnapshot } from './repoModel';

/** The other folder that has local `branch` checked out, if any. */
export function openElsewhere(snap: RepoSnapshot, branch: string): Worktree | undefined {
  return branch === snap.state.head ? undefined : snap.worktrees.find((w) => w.branch === branch);
}

/** The folder that new worktrees go into: `<repo>.worktrees` beside the main worktree, like VS Code. */
export function worktreesDir(main: Worktree, current: string): string {
  const parent = path.dirname(main.path);
  if (main.bare) {
    // `project/.bare` keeps its worktrees directly in `project`.
    const name = path.basename(main.path);
    return name.startsWith('.') ? parent : path.join(parent, `${name.replace(/\.git$/, '')}.worktrees`);
  }
  return main.missing ? path.dirname(current) : path.join(parent, `${path.basename(main.path)}.worktrees`);
}

/** The path of a new worktree for `branch` in `dir`, numbered while taken. */
export function worktreePath(dir: string, branch: string, taken: (p: string) => boolean): string {
  const base = path.join(dir, branch.replace(/\//g, '-'));
  let candidate = base;
  for (let i = 1; taken(candidate); i++) {
    candidate = `${base}-${i}`;
  }
  return candidate;
}
