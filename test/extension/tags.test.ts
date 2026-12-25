import * as assert from 'assert';
import { execFileSync } from 'child_process';
import * as vscode from 'vscode';

// Structural view of the provider (the test project cannot import from src/).
interface Provider {
  getChildren(element?: unknown): Thenable<unknown[] | undefined | null> | unknown[];
  setFilter(text: string | undefined): void;
  clearCompare(): void;
}
type AnyNode = vscode.TreeItem & { [k: string]: unknown };

const workspace = process.env.JUNCTION_TEST_WORKSPACE as string;
const git = (...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd: workspace, stdio: 'pipe' }).toString().trim();
const label = (n: vscode.TreeItem): string => (typeof n.label === 'string' ? n.label : n.label?.label ?? '');

suite('tags', function () {
  this.timeout(60000);
  let tree: Provider;
  const names = ['v2', 'v1', ...Array.from({ length: 10 }, (_, i) => `old-${9 - i}`)];
  const kids = async (n?: unknown): Promise<AnyNode[]> => ((await tree.getChildren(n)) ?? []) as AnyNode[];
  const section = async (): Promise<AnyNode | undefined> => (await kids()).find((n) => n.contextValue === 'section-tags');

  async function until(fn: () => Promise<boolean>): Promise<void> {
    const start = Date.now();
    while (!(await fn())) {
      assert.ok(Date.now() - start < 20000, 'timed out');
      await vscode.commands.executeCommand('junction.refresh');
      await new Promise((r) => setTimeout(r, 400));
    }
  }

  suiteSetup(async () => {
    const ext = vscode.extensions.all.find((e) => e.packageJSON.name === 'junction-for-git')!;
    tree = ((await ext.activate()) as { tree: Provider }).tree;
    tree.clearCompare();
    await until(async () => (await section()) === undefined);
    names.forEach((n, i) =>
      execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'tag', '-a', '-m', n, n, 'feature/search'], {
        cwd: workspace,
        env: { ...process.env, GIT_COMMITTER_DATE: `${1900000000 - i} +0000` },
      }),
    );
    await until(async () => (await section()) !== undefined);
  });
  suiteTeardown(async () => {
    tree.setFilter(undefined);
    tree.clearCompare();
    git('tag', '-d', ...names);
    await until(async () => (await section()) === undefined);
  });

  test('are a collapsed last section, 10 at a time', async () => {
    const root = await kids();
    const last = root[root.length - 1];
    assert.strictEqual(label(last), 'Tags');
    assert.strictEqual(last.collapsibleState, vscode.TreeItemCollapsibleState.Collapsed);
    const rows = await kids(last);
    assert.deepStrictEqual(rows.slice(0, 10).map(label), names.slice(0, 10));
    assert.strictEqual(rows[10].contextValue, 'more');
    await vscode.commands.executeCommand(rows[10].command!.command, ...(rows[10].command!.arguments ?? []));
    assert.deepStrictEqual((await kids(await section())).map(label), names);
  });

  test('a tag lists the commits up to it', async () => {
    const commits = await kids((await kids(await section()))[0]);
    assert.deepStrictEqual(commits.map((n) => label(n).replace(/^\w+ {2}/, '')), ['update readme', 'add search', 'initial']);
    assert.strictEqual(commits[0].contextValue, 'commit');
    assert.ok((await kids(commits[0])).length > 0);
  });

  test('compares with the current branch and copies the name', async () => {
    const v1 = (await kids(await section()))[1];
    await vscode.commands.executeCommand('junction.compareWithCurrent', v1);
    const compare = (await kids()).find((n) => n.contextValue === 'compare')!;
    assert.ok(label(compare).endsWith('↔ v1'), label(compare));
    const sides = await kids(compare);
    assert.ok(sides.some((n) => label(n) === 'Only in v1'));
    await vscode.commands.executeCommand('junction.copyTagName', v1);
    assert.strictEqual(await vscode.env.clipboard.readText(), 'v1');
  });

  test('the filter also finds tags', async () => {
    tree.setFilter('OLD-3');
    const s = await section();
    assert.strictEqual(s!.collapsibleState, vscode.TreeItemCollapsibleState.Expanded);
    assert.deepStrictEqual((await kids(s)).map(label), ['old-3']);
    tree.setFilter('no such name');
    assert.strictEqual(await section(), undefined);
  });
});
