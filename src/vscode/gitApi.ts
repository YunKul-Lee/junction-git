import * as vscode from 'vscode';
import { createGit } from '../git/gitCli';
import { Git } from '../git/types';
import { countDistinct } from '../model/changeBadge';

/** The subset of the built-in vscode.git extension API (v1) that Junction uses. */
interface GitChange {
  readonly uri: vscode.Uri;
}
interface GitRepository {
  readonly rootUri: vscode.Uri;
  readonly state: {
    readonly onDidChange: vscode.Event<void>;
    readonly mergeChanges: GitChange[];
    readonly indexChanges: GitChange[];
    readonly workingTreeChanges: GitChange[];
    /** Filled only with `git.untrackedChanges: separate`; missing in VS Code 1.88. */
    readonly untrackedChanges?: GitChange[];
  };
}
interface GitApi {
  readonly git: { readonly path: string };
  readonly state: 'uninitialized' | 'initialized';
  readonly onDidChangeState: vscode.Event<'uninitialized' | 'initialized'>;
  readonly repositories: GitRepository[];
  readonly onDidOpenRepository: vscode.Event<GitRepository>;
  readonly onDidCloseRepository: vscode.Event<GitRepository>;
  toGitUri(uri: vscode.Uri, ref: string): vscode.Uri;
}
interface GitExtension {
  getAPI(version: 1): GitApi;
}

export interface RepoHandle {
  root: vscode.Uri;
  git: Git;
  onDidChange: vscode.Event<void>;
  /** Files that are not committed yet, new files included. */
  uncommittedCount(): number;
  toGitUri(uri: vscode.Uri, ref: string): vscode.Uri;
}

export interface GitConnection extends vscode.Disposable {
  repos(): RepoHandle[];
  onDidChangeRepos: vscode.Event<void>;
  /** Any open repository changed. */
  onDidChangeStatus: vscode.Event<void>;
}

export async function connectGitApi(log: (l: string) => void): Promise<GitConnection> {
  const ext = vscode.extensions.getExtension<GitExtension>('vscode.git');
  if (!ext) {
    throw new Error(vscode.l10n.t('The built-in Git extension (vscode.git) is not available.'));
  }
  const exports = ext.isActive ? ext.exports : await ext.activate();
  const api = exports.getAPI(1);

  const reposChanged = new vscode.EventEmitter<void>();
  const statusChanged = new vscode.EventEmitter<void>();
  const handles = new Map<string, { handle: RepoHandle; emitter: vscode.EventEmitter<void>; sub: vscode.Disposable }>();

  const handleFor = (repo: GitRepository): RepoHandle => {
    const key = repo.rootUri.fsPath;
    let entry = handles.get(key);
    if (!entry) {
      const emitter = new vscode.EventEmitter<void>();
      const sub = repo.state.onDidChange(() => {
        emitter.fire();
        statusChanged.fire();
      });
      const handle: RepoHandle = {
        root: repo.rootUri,
        git: createGit(api.git.path, key, log),
        onDidChange: emitter.event,
        uncommittedCount: () => {
          const { mergeChanges, indexChanges, workingTreeChanges, untrackedChanges = [] } = repo.state;
          return countDistinct(
            [mergeChanges, indexChanges, workingTreeChanges, untrackedChanges].map((l) => l.map((c) => c.uri.fsPath)),
          );
        },
        toGitUri: (uri, ref) => api.toGitUri(uri, ref),
      };
      entry = { handle, emitter, sub };
      handles.set(key, entry);
    }
    return entry.handle;
  };

  const subs: vscode.Disposable[] = [
    api.onDidOpenRepository(() => reposChanged.fire()),
    api.onDidCloseRepository((repo) => {
      const entry = handles.get(repo.rootUri.fsPath);
      entry?.sub.dispose();
      entry?.emitter.dispose();
      handles.delete(repo.rootUri.fsPath);
      reposChanged.fire();
    }),
    api.onDidChangeState(() => reposChanged.fire()),
    reposChanged,
    statusChanged,
  ];

  return {
    repos: () => api.repositories.map(handleFor),
    onDidChangeRepos: reposChanged.event,
    onDidChangeStatus: statusChanged.event,
    dispose: () => {
      subs.forEach((s) => s.dispose());
      handles.forEach((e) => {
        e.sub.dispose();
        e.emitter.dispose();
      });
      handles.clear();
    },
  };
}
