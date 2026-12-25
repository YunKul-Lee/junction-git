import * as vscode from 'vscode';
import { commitFiles, conflictFiles, expectedConflicts, history, logRange, rangeFiles } from '../git/queries';
import { loadSnapshot, RepoSnapshot, sameSnapshot } from '../model/repoModel';
import { buildEntries, TreeEntry } from '../model/tree';
import { GitConnection, RepoHandle } from '../vscode/gitApi';
import { readSettings } from '../vscode/settings';
import {
  BranchNode,
  CommitNode,
  CompareNode,
  CompareSideNode,
  ConflictFileNode,
  ConflictPreview,
  ConflictPreviewNode,
  ErrorNode,
  FileNode,
  FolderNode,
  HistoryCommitNode,
  HistoryNode,
  MoreNode,
  Node,
  RangeChangesNode,
  RepoNode,
  SectionNode,
  StatusNode,
  TagNode,
  TagsNode,
} from './nodes';

/** A row whose children come in pages. */
type PagedNode = BranchNode | HistoryNode | TagsNode | TagNode | CompareSideNode;

type LoadResult = { snap: RepoSnapshot } | { error: string };

const REFRESH_DEBOUNCE_MS = 300;

export class BranchTreeProvider implements vscode.TreeDataProvider<Node>, vscode.Disposable {
  private readonly changeEmitter = new vscode.EventEmitter<Node | undefined>();
  readonly onDidChangeTreeData = this.changeEmitter.event;
  private readonly filterEmitter = new vscode.EventEmitter<string | undefined>();
  readonly onDidChangeFilter = this.filterEmitter.event;
  private readonly loadedEmitter = new vscode.EventEmitter<void>();
  /** Fires whenever a snapshot has been stored (after a refresh or a lazy first load). */
  readonly onDidLoadSnapshots = this.loadedEmitter.event;

  private results = new Map<string, Promise<LoadResult>>();
  private snaps = new Map<string, RepoSnapshot>();
  /** Per repository: the last merge tried out; `paths` is undefined while running or when git cannot tell. */
  private previews = new Map<string, { ours: string; theirs: string; paths?: string[]; abort: AbortController }>();
  private shown = new Map<string, number>();
  private subscribed = new Map<string, vscode.Disposable>();
  private pending = new Set<string>();
  private pendingAll = false;
  /** Re-render even when no snapshot changed (settings that affect rendering, the Refresh button). */
  private pendingForce = false;
  private timer: NodeJS.Timeout | undefined;
  private running: { abort: AbortController; roots: Set<string> | 'all'; force: boolean } | undefined;
  private filter: string | undefined;
  private filterRaw: string | undefined;
  private compare: { root: string; a: string; b: string } | undefined;
  private readonly sub: vscode.Disposable;

  constructor(
    private readonly conn: GitConnection,
    private readonly log: (line: string) => void,
  ) {
    this.sub = conn.onDidChangeRepos(() => {
      this.syncSubscriptions(conn.repos());
      // The set of repos decides the root's shape (one repo inline, several as repo nodes).
      this.refresh(undefined, { force: true });
    });
  }

  dispose(): void {
    clearTimeout(this.timer);
    this.running?.abort.abort();
    this.previews.forEach((p) => p.abort.abort());
    this.sub.dispose();
    this.subscribed.forEach((d) => d.dispose());
    this.changeEmitter.dispose();
    this.filterEmitter.dispose();
    this.loadedEmitter.dispose();
  }

  // ---- public API -------------------------------------------------------

  /** Reloads `root` (or every repo). The tree re-renders only when a snapshot changed, unless `force`. */
  refresh(root?: vscode.Uri, opts?: { force?: boolean }): void {
    if (opts?.force) {
      this.pendingForce = true;
    }
    if (root) {
      this.pending.add(root.fsPath);
    } else {
      this.pendingAll = true;
    }
    if (this.running) {
      // Restart: the aborted run's targets must be covered by the next one.
      this.running.abort.abort();
      if (this.running.force) {
        this.pendingForce = true;
      }
      if (this.running.roots === 'all') {
        this.pendingAll = true;
      } else {
        this.running.roots.forEach((r) => this.pending.add(r));
      }
      this.running = undefined;
    }
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.runRefresh(), REFRESH_DEBOUNCE_MS);
  }

  setFilter(text: string | undefined): void {
    this.filterRaw = text || undefined;
    this.filter = this.filterRaw?.toLowerCase();
    this.filterEmitter.fire(text || undefined);
    this.changeEmitter.fire(undefined);
  }

  getFilter(): string | undefined {
    return this.filterRaw;
  }

  showCompare(root: vscode.Uri, a: string, b: string): void {
    this.compare = { root: root.fsPath, a, b };
    this.changeEmitter.fire(undefined);
  }

  clearCompare(): void {
    this.compare = undefined;
    this.changeEmitter.fire(undefined);
  }

  snapshot(root: vscode.Uri): RepoSnapshot | undefined {
    return this.snaps.get(root.fsPath);
  }

  /** Every currently loaded repository with its snapshot. */
  loadedRepos(): { repo: RepoHandle; snap: RepoSnapshot }[] {
    return this.conn.repos().flatMap((repo) => {
      const snap = this.snaps.get(repo.root.fsPath);
      return snap ? [{ repo, snap }] : [];
    });
  }

  /** Shows `commitLimit` more commits under the node's parent. */
  loadMore(node: MoreNode): void {
    const limit = readSettings(this.repoOf(node.parent)?.root).commitLimit;
    this.shown.set(node.moreKey, (this.shown.get(node.moreKey) ?? limit) + limit);
    this.changeEmitter.fire(node.parent);
  }

  // ---- loading ----------------------------------------------------------

  private async runRefresh(): Promise<void> {
    const all = this.pendingAll;
    const roots = new Set(this.pending);
    const force = this.pendingForce;
    this.pendingAll = false;
    this.pendingForce = false;
    this.pending.clear();
    const abort = new AbortController();
    this.running = { abort, roots: all ? 'all' : roots, force };
    const targets = this.conn.repos().filter((r) => all || roots.has(r.root.fsPath));
    const fresh = await Promise.all(targets.map(async (r) => [r, await this.load(r, abort.signal)] as const));
    if (abort.signal.aborted) {
      return;
    }
    this.running = undefined;
    const live = new Set(this.conn.repos().map((r) => r.root.fsPath));
    let changed = force;
    for (const k of [...this.results.keys()]) {
      if (!live.has(k)) {
        this.results.delete(k);
        this.snaps.delete(k);
        this.previews.get(k)?.abort.abort();
        this.previews.delete(k);
        changed = true;
      }
    }
    for (const [repo, result] of fresh) {
      changed = this.store(repo, result) || changed;
    }
    if (changed) {
      this.changeEmitter.fire(undefined);
    }
  }

  private async load(repo: RepoHandle, signal?: AbortSignal): Promise<LoadResult> {
    try {
      const snap = await loadSnapshot(repo.git, { baseBranch: readSettings(repo.root).baseBranch }, signal);
      return { snap };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (!signal?.aborted) {
        this.log(`Failed to load ${repo.root.fsPath}: ${message}`);
      }
      return { error: message };
    }
  }

  /**
   * Stores a load result and returns whether what the tree shows changed. An unchanged snapshot keeps the
   * stored one; a failed load keeps the last good snapshot (the error is already logged) and shows the
   * error node only when there is none.
   */
  private store(repo: RepoHandle, result: LoadResult): boolean {
    const k = repo.root.fsPath;
    const prev = this.snaps.get(k);
    if ('snap' in result) {
      if (prev && sameSnapshot(prev, result.snap)) {
        this.results.set(k, Promise.resolve({ snap: prev }));
        return false;
      }
      this.results.set(k, Promise.resolve(result));
      this.snaps.set(k, result.snap);
      void this.tryMerge(repo, result.snap);
    } else if (prev) {
      this.results.set(k, Promise.resolve({ snap: prev }));
      return false;
    } else {
      this.results.set(k, Promise.resolve(result));
    }
    this.loadedEmitter.fire();
    return true;
  }

  /** The commits to try to merge: the current branch and the base branch, unless they are the same branch. */
  private mergeSides(snap: RepoSnapshot): { ours: string; theirs: string } | undefined {
    const { base, state } = snap;
    const head = snap.branches.find((b) => b.kind === 'local' && b.isHead);
    if (!base || !head || head.name === base.local || state.merging || state.rebase) {
      return undefined;
    }
    const kind = base.remoteRef ? 'remote' : 'local';
    const theirs = snap.branches.find((b) => b.kind === kind && b.name === base.compareRef);
    return theirs && { ours: head.hash, theirs: theirs.hash };
  }

  /** Looks for conflicts with the base branch after the tree is shown, once per pair of commits. */
  private async tryMerge(repo: RepoHandle, snap: RepoSnapshot): Promise<void> {
    const k = repo.root.fsPath;
    const sides = this.mergeSides(snap);
    const prev = this.previews.get(k);
    if (!sides || (prev?.ours === sides.ours && prev.theirs === sides.theirs)) {
      return;
    }
    prev?.abort.abort();
    const entry = { ...sides, paths: undefined as string[] | undefined, abort: new AbortController() };
    this.previews.set(k, entry);
    entry.paths = await expectedConflicts(repo.git, sides.ours, sides.theirs, entry.abort.signal);
    if (this.previews.get(k) === entry && !entry.abort.signal.aborted && entry.paths?.length) {
      this.changeEmitter.fire(undefined);
    }
  }

  /** Conflicts to show for this snapshot; undefined when none are known. */
  private conflictsOf(repo: RepoHandle, snap: RepoSnapshot): ConflictPreview | undefined {
    const sides = this.mergeSides(snap);
    const found = this.previews.get(repo.root.fsPath);
    return sides && found?.paths?.length && found.ours === sides.ours && found.theirs === sides.theirs
      ? { ...sides, paths: found.paths }
      : undefined;
  }

  private result(repo: RepoHandle): Promise<LoadResult> {
    const k = repo.root.fsPath;
    let p = this.results.get(k);
    if (!p) {
      const lazy = this.load(repo);
      p = lazy;
      this.results.set(k, lazy);
      // Only store if no newer refresh replaced this entry in the meantime.
      void lazy.then((r) => {
        if (this.results.get(k) === lazy) {
          this.store(repo, r);
        }
      });
    }
    return p;
  }

  private syncSubscriptions(repos: RepoHandle[]): void {
    const live = new Set(repos.map((r) => r.root.fsPath));
    for (const [k, d] of [...this.subscribed]) {
      if (!live.has(k)) {
        d.dispose();
        this.subscribed.delete(k);
      }
    }
    for (const r of repos) {
      if (!this.subscribed.has(r.root.fsPath)) {
        this.subscribed.set(
          r.root.fsPath,
          r.onDidChange(() => this.refresh(r.root)),
        );
      }
    }
  }

  private repoOf(node: Node): RepoHandle | undefined {
    return 'repo' in node ? (node.repo as RepoHandle) : undefined;
  }

  // ---- TreeDataProvider -------------------------------------------------

  getTreeItem(element: Node): vscode.TreeItem {
    return element;
  }

  async getChildren(element?: Node): Promise<Node[]> {
    try {
      return await this.children(element);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      this.log(`Failed to load tree children: ${message}`);
      return [new ErrorNode(vscode.l10n.t('Failed to load branches: {0}', message), `error:${element?.id ?? 'root'}`)];
    }
  }

  private async children(element?: Node): Promise<Node[]> {
    if (!element) {
      const repos = this.conn.repos();
      this.syncSubscriptions(repos);
      if (repos.length === 1) {
        return this.repoChildren(repos[0]);
      }
      return repos.map((r) => new RepoNode(r));
    }
    if (element instanceof RepoNode) {
      return this.repoChildren(element.repo);
    }
    if (element instanceof SectionNode) {
      return this.sectionChildren(element);
    }
    if (element instanceof FolderNode) {
      return this.entryNodes(element.repo, element.snap, element.section, element.entry.children);
    }
    if (element instanceof BranchNode) {
      return this.branchChildren(element);
    }
    if (element instanceof ConflictPreviewNode) {
      const { repo, preview } = element;
      const files = await conflictFiles(repo.git, preview.ours, preview.theirs, preview.paths);
      return files.map((f) => new ConflictFileNode(repo, f, preview, element.id as string));
    }
    if (element instanceof HistoryNode) {
      const { kind, name } = element.branch;
      return this.historyNodes(element, `refs/${kind === 'local' ? 'heads' : 'remotes'}/${name}`);
    }
    if (element instanceof TagsNode) {
      const { repo, tags } = element;
      return this.page(element, tags, (t) => new TagNode(repo, t));
    }
    if (element instanceof TagNode) {
      return this.historyNodes(element, `refs/tags/${element.tag.name}`);
    }
    if (element instanceof RangeChangesNode) {
      const { mergeBase, files } = await rangeFiles(element.repo.git, element.baseRef, element.tip.hash);
      const refs = { left: mergeBase, right: element.tip.hash };
      return files.map((f) => new FileNode(element.repo, f, refs, element.id as string));
    }
    if (element instanceof CommitNode) {
      const c = element.commit;
      const files = await commitFiles(element.repo.git, c.hash);
      const refs = { left: c.parents.length > 0 ? `${c.hash}^` : undefined, right: c.hash };
      return files.map((f) => new FileNode(element.repo, f, refs, element.id as string));
    }
    if (element instanceof CompareNode) {
      const id = element.id as string;
      return [
        new CompareSideNode(element.repo, element.a, element.b, id),
        new CompareSideNode(element.repo, element.b, element.a, id),
      ];
    }
    if (element instanceof CompareSideNode) {
      return this.commitNodes(element, element.other, element.only);
    }
    return [];
  }

  private async repoChildren(repo: RepoHandle): Promise<Node[]> {
    const result = await this.result(repo);
    const id = repo.root.fsPath;
    if ('error' in result) {
      return [new ErrorNode(vscode.l10n.t('Failed to load branches: {0}', result.error), `error:${id}`)];
    }
    const { snap } = result;
    const out: Node[] = [];
    if (snap.state.rebase) {
      const { step, total } = snap.state.rebase;
      out.push(new StatusNode(repo, 'rebase', vscode.l10n.t('Rebase in progress ({0}/{1})', step, total), `status-rebase:${id}`));
    }
    if (snap.state.merging) {
      out.push(new StatusNode(repo, 'merge', vscode.l10n.t('Merge in progress'), `status-merge:${id}`));
    }
    if (this.compare?.root === id) {
      out.push(new CompareNode(repo, this.compare.a, this.compare.b));
    }
    out.push(new SectionNode(repo, snap, undefined, true));
    snap.remotes.forEach((remote, i) => out.push(new SectionNode(repo, snap, remote, i === 0)));
    const f = this.filter;
    const tags = f ? snap.tags.filter((t) => t.name.toLowerCase().includes(f)) : snap.tags;
    if (tags.length > 0) {
      out.push(new TagsNode(repo, tags, f !== undefined));
    }
    return out;
  }

  private sectionChildren(section: SectionNode): Node[] {
    const { repo, snap } = section;
    const cfg = readSettings(repo.root);
    const branches = snap.branches.filter((b) =>
      section.remote === undefined ? b.kind === 'local' : b.kind === 'remote' && b.remote === section.remote,
    );
    const entries = this.applyFilter(
      buildEntries(branches, { groupByFolder: cfg.groupByFolder, sort: cfg.branchSort, recent: snap.recent }),
    );
    return this.entryNodes(repo, snap, section, entries);
  }

  private applyFilter(entries: TreeEntry[]): TreeEntry[] {
    const f = this.filter;
    if (!f) {
      return entries;
    }
    const out: TreeEntry[] = [];
    for (const e of entries) {
      if (e.type === 'branch') {
        if (e.branch.shortName.toLowerCase().includes(f)) {
          out.push(e);
        }
      } else {
        const children = this.applyFilter(e.children);
        if (children.length > 0) {
          out.push({ ...e, children });
        }
      }
    }
    return out;
  }

  private entryNodes(repo: RepoHandle, snap: RepoSnapshot, section: SectionNode, entries: TreeEntry[]): Node[] {
    return entries.map((e) => {
      if (e.type === 'folder') {
        return new FolderNode(repo, snap, section, e, this.filter !== undefined);
      }
      const conflicts = e.branch.isHead ? this.conflictsOf(repo, snap)?.paths.length : undefined;
      return new BranchNode(repo, snap, e.branch, e.label, conflicts);
    });
  }

  private async branchChildren(node: BranchNode): Promise<Node[]> {
    const { repo, snap, branch } = node;
    const id = node.id as string;
    const out: Node[] = [];
    const conflicts = branch.isHead ? this.conflictsOf(repo, snap) : undefined;
    if (conflicts && snap.base) {
      out.push(new ConflictPreviewNode(repo, conflicts, snap.base.compareRef, id));
    }
    return [...out, ...(await this.ownCommits(node)), new HistoryNode(repo, branch, id)];
  }

  /** What sets the branch apart from the base branch. */
  private async ownCommits(node: BranchNode): Promise<Node[]> {
    const { repo, snap, branch } = node;
    const base = snap.base;
    if (!base) {
      return [];
    }
    const id = node.id as string;
    const isBase = branch.name === base.local || branch.name === base.remoteRef;
    if (!isBase) {
      const range = new RangeChangesNode(repo, base.compareRef, branch, id);
      return [range, ...(await this.commitNodes(node, base.compareRef, branch.name))];
    }
    if (branch.name === base.local && base.remoteRef) {
      // Commits on the remote base that this local base has not received yet.
      return this.commitNodes(node, base.local, base.remoteRef);
    }
    return [];
  }

  private async historyNodes(node: HistoryNode | TagNode, ref: string): Promise<Node[]> {
    // Undefined when the ref was deleted a moment ago; the refresh on its way removes the row.
    const entries = (await history(node.repo.git, ref, this.limitOf(node) + 1)) ?? [];
    return this.page(node, entries, (e) => new HistoryCommitNode(node.repo, e, node.id as string));
  }

  private limitOf(node: PagedNode): number {
    return this.shown.get(node.commitsKey) ?? readSettings(node.repo.root).commitLimit;
  }

  /** The first rows of `items`, then "Load more…" when there are others. */
  private page<T>(node: PagedNode, items: T[], row: (item: T) => Node): Node[] {
    const limit = this.limitOf(node);
    const out = items.slice(0, limit).map(row);
    if (items.length > limit) {
      out.push(new MoreNode(node, node.commitsKey));
    }
    return out;
  }

  private async commitNodes(node: PagedNode, exclude: string, include: string): Promise<Node[]> {
    const { repo } = node;
    const commits = await logRange(repo.git, exclude, include, { skip: 0, limit: this.limitOf(node) + 1 });
    return this.page(node, commits, (c) => new CommitNode(repo, c, node.id as string));
  }
}
