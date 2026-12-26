import * as assert from 'assert';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

// Structural view of BranchTreeProvider (the test project cannot import from src/).
interface BranchTreeProvider {
  getChildren(element?: unknown): Thenable<unknown[] | undefined | null> | unknown[];
  setFilter(text: string | undefined): void;
  showCompare(root: vscode.Uri, a: string, b: string): void;
  clearCompare(): void;
  snapshot(root: vscode.Uri): unknown;
  getFilter(): string | undefined;
}

type AnyNode = vscode.TreeItem & { [k: string]: unknown };

const workspace = process.env.JUNCTION_TEST_WORKSPACE as string;
let tree: BranchTreeProvider;

const label = (n: vscode.TreeItem): string => (typeof n.label === 'string' ? n.label : n.label?.label ?? '');
const kids = async (n?: unknown): Promise<AnyNode[]> =>
  ((await tree.getChildren(n)) ?? []) as unknown as AnyNode[];

async function until<T>(fn: () => Promise<T | undefined | false> | T | undefined | false, ms = 20000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = await fn();
    if (v) {
      return v;
    }
    if (Date.now() - start > ms) {
      throw new Error('timed out');
    }
    await new Promise((r) => setTimeout(r, 100));
  }
}

async function local(): Promise<AnyNode> {
  return (await kids()).find((n) => label(n) === 'Local') as AnyNode;
}

suite('branch tree', function () {
  this.timeout(60000);

  suiteSetup(async () => {
    const ext = vscode.extensions.all.find((e) => e.packageJSON.name === 'junction-for-git')!;
    const api = (await ext.activate()) as { tree: BranchTreeProvider };
    tree = api.tree;
    await until(async () => (await kids()).length > 0);
    await until(() => tree.snapshot(vscode.Uri.file(workspace)));
  });

  teardown(() => {
    tree.setFilter(undefined);
    tree.clearCompare();
  });

  test('root shows Local and Remote: origin', async () => {
    assert.deepStrictEqual((await kids()).map(label), ['Local', 'Remote: origin']);
  });

  test('current branch is head and feature/ folder exists', async () => {
    const children = await kids(await local());
    const head = children.find((n) => n.contextValue === 'branch-local-head');
    assert.strictEqual(label(head!), 'topic');
    const folder = children.find((n) => n.contextValue === 'folder');
    assert.strictEqual(label(folder!), 'feature');
  });

  test('the current branch stands out by icon, color and text', async () => {
    const children = await kids(await local());
    const icon = (n?: AnyNode): vscode.ThemeIcon => n!.iconPath as vscode.ThemeIcon;
    const head = children.find((n) => label(n) === 'topic');
    assert.strictEqual(icon(head).id, 'pass-filled');
    assert.strictEqual((icon(head).color as unknown as { id: string } | undefined)?.id, 'charts.green');
    assert.strictEqual(head!.resourceUri?.scheme, 'junction-head');
    assert.strictEqual(head!.description, 'current');
    const other = children.find((n) => label(n) === 'develop');
    assert.strictEqual(icon(other).color, undefined);
    assert.strictEqual(other!.resourceUri, undefined);
  });

  async function searchNode(): Promise<AnyNode> {
    const folder = (await kids(await local())).find((n) => n.contextValue === 'folder')!;
    return (await kids(folder)).find((n) => label(n) === 'search')!;
  }

  test('feature/search children: range node, 2 commits, then the history', async () => {
    const c = await kids(await searchNode());
    assert.strictEqual(c[0].contextValue, 'range-changes');
    assert.deepStrictEqual(
      c.slice(1).map((n) => n.contextValue),
      ['commit', 'commit', 'history'],
    );
  });

  test('commit files open a diff', async () => {
    const commits = (await kids(await searchNode())).filter((n) => n.contextValue === 'commit');
    const files = await kids(commits[0]);
    assert.ok(files.length > 0);
    const cmd = files[0].command!;
    assert.strictEqual(cmd.command, 'junction.openFileDiff');
    await vscode.commands.executeCommand(cmd.command, ...(cmd.arguments ?? []));
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    assert.ok(input instanceof vscode.TabInputTextDiff);
  });

  test('range changes list files', async () => {
    const range = (await kids(await searchNode()))[0];
    const files = await kids(range);
    assert.deepStrictEqual(files.map(label).sort(), ['README.md', 'search.txt']);
  });

  test('filter narrows to matching branches', async () => {
    tree.setFilter('sea');
    const children = await kids(await local());
    assert.deepStrictEqual(children.map(label), ['feature']);
    // Filtered folders are force-expanded under a distinct id (VS Code ignores new state for a known id).
    assert.strictEqual(children[0].collapsibleState, vscode.TreeItemCollapsibleState.Expanded);
    assert.ok(String(children[0].id).endsWith(':filtered'));
    assert.strictEqual(tree.getFilter(), 'sea');
    assert.deepStrictEqual((await kids(children[0])).map(label), ['search']);
  });

  test('new branch appears after checkout -b', async () => {
    const env = { ...process.env, GIT_CONFIG_GLOBAL: path.join(workspace, '..', 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
    execFileSync('git', ['checkout', '-b', 'x'], { cwd: workspace, env });
    // UX target is 1s, but vscode.git is outside our control: it waits up to 5s between status reads,
    // and until the window has focus. So this checks that the branch appears, not how fast.
    await until(async () => (await kids(await local())).some((n) => label(n) === 'x'));
  });

  test('marks a branch open in another folder', async () => {
    const env = { ...process.env, GIT_CONFIG_GLOBAL: path.join(workspace, '..', 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
    const git = (...args: string[]): unknown => execFileSync('git', args, { cwd: workspace, env, stdio: 'pipe' });
    const dir = path.join(fs.realpathSync(path.join(workspace, '..')), 'side');
    const node = (text: string): Promise<AnyNode> =>
      until(async () => {
        const n = (await kids(await local())).find((k) => label(k) === 'side');
        return n && String(n.description).includes(text) ? n : undefined;
      });
    git('worktree', 'add', '-b', 'side', dir, 'develop');
    try {
      await vscode.commands.executeCommand('junction.refresh');
      const n = await node('other worktree');
      assert.strictEqual(n.contextValue, 'branch-local-worktree');
      assert.strictEqual((n.iconPath as vscode.ThemeIcon).id, 'multiple-windows');
      assert.ok((n.tooltip as vscode.MarkdownString).value.includes('side'));
      assert.ok((n.tooltip as vscode.MarkdownString).value.includes('Worktree:'));

      fs.rmSync(dir, { recursive: true });
      await vscode.commands.executeCommand('junction.refresh');
      await node('worktree folder missing');
      await vscode.commands.executeCommand('junction.removeWorktree', n);
      await until(async () => (await kids(await local())).find((k) => label(k) === 'side')?.contextValue === 'branch-local');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      git('worktree', 'prune');
      git('branch', '-D', 'side');
    }
  });

  test('compare node is first at root', async () => {
    tree.showCompare(vscode.Uri.file(workspace), 'develop', 'feature/search');
    const root = await kids();
    assert.strictEqual(root[0].contextValue, 'compare');
    const sides = await kids(root[0]);
    assert.deepStrictEqual(sides.map((n) => n.contextValue), ['compare-side', 'compare-side']);
  });
});

suite('in-progress status node', function () {
  this.timeout(60000);
  const env = { ...process.env, GIT_CONFIG_GLOBAL: path.join(workspace, '..', 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
  const git = (...args: string[]): string => execFileSync('git', args, { cwd: workspace, env, stdio: 'pipe' }).toString().trim();

  suiteSetup(async () => {
    const ext = vscode.extensions.all.find((e) => e.packageJSON.name === 'junction-for-git')!;
    tree = ((await ext.activate()) as { tree: BranchTreeProvider }).tree;
    await until(() => tree.snapshot(vscode.Uri.file(workspace)));
  });

  test('a conflicted merge shows status-merge as the first root node', async () => {
    const start = git('rev-parse', '--abbrev-ref', 'HEAD');
    // topic and feature/search both change README.md differently.
    git('switch', 'topic');
    fs.writeFileSync(path.join(workspace, 'README.md'), 'topic side\n');
    git('commit', '-am', 'topic readme');
    try {
      assert.throws(() => git('merge', '--no-edit', 'feature/search'));
      await vscode.commands.executeCommand('junction.refresh');
      const first = await until(async () => {
        const n = (await kids())[0];
        return n?.contextValue === 'status-merge' ? n : undefined;
      });
      assert.strictEqual(label(first), 'Merge in progress');
    } finally {
      try {
        git('merge', '--abort');
      } catch {
        // not merging
      }
      git('reset', '--hard', 'HEAD~1');
      git('switch', start);
      await vscode.commands.executeCommand('junction.refresh');
    }
  });
});
