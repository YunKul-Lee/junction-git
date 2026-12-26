import * as fs from 'fs/promises';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createGit } from '../../src/git/gitCli';
import { listWorktrees } from '../../src/git/queries';
import { loadSnapshot } from '../../src/model/repoModel';
import { makeRepo, TestRepo } from '../helpers/repo';

describe('worktree list', () => {
  let repo: TestRepo;
  beforeEach(async () => {
    repo = await makeRepo();
  });
  afterEach(async () => {
    await repo.cleanup();
  });

  it('is part of the snapshot and notices a deleted folder', async () => {
    const dir = path.join(path.dirname(repo.dir), 'side folder');
    await repo.sh('worktree', 'add', '-b', 'feature/x', dir);
    const real = await fs.realpath(dir);
    const entry = async (): Promise<unknown> =>
      (await loadSnapshot(repo.git, { baseBranch: '' })).worktrees.find((w) => w.branch === 'feature/x');
    expect(await entry()).toEqual({ path: real, branch: 'feature/x', isMain: false, missing: false, busy: false });
    await fs.rm(dir, { recursive: true });
    expect(await entry()).toEqual({ path: real, branch: 'feature/x', isMain: false, missing: true, busy: false });
  });

  it('resolves the main folder of a submodule', async () => {
    await repo.sh('-c', 'protocol.file.allow=always', 'submodule', 'add', repo.remoteDir, 'sub');
    const sub = path.join(repo.dir, 'sub');
    const linked = path.join(path.dirname(repo.dir), 'linked');
    await createGit('git', sub).run(['worktree', 'add', '-b', 'x', linked]);
    for (const root of [sub, linked]) {
      const [main] = await listWorktrees(createGit('git', root));
      expect(main).toEqual({ path: await fs.realpath(sub), branch: 'develop', isMain: true, missing: false, busy: false });
    }
  });
});
