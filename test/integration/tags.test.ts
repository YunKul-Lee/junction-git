import * as fs from 'fs/promises';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkoutTagFlow, FlowCtx, newBranchFromTagFlow } from '../../src/flows/branchFlows';
import { TagRef } from '../../src/git/types';
import { loadSnapshot } from '../../src/model/repoModel';
import { FakeUi } from '../helpers/fakeUi';
import { makeRepo, TestRepo } from '../helpers/repo';

describe('tags', () => {
  let repo: TestRepo;
  afterEach(() => repo.cleanup());

  const rev = async (r: string): Promise<string> => (await repo.sh('rev-parse', r)).trim();
  const head = async (): Promise<string> => (await repo.sh('rev-parse', '--abbrev-ref', 'HEAD')).trim();
  const ctx = async (ui: FakeUi): Promise<FlowCtx> => ({ git: repo.git, ui, snap: await loadSnapshot(repo.git, { baseBranch: '' }) });
  const tag = (c: FlowCtx, name: string): TagRef => c.snap.tags.find((t) => t.name === name)!;

  /** v1 on the first commit, then one more commit on develop. */
  async function tagged(): Promise<void> {
    repo = await makeRepo();
    await repo.sh('tag', 'v1');
    await repo.commit('second', 'README.md', 'second\n');
  }

  it('lists tags newest first, then by version, with the commit they point to', async () => {
    repo = await makeRepo();
    const first = await rev('HEAD');
    const at = (t: string, ...args: string[]): Promise<string> =>
      repo.git.run(['tag', ...args], { env: { GIT_COMMITTER_DATE: t } });
    await at('2030-01-01T00:00:00Z', '-a', '-m', 'x', 'v0.2.0');
    await at('2030-01-01T00:00:00Z', '-a', '-m', 'x', 'v0.10.0');
    await at('2031-01-01T00:00:00Z', '-a', '-m', 'x', 'release/new');
    await repo.sh('tag', 'light');
    await repo.sh('tag', 'a-file', 'HEAD:README.md');
    const { snap } = await ctx(new FakeUi());
    expect(snap.tags.map((t) => t.name)).toEqual(['release/new', 'v0.10.0', 'v0.2.0', 'light']);
    expect(snap.tags.map((t) => t.hash)).toEqual([first, first, first, first]);
    expect(snap.tags[1].time).toBe(Date.UTC(2030, 0, 1) / 1000);
    expect(snap.tags.some((t) => t.isHead)).toBe(false);
  });

  it('checkout recommends a new branch first and creates it at the tag', async () => {
    await tagged();
    const ui = new FakeUi([0, 'fix/v1']);
    const c = await ctx(ui);
    expect(await checkoutTagFlow(c, tag(c, 'v1'))).toBe('done');
    expect(ui.of('confirm')[0].actions?.map((a) => a.key)).toEqual(['New Branch…', 'Check Out Tag']);
    expect(await head()).toBe('fix/v1');
    expect(await rev('HEAD')).toBe(await rev('v1'));
  });

  it('checkout detaches at the tag, which is then the current one', async () => {
    await tagged();
    const c = await ctx(new FakeUi([1]));
    expect(await checkoutTagFlow(c, tag(c, 'v1'))).toBe('done');
    expect(await head()).toBe('HEAD');
    const { snap } = await ctx(new FakeUi());
    expect(snap.state.detached).toBe(true);
    expect(snap.tags.map((t) => [t.name, t.isHead])).toEqual([['v1', true]]);
  });

  it('checkout dismissed changes nothing', async () => {
    await tagged();
    const c = await ctx(new FakeUi());
    expect(await checkoutTagFlow(c, tag(c, 'v1'))).toBe('cancelled');
    expect(await head()).toBe('develop');
  });

  it('checkout with uncommitted changes offers to stash them', async () => {
    await tagged();
    await fs.writeFile(path.join(repo.dir, 'README.md'), 'edited\n');
    const ui = new FakeUi([1, 0]);
    const c = await ctx(ui);
    expect(await checkoutTagFlow(c, tag(c, 'v1'))).toBe('done');
    expect(await head()).toBe('HEAD');
    expect((await repo.sh('stash', 'list')).trim()).not.toBe('');
  });

  it('uses the tag even when a branch has the same name', async () => {
    await tagged();
    await repo.sh('branch', 'v1', 'develop');
    const c = await ctx(new FakeUi(['from-tag']));
    expect(await newBranchFromTagFlow(c, tag(c, 'v1'))).toBe('done');
    expect(await rev('HEAD')).toBe(await rev('refs/tags/v1'));
    const d = await ctx(new FakeUi([1]));
    await repo.sh('switch', 'develop');
    expect(await checkoutTagFlow(d, tag(d, 'v1'))).toBe('done');
    expect(await rev('HEAD')).toBe(await rev('refs/tags/v1'));
  });
});
