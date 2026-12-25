import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const pkg = JSON.parse(readFileSync(join(__dirname, '../../package.json'), 'utf8'));
const text = readFileSync(join(__dirname, '../../package.json'), 'utf8');

describe('package.json pull request contributions', () => {
  it('declares junction.pullRequest.servers with every server type and an optional webUrl', () => {
    const prop = pkg.contributes.configuration.properties['junction.pullRequest.servers'];
    expect(prop.default).toEqual([]);
    expect(prop.items.required).toEqual(['gitHost', 'type']);
    expect(prop.items.properties.type.enum).toEqual(['bitbucket-cloud', 'bitbucket-datacenter', 'github', 'gitlab', 'none']);
  });

  it('uses the generic command and context key names', () => {
    const ids = pkg.contributes.commands.map((c: { command: string }) => c.command);
    expect(ids).toContain('junction.pullRequest.changeWebUrl');
    expect(text).toContain('junction.hasPullRequest');
  });

  it('keeps no Bitbucket-only setting, command or context key', () => {
    expect(text).not.toMatch(/junction\.bitbucket\.|junction\.hasBitbucket/);
  });
});

describe('package.json update from base contributions', () => {
  const entries = (menu: string): { command: string; when?: string; group?: string }[] =>
    pkg.contributes.menus[menu].filter((m: { command: string }) => m.command.startsWith('junction.updateFromBase'));

  // VS Code passes the focused row to view/title commands, so the title menu needs its own command that ignores it.
  it('offers one command in the view menu and Command Palette, another on the current branch', () => {
    expect(entries('view/item/context')).toEqual([
      {
        command: 'junction.updateFromBaseHere',
        when: 'view == junction.branches && viewItem == branch-local-head',
        group: '1_merge@3',
      },
    ]);
    expect(entries('view/title')).toEqual([
      { command: 'junction.updateFromBase', when: 'view == junction.branches', group: '1_actions@2' },
    ]);
    expect(entries('commandPalette')).toEqual([{ command: 'junction.updateFromBaseHere', when: 'false' }]);
  });
});

describe('package.json tag menu', () => {
  const on = (viewItem: string): string[] =>
    pkg.contributes.menus['view/item/context']
      .filter((m: { when: string }) => {
        const re = /viewItem =~ \/(.+)\/$/.exec(m.when);
        return re ? new RegExp(re[1]).test(viewItem) : m.when.endsWith(`viewItem == ${viewItem}`);
      })
      .map((m: { command: string }) => m.command);

  it('offers only what leaves the tag as it is', () => {
    expect(on('tag').sort()).toEqual([
      'junction.checkoutTag', 'junction.compareWithCurrent', 'junction.copyTagName', 'junction.newBranch',
    ]);
  });

  it('hides the row commands from the palette', () => {
    const hidden = pkg.contributes.menus.commandPalette
      .filter((m: { when: string }) => m.when === 'false')
      .map((m: { command: string }) => m.command);
    expect(hidden).toEqual(expect.arrayContaining(['junction.checkoutTag', 'junction.copyTagName']));
  });
});

describe('package.json activation', () => {
  it('starts with VS Code, so the Activity Bar count shows before the view is opened', () => {
    expect(pkg.activationEvents).toEqual(['onStartupFinished']);
  });
});

describe('docs', () => {
  const readme = readFileSync(join(__dirname, '../../README.md'), 'utf8');
  const changelog = readFileSync(join(__dirname, '../../CHANGELOG.md'), 'utf8');

  it('documents the generic setting and no Bitbucket-only names', () => {
    expect(readme).toContain('junction.pullRequest.servers');
    expect(readme).not.toMatch(/junction\.bitbucket\.|"type": "(cloud|datacenter)"/);
    for (const t of ['bitbucket-cloud', 'bitbucket-datacenter', 'github', 'gitlab', 'none']) {
      expect(readme).toContain(`"${t}"`);
    }
  });

  it('documents Update from Base Branch', () => {
    expect(readme).toContain('Update from Base Branch');
  });

  it('does not promise per-server menu hiding', () => {
    expect(readme).not.toContain('hides the pull request menu for that server');
  });

  it('matches the package version in the changelog', () => {
    expect(pkg.version).toBe('0.3.0');
    expect(changelog).toContain(`## ${pkg.version}`);
  });
});

describe('package.json icon', () => {
  it('is a square PNG of at least 128 pixels, as the Marketplace requires', () => {
    const png = readFileSync(join(__dirname, '../..', pkg.icon));
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    const [width, height] = [png.readUInt32BE(16), png.readUInt32BE(20)];
    expect(width).toBe(height);
    expect(width).toBeGreaterThanOrEqual(128);
  });
});
