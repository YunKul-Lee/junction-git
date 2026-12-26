import * as fs from 'fs/promises';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FlowCtx } from '../../src/flows/branchFlows';
import { offerExisting, openInNewWindowFlow, removeWorktreeFlow } from '../../src/flows/worktreeFlows';
import { createGit } from '../../src/git/gitCli';
import { BranchRef, Git } from '../../src/git/types';
import { loadSnapshot } from '../../src/model/repoModel';
import { openElsewhere } from '../../src/model/worktrees';
import { FakeUi } from '../helpers/fakeUi';
import { makeRepo, TestRepo } from '../helpers/repo';

const GONE = 'The worktree folder for {0} no longer exists. Use Delete Worktree to clear its record first.';

describe('worktree flows', () => {
  let repo: TestRepo;
  let ui: FakeUi;
  /** `work.worktrees` beside the repository. */
  let folder: string;
  beforeEach(async () => {
    repo = await makeRepo();
    ui = new FakeUi();
    folder = path.join(await fs.realpath(path.dirname(repo.dir)), 'work.worktrees');
  });
  afterEach(async () => {
    await repo.cleanup();
  });

  const ctx = async (git: Git = repo.git): Promise<FlowCtx> => ({ git, ui, snap: await loadSnapshot(git, { baseBranch: '' }) });
  const ref = (c: FlowCtx, name: string): BranchRef => {
    const b = c.snap.branches.find((x) => x.name === name);
    if (!b) {
      throw new Error(`no branch ${name}`);
    }
    return b;
  };
  const open = async (name: string, git?: Git): Promise<string> => {
    const c = await ctx(git);
    return openInNewWindowFlow(c, ref(c, name));
  };
  const remove = async (name: string, git?: Git): Promise<string> => {
    const c = await ctx(git);
    return removeWorktreeFlow(c, ref(c, name));
  };
  const rev = async (dir: string, ...args: string[]): Promise<string> => (await repo.sh('-C', dir, 'rev-parse', ...args)).trim();
  const count = async (): Promise<number> => (await ctx()).snap.worktrees.length;
  const exists = (p: string): Promise<boolean> => fs.access(p).then(() => true, () => false);
  const errors = (): string[] => ui.of('error').map((e) => e.msg.key);

  describe('open in new window', () => {
    it('opens a local branch in a new folder', async () => {
      await repo.sh('branch', 'feature/x');
      await fs.writeFile(path.join(repo.dir, 'README.md'), 'changed\n');
      expect(await open('feature/x')).toBe('done');
      const dir = path.join(folder, 'feature-x');
      expect(ui.openedFolders).toEqual([dir]);
      expect(await rev(dir, '--abbrev-ref', 'HEAD')).toBe('feature/x');
      expect(await rev(repo.dir, '--abbrev-ref', 'HEAD')).toBe('develop');
      expect(await fs.readFile(path.join(repo.dir, 'README.md'), 'utf8')).toBe('changed\n');
      expect(await repo.sh('stash', 'list')).toBe('');
    });

    it('creates a tracking branch for a remote branch', async () => {
      await repo.sh('push', 'origin', 'develop:refs/heads/feature/r');
      expect(await open('origin/feature/r')).toBe('done');
      const dir = path.join(folder, 'feature-r');
      expect(ui.openedFolders).toEqual([dir]);
      expect(await rev(dir, '--abbrev-ref', 'HEAD')).toBe('feature/r');
      expect(await rev(dir, '--abbrev-ref', '@{u}')).toBe('origin/feature/r');
    });

    it('uses the existing local branch of a remote branch', async () => {
      await repo.sh('push', 'origin', 'develop:refs/heads/feature/r');
      await repo.sh('switch', '-c', 'feature/r');
      const sha = await repo.commit('local');
      await repo.sh('switch', 'develop');
      expect(await open('origin/feature/r')).toBe('done');
      expect(await rev(path.join(folder, 'feature-r'), 'HEAD')).toBe(sha);
    });

    it('opens the existing folder again', async () => {
      await repo.sh('branch', 'feature/x');
      await open('feature/x');
      expect(await open('feature/x')).toBe('done');
      const dir = path.join(folder, 'feature-x');
      expect(ui.openedFolders).toEqual([dir, dir]);
      expect(await count()).toBe(2);
    });

    it('adds a number when the path is taken', async () => {
      await repo.sh('branch', 'feature/x');
      const file = path.join(folder, 'feature-x', 'mine.txt');
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, 'mine');
      expect(await open('feature/x')).toBe('done');
      expect(ui.openedFolders).toEqual([path.join(folder, 'feature-x-1')]);
      expect(await fs.readFile(file, 'utf8')).toBe('mine');
    });

    it('skips a path that git still has on record', async () => {
      await repo.sh('branch', 'feature/x');
      await repo.sh('branch', 'feature-x');
      await open('feature/x');
      await fs.rm(path.join(folder, 'feature-x'), { recursive: true });
      expect(await open('feature-x')).toBe('done');
      expect(ui.openedFolders[1]).toBe(path.join(folder, 'feature-x-1'));
    });

    it('creates beside the main folder from a linked worktree', async () => {
      await repo.sh('branch', 'a');
      await repo.sh('branch', 'b');
      await open('a');
      expect(await open('b', createGit('git', path.join(folder, 'a')))).toBe('done');
      expect(ui.openedFolders[1]).toBe(path.join(folder, 'b'));
    });

    it('works during a merge', async () => {
      await repo.sh('switch', '-c', 'feature/x');
      await repo.commit('x', 'README.md', 'x\n');
      await repo.sh('switch', 'develop');
      await repo.commit('d', 'README.md', 'd\n');
      await repo.sh('merge', 'feature/x').catch(() => undefined);
      const c = await ctx();
      expect(c.snap.state.merging).toBe(true);
      expect(await openInNewWindowFlow(c, ref(c, 'feature/x'))).toBe('done');
      expect(ui.openedFolders).toHaveLength(1);
    });

    it('says when the branch is current', async () => {
      expect(await open('origin/develop')).toBe('done');
      expect(ui.of('info').map((i) => i.msg)).toEqual([{ key: '{0} is already open in this window.', args: ['develop'] }]);
      expect(ui.openedFolders).toEqual([]);
    });

    it('does not open a missing folder', async () => {
      await repo.sh('branch', 'feature/x');
      await open('feature/x');
      ui = new FakeUi([0]);
      await fs.rm(path.join(folder, 'feature-x'), { recursive: true });
      expect(await open('feature/x')).toBe('failed');
      const c = await ctx();
      expect(await offerExisting(c, 'feature/x', openElsewhere(c.snap, 'feature/x')!)).toBe('failed');
      expect(errors()).toEqual([GONE, GONE]);
      expect(ui.of('confirm')).toEqual([]);
      expect(ui.openedFolders).toEqual([]);
    });

    it('opens the worktree although a post-checkout hook failed', async () => {
      await repo.sh('branch', 'feature/x');
      const hook = path.join(repo.dir, '.git', 'hooks', 'post-checkout');
      await fs.mkdir(path.dirname(hook), { recursive: true });
      await fs.writeFile(hook, '#!/bin/sh\necho "hook broke" >&2\nexit 1\n', { mode: 0o755 });
      expect(await open('feature/x')).toBe('done');
      expect(ui.openedFolders).toEqual([path.join(folder, 'feature-x')]);
      expect(errors()).toEqual(['The worktree for {0} was created, but git reported a problem.']);
    });

    it('opens nothing when git fails', async () => {
      await repo.sh('branch', 'feature/x');
      await fs.writeFile(folder, 'a file');
      expect(await open('feature/x')).toBe('failed');
      expect(errors()).toEqual(['Could not open {0} in a new window.']);
      expect(ui.openedFolders).toEqual([]);
    });
  });

  describe('delete folder', () => {
    const dir = (): string => path.join(folder, 'feature-x');
    beforeEach(async () => {
      await repo.commit('ignore', '.gitignore', '.env\n');
      await repo.sh('branch', 'feature/x');
      await open('feature/x');
      ui = new FakeUi([0]);
    });

    it('removes a clean folder and keeps the branch', async () => {
      await fs.writeFile(path.join(dir(), '.env'), 'secret');
      expect(await remove('feature/x')).toBe('done');
      const [confirm] = ui.of('confirm');
      expect(confirm.msg).toEqual({ key: 'Delete the worktree {0}?', args: [dir()] });
      expect(confirm.opts?.modal).toBe(true);
      expect(confirm.opts?.detail?.key).toContain('including files ignored by git such as .env and node_modules');
      expect(await exists(dir())).toBe(false);
      expect(await repo.sh('branch', '--list', 'feature/x')).toContain('feature/x');
    });

    it('cancel keeps the folder', async () => {
      ui.answers = [undefined];
      expect(await remove('feature/x')).toBe('cancelled');
      expect(await exists(dir())).toBe(true);
    });

    it.each(['README.md', 'new.txt'])('keeps a folder with changes in %s', async (file) => {
      await fs.writeFile(path.join(dir(), file), 'work\n');
      expect(await remove('feature/x')).toBe('failed');
      expect(errors()).toEqual(['The worktree for {0} has uncommitted changes, so it was kept.']);
      expect(await fs.readFile(path.join(dir(), file), 'utf8')).toBe('work\n');
    });

    it('keeps new files when git is set to hide them', async () => {
      await repo.sh('config', 'status.showUntrackedFiles', 'no');
      await fs.writeFile(path.join(dir(), 'new.txt'), 'work\n');
      expect(await remove('feature/x')).toBe('failed');
      expect(errors()).toEqual(['The worktree for {0} has uncommitted changes, so it was kept.']);
      expect(await fs.readFile(path.join(dir(), 'new.txt'), 'utf8')).toBe('work\n');
    });

    it('treats a recreated folder without .git as missing and keeps its files', async () => {
      const file = path.join(dir(), 'dist', 'out.js');
      await fs.rm(dir(), { recursive: true });
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, 'built');
      expect(await open('feature/x')).toBe('failed');
      expect(errors()).toEqual([GONE]);
      expect(ui.openedFolders).toEqual([]);
      expect(await remove('feature/x')).toBe('done');
      expect(ui.of('confirm')).toEqual([]);
      expect(await count()).toBe(1);
      expect(await fs.readFile(file, 'utf8')).toBe('built');
    });

    it('opens but never deletes a folder with a paused rebase', async () => {
      await repo.sh('-C', dir(), 'commit', '--allow-empty', '-m', 'one');
      // Stops with a clean tree, so git itself would delete the folder.
      await repo.git.run(['-C', dir(), 'rebase', '-i', '--keep-empty', 'HEAD~1'], {
        env: { GIT_SEQUENCE_EDITOR: "sh -c 'echo break >> \"$1\"' --" },
      });
      expect(await rev(dir(), '--abbrev-ref', 'HEAD')).toBe('HEAD');
      expect(await open('feature/x')).toBe('done');
      expect(ui.openedFolders).toEqual([dir()]);
      expect(await remove('feature/x')).toBe('failed');
      expect(errors()).toEqual(['The worktree for {0} has a rebase or bisect in progress, so it was kept.']);
      expect(ui.of('confirm')).toEqual([]);
      expect(await exists(dir())).toBe(true);
    });

    it('explains a worktree with submodules, and clears it once its folder is gone', async () => {
      await repo.sh('-C', dir(), '-c', 'protocol.file.allow=always', 'submodule', 'add', repo.remoteDir, 'sub');
      await repo.sh('-C', dir(), 'commit', '-m', 'sub');
      expect(await remove('feature/x')).toBe('failed');
      expect(errors()).toEqual([
        'The worktree for {0} contains submodules, so git cannot delete it. Delete its folder yourself, then use Delete Worktree to clear the record.',
      ]);
      expect(await exists(dir())).toBe(true);
      await fs.rm(dir(), { recursive: true });
      expect(await remove('feature/x')).toBe('done');
      expect(await count()).toBe(1);
    });

    it('keeps a locked folder', async () => {
      await repo.sh('worktree', 'lock', dir());
      expect(await remove('feature/x')).toBe('failed');
      expect(errors()).toEqual(['Could not delete the worktree for {0}.']);
      expect(await exists(dir())).toBe(true);
    });

    it('clears the record of a missing folder without asking', async () => {
      await fs.rm(dir(), { recursive: true });
      expect(await remove('feature/x')).toBe('done');
      expect(ui.of('confirm')).toEqual([]);
      expect(await count()).toBe(1);
    });

    it('never removes the main folder', async () => {
      expect(await remove('develop', createGit('git', dir()))).toBe('failed');
      expect(errors()).toEqual(['{0} has no worktree that can be deleted.']);
      expect(ui.of('confirm')).toEqual([]);
      expect(await exists(repo.dir)).toBe(true);
    });
  });

  describe('unusual repositories', () => {
    const base = (): string => path.dirname(folder);
    const add = (git: Git, dir: string, branch: string): Promise<string> => git.run(['worktree', 'add', '-b', branch, dir]);

    it('puts worktrees beside those of a hidden bare repository', async () => {
      const proj = path.join(base(), 'proj');
      await repo.sh('clone', '--bare', repo.remoteDir, path.join(proj, '.bare'));
      const first = path.join(proj, 'first');
      await add(createGit('git', path.join(proj, '.bare')), first, 'first');
      expect(await open('develop', createGit('git', first))).toBe('done');
      expect(ui.openedFolders).toEqual([path.join(proj, 'develop')]);
    });

    it('drops .git from the name of a bare repository', async () => {
      const bare = path.join(base(), 'lib.git');
      await repo.sh('clone', '--bare', repo.remoteDir, bare);
      const first = path.join(base(), 'first');
      await add(createGit('git', bare), first, 'first');
      expect(await open('develop', createGit('git', first))).toBe('done');
      expect(ui.openedFolders).toEqual([path.join(base(), 'lib.worktrees', 'develop')]);
    });

    it('handles a repository whose git directory is elsewhere', async () => {
      const app = path.join(base(), 'app');
      await repo.sh('clone', '--separate-git-dir', path.join(base(), 'app-store.git'), repo.remoteDir, app);
      const git = createGit('git', app);
      await git.run(['branch', 'a']);
      await git.run(['branch', 'b']);
      const dir = path.join(base(), 'app.worktrees');
      expect(await open('a', git)).toBe('done');
      // From a linked worktree git cannot tell where the main folder is.
      const linked = createGit('git', path.join(dir, 'a'));
      expect(await open('b', linked)).toBe('done');
      expect(ui.openedFolders).toEqual([path.join(dir, 'a'), path.join(dir, 'b')]);
      expect(await open('develop', linked)).toBe('failed');
      expect(errors()).toEqual(['git does not know where the main worktree with {0} is. Open its folder yourself.']);
    });

    it('stays out of .git for a submodule with its own worktree settings', async () => {
      await repo.sh('-c', 'protocol.file.allow=always', 'submodule', 'add', repo.remoteDir, 'sub');
      const sub = path.join(await fs.realpath(repo.dir), 'sub');
      const git = createGit('git', sub);
      await git.run(['sparse-checkout', 'init']);
      await git.run(['branch', 'y']);
      const linked = path.join(base(), 'linked');
      await add(git, linked, 'x');
      expect(await open('y', createGit('git', linked))).toBe('done');
      expect(ui.openedFolders).toEqual([path.join(path.dirname(sub), 'sub.worktrees', 'y')]);
    });
  });
});
