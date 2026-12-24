import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeUrl,
  buildIndex,
  sitePatternMatches,
  resolveRule,
  deriveBookmarkSites,
  sortBookmarkSites,
  cleanEmoji,
  groupTitle,
  titleMatchesGroup,
  describeRule,
  planAction,
  planLeave,
  isBlankUrl,
} from '../src/rules.js';

const tree = [{
  id: '0',
  title: '',
  children: [{
    id: '1',
    title: 'Bookmarks bar',
    children: [
      {
        id: 'dev',
        title: 'Dev',
        children: [
          { id: 'dev-ga', title: 'Tracker (dev)', url: 'https://dev.tracker.example.com/' },
          { id: 'dev-gs', title: 'Planner (dev)', url: 'https://dev.planner.example.com/home#top' },
          { id: 'dev-docs', title: 'Dev docs', url: 'https://wiki.example.com/dev' },
        ],
      },
      {
        id: 'qa',
        title: 'QA',
        children: [
          { id: 'qa-ga', title: 'Tracker (qa)', url: 'https://qa.tracker.example.com/' },
        ],
      },
      { id: 'loose', title: 'Same URL, own rule', url: 'https://dev.tracker.example.com' },
    ],
  }],
}];

const rules = {
  dev: { action: 'group', groupId: 'g-dev' },
  'dev-docs': { action: 'none' },
};

test('normalizeUrl ignores trailing slash, hash and host case', () => {
  assert.equal(normalizeUrl('https://Dev.Example.com/app/#x'), 'https://dev.example.com/app');
  assert.equal(normalizeUrl('https://dev.example.com'), 'https://dev.example.com');
  assert.equal(normalizeUrl('https://dev.example.com/?a=1'), 'https://dev.example.com?a=1');
  assert.equal(normalizeUrl('javascript:alert(1)'), null);
  assert.equal(normalizeUrl('not a url'), null);
});

test('folder rule is inherited by its links', () => {
  const index = buildIndex(tree, rules);
  const hit = index.get('https://dev.planner.example.com/home');
  assert.deepEqual(hit.rule, { action: 'group', groupId: 'g-dev' });
  assert.equal(hit.inherited, true);
  assert.equal(hit.sourceTitle, 'Dev');
});

test('a link rule overrides its folder rule', () => {
  const index = buildIndex(tree, rules);
  assert.equal(index.get('https://wiki.example.com/dev').rule.action, 'none');
});

test('links without any rule are not indexed', () => {
  const index = buildIndex(tree, rules);
  assert.equal(index.has('https://qa.tracker.example.com'), false);
});

test('same URL in two places: the link with its own rule wins over an inherited one', () => {
  const index = buildIndex(tree, { ...rules, loose: { action: 'window' } });
  assert.equal(index.get('https://dev.tracker.example.com').rule.action, 'window');
});

test('sitePatternMatches handles host globs, ports and path prefixes', () => {
  assert.ok(sitePatternMatches('*.dev.example.com', 'https://app.dev.example.com/x'));
  assert.ok(sitePatternMatches('dev.*', 'https://dev.tracker.example.com/'));
  assert.ok(sitePatternMatches('localhost', 'http://localhost:3000/'));
  assert.ok(sitePatternMatches('https://DEV.example.com', 'https://dev.example.com/a'));
  assert.ok(sitePatternMatches('example.com/dev', 'https://example.com/dev/page?x=1'));
  assert.ok(!sitePatternMatches('*.dev.example.com', 'https://qa.example.com/'));
  assert.ok(!sitePatternMatches('dev.example.com', 'https://notdev.example.com/'));
  assert.ok(!sitePatternMatches('', 'https://dev.example.com/'));
  assert.ok(!sitePatternMatches('*', 'chrome://settings'));
});

test('resolveRule: bookmark beats site rule, site rule catches the rest', () => {
  const state = {
    index: buildIndex(tree, rules),
    siteRules: [{ id: 's1', pattern: '*.example.com', groupId: 'g-any' }],
  };
  assert.equal(resolveRule('https://dev.tracker.example.com/', state).rule.groupId, 'g-dev');
  assert.equal(resolveRule('https://dev.tracker.example.com/', state).source.kind, 'folder');
  // "Open normally" on a bookmark also beats site rules.
  assert.equal(resolveRule('https://wiki.example.com/dev', state).rule.action, 'none');
  const site = resolveRule('https://qa.tracker.example.com/orders', state);
  assert.equal(site.rule.groupId, 'g-any');
  assert.equal(site.source.kind, 'site');
  assert.equal(resolveRule('https://elsewhere.org/', state), null);
});

test('planAction: group applies to any navigation except reload and back/forward', () => {
  const rule = { action: 'group', groupId: 'g' };
  assert.equal(planAction({ rule, transitionType: 'link' }), 'group');
  assert.equal(planAction({ rule, transitionType: 'auto_bookmark' }), 'group');
  assert.equal(planAction({ rule, transitionType: 'reload' }), 'none');
  assert.equal(planAction({ rule, transitionType: 'link', transitionQualifiers: ['forward_back'] }), 'none');
  assert.equal(planAction({ rule: { action: 'group' }, transitionType: 'link' }), 'none');
});

test('planAction: new tab / new window only react to bookmark clicks', () => {
  const tab = { action: 'tab' };
  const win = { action: 'window' };
  assert.equal(planAction({ rule: tab, transitionType: 'link', isFreshTab: false }), 'none');
  assert.equal(planAction({ rule: tab, transitionType: 'auto_bookmark', isFreshTab: false }), 'reopenInNewTab');
  assert.equal(planAction({ rule: tab, transitionType: 'auto_bookmark', isFreshTab: true }), 'none');
  assert.equal(planAction({ rule: win, transitionType: 'auto_bookmark', isFreshTab: false }), 'reopenInNewWindow');
  assert.equal(planAction({ rule: win, transitionType: 'auto_bookmark', isFreshTab: true, windowTabCount: 3 }), 'moveToNewWindow');
  assert.equal(planAction({ rule: win, transitionType: 'auto_bookmark', isFreshTab: true, windowTabCount: 1 }), 'none');
  assert.equal(
    planAction({ rule: tab, transitionType: 'auto_bookmark', transitionQualifiers: ['client_redirect'], isFreshTab: false }),
    'none',
  );
});

test('planAction: "open normally" and no rule do nothing', () => {
  assert.equal(planAction({ rule: { action: 'none' }, transitionType: 'auto_bookmark' }), 'none');
  assert.equal(planAction({ rule: null, transitionType: 'auto_bookmark' }), 'none');
});

test('isBlankUrl treats unknown and new-tab pages as blank', () => {
  assert.ok(isBlankUrl(undefined));
  assert.ok(isBlankUrl('about:blank'));
  assert.ok(isBlankUrl('chrome://newtab/'));
  assert.ok(isBlankUrl('chrome://new-tab-page/'));
  assert.ok(!isBlankUrl('https://qa.tracker.example.com/'));
});

// ---------------------------------------------------------------------------
// Sites taken from bookmarks: a grouped bookmark also covers the rest of its host.

const siteTree = (children) => [{ id: '0', title: '', children: [{ id: '1', title: 'Bookmarks bar', children }] }];

test('deriveBookmarkSites: each grouped bookmark gives its host once, with where the rule came from', () => {
  const { sites, clashes } = deriveBookmarkSites(buildIndex(tree, rules));
  assert.deepEqual(sites, [
    { host: 'dev.tracker.example.com', groupId: 'g-dev', sourceTitle: 'Dev', off: false },
    { host: 'dev.planner.example.com', groupId: 'g-dev', sourceTitle: 'Dev', off: false },
  ]);
  assert.deepEqual(clashes, []);
});

test('deriveBookmarkSites: only group rules count, and only web links', () => {
  const t = siteTree([
    { id: 'a', title: 'Tab link', url: 'https://tabs.example.com/' },
    { id: 'b', title: 'Normal link', url: 'https://normal.example.com/' },
    { id: 'c', title: 'Local file', url: 'file:///Users/me/notes.html' },
    { id: 'd', title: 'Port', url: 'http://localhost:3000/app' },
  ]);
  const idx = buildIndex(t, {
    a: { action: 'tab' },
    b: { action: 'none' },
    c: { action: 'group', groupId: 'g' },
    d: { action: 'group', groupId: 'g' },
  });
  assert.deepEqual(deriveBookmarkSites(idx).sites.map((s) => s.host), ['localhost:3000']);
});

test('deriveBookmarkSites: a host under two different groups is a clash and is not used', () => {
  const t = siteTree([
    { id: 'dev', title: 'Dev', children: [{ id: 'd1', title: 'a', url: 'https://apps.example.com/dev/' }] },
    { id: 'qa', title: 'QA', children: [{ id: 'q1', title: 'b', url: 'https://apps.example.com/qa/' }] },
    { id: 'x', title: 'Dev too', url: 'https://apps.example.com/dev/other' },
  ]);
  const idx = buildIndex(t, {
    dev: { action: 'group', groupId: 'g-dev' },
    qa: { action: 'group', groupId: 'g-qa' },
    x: { action: 'group', groupId: 'g-dev' },
  });
  const { sites, clashes } = deriveBookmarkSites(idx);
  assert.deepEqual(sites, []);
  assert.deepEqual(clashes, [{ host: 'apps.example.com', groupIds: ['g-dev', 'g-qa'] }]);
});

test('deriveBookmarkSites: switched-off hosts are kept but marked off', () => {
  const { sites } = deriveBookmarkSites(buildIndex(tree, rules), ['DEV.PLANNER.example.com']);
  assert.deepEqual(sites.map((s) => [s.host, s.off]), [
    ['dev.tracker.example.com', false],
    ['dev.planner.example.com', true],
  ]);
});

test('resolveRule: exact bookmark, then your site rules, then sites from bookmarks', () => {
  const index = buildIndex(tree, rules);
  const bookmarkSites = deriveBookmarkSites(index, ['dev.planner.example.com']).sites;
  const state = { index, siteRules: [{ id: 's1', pattern: 'dev.tracker.example.com/admin', groupId: 'g-admin' }], bookmarkSites };

  const deep = resolveRule('https://dev.tracker.example.com/orders/42?tab=1', state);
  assert.deepEqual(deep.rule, { action: 'group', groupId: 'g-dev' });
  assert.deepEqual(deep.source, { kind: 'bookmarkSite', id: 'dev.tracker.example.com', title: 'Dev' });

  assert.equal(resolveRule('https://dev.tracker.example.com/admin/users', state).rule.groupId, 'g-admin');
  assert.equal(resolveRule('https://dev.tracker.example.com/', state).source.kind, 'folder');
  assert.equal(resolveRule('https://dev.planner.example.com/other', state), null, 'switched off');
  assert.equal(resolveRule('https://wiki.example.com/elsewhere', state), null, '"Open normally" bookmarks give no site');
});

test('sortBookmarkSites: by URL (host A–Z) or by rule (group, then host); input untouched', () => {
  const sites = [
    { host: 'b.example.com', groupId: 'g2' },
    { host: 'c.example.com', groupId: 'g1' },
    { host: 'a.example.com', groupId: 'g1' },
  ];
  const label = (id) => ({ g1: 'Work', g2: 'Personal' })[id];
  assert.deepEqual(sortBookmarkSites(sites, 'url', label).map((s) => s.host), ['a.example.com', 'b.example.com', 'c.example.com']);
  assert.deepEqual(sortBookmarkSites(sites, 'rule', label).map((s) => s.host), ['b.example.com', 'a.example.com', 'c.example.com']);
  assert.equal(sites[0].host, 'b.example.com');
});

// ---------------------------------------------------------------------------
// Optional emoji on a group

test('cleanEmoji keeps one emoji and rejects anything else', () => {
  assert.equal(cleanEmoji(' 🧪 '), '🧪');
  assert.equal(cleanEmoji('🔥🔥'), '🔥', 'first one only');
  assert.equal(cleanEmoji('❤️'), '❤️', 'keeps the variation selector');
  assert.equal(cleanEmoji('👩‍💻'), '👩‍💻', 'keeps joined emoji whole');
  assert.equal(cleanEmoji('🇬🇧'), '🇬🇧', 'flags');
  assert.equal(cleanEmoji('a'), '');
  assert.equal(cleanEmoji('1'), '');
  assert.equal(cleanEmoji(''), '');
  assert.equal(cleanEmoji(undefined), '');
});

test('groupTitle puts the emoji before the name', () => {
  assert.equal(groupTitle({ name: 'Work', emoji: '💼' }), '💼 Work');
  assert.equal(groupTitle({ name: 'Work' }), 'Work');
  assert.equal(describeRule({ action: 'group', groupId: 'g' }, [{ id: 'g', name: 'Work', emoji: '💼' }]), 'Group: 💼 Work');
});

test('titleMatchesGroup finds a tab group whatever emoji its title starts with', () => {
  const group = { name: 'Work', emoji: '💼' };
  assert.ok(titleMatchesGroup('Work', group), 'group made before the emoji was added');
  assert.ok(titleMatchesGroup('💼 Work', group));
  assert.ok(titleMatchesGroup('🔥 Work', group), 'emoji changed since');
  assert.ok(titleMatchesGroup('🔥 Work', { name: '🔥 Work' }), 'emoji typed into the name itself');
  assert.ok(!titleMatchesGroup('Workshop', group));
  assert.ok(!titleMatchesGroup('1 Work', group), 'digits are not emoji');
});

test('planLeave: a tab leaves its group when it goes somewhere with no group rule', () => {
  for (const transitionType of ['link', 'typed', 'auto_bookmark', 'generated', 'keyword']) {
    assert.equal(planLeave({ rule: null, transitionType }), true, transitionType);
  }
  assert.equal(planLeave({ rule: { action: 'none' }, transitionType: 'auto_bookmark' }), true);
  assert.equal(planLeave({ rule: { action: 'window' }, transitionType: 'link' }), true);
  assert.equal(planLeave({ rule: { action: 'group' }, transitionType: 'link' }), true, 'group rule with its group deleted');
});

test('planLeave: stays put for group rules, redirects, reloads, back/forward and form posts', () => {
  assert.equal(planLeave({ rule: { action: 'group', groupId: 'g' }, transitionType: 'link' }), false);
  assert.equal(planLeave({ rule: null, transitionType: 'reload' }), false);
  assert.equal(planLeave({ rule: null, transitionType: 'form_submit' }), false);
  assert.equal(planLeave({ rule: null, transitionType: 'auto_toplevel' }), false);
  for (const q of ['server_redirect', 'client_redirect', 'forward_back']) {
    assert.equal(planLeave({ rule: null, transitionType: 'link', transitionQualifiers: [q] }), false, q);
  }
});
