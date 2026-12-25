import * as path from 'path';
import * as vscode from 'vscode';
import { registerCommands } from './commands/register';
import { changeBadge } from './model/changeBadge';
import { BranchTreeProvider } from './views/branchTree';
import { openExternalUrl } from './vscode/externalUri';
import { connectGitApi } from './vscode/gitApi';
import { headDecorations } from './vscode/headDecoration';
import { updateHasPullRequestContext } from './vscode/prContext';

/** Exposed for the extension tests (the test project cannot import from src/). */
interface TestApi {
  tree: BranchTreeProvider;
  openExternalUrl: typeof openExternalUrl;
  badge(): vscode.ViewBadge | undefined;
}

export async function activate(ctx: vscode.ExtensionContext): Promise<TestApi> {
  const output = vscode.window.createOutputChannel('Junction');
  const log = (line: string): void => output.appendLine(line);
  const conn = await connectGitApi(log);
  const tree = new BranchTreeProvider(conn, log);
  const treeView = vscode.window.createTreeView('junction.branches', { treeDataProvider: tree });

  const onFilter = (text: string | undefined): void => {
    treeView.message = text ? vscode.l10n.t('Filter: "{0}"', text) : undefined;
    void vscode.commands.executeCommand('setContext', 'junction.filterActive', !!text);
  };

  const updateBadge = (): void => {
    const badge = changeBadge(conn.repos().map((r) => ({ name: path.basename(r.root.fsPath), count: r.uncommittedCount() })));
    treeView.badge = badge && {
      value: badge.value,
      tooltip: [vscode.l10n.t('{0} uncommitted files', badge.value), ...badge.breakdown].join('\n'),
    };
  };
  updateBadge();

  ctx.subscriptions.push(
    conn.onDidChangeRepos(updateBadge),
    conn.onDidChangeStatus(updateBadge),
    vscode.window.registerFileDecorationProvider(headDecorations),
    output,
    conn,
    tree,
    treeView,
    tree.onDidChangeFilter(onFilter),
    tree.onDidLoadSnapshots(() => void updateHasPullRequestContext(tree)),
    vscode.window.onDidChangeWindowState((s) => {
      if (s.focused) {
        tree.refresh();
      }
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('junction.pullRequest.servers')) {
        void updateHasPullRequestContext(tree);
      }
      if (e.affectsConfiguration('junction')) {
        // Settings such as sorting or grouping change the rendering without changing any snapshot.
        tree.refresh(undefined, { force: true });
      }
    }),
  );
  registerCommands(ctx, { tree, conn, output });
  return { tree, openExternalUrl, badge: () => treeView.badge };
}

export function deactivate(): void {}
