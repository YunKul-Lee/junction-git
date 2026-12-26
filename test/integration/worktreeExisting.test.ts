import * as fs from 'fs/promises';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkoutFlow, cleanupMergedFlow, deleteLocalFlow, pullFlow, pushFlow, syncFlow } from '../../src/flows/branchFlows';
import { memoryPendingStore } from '../../src/flows/pendingPush';
import type { PushCtx } from '../../src/flows/pushFlows';
import { createGit } from '../../src/git/gitCli';
import { BranchRef, Git } from '../../src/git/types';
import { loadSnapshot } from '../../src/model/repoModel';
import { FakeUi } from '../helpers/fakeUi';
import { makeRepo, TestRepo } from '../helpers/repo';

/** HEAD is on `develop`; `feature/x` is pushed and open in the folder `side`. */
describe('existing flows with a branch open in another folder', () => {
  let repo: TestRepo;
  let ui: FakeUi;
  let side: string;
  let linked: Git;
  beforeEach(async () => {
    repo = await makeRepo();
    ui = new FakeUi();
    side = path.join(await fs.realpath(path.dirname(repo.dir)), 'side');
    await repo.sh('worktree', 'add', '-b', 'feature/x', side);
    await repo.sh('push', '-u', 'origin', 'feature/x');
    linked = createGit('git', side);
  });
  afterEach(async () => {
    await repo.cleanup();
  });

  const ctx = async (git: Git = repo.git): Promise<PushCtx> => ({
    git, ui, snap: await loadSnapshot(git, { baseBranch: '' }), pending: memoryPendingStore(),
  });
  const ref = (c: PushCtx, name: string): BranchRef => {
    const b = c.snap.branches.find((x) => x.name === name);
    if (!b) {
      throw new Error(`no branch ${name}`);
    }
    return b;
  };
  const rev = async (r: string): Promise<string> => (await repo.sh('rev-parse', r)).trim();
  const head = async (): Promise<string> => (await repo.sh('rev-parse', '--abbrev-ref', 'HEAD')).trim();
  const remoteSha = async (b: string): Promise<string> => (await repo.sh('ls-remote', 'origin', `refs/heads/${b}`)).split('\t')[0];

  /** Adds a commit to `branch` on the remote without updating the tracking ref. */
  async function advance(branch: string): Promise<string> {
    const sha = (await repo.sh('commit-tree', `${branch}^{tree}`, '-p', branch, '-m', 'remote work')).trim();
    await repo.sh('push', repo.remoteDir, `${sha}:refs/heads/${branch}`);
    return sha;
  }

  it.each(['feature/x', 'origin/feature/x'])('checkout of %s offers the other folder', async (name) => {
    await fs.writeFile(path.join(repo.dir, 'README.md'), 'dirty\n');
    ui.answers = [0, undefined];
    const c = await ctx();
    expect(await checkoutFlow(c, ref(c, name))).toBe('done');
    expect(ui.openedFolders).toEqual([side]);
    expect(await checkoutFlow(c, ref(c, name))).toBe('cancelled');
    expect(ui.openedFolders).toEqual([side]);
    expect(ui.of('confirm').map((x) => x.msg)).toEqual(
      Array(2).fill({ key: '{0} is open in another worktree.', args: ['feature/x'] }),
    );
    expect(await head()).toBe('develop');
  });

  it('delete explains a branch open elsewhere', async () => {
    const c = await ctx();
    expect(await deleteLocalFlow(c, ref(c, 'feature/x'))).toBe('failed');
    expect(ui.of('error').map((e) => e.msg)).toEqual([
      { key: '{0} is open in another worktree ({1}). Delete that worktree first.', args: ['feature/x', side] },
    ]);
    expect(await repo.sh('branch', '--list', 'feature/x')).toContain('feature/x');
  });

  it('delete explains a branch open in the main folder', async () => {
    const c = await ctx(linked);
    expect(await deleteLocalFlow(c, ref(c, 'develop'))).toBe('failed');
    expect(ui.of('error').map((e) => e.msg)).toEqual([
      {
        key: '{0} is open in the main worktree ({1}). Switch it to another branch first.',
        args: ['develop', await fs.realpath(repo.dir)],
      },
    ]);
  });

  it('delete explains a branch being rebased or bisected elsewhere', async () => {
    const stopped = { key: '{0} is in a rebase or bisect in another worktree ({1}). Finish it there first.', args: ['feature/x', side] };
    await fs.writeFile(path.join(side, 'README.md'), 'side\n');
    await repo.sh('-C', side, 'commit', '-am', 'side');
    await repo.commit('main side', 'README.md', 'main\n');
    await repo.sh('-C', side, 'rebase', 'develop').catch(() => undefined);
    let c = await ctx();
    expect(await deleteLocalFlow(c, ref(c, 'feature/x'))).toBe('failed');
    await repo.sh('-C', side, 'rebase', '--abort');
    await repo.sh('-C', side, 'bisect', 'start', 'HEAD', 'HEAD~1');
    await repo.sh('-C', side, 'switch', '--detach');
    c = await ctx();
    expect(await deleteLocalFlow(c, ref(c, 'feature/x'))).toBe('failed');
    expect(ui.of('error').map((e) => e.msg)).toEqual([stopped, stopped]);
  });

  it('a rebase in this window is not another folder', async () => {
    await repo.sh('switch', '-c', 'mine');
    await repo.commit('mine', 'README.md', 'mine\n');
    await repo.sh('switch', 'develop');
    await repo.commit('theirs', 'README.md', 'theirs\n');
    await repo.sh('switch', 'mine');
    await repo.sh('rebase', 'develop').catch(() => undefined);
    const c = await ctx();
    expect(c.snap.state.rebase).toBeDefined();
    expect(await checkoutFlow(c, ref(c, 'mine'))).toBe('failed');
    expect(ui.of('error').map((e) => e.msg.key)).toEqual(['A rebase or merge is in progress.']);
    expect(ui.of('confirm')).toEqual([]);
  });

  it('cleanup leaves out branches open elsewhere', async () => {
    // Only branches with commits of their own count as merged.
    const mergeInto = async (branch: string): Promise<void> => {
      const sha = (await repo.sh('commit-tree', 'develop^{tree}', '-p', 'develop', '-m', branch)).trim();
      if (branch === 'feature/x') {
        await repo.sh('-C', side, 'reset', '--hard', sha);
      } else {
        await repo.sh('branch', branch, sha);
      }
      await repo.sh('merge', '--no-ff', '--no-edit', branch);
      await repo.sh('push', 'origin', 'develop');
    };
    await mergeInto('feature/x');
    const c = await ctx();
    expect([...c.snap.merged]).toEqual(['feature/x']);
    await cleanupMergedFlow(c);
    expect(ui.of('info').map((i) => i.msg.key)).toEqual(['No merged branches to clean up.']);
    await mergeInto('feature/y');
    await cleanupMergedFlow(await ctx());
    expect(ui.of('pickMany').map((p) => p.items?.map((i) => i.label))).toEqual([['feature/y']]);
  });

  it('pull points to the other window', async () => {
    await advance('feature/x');
    const before = await rev('feature/x');
    let c = await ctx();
    expect(await pullFlow(c, ref(c, 'feature/x'))).toBe('failed');
    expect(ui.of('info').map((i) => i.msg)).toEqual([
      { key: '{0} is open in another worktree. Pull it in that window.', args: ['feature/x'] },
    ]);
    expect(ui.of('error')).toEqual([]);
    expect(await rev('feature/x')).toBe(before);

    await fs.rm(side, { recursive: true });
    c = await ctx();
    expect(await pullFlow(c, ref(c, 'feature/x'))).toBe('failed');
    expect(ui.of('error').map((e) => e.msg.key)).toEqual([
      'The worktree folder for {0} no longer exists. Use Delete Worktree to clear its record first.',
    ]);
  });

  it('sync fetches but leaves a base branch open elsewhere', async () => {
    const before = await rev('develop');
    const sha = await advance('develop');
    expect(await syncFlow(await ctx(linked))).toBe('done');
    expect(await rev('origin/develop')).toBe(sha);
    expect(await rev('develop')).toBe(before);
    expect(ui.of('info').map((i) => i.msg)).toEqual([
      { key: 'Fetched. Local {0} was not updated because it is open in another worktree.', args: ['develop'] },
    ]);
    expect(ui.of('error')).toEqual([]);
  });

  it('delete and sync say when the worktree folder is gone', async () => {
    await fs.rm(side, { recursive: true });
    const c = await ctx();
    expect(await deleteLocalFlow(c, ref(c, 'feature/x'))).toBe('failed');
    expect(ui.of('error').map((e) => e.msg)).toEqual([
      { key: 'The worktree folder for {0} no longer exists. Use Delete Worktree to clear its record first.', args: ['feature/x'] },
    ]);

    await repo.sh('switch', '-c', 'mine');
    await repo.sh('worktree', 'prune');
    await repo.sh('worktree', 'add', side, 'develop');
    await advance('develop');
    await fs.rm(side, { recursive: true });
    expect(await syncFlow(await ctx())).toBe('done');
    expect(ui.of('info').map((i) => i.msg)).toEqual([
      {
        key: 'Fetched. Local {0} was not updated because its worktree folder no longer exists. Use Delete Worktree to clear its record first.',
        args: ['develop'],
      },
    ]);
  });

  it('sync says nothing when the base branch open elsewhere is up to date', async () => {
    expect(await syncFlow(await ctx(linked))).toBe('done');
    expect(ui.of('info')).toEqual([]);
  });

  describe('a rejected push', () => {
    let remote: string;
    beforeEach(async () => {
      remote = await advance('feature/x');
      await fs.writeFile(path.join(side, 'mine.txt'), 'mine\n');
      await repo.sh('-C', side, 'add', '.');
      await repo.sh('-C', side, 'commit', '-m', 'mine');
    });

    it('opens the other folder', async () => {
      ui.answers = [0];
      const before = await rev('feature/x');
      const c = await ctx();
      expect(await pushFlow(c, ref(c, 'feature/x'))).toBe('done');
      expect(ui.of('confirm')[0].actions?.[0]).toEqual({ key: 'Open Worktree in New Window' });
      expect(ui.openedFolders).toEqual([side]);
      expect(await head()).toBe('develop');
      expect(await rev('feature/x')).toBe(before);
      expect(await remoteSha('feature/x')).toBe(remote);
    });

    it('can still be forced', async () => {
      ui.answers = [1, 0];
      const c = await ctx();
      expect(await pushFlow(c, ref(c, 'feature/x'))).toBe('done');
      expect(await remoteSha('feature/x')).toBe(await rev('feature/x'));
    });
  });
});
