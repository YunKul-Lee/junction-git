import * as path from 'path';
import * as vscode from 'vscode';
import { BranchRef, ChangeStatus, Commit, ConflictFile, FileChange, HistoryEntry, TagRef, Worktree } from '../git/types';
import { headColor, headUri } from '../vscode/headDecoration';
import { BranchBadges, describeBranch, TreeEntry } from '../model/tree';
import { RepoSnapshot } from '../model/repoModel';
import { openElsewhere } from '../model/worktrees';
import { RepoHandle } from '../vscode/gitApi';

const { Collapsed, Expanded, None } = vscode.TreeItemCollapsibleState;

export interface DiffArgs {
  root: vscode.Uri;
  left?: string;
  right?: string;
  path: string;
  oldPath?: string;
}

export function relativeTime(unixSeconds: number): string {
  const diff = unixSeconds - Date.now() / 1000;
  const units: [Intl.RelativeTimeFormatUnit, number][] = [
    ['year', 31536000],
    ['month', 2592000],
    ['week', 604800],
    ['day', 86400],
    ['hour', 3600],
    ['minute', 60],
  ];
  const rtf = new Intl.RelativeTimeFormat(vscode.env.language, { numeric: 'auto' });
  for (const [unit, secs] of units) {
    if (Math.abs(diff) >= secs) {
      return rtf.format(Math.round(diff / secs), unit);
    }
  }
  return rtf.format(Math.round(diff), 'second');
}

const key = (repo: RepoHandle): string => repo.root.fsPath;

export class RepoNode extends vscode.TreeItem {
  constructor(readonly repo: RepoHandle) {
    super(path.basename(repo.root.fsPath), Expanded);
    this.id = `repo:${key(repo)}`;
    this.contextValue = 'repo';
    this.iconPath = new vscode.ThemeIcon('repo');
  }
}

export class SectionNode extends vscode.TreeItem {
  constructor(
    readonly repo: RepoHandle,
    readonly snap: RepoSnapshot,
    readonly remote: string | undefined,
    expanded: boolean,
  ) {
    super(remote === undefined ? vscode.l10n.t('Local') : vscode.l10n.t('Remote: {0}', remote), expanded ? Expanded : Collapsed);
    this.id = `section:${key(repo)}:${remote ?? ''}`;
    this.contextValue = remote === undefined ? 'section-local' : 'section-remote';
  }
}

export class FolderNode extends vscode.TreeItem {
  constructor(
    readonly repo: RepoHandle,
    readonly snap: RepoSnapshot,
    readonly section: SectionNode,
    readonly entry: Extract<TreeEntry, { type: 'folder' }>,
    expanded: boolean,
  ) {
    super(entry.name, expanded ? Expanded : Collapsed);
    // VS Code keeps saved expand state per id and ignores a new collapsibleState,
    // so filtered (force-expanded) folders get their own ids.
    this.id = `folder:${section.id}:${entry.path}${expanded ? ':filtered' : ''}`;
    this.contextValue = 'folder';
    this.iconPath = vscode.ThemeIcon.Folder;
  }
}

export class BranchNode extends vscode.TreeItem {
  readonly commitsKey: string;
  constructor(
    readonly repo: RepoHandle,
    readonly snap: RepoSnapshot,
    readonly branch: BranchRef,
    label: string,
    /** Files expected to conflict with the base branch. */
    conflicts = 0,
  ) {
    super(label, Collapsed);
    this.id = `branch:${key(repo)}:${branch.kind}:${branch.name}`;
    this.commitsKey = this.id;
    const base = snap.base;
    const isBase = !!base && (branch.name === base.local || branch.name === base.remoteRef);
    const merged = branch.kind === 'local' && snap.merged.has(branch.name);
    if (branch.kind === 'remote') {
      this.contextValue = 'branch-remote';
    } else if (branch.isHead) {
      this.contextValue = 'branch-local-head';
    } else if (merged) {
      this.contextValue = 'branch-local-merged';
    } else {
      this.contextValue = 'branch-local';
    }
    const elsewhere = branch.kind === 'local' ? openElsewhere(snap, branch.name) : undefined;
    if (elsewhere && !elsewhere.isMain && !elsewhere.busy) {
      this.contextValue += '-worktree';
    }
    const description = localizedDescription(branch, {
      aheadOfBase: snap.aheadOfBase.get(branch.name),
      merged,
      isBase,
    });
    if (branch.isHead) {
      this.iconPath = new vscode.ThemeIcon('pass-filled', headColor());
      this.resourceUri = headUri(branch.name);
      // Said in words too, for people who cannot tell the color apart.
      const warning = conflicts > 0 ? vscode.l10n.t('⚠ {0} may conflict', conflicts) : '';
      this.description = [vscode.l10n.t('current'), description, warning].filter(Boolean).join(' · ');
    } else {
      this.iconPath = new vscode.ThemeIcon(elsewhere ? 'multiple-windows' : merged ? 'check' : 'git-branch');
      const place = !elsewhere ? '' : elsewhere.missing ? vscode.l10n.t('worktree folder missing') : vscode.l10n.t('other worktree');
      this.description = [description, place].filter(Boolean).join(' · ');
    }
    this.tooltip = tooltipFor(branch, elsewhere);
  }
}

/** `describeBranch` with its English tokens translated. */
export function localizedDescription(b: BranchRef, badges: BranchBadges): string {
  return describeBranch(b, badges)
    .replace('✓ merged', vscode.l10n.t('✓ merged'))
    .replace('(remote deleted)', vscode.l10n.t('(remote deleted)'));
}

function tooltipFor(b: BranchRef, elsewhere?: Worktree): vscode.MarkdownString {
  const md = new vscode.MarkdownString(undefined, true);
  md.appendMarkdown(`**${escapeMd(b.name)}**\n\n`);
  md.appendText(`${b.subject} (${relativeTime(b.committerTime)})`);
  if (elsewhere) {
    md.appendMarkdown('\n\n');
    md.appendText(vscode.l10n.t('Worktree: {0}', elsewhere.path));
  }
  if (b.upstream) {
    md.appendMarkdown('\n\n');
    md.appendText(vscode.l10n.t('Upstream: {0}', b.upstream));
    md.appendMarkdown('\n\n');
    md.appendText(vscode.l10n.t('Ahead {0}, behind {1}', b.ahead, b.behind));
  }
  return md;
}

const escapeMd = (s: string): string => s.replace(/([\\`*_{}[\]()#+\-.!<>|])/g, '\\$1');

/** Commits whose merge was tried out: `ours` is the current branch, `theirs` the base branch. */
export interface ConflictPreview {
  ours: string;
  theirs: string;
  paths: string[];
}

export class ConflictPreviewNode extends vscode.TreeItem {
  constructor(
    readonly repo: RepoHandle,
    readonly preview: ConflictPreview,
    baseRef: string,
    parentId: string,
  ) {
    super(vscode.l10n.t('Expected conflicts with {0}', baseRef), Collapsed);
    this.id = `${parentId}/conflicts`;
    this.contextValue = 'conflict-preview';
    this.iconPath = new vscode.ThemeIcon('warning', new vscode.ThemeColor('list.warningForeground'));
    this.tooltip = vscode.l10n.t('Based on commits and the last fetch; uncommitted changes are not included.');
  }
}

export class RangeChangesNode extends vscode.TreeItem {
  constructor(
    readonly repo: RepoHandle,
    readonly baseRef: string,
    readonly tip: BranchRef,
    parentId: string,
  ) {
    super(vscode.l10n.t('All changes vs {0}', baseRef), Collapsed);
    this.id = `${parentId}/range`;
    this.contextValue = 'range-changes';
    this.iconPath = new vscode.ThemeIcon('diff-multiple');
  }
}

export class CommitNode extends vscode.TreeItem {
  constructor(
    readonly repo: RepoHandle,
    readonly commit: Commit,
    parentId: string,
  ) {
    super(`${commit.shortHash}  ${commit.subject}`, Collapsed);
    this.id = `${parentId}/commit:${commit.hash}`;
    this.contextValue = 'commit';
    this.description = relativeTime(commit.time);
    this.iconPath = new vscode.ThemeIcon('git-commit');
    this.tooltip = `${commit.shortHash} ${commit.subject}\n${commit.author}`;
  }
}

/** The tags of a repository; `tags` are the ones that pass the filter. */
export class TagsNode extends vscode.TreeItem {
  readonly commitsKey: string;
  constructor(
    readonly repo: RepoHandle,
    readonly tags: TagRef[],
    filtered: boolean,
  ) {
    super(vscode.l10n.t('Tags'), filtered ? Expanded : Collapsed);
    // A separate id when force-expanded, as for FolderNode.
    this.id = `tags:${key(repo)}${filtered ? ':filtered' : ''}`;
    this.commitsKey = this.id;
    this.contextValue = 'section-tags';
  }
}

export class TagNode extends vscode.TreeItem {
  readonly commitsKey: string;
  constructor(
    readonly repo: RepoHandle,
    readonly tag: TagRef,
  ) {
    super(tag.name, Collapsed);
    this.id = `tag:${key(repo)}:${tag.name}`;
    this.commitsKey = this.id;
    this.contextValue = 'tag';
    this.iconPath = new vscode.ThemeIcon('tag');
    this.description = relativeTime(tag.time);
    this.tooltip = `${tag.name}\n${tag.hash.slice(0, 7)}`;
    if (tag.isHead) {
      this.iconPath = new vscode.ThemeIcon('pass-filled', headColor());
      this.resourceUri = headUri(`refs/tags/${tag.name}`);
      this.description = `${vscode.l10n.t('current')} · ${this.description}`;
    }
  }
}

/** A ref as people write it: compare takes full tag names, since a branch may have the same name. */
const displayRef = (ref: string): string => ref.replace(/^refs\/tags\//, '');

/** Every commit of a branch, back to the first one. */
export class HistoryNode extends vscode.TreeItem {
  readonly commitsKey: string;
  constructor(
    readonly repo: RepoHandle,
    readonly branch: BranchRef,
    parentId: string,
  ) {
    super(vscode.l10n.t('Commit History'), Collapsed);
    this.id = `${parentId}/history`;
    this.commitsKey = this.id;
    this.contextValue = 'history';
    this.iconPath = new vscode.ThemeIcon('history');
  }
}

export class HistoryCommitNode extends CommitNode {
  constructor(repo: RepoHandle, entry: HistoryEntry, parentId: string) {
    super(repo, entry.commit, parentId);
    this.description = [entry.refs.join(', '), relativeTime(entry.commit.time)].filter(Boolean).join(' · ');
    if (!entry.pushed) {
      this.iconPath = new vscode.ThemeIcon('arrow-circle-up', new vscode.ThemeColor('charts.orange'));
      this.tooltip = `${String(this.tooltip)}\n${vscode.l10n.t('Not pushed yet')}`;
    }
  }
}

export class FileNode extends vscode.TreeItem {
  constructor(
    repo: RepoHandle,
    change: FileChange,
    refs: { left?: string; right?: string },
    parentId: string,
  ) {
    super(path.posix.basename(change.path), None);
    this.id = `${parentId}/file:${change.path}`;
    this.contextValue = 'file';
    this.resourceUri = vscode.Uri.from({ scheme: 'junction-file', path: `/${change.path}` });
    this.iconPath = vscode.ThemeIcon.File;
    const dir = path.posix.dirname(change.path);
    this.description = `${statusLetter(change.status)}${dir === '.' ? '' : `  ${dir}`}`;
    this.tooltip = change.oldPath ? `${change.oldPath} → ${change.path}` : change.path;
    const args: DiffArgs = {
      root: repo.root,
      left: change.status === 'A' ? undefined : refs.left,
      right: change.status === 'D' ? undefined : refs.right,
      path: change.path,
      oldPath: change.oldPath,
    };
    this.command = { command: 'junction.openFileDiff', title: vscode.l10n.t('Open Diff'), arguments: [args] };
  }
}

export class ConflictFileNode extends FileNode {
  constructor(repo: RepoHandle, file: ConflictFile, preview: ConflictPreview, parentId: string) {
    super(repo, file.change ?? { status: 'M', path: file.path }, { left: preview.theirs, right: preview.ours }, parentId);
    // Both names of a renamed file may be listed, so the row goes by the conflict's own path.
    this.label = path.posix.basename(file.path);
    this.id = `${parentId}/file:${file.path}`;
    this.resourceUri = vscode.Uri.from({ scheme: 'junction-file', path: `/${file.path}` });
    const dir = path.posix.dirname(file.path);
    this.description = dir === '.' ? undefined : dir;
    if (!file.change) {
      this.command = undefined;
    }
  }
}

const statusLetter = (s: ChangeStatus): string => s;

export class MoreNode extends vscode.TreeItem {
  constructor(
    readonly parent: Node,
    readonly moreKey: string,
  ) {
    super(vscode.l10n.t('Load more…'), None);
    this.id = `${moreKey}/more`;
    this.contextValue = 'more';
    this.command = { command: 'junction.loadMore', title: vscode.l10n.t('Load more…'), arguments: [this] };
  }
}

export class CompareNode extends vscode.TreeItem {
  constructor(
    readonly repo: RepoHandle,
    readonly a: string,
    readonly b: string,
  ) {
    super(vscode.l10n.t('Compare: {0} ↔ {1}', displayRef(a), displayRef(b)), Expanded);
    this.id = `compare:${key(repo)}:${a}:${b}`;
    this.contextValue = 'compare';
    this.iconPath = new vscode.ThemeIcon('git-compare');
  }
}

export class CompareSideNode extends vscode.TreeItem {
  readonly commitsKey: string;
  constructor(
    readonly repo: RepoHandle,
    /** Commits reachable from `only` but not from `other`. */
    readonly only: string,
    readonly other: string,
    parentId: string,
  ) {
    super(vscode.l10n.t('Only in {0}', displayRef(only)), Expanded);
    this.id = `${parentId}/side:${only}`;
    this.commitsKey = this.id;
    this.contextValue = 'compare-side';
  }
}

export class StatusNode extends vscode.TreeItem {
  constructor(
    readonly repo: RepoHandle,
    kind: 'rebase' | 'merge',
    label: string,
    id: string,
  ) {
    super(label, None);
    this.id = id;
    this.contextValue = kind === 'rebase' ? 'status-rebase' : 'status-merge';
    this.iconPath = new vscode.ThemeIcon('warning');
  }
}

export class ErrorNode extends vscode.TreeItem {
  constructor(message: string, id: string) {
    super(message, None);
    this.id = id;
    this.contextValue = 'error';
    this.iconPath = new vscode.ThemeIcon('error');
  }
}

export type Node =
  | RepoNode
  | SectionNode
  | FolderNode
  | BranchNode
  | ConflictPreviewNode
  | RangeChangesNode
  | CommitNode
  | HistoryNode
  | TagsNode
  | TagNode
  | FileNode
  | MoreNode
  | CompareNode
  | CompareSideNode
  | StatusNode
  | ErrorNode;
