import { afterEach, describe, expect, it } from 'vitest';
import { history } from '../../src/git/queries';
import { makeRepo, TestRepo } from '../helpers/repo';

describe('history', () => {
  let repo: TestRepo;
  afterEach(() => repo.cleanup());

  it('lists every commit back to the first one, newest first, with refs and push state', async () => {
    repo = await makeRepo();
    await repo.sh('tag', 'v1');
    await repo.sh('switch', '-c', 'feature/x');
    await repo.commit('pushed work');
    await repo.sh('push', 'origin', 'feature/x');
    await repo.commit('local work');
    const got = await history(repo.git, 'refs/heads/feature/x', 10);
    expect(got?.map((e) => [e.commit.subject, e.refs, e.pushed])).toEqual([
      ['local work', ['feature/x'], false],
      ['pushed work', ['origin/feature/x'], true],
      ['initial', ['v1', 'origin/develop', 'develop'], true],
    ].map(([s, r, p]) => [s, expect.arrayContaining(r as string[]), p]));
    expect(got?.map((e) => e.refs.length)).toEqual([1, 1, 3]);
    expect(got?.[0].commit.author).toBe('Test User');
  });

  it('stops at the limit', async () => {
    repo = await makeRepo();
    await repo.commit('two');
    expect((await history(repo.git, 'HEAD', 1))?.map((e) => e.commit.subject)).toEqual(['two']);
  });

  it('marks nothing as unpushed when there is no remote', async () => {
    repo = await makeRepo({ withRemote: false });
    expect((await history(repo.git, 'HEAD', 10))?.map((e) => e.pushed)).toEqual([true]);
  });

  it('is undefined for a branch that does not exist', async () => {
    repo = await makeRepo();
    expect(await history(repo.git, 'refs/heads/gone', 10)).toBeUndefined();
  });

  it('reads a branch whose name is also a file', async () => {
    repo = await makeRepo();
    await repo.commit('add file', 'docs', 'x\n');
    await repo.sh('branch', 'docs');
    expect(await history(repo.git, 'refs/heads/docs', 10)).toHaveLength(2);
  });
});
