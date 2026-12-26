export class GitError extends Error {
  constructor(
    readonly args: string[],
    readonly exitCode: number | null,
    readonly stderr: string,
    readonly stdout = '',
  ) {
    super(`git ${args.join(' ')} failed (exit ${exitCode ?? 'null'}): ${stderr.trim()}`);
    this.name = 'GitError';
  }
}

export interface Git {
  readonly root: string;
  /** Resolves with stdout; rejects with GitError on failure. */
  run(args: string[], opts?: { signal?: AbortSignal; input?: string; env?: Record<string, string> }): Promise<string>;
  /** Cached `git --version` result. */
  version(): Promise<{ major: number; minor: number }>;
}

export interface BranchRef {
  kind: 'local' | 'remote';
  /** local: 'feature/x', remote: 'origin/feature/x' */
  name: string;
  /** Name without the remote prefix; equals `name` for local branches. */
  shortName: string;
  remote?: string;
  hash: string;
  subject: string;
  /** Unix seconds. */
  committerTime: number;
  isHead: boolean;
  /** e.g. 'origin/feature/x' */
  upstream?: string;
  upstreamGone: boolean;
  /** Relative to upstream; 0 when there is no upstream. */
  ahead: number;
  behind: number;
}

export interface TagRef {
  name: string;
  /** The commit it points to, also for an annotated tag. */
  hash: string;
  /** Unix seconds: when an annotated tag was made, else the commit's time. */
  time: number;
  /** HEAD is detached at this tag's commit. */
  isHead: boolean;
}

/** A folder with its own checkout of the repository. */
export interface Worktree {
  path: string;
  /** Local branch name; undefined when detached or bare. */
  branch?: string;
  /** The folder of the original repository, which git never removes. */
  isMain: boolean;
  /** The main entry is a repository without working files. */
  bare?: true;
  /** The folder, or the `.git` file in it, is gone but git still keeps its record. On the main entry: git cannot tell where it is. */
  missing: boolean;
  /** A rebase or bisect of `branch` is in progress there. */
  busy: boolean;
}

export interface Commit {
  hash: string;
  shortHash: string;
  parents: string[];
  author: string;
  time: number;
  subject: string;
}

export interface HistoryEntry {
  commit: Commit;
  /** Branches and tags at this commit, e.g. 'main', 'origin/main', 'v1.0'. */
  refs: string[];
  /** On some remote branch; always true in a repository without remotes. */
  pushed: boolean;
}

export type ChangeStatus = 'A' | 'M' | 'D' | 'R' | 'C' | 'T';

export interface FileChange {
  status: ChangeStatus;
  path: string;
  oldPath?: string;
}

/** A file expected to conflict in a merge. */
export interface ConflictFile {
  path: string;
  /** From their version to ours; undefined when neither side has a file of this name. */
  change?: FileChange;
}

export interface RepoState {
  /** Branch name; undefined when detached. */
  head?: string;
  detached: boolean;
  dirty: boolean;
  merging: boolean;
  rebase?: { step: number; total: number };
}

export interface BaseBranch {
  name: string;
  /** 'origin/develop' or 'develop' */
  compareRef: string;
  local?: string;
  remoteRef?: string;
}
