import { BranchRef, ChangeStatus, Commit, FileChange, TagRef, Worktree } from './types';

export const REF_FORMAT = [
  '%(refname)',
  '%(objectname)',
  '%(HEAD)',
  '%(upstream:short)',
  '%(upstream:track)',
  '%(committerdate:unix)',
  '%(subject)',
].join('%00');

export const TAG_FORMAT = [
  '%(refname)',
  '%(objecttype)',
  '%(objectname)',
  '%(*objecttype)',
  '%(*objectname)',
  '%(creatordate:unix)',
].join('%00');

export const LOG_FORMAT = '%H%x00%h%x00%P%x00%an%x00%at%x00%s%x1e';

/** `LOG_FORMAT` with the full names of the refs at the commit in front. */
export const HISTORY_FORMAT = `%D%x00${LOG_FORMAT}`;

export function parseTrack(track: string): { ahead: number; behind: number; gone: boolean } {
  if (track.includes('gone')) {
    return { ahead: 0, behind: 0, gone: true };
  }
  const ahead = /ahead (\d+)/.exec(track);
  const behind = /behind (\d+)/.exec(track);
  return { ahead: ahead ? Number(ahead[1]) : 0, behind: behind ? Number(behind[1]) : 0, gone: false };
}

export function parseRefs(out: string, remotes: string[]): BranchRef[] {
  const byLength = [...remotes].sort((a, b) => b.length - a.length);
  const refs: BranchRef[] = [];
  for (const line of out.split('\n')) {
    if (!line) {
      continue;
    }
    const [refname, hash, head, upstream, track, time, ...rest] = line.split('\0');
    const subject = rest.join('\0');
    const { ahead, behind, gone } = parseTrack(track ?? '');
    const common = {
      hash,
      subject,
      committerTime: Number(time) || 0,
      upstream: upstream || undefined,
      upstreamGone: gone,
      ahead,
      behind,
    };
    if (refname.startsWith('refs/heads/')) {
      const name = refname.slice('refs/heads/'.length);
      refs.push({ kind: 'local', name, shortName: name, isHead: head === '*', ...common });
    } else if (refname.startsWith('refs/remotes/')) {
      const name = refname.slice('refs/remotes/'.length);
      const remote = byLength.find((r) => name.startsWith(`${r}/`));
      if (!remote) {
        continue;
      }
      const shortName = name.slice(remote.length + 1);
      if (shortName === 'HEAD') {
        continue;
      }
      refs.push({ kind: 'remote', name, shortName, remote, isHead: false, ...common });
    }
  }
  return refs;
}

/** Parses `TAG_FORMAT` output, leaving out tags that do not point to a commit. */
export function parseTags(out: string, detachedAt: string | undefined): TagRef[] {
  return out.split('\n').flatMap((line) => {
    const [refname, type, object, peeledType, peeled, time] = line.split('\0');
    if ((type === 'tag' ? peeledType : type) !== 'commit') {
      return [];
    }
    const hash = type === 'tag' ? peeled : object;
    return [{ name: refname.slice('refs/tags/'.length), hash, time: Number(time) || 0, isHead: hash === detachedAt }];
  });
}

export function parseLog(out: string): Commit[] {
  const commits: Commit[] = [];
  for (const rec of out.split('\x1e')) {
    const text = rec.replace(/^\n+/, '');
    if (!text.trim()) {
      continue;
    }
    const [hash, shortHash, parents, author, time, ...rest] = text.split('\0');
    commits.push({
      hash,
      shortHash,
      parents: parents ? parents.split(' ').filter(Boolean) : [],
      author,
      time: Number(time),
      subject: rest.join('\0'),
    });
  }
  return commits;
}

/** Parses `HISTORY_FORMAT` output (with `--decorate=full`). */
export function parseHistory(out: string): { commit: Commit; refs: string[] }[] {
  return out.split('\x1e').flatMap((rec) => {
    const text = rec.replace(/^\n+/, '');
    const end = text.indexOf('\0');
    return parseLog(text.slice(end + 1)).map((commit) => ({ commit, refs: parseDecoration(text.slice(0, end)) }));
  });
}

/** 'HEAD -> refs/heads/main, refs/remotes/origin/main, tag: refs/tags/v1' to short names, without any HEAD. */
function parseDecoration(text: string): string[] {
  return text.split(', ').flatMap((d) => {
    const m = /refs\/(?:heads|remotes|tags)\/(.+)$/.exec(d);
    return m && !(d.startsWith('refs/remotes/') && m[1].endsWith('/HEAD')) ? [m[1]] : [];
  });
}

/** Parses `--name-status -z` output: status NUL path NUL [path NUL] (R/C carry two paths). */
export function parseNameStatus(out: string): FileChange[] {
  const tokens = out.split('\0');
  const changes: FileChange[] = [];
  for (let i = 0; i < tokens.length; ) {
    const token = tokens[i++];
    if (!token) {
      continue;
    }
    const status = token[0] as ChangeStatus;
    if (status === 'R' || status === 'C') {
      const oldPath = tokens[i++];
      const path = tokens[i++];
      changes.push({ status, oldPath, path });
    } else {
      changes.push({ status, path: tokens[i++] });
    }
  }
  return changes;
}

export function parseRecentCheckouts(reflogOut: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const line of reflogOut.split('\n')) {
    const m = /^checkout: moving from .+ to (.+)$/.exec(line);
    if (!m) {
      continue;
    }
    const target = m[1];
    if (/^[0-9a-f]{40}$/.test(target) || seen.has(target)) {
      continue;
    }
    seen.add(target);
    result.push(target);
  }
  return result;
}

/** Parses `name\0ahead behind` lines into a name -> ahead map. */
export function parseAheadBehind(out: string): Map<string, number> {
  const map = new Map<string, number>();
  for (const line of out.split('\n')) {
    if (!line) {
      continue;
    }
    const [name, counts] = line.split('\0');
    map.set(name, Number(counts.split(' ')[0]));
  }
  return map;
}

/** Parses `worktree list --porcelain`: blocks separated by blank lines, the main worktree first. */
export function parseWorktrees(out: string): Omit<Worktree, 'missing' | 'busy'>[] {
  return out
    .split('\n\n')
    .filter((block) => block.startsWith('worktree '))
    .map((block, i) => {
      const lines = block.split('\n');
      const branch = lines.find((l) => l.startsWith('branch refs/heads/'))?.slice('branch refs/heads/'.length);
      const bare = lines.includes('bare') ? { bare: true as const } : {};
      return { path: lines[0].slice('worktree '.length), branch, isMain: i === 0, ...bare };
    });
}
