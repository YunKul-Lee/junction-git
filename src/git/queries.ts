import * as fs from 'fs/promises';
import * as path from 'path';
import {
  HISTORY_FORMAT,
  LOG_FORMAT,
  parseAheadBehind,
  parseHistory,
  parseLog,
  parseNameStatus,
  parseRecentCheckouts,
  parseRefs,
  parseTags,
  parseWorktrees,
  REF_FORMAT,
  TAG_FORMAT,
} from './parse';
import { BranchRef, Commit, ConflictFile, FileChange, Git, GitError, HistoryEntry, RepoState, TagRef, Worktree } from './types';

export async function listBranches(git: Git): Promise<BranchRef[]> {
  const remotes = (await git.run(['remote'])).split('\n').filter(Boolean);
  const out = await git.run(['for-each-ref', `--format=${REF_FORMAT}`, 'refs/heads', 'refs/remotes']);
  return parseRefs(out, remotes);
}

/** The default branch a remote declares (`<remote>/HEAD`), without the remote's name; origin is asked first. */
export async function remoteDefaultBranch(git: Git, remotes: string[]): Promise<string | undefined> {
  for (const remote of [...remotes].sort((a, b) => Number(b === 'origin') - Number(a === 'origin'))) {
    const prefix = `refs/remotes/${remote}/`;
    try {
      const target = (await git.run(['symbolic-ref', '-q', `${prefix}HEAD`])).trim();
      if (target.startsWith(prefix)) {
        return target.slice(prefix.length);
      }
    } catch (e) {
      // Exit 1: the remote has no HEAD here, e.g. after `git remote add` instead of a clone.
      if (!(e instanceof GitError && e.exitCode === 1)) {
        throw e;
      }
    }
  }
  return undefined;
}

/** Tags that point to a commit, newest first; tags made at the same time by version, highest first. */
export async function listTags(git: Git, detached: boolean): Promise<TagRef[]> {
  const [out, head] = await Promise.all([
    git.run(['for-each-ref', '--sort=-version:refname', '--sort=-creatordate', `--format=${TAG_FORMAT}`, 'refs/tags']),
    detached ? git.run(['rev-parse', 'HEAD']) : undefined,
  ]);
  return parseTags(out, head?.trim());
}

/** Every folder of this repository, the main one first. */
export async function listWorktrees(git: Git): Promise<Worktree[]> {
  const listed = parseWorktrees(await git.run(['worktree', 'list', '--porcelain']));
  const here = await realPath(git.root);
  return Promise.all(
    listed.map(async (w) => {
      const listedDir = path.resolve(w.path);
      const dir = w.isMain && !w.bare ? await mainFolder(git, listedDir) : listedDir;
      // Something may have recreated a deleted folder; without its .git file it is no worktree.
      const missing = !(await exists(w.bare ? dir : path.join(dir, '.git')));
      const reserved =
        w.branch === undefined && !missing && (await realPath(dir)) !== here ? await reservedBranch(git, dir) : undefined;
      return { ...w, path: dir, branch: w.branch ?? reserved, missing, busy: reserved !== undefined };
    }),
  );
}

/** The main worktree's folder. For a submodule or a separate git directory, git lists that directory instead. */
async function mainFolder(git: Git, listed: string): Promise<string> {
  if (await exists(path.join(listed, '.git'))) {
    return listed;
  }
  const ask = async (...args: string[]): Promise<string> => (await git.run(args).catch(() => '')).trim();
  const [gitDir, commonDir] = (await ask('rev-parse', '--git-dir', '--git-common-dir')).split('\n');
  if (gitDir && path.resolve(git.root, gitDir) === path.resolve(git.root, commonDir)) {
    return path.resolve(await ask('rev-parse', '--show-toplevel') || listed);
  }
  // From a linked worktree only core.worktree can tell; sparse checkouts move it to config.worktree.
  const setting =
    (await ask('config', '--file', path.join(listed, 'config.worktree'), '--get', 'core.worktree')) ||
    (await ask('config', '--get', 'core.worktree'));
  return path.resolve(listed, setting);
}

const exists = (p: string): Promise<boolean> =>
  fs.access(p).then(
    () => true,
    () => false,
  );

const realPath = (p: string): Promise<string> => fs.realpath(p).catch(() => p);

/** The branch a rebase or bisect in `dir` will return to. HEAD is detached meanwhile, but git keeps the branch in use. */
async function reservedBranch(git: Git, dir: string): Promise<string | undefined> {
  const gitDir = (await git.run(['-C', dir, 'rev-parse', '--absolute-git-dir']).catch(() => '')).trim();
  if (!gitDir) {
    return undefined;
  }
  for (const file of ['rebase-merge/head-name', 'rebase-apply/head-name', 'BISECT_START']) {
    const name = (await fs.readFile(path.join(gitDir, file), 'utf8').catch(() => '')).trim().replace(/^refs\/heads\//, '');
    // Started from a detached HEAD: rebase writes "detached HEAD", bisect a commit id.
    if (name && name !== 'detached HEAD' && !/^[0-9a-f]{40,64}$/.test(name)) {
      return name;
    }
  }
  return undefined;
}

const FALLBACK_CONCURRENCY = 8;

export async function aheadOf(
  git: Git,
  baseRef: string,
  branchNames: string[],
  opts?: { forceFallback?: boolean },
): Promise<Map<string, number>> {
  if (!opts?.forceFallback) {
    const v = await git.version();
    if (v.major > 2 || (v.major === 2 && v.minor >= 41)) {
      const out = await git.run([
        'for-each-ref',
        `--format=%(refname:lstrip=2)%00%(ahead-behind:${baseRef})`,
        'refs/heads',
      ]);
      const all = parseAheadBehind(out);
      const result = new Map<string, number>();
      for (const name of branchNames) {
        const n = all.get(name);
        if (n !== undefined) {
          result.set(name, n);
        }
      }
      return result;
    }
  }
  const result = new Map<string, number>();
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < branchNames.length) {
      const name = branchNames[next++];
      const out = await git.run(['rev-list', '--count', `${baseRef}..${name}`]);
      result.set(name, Number(out.trim()));
    }
  };
  await Promise.all(Array.from({ length: Math.min(FALLBACK_CONCURRENCY, branchNames.length) }, worker));
  return result;
}

/**
 * Local branches merged into `baseRef`. A branch whose tip is on the first-parent chain of `baseRef`
 * (e.g. freshly created from it, with no commits of its own) does not count as merged.
 */
export async function mergedInto(git: Git, baseRef: string): Promise<Set<string>> {
  const [out, chain] = await Promise.all([
    git.run(['for-each-ref', '--merged', baseRef, '--format=%(refname:lstrip=2)%00%(objectname)', 'refs/heads']),
    git.run(['rev-list', '--first-parent', baseRef, '--']),
  ]);
  const firstParent = new Set(chain.split('\n').filter(Boolean));
  const merged = new Set<string>();
  for (const line of out.split('\n')) {
    const [name, hash] = line.split('\0');
    if (name && hash && !firstParent.has(hash)) {
      merged.add(name);
    }
  }
  return merged;
}

/** True when `ancestor` is reachable from `descendant`. */
export async function isAncestor(git: Git, ancestor: string, descendant: string): Promise<boolean> {
  try {
    await git.run(['merge-base', '--is-ancestor', ancestor, descendant]);
    return true;
  } catch (e) {
    if (e instanceof GitError && e.exitCode === 1) {
      return false;
    }
    throw e;
  }
}

export async function recentCheckouts(git: Git, limit = 100): Promise<string[]> {
  let out: string;
  try {
    out = await git.run(['reflog', 'show', '--format=%gs', '-n', '1000', 'HEAD']);
  } catch (e) {
    // Empty repository: HEAD has no reflog yet.
    if (e instanceof GitError && /ambiguous argument|unknown revision|bad revision|does not have any commits/.test(e.stderr)) {
      return [];
    }
    throw e;
  }
  return parseRecentCheckouts(out).slice(0, limit);
}

export async function logRange(
  git: Git,
  exclude: string,
  include: string,
  page: { skip: number; limit: number },
): Promise<Commit[]> {
  const out = await git.run([
    'log',
    `--format=${LOG_FORMAT}`,
    `--skip=${page.skip}`,
    '-n',
    String(page.limit),
    `${exclude}..${include}`,
  ]);
  return parseLog(out);
}

/** The newest `limit` commits of `ref`, back to the first commit; undefined when `ref` does not exist. */
export async function history(git: Git, ref: string, limit: number): Promise<HistoryEntry[] | undefined> {
  let tip: string;
  try {
    tip = (await git.run(['rev-parse', '-q', '--verify', `${ref}^{commit}`])).trim();
  } catch (e) {
    if (e instanceof GitError && e.exitCode === 1) {
      return undefined;
    }
    throw e;
  }
  const [out, remotes] = await Promise.all([
    git.run(['log', '--decorate=full', `--format=${HISTORY_FORMAT}`, '-n', String(limit), tip, '--']),
    git.run(['remote']),
  ]);
  const unpushed = new Set(
    remotes.trim() ? (await git.run(['rev-list', tip, '--not', '--remotes', '--'])).split('\n') : [],
  );
  return parseHistory(out).map((e) => ({ ...e, pushed: !unpushed.has(e.commit.hash) }));
}

export async function commitFiles(git: Git, hash: string): Promise<FileChange[]> {
  // Merge commits are reported against their first parent only.
  const parents = (await git.run(['rev-list', '--parents', '-n', '1', hash])).trim().split(' ');
  const base = ['diff-tree', '-r', '-M', '--name-status', '--no-commit-id', '-z'];
  const out =
    parents.length > 1
      ? await git.run([...base, `${hash}^1`, hash])
      : await git.run([...base, '--root', hash]);
  return parseNameStatus(out);
}

export async function rangeFiles(
  git: Git,
  baseRef: string,
  tip: string,
): Promise<{ mergeBase: string; files: FileChange[] }> {
  const mergeBase = (await git.run(['merge-base', baseRef, tip])).trim();
  const out = await git.run(['diff', '--name-status', '-M', '-z', mergeBase, tip, '--']);
  return { mergeBase, files: parseNameStatus(out) };
}

/**
 * Paths that would conflict when merging `theirs` into `ours`, without touching the working tree or index.
 * Undefined when that cannot be told: git before 2.38, unrelated histories, a missing ref.
 */
export async function expectedConflicts(
  git: Git,
  ours: string,
  theirs: string,
  signal?: AbortSignal,
): Promise<string[] | undefined> {
  try {
    const { major, minor } = await git.version();
    if (major < 2 || (major === 2 && minor < 38)) {
      return undefined;
    }
    await git.run(['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', ours, theirs], { signal });
    return [];
  } catch (e) {
    // Exit 1: merged with conflicts. The output is the tree's hash, then the paths.
    if (e instanceof GitError && e.exitCode === 1 && e.stdout) {
      return e.stdout.split('\0').slice(1).filter(Boolean);
    }
    return undefined;
  }
}

/** How each conflicting path differs between the two sides. */
export async function conflictFiles(git: Git, ours: string, theirs: string, paths: string[]): Promise<ConflictFile[]> {
  const changes = parseNameStatus(await git.run(['diff', '--name-status', '-M', '-z', theirs, ours, '--']));
  return paths.map((p) => {
    const change = changes.find((c) => c.path === p) ?? changes.find((c) => c.oldPath === p);
    return change ? { path: p, change } : { path: p };
  });
}

async function gitPathExists(git: Git, name: string): Promise<string | undefined> {
  const p = (await git.run(['rev-parse', '--git-path', name])).trim();
  const full = path.resolve(git.root, p);
  try {
    await fs.access(full);
    return full;
  } catch {
    return undefined;
  }
}

async function readInt(file: string): Promise<number | undefined> {
  try {
    const n = parseInt((await fs.readFile(file, 'utf8')).trim(), 10);
    return Number.isNaN(n) ? undefined : n;
  } catch {
    return undefined;
  }
}

export async function repoState(git: Git): Promise<RepoState> {
  // Background refreshes must not take the optional index lock or walk untracked files (they never count as dirty).
  const status = await git.run(['--no-optional-locks', 'status', '--porcelain=v2', '--branch', '-uno']);
  let head: string | undefined;
  let detached = false;
  let dirty = false;
  for (const line of status.split('\n')) {
    if (line.startsWith('# branch.head ')) {
      const value = line.slice('# branch.head '.length);
      if (value === '(detached)') {
        detached = true;
      } else {
        head = value;
      }
    } else if (line && !line.startsWith('#') && !line.startsWith('?')) {
      dirty = true;
    }
  }

  const merging = (await gitPathExists(git, 'MERGE_HEAD')) !== undefined;
  let rebase: RepoState['rebase'];
  const merge = await gitPathExists(git, 'rebase-merge');
  if (merge) {
    const step = await readInt(path.join(merge, 'msgnum'));
    const total = await readInt(path.join(merge, 'end'));
    rebase = { step: step ?? 0, total: total ?? 0 };
  } else {
    const apply = await gitPathExists(git, 'rebase-apply');
    if (apply) {
      const step = await readInt(path.join(apply, 'next'));
      const total = await readInt(path.join(apply, 'last'));
      rebase = { step: step ?? 0, total: total ?? 0 };
    }
  }
  return { head, detached, dirty, merging, ...(rebase ? { rebase } : {}) };
}

export async function remoteUrl(git: Git, remote: string): Promise<string | undefined> {
  try {
    const out = (await git.run(['remote', 'get-url', remote])).trim();
    return out || undefined;
  } catch (e) {
    if (e instanceof GitError && /No such remote/i.test(e.stderr)) {
      return undefined;
    }
    throw e;
  }
}
