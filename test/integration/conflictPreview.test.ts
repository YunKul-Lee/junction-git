import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { conflictFiles, expectedConflicts } from '../../src/git/queries';
import { Git } from '../../src/git/types';
import { makeRepo, TestRepo } from '../helpers/repo';

describe('expected conflicts', () => {
  let repo: TestRepo;
  beforeEach(async () => {
    repo = await makeRepo();
    await repo.commit('gone', 'dir/gone.txt', 'a\n');
    await repo.commit('korean', '한글 파일.txt', 'a\n');
    await repo.commit('long', 'old.txt', 'a\nb\nc\nd\ne\nf\ng\nh\n');
    await repo.sh('branch', 'mine');
  });
  afterEach(() => repo.cleanup());

  const preview = (): Promise<string[] | undefined> => expectedConflicts(repo.git, 'mine', 'develop');

  it('is empty when both sides merge cleanly', async () => {
    await repo.commit('theirs', 'theirs.txt');
    await repo.sh('switch', 'mine');
    await repo.commit('mine', 'mine.txt');
    expect(await preview()).toEqual([]);
  });

  it('lists the files and leaves the working tree and index alone', async () => {
    await repo.commit('theirs', 'README.md', 'theirs\n');
    await repo.commit('theirs', '한글 파일.txt', 'theirs\n');
    await repo.sh('rm', 'dir/gone.txt');
    await repo.sh('commit', '-m', 'delete');
    await repo.sh('switch', 'mine');
    await repo.commit('mine', 'README.md', 'mine\n');
    await repo.commit('mine', '한글 파일.txt', 'mine\n');
    await repo.commit('mine', 'dir/gone.txt', 'mine\n');
    const before = await repo.sh('status', '--porcelain=v2', '--branch');
    expect(await preview()).toEqual(['README.md', 'dir/gone.txt', '한글 파일.txt']);
    expect(await repo.sh('status', '--porcelain=v2', '--branch')).toBe(before);
    expect(await conflictFiles(repo.git, 'mine', 'develop', ['README.md', 'dir/gone.txt'])).toEqual([
      { path: 'README.md', change: { status: 'M', path: 'README.md' } },
      { path: 'dir/gone.txt', change: { status: 'A', path: 'dir/gone.txt' } },
    ]);
  });

  it('pairs a renamed file with its other name, and knows when a name is on neither side', async () => {
    await repo.sh('mv', 'old.txt', 'theirs.txt');
    await repo.sh('commit', '-m', 'rename');
    await repo.sh('switch', 'mine');
    await repo.sh('mv', 'old.txt', 'mine.txt');
    await repo.sh('commit', '-m', 'rename');
    const paths = (await preview())!;
    expect([...paths].sort()).toEqual(['mine.txt', 'old.txt', 'theirs.txt']);
    const files = await conflictFiles(repo.git, 'mine', 'develop', paths);
    const change = { status: 'R', path: 'mine.txt', oldPath: 'theirs.txt' };
    expect(files.find((f) => f.path === 'mine.txt')?.change).toEqual(change);
    expect(files.find((f) => f.path === 'theirs.txt')?.change).toEqual(change);
    expect(files.find((f) => f.path === 'old.txt')?.change).toBeUndefined();
  });

  it('is unknown for unrelated histories, a missing ref and a git older than 2.38', async () => {
    await repo.sh('switch', '--orphan', 'lone');
    await repo.sh('commit', '--allow-empty', '-m', 'lone');
    expect(await expectedConflicts(repo.git, 'lone', 'develop')).toBeUndefined();
    expect(await expectedConflicts(repo.git, 'no-such', 'develop')).toBeUndefined();
    const old: Git = { ...repo.git, version: () => Promise.resolve({ major: 2, minor: 37 }) };
    expect(await expectedConflicts(old, 'mine', 'develop')).toBeUndefined();
  });
});
