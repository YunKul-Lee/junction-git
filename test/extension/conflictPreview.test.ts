import * as assert from 'assert';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

// Structural view of the provider (the test project cannot import from src/).
interface Provider {
  getChildren(element?: unknown): Thenable<unknown[] | undefined | null> | unknown[];
}
type AnyNode = vscode.TreeItem & { [k: string]: unknown };

const root = process.env.JUNCTION_TEST_WORKSPACE as string;
const label = (n: vscode.TreeItem): string => (typeof n.label === 'string' ? n.label : n.label?.label ?? '');
const git = (...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd: root, stdio: 'pipe' })
    .toString()
    .trim();

suite('expected conflicts on the current branch', function () {
  this.timeout(60000);
  let tree: Provider;
  const kids = async (n?: unknown): Promise<AnyNode[]> => ((await tree.getChildren(n)) ?? []) as AnyNode[];
  const head = async (): Promise<AnyNode> =>
    (await kids((await kids()).find((n) => label(n) === 'Local'))).find((n) => n.contextValue === 'branch-local-head')!;
  const flagged = async (): Promise<boolean> => String((await head()).description).includes('⚠ 1 may conflict');

  async function waitFor(want: boolean): Promise<void> {
    const start = Date.now();
    await vscode.commands.executeCommand('junction.refresh');
    while ((await flagged()) !== want) {
      assert.ok(Date.now() - start < 20000, 'timed out');
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  suiteSetup(async () => {
    const ext = vscode.extensions.all.find((e) => e.packageJSON.name === 'junction-for-git')!;
    tree = ((await ext.activate()) as { tree: Provider }).tree;
  });

  test('shows the count and the files, and drops them when the conflict is gone', async () => {
    const start = git('rev-parse', 'HEAD');
    const base = git('rev-parse', 'origin/develop');
    const readme = path.join(root, 'README.md');
    try {
      fs.writeFileSync(readme, 'theirs\n');
      git('commit', '-am', 'theirs');
      git('update-ref', 'refs/remotes/origin/develop', 'HEAD');
      git('reset', '--hard', start);
      fs.writeFileSync(readme, 'mine\n');
      git('commit', '-am', 'mine');
      await waitFor(true);

      const row = (await kids(await head()))[0];
      assert.strictEqual(row.contextValue, 'conflict-preview');
      assert.strictEqual(label(row), 'Expected conflicts with origin/develop');
      const files = await kids(row);
      assert.deepStrictEqual(files.map(label), ['README.md']);
      await vscode.commands.executeCommand(files[0].command!.command, ...(files[0].command!.arguments ?? []));
      const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input as vscode.TabInputTextDiff;
      const text = async (u: vscode.Uri): Promise<string> => (await vscode.workspace.openTextDocument(u)).getText();
      assert.deepStrictEqual([await text(input.original), await text(input.modified)], ['theirs\n', 'mine\n']);
    } finally {
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      git('update-ref', 'refs/remotes/origin/develop', base);
      git('reset', '--hard', start);
    }
    await waitFor(false);
    assert.ok((await kids(await head())).every((n) => n.contextValue !== 'conflict-preview'));
  });
});
