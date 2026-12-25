import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FlowCtx } from '../../src/flows/branchFlows';
import { updateFromBaseFlow } from '../../src/flows/mergeFlows';
import { isAncestor, repoState } from '../../src/git/queries';
import { loadSnapshot } from '../../src/model/repoModel';
import { FakeUi } from '../helpers/fakeUi';
import { makeRepo, TestRepo } from '../helpers/repo';

describe('update from base branch', () => {
  let repo: TestRepo;
  const extraDirs: string[] = [];

  /** HEAD on feature/x with one commit of its own. */
  async function setup(opts?: Parameters<typeof makeRepo>[0]): Promise<void> {
    await repo?.cleanup();
    repo = await makeRepo(opts);
    await repo.sh('switch', '-c', 'feature/x');
    await repo.commit('own work', 'own.txt', 'own\n');
  }
  beforeEach(() => setup());
  afterEach(async () => {
    await repo.cleanup();
    await Promise.all(extraDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })));
  });

  const rev = async (r: string): Promise<string> => (await repo.sh('rev-parse', r)).trim();
  const ctx = async (answers: unknown[] = [], baseBranch = ''): Promise<FlowCtx & { ui: FakeUi }> => ({
    git: repo.git,
    ui: new FakeUi(answers),
    snap: await loadSnapshot(repo.git, { baseBranch }),
  });

  /** Pushes a commit to the remote `branch` from a second clone; this repo's tracking ref stays behind. */
  async function advance(branch: string, file = 'other.txt'): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'junction-other-'));
    extraDirs.push(dir);
    const other = path.join(dir, 'c');
    const c = (...a: string[]): Promise<string> =>
      repo.sh('-C', other, '-c', 'user.name=O', '-c', 'user.email=o@example.com', ...a);
    await repo.sh('clone', '-b', branch, repo.remoteDir, other);
    await fs.writeFile(path.join(other, file), `other ${Math.random()}\n`);
    await c('add', file);
    await c('commit', '-m', 'other');
    await c('push', 'origin', branch);
    return (await c('rev-parse', 'HEAD')).trim();
  }

  it('fetches, then merges the new remote commits', async () => {
    await advance('develop');
    const last = await advance('develop');
    const c = await ctx([0]);
    expect(await updateFromBaseFlow(c, { confirm: true })).toBe('done');
    const [confirm] = c.ui.of('confirm');
    expect(confirm.msg).toEqual({
      key: 'Merge {1} new commits from {0} into {2}?',
      args: ['origin/develop', 2, 'feature/x'],
    });
    expect(confirm.opts?.modal).toBe(true);
    expect(await isAncestor(repo.git, last, 'HEAD')).toBe(true);
    expect((await repo.sh('log', '-1', '--format=%s')).trim()).toBe(
      "Merge remote-tracking branch 'origin/develop' into feature/x",
    );
    expect(await repo.sh('ls-remote', 'origin', 'refs/heads/feature/x')).toBe('');
  });

  it('names the files that will conflict, using what was just fetched', async () => {
    await advance('develop', 'own.txt');
    const c = await ctx([undefined]);
    await updateFromBaseFlow(c, { confirm: true });
    expect(c.ui.of('confirm')[0].opts?.detail).toEqual({ key: 'Expected conflicts ({0}): {1}', args: [1, 'own.txt'] });
  });

  it('says nothing about conflicts when there are none', async () => {
    await advance('develop');
    const c = await ctx([undefined]);
    await updateFromBaseFlow(c, { confirm: true });
    expect(c.ui.of('confirm')[0].opts?.detail).toBeUndefined();
  });

  it('cancel leaves the branch alone', async () => {
    await advance('develop');
    const before = await rev('HEAD');
    const c = await ctx([undefined]);
    expect(await updateFromBaseFlow(c, { confirm: true })).toBe('cancelled');
    expect(await rev('HEAD')).toBe(before);
  });

  it('confirm: false skips the dialog', async () => {
    const last = await advance('develop');
    const c = await ctx();
    expect(await updateFromBaseFlow(c, { confirm: false })).toBe('done');
    expect(c.ui.of('confirm')).toEqual([]);
    expect(await isAncestor(repo.git, last, 'HEAD')).toBe(true);
  });

  it('says when there is nothing new', async () => {
    const before = await rev('HEAD');
    const c = await ctx();
    expect(await updateFromBaseFlow(c, { confirm: true })).toBe('done');
    expect(c.ui.of('info').map((x) => x.msg)).toEqual([
      { key: '{0} is already up to date with {1}.', args: ['feature/x', 'origin/develop'] },
    ]);
    expect(c.ui.of('confirm')).toEqual([]);
    expect(await rev('HEAD')).toBe(before);
  });

  it('conflicts are handed off', async () => {
    await repo.commit('own edit', 'README.md', 'mine\n');
    await advance('develop', 'README.md');
    const c = await ctx([0]);
    expect(await updateFromBaseFlow(c, { confirm: true })).toBe('conflicts');
    expect((await repoState(repo.git)).merging).toBe(true);
  });

  it('stops on a dirty tree before fetching', async () => {
    await advance('develop');
    const tracked = await rev('origin/develop');
    await fs.writeFile(path.join(repo.dir, 'README.md'), 'dirty\n');
    const c = await ctx();
    expect(await updateFromBaseFlow(c, { confirm: true })).toBe('failed');
    expect(c.ui.of('error').map((x) => x.msg.key)).toEqual(['Commit or stash your changes first.']);
    expect(await rev('origin/develop')).toBe(tracked);
  });

  it('stops on a detached HEAD', async () => {
    await repo.sh('switch', '--detach');
    const c = await ctx();
    expect(await updateFromBaseFlow(c, { confirm: true })).toBe('failed');
    expect(c.ui.of('error').map((x) => x.msg.key)).toEqual(['Switch to a branch first.']);
  });

  it('stops while a merge is in progress', async () => {
    await fs.writeFile(path.join(repo.dir, '.git', 'MERGE_HEAD'), `${await rev('HEAD')}\n`);
    const c = await ctx();
    expect(await updateFromBaseFlow(c, { confirm: true })).toBe('failed');
    expect(c.ui.of('error').map((x) => x.msg.key)).toEqual(['A rebase or merge is in progress.']);
  });

  it('stops without a base branch', async () => {
    const c = await ctx([], 'nope');
    expect(await updateFromBaseFlow(c, { confirm: true })).toBe('failed');
    expect(c.ui.of('error').map((x) => x.msg.key)).toEqual([
      'No base branch found. Set junction.baseBranch in Settings.',
    ]);
  });

  it('points to sync on the base branch', async () => {
    await repo.sh('switch', 'develop');
    await advance('develop');
    const before = await rev('HEAD');
    const c = await ctx();
    expect(await updateFromBaseFlow(c, { confirm: true })).toBe('done');
    expect(c.ui.of('info').map((x) => x.msg)).toEqual([
      { key: '{0} is the base branch. Use Sync Base Branch to update it.', args: ['develop'] },
    ]);
    expect(await rev('HEAD')).toBe(before);
  });

  it('merges the local base when there is no remote', async () => {
    await setup({ withRemote: false });
    await repo.sh('switch', 'develop');
    const last = await repo.commit('develop work', 'dev.txt', 'd\n');
    await repo.sh('switch', 'feature/x');
    const c = await ctx([0]);
    expect(await updateFromBaseFlow(c, { confirm: true })).toBe('done');
    expect(c.ui.of('confirm')[0].msg.args).toEqual(['develop', 1, 'feature/x']);
    expect(await isAncestor(repo.git, last, 'HEAD')).toBe(true);
  });

  it('does not merge a base branch deleted on the remote', async () => {
    await advance('develop');
    await repo.sh('fetch');
    await repo.sh('-C', repo.remoteDir, 'update-ref', '-d', 'refs/heads/develop');
    const before = await rev('HEAD');
    const c = await ctx([0]);
    expect(await updateFromBaseFlow(c, { confirm: true })).toBe('failed');
    expect(c.ui.of('error').map((x) => x.msg.key)).toEqual(['Fetch failed.']);
    expect(await rev('HEAD')).toBe(before);
  });

  it('ignores and keeps the local base branch', async () => {
    await repo.sh('switch', 'develop');
    const unpushed = await repo.commit('unpushed', 'unpushed.txt', 'u\n');
    await repo.sh('switch', 'feature/x');
    const last = await advance('develop');
    const c = await ctx([0]);
    expect(await updateFromBaseFlow(c, { confirm: true })).toBe('done');
    expect(await isAncestor(repo.git, last, 'HEAD')).toBe(true);
    expect(await isAncestor(repo.git, unpushed, 'HEAD')).toBe(false);
    expect(await rev('develop')).toBe(unpushed);
  });

  it('works when another remote is unreachable', async () => {
    await repo.sh('remote', 'add', 'broken', '/nonexistent');
    const last = await advance('develop');
    const c = await ctx([0]);
    expect(await updateFromBaseFlow(c, { confirm: true })).toBe('done');
    expect(await isAncestor(repo.git, last, 'HEAD')).toBe(true);
  });

  it('handles another remote name and a base with a slash', async () => {
    await setup({ remoteName: 'company', initialBranch: 'release/1.0' });
    const last = await advance('release/1.0');
    const c = await ctx([0], 'release/1.0');
    expect(await updateFromBaseFlow(c, { confirm: true })).toBe('done');
    expect(c.ui.of('confirm')[0].msg.args).toEqual(['company/release/1.0', 1, 'feature/x']);
    expect(await isAncestor(repo.git, last, 'HEAD')).toBe(true);
  });

  it('does not merge when another branch was checked out while asking', async () => {
    await advance('develop');
    await repo.sh('branch', 'other');
    const [x, other] = [await rev('feature/x'), await rev('other')];
    const c = await ctx([
      async () => {
        await repo.sh('switch', 'other');
        return 0;
      },
    ]);
    expect(await updateFromBaseFlow(c, { confirm: true })).toBe('failed');
    expect(c.ui.of('error').map((e) => e.msg)).toEqual([
      { key: '{0} is no longer checked out. Nothing was merged.', args: ['feature/x'] },
    ]);
    expect(await rev('feature/x')).toBe(x);
    expect(await rev('other')).toBe(other);
  });

  it('does not merge when files changed while asking', async () => {
    await advance('develop');
    const before = await rev('HEAD');
    const c = await ctx([
      async () => {
        await fs.writeFile(path.join(repo.dir, 'README.md'), 'dirty\n');
        return 0;
      },
    ]);
    expect(await updateFromBaseFlow(c, { confirm: true })).toBe('failed');
    expect(c.ui.of('error').map((e) => e.msg.key)).toEqual(['Commit or stash your changes first.']);
    expect(await rev('HEAD')).toBe(before);
  });

  it('gets the latest base when the fetch refspec does not cover it', async () => {
    await repo.sh('config', 'remote.origin.fetch', '+refs/heads/feature/x:refs/remotes/origin/feature/x');
    const last = await advance('develop');
    const c = await ctx([0]);
    expect(await updateFromBaseFlow(c, { confirm: true })).toBe('done');
    expect(c.ui.of('confirm')[0]?.msg.args).toEqual(['origin/develop', 1, 'feature/x']);
    expect(await isAncestor(repo.git, last, 'HEAD')).toBe(true);
  });
});
