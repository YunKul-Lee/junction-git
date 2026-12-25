import * as assert from 'assert';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

const workspace = process.env.JUNCTION_TEST_WORKSPACE as string;
const env = { ...process.env, GIT_CONFIG_GLOBAL: path.join(workspace, '..', 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
const git = (...args: string[]): string => execFileSync('git', args, { cwd: workspace, env }).toString().trim();

suite('change count badge', function () {
  this.timeout(60000);
  let badge: () => vscode.ViewBadge | undefined;

  /** The Git extension only refreshes by itself in a focused window, so ask it to. */
  async function expectBadge(value: number | undefined): Promise<void> {
    const start = Date.now();
    while (badge()?.value !== value) {
      if (Date.now() - start > 20000) {
        assert.strictEqual(badge()?.value, value);
      }
      await vscode.commands.executeCommand('git.refresh');
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  suiteSetup(async () => {
    const ext = vscode.extensions.all.find((e) => e.packageJSON.name === 'junction-for-git')!;
    badge = ((await ext.activate()) as { badge: () => vscode.ViewBadge | undefined }).badge;
  });

  test('counts uncommitted files, new ones included, and hides at zero', async () => {
    const readme = path.join(workspace, 'README.md');
    const added = path.join(workspace, 'new file.txt');
    await expectBadge(undefined);
    try {
      fs.writeFileSync(readme, 'staged\n');
      git('add', 'README.md');
      fs.writeFileSync(readme, 'staged, then edited\n');
      fs.writeFileSync(added, 'new\n');
      await expectBadge(2);
      assert.strictEqual(badge()?.tooltip, '2 uncommitted files');
    } finally {
      fs.rmSync(added, { force: true });
      git('reset', '--hard');
    }
    await expectBadge(undefined);
  });
});
