import * as assert from 'assert';
import { execFileSync } from 'child_process';
import * as vscode from 'vscode';

// Structural view of the provider (the test project cannot import from src/).
interface Provider {
  getChildren(element?: unknown): Thenable<unknown[] | undefined | null> | unknown[];
}
type AnyNode = vscode.TreeItem & { [k: string]: unknown };

const label = (n: vscode.TreeItem): string => (typeof n.label === 'string' ? n.label : n.label?.label ?? '');
const subject = (n: vscode.TreeItem): string => label(n).replace(/^\w+ {2}/, '');
const icon = (n: vscode.TreeItem): string => (n.iconPath as vscode.ThemeIcon).id;

suite('commit history inside a branch', function () {
  this.timeout(60000);
  let tree: Provider;
  const kids = async (n?: unknown): Promise<AnyNode[]> => ((await tree.getChildren(n)) ?? []) as AnyNode[];
  const branch = async (name: string): Promise<AnyNode> => {
    const rows = await kids((await kids()).find((n) => label(n) === 'Local'));
    const nested = await kids(rows.find((n) => n.contextValue === 'folder'));
    return [...rows, ...nested].find((n) => label(n) === name)!;
  };
  const historyOf = async (name: string): Promise<AnyNode> =>
    (await kids(await branch(name))).find((n) => n.contextValue === 'history')!;

  suiteSetup(async () => {
    const ext = vscode.extensions.all.find((e) => e.packageJSON.name === 'junction-for-git')!;
    tree = ((await ext.activate()) as { tree: Provider }).tree;
  });

  test('is the last, collapsed row of a branch and lists every commit', async () => {
    const rows = await kids(await branch('search'));
    assert.deepStrictEqual(rows.map((n) => n.contextValue), ['range-changes', 'commit', 'commit', 'history']);
    assert.strictEqual(label(rows[3]), 'Commit History');
    assert.strictEqual(rows[3].collapsibleState, vscode.TreeItemCollapsibleState.Collapsed);
    const commits = await kids(rows[3]);
    assert.deepStrictEqual(commits.map(subject), ['update readme', 'add search', 'initial']);
    assert.deepStrictEqual(commits.map(icon), ['arrow-circle-up', 'arrow-circle-up', 'git-commit']);
    assert.ok(String(commits[0].description).startsWith('feature/search · '));
    // The same commit is listed twice under the branch, so its rows need different ids.
    assert.notStrictEqual(commits[0].id, rows[1].id);
  });

  test('is there for the base branch and for remote branches too', async () => {
    assert.strictEqual(subject((await kids(await historyOf('develop'))).at(-1)!), 'initial');
    const remote = (await kids()).find((n) => label(n) === 'Remote: origin');
    const develop = (await kids(remote)).find((n) => label(n) === 'develop')!;
    assert.strictEqual(develop.collapsibleState, vscode.TreeItemCollapsibleState.Collapsed);
    const history = (await kids(develop)).find((n) => n.contextValue === 'history');
    assert.strictEqual(subject((await kids(history)).at(-1)!), 'initial');
  });

  test('a commit has the commit menus and lists its files, which open a diff', async () => {
    const commit = (await kids(await historyOf('search')))[1];
    assert.strictEqual(commit.contextValue, 'commit');
    const files = await kids(commit);
    assert.deepStrictEqual(files.map(label), ['search.txt']);
    assert.strictEqual(files[0].command?.command, 'junction.openFileDiff');
  });

  test('shows 10 commits at first, and 10 more after Load more', async () => {
    const root = process.env.JUNCTION_TEST_WORKSPACE as string;
    const git = (...args: string[]): string => execFileSync('git', args, { cwd: root, stdio: 'pipe' }).toString().trim();
    let tip = git('rev-parse', 'HEAD');
    for (let i = 0; i < 25; i++) {
      tip = git('-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit-tree', `${tip}^{tree}`, '-p', tip, '-m', `c${i}`);
    }
    git('branch', 'long', tip);
    try {
      const start = Date.now();
      while (!(await branch('long'))) {
        assert.ok(Date.now() - start < 20000, 'timed out');
        await vscode.commands.executeCommand('junction.refresh');
        await new Promise((r) => setTimeout(r, 400));
      }
      const rows = await kids(await historyOf('long'));
      assert.strictEqual(rows.length, 11);
      assert.strictEqual(rows[10].contextValue, 'more');
      await vscode.commands.executeCommand(rows[10].command!.command, ...(rows[10].command!.arguments ?? []));
      const more = await kids(await historyOf('long'));
      assert.strictEqual(more.filter((n) => n.contextValue === 'commit').length, 20);
      assert.strictEqual(more[20].contextValue, 'more');
    } finally {
      git('branch', '-D', 'long');
    }
  });

  test('loads more commits a page at a time', async () => {
    const config = vscode.workspace.getConfiguration('junction');
    await config.update('commitLimit', 1, vscode.ConfigurationTarget.Global);
    try {
      const rows = await kids(await historyOf('search'));
      assert.deepStrictEqual(rows.map((n) => n.contextValue), ['commit', 'more']);
      await vscode.commands.executeCommand(rows[1].command!.command, ...(rows[1].command!.arguments ?? []));
      assert.strictEqual((await kids(await historyOf('search'))).length, 3);
    } finally {
      await config.update('commitLimit', undefined, vscode.ConfigurationTarget.Global);
    }
  });
});
