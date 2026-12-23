import { test } from 'node:test';
import assert from 'node:assert/strict';
import { exportConfig, exportSection, parseConfig, parseSection, planImport, planSection } from '../src/portable.js';

const myTree = [{
  id: '0',
  title: '',
  children: [
    {
      id: '1',
      title: 'Bookmarks bar',
      children: [
        {
          id: '10',
          title: 'Work',
          children: [
            { id: '11', title: 'Dev', children: [{ id: '12', title: 'Tracker dev', url: 'https://dev.tracker.example.com/' }] },
          ],
        },
        { id: '20', title: 'Reports', url: 'https://reports.example.com/' },
      ],
    },
    { id: '2', title: 'Other bookmarks', children: [] },
  ],
}];

// A teammate: same folder path but under "Other bookmarks", different ids, URL without trailing slash.
const theirTree = [{
  id: '0',
  title: '',
  children: [
    { id: '1', title: 'Bookmarks bar', children: [{ id: '77', title: 'Reports!', url: 'https://reports.example.com' }] },
    {
      id: '2',
      title: 'Other bookmarks',
      children: [{ id: '50', title: 'Work', children: [{ id: '51', title: 'Dev', children: [] }] }],
    },
  ],
}];

const state = {
  groups: [
    { id: 'g1', name: 'Dev', color: 'green' },
    { id: 'g2', name: 'QA', color: 'yellow' },
  ],
  bookmarkRules: {
    11: { action: 'group', groupId: 'g1' },
    20: { action: 'window' },
  },
  siteRules: [{ id: 's1', pattern: '*.qa.example.com', groupId: 'g2' }],
};

let n = 0;
const newId = () => `new-${++n}`;

test('export uses names, folder paths and URLs instead of local ids', () => {
  const out = exportConfig({ ...state, tree: myTree });
  assert.equal(out.format, 'bookmark-rules');
  assert.equal(out.version, 1);
  assert.deepEqual(out.groups, [{ name: 'Dev', color: 'green' }, { name: 'QA', color: 'yellow' }]);
  assert.deepEqual(out.bookmarkRules, [
    { folder: ['Work', 'Dev'], action: 'group', group: 'Dev' },
    { url: 'https://reports.example.com/', title: 'Reports', action: 'window' },
  ]);
  assert.deepEqual(out.siteRules, [{ pattern: '*.qa.example.com', group: 'QA' }]);
});

test('round trip on the same machine gives back the same rules and keeps group ids', () => {
  const text = JSON.stringify(exportConfig({ ...state, tree: myTree }));
  const { config, errors } = parseConfig(text);
  assert.deepEqual(errors, []);
  const plan = planImport(config, { tree: myTree, groups: state.groups, newId });
  assert.deepEqual(plan.groups, state.groups);
  assert.deepEqual(plan.bookmarkRules, state.bookmarkRules);
  assert.deepEqual(plan.siteRules.map(({ pattern, groupId }) => ({ pattern, groupId })), [{ pattern: '*.qa.example.com', groupId: 'g2' }]);
  assert.deepEqual(plan.warnings, []);
});

test("import onto a teammate's bookmarks matches by path in any root folder and by URL", () => {
  const { config } = parseConfig(JSON.stringify(exportConfig({ ...state, tree: myTree })));
  const plan = planImport(config, { tree: theirTree, groups: [], newId });
  const dev = plan.groups.find((g) => g.name === 'Dev');
  assert.deepEqual(plan.bookmarkRules, {
    51: { action: 'group', groupId: dev.id },
    77: { action: 'window' },
  });
  assert.equal(plan.summary.bookmarkRules, 2);
});

test('rules that match nothing on this machine are reported, not applied', () => {
  const { config } = parseConfig(JSON.stringify({
    format: 'bookmark-rules',
    version: 1,
    groups: [{ name: 'Dev', color: 'green' }],
    bookmarkRules: [
      { folder: ['Nope'], action: 'group', group: 'Dev' },
      { url: 'https://nowhere.example.com/', action: 'tab' },
    ],
    siteRules: [],
  }));
  const plan = planImport(config, { tree: myTree, groups: [], newId });
  assert.deepEqual(plan.bookmarkRules, {});
  assert.equal(plan.warnings.length, 2);
  assert.match(plan.warnings[0], /Nope/);
});

test('parseConfig reports JSON syntax errors', () => {
  const { config, errors } = parseConfig('{ "groups": [ }');
  assert.equal(config, null);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /JSON/i);
});

test('parseConfig validates structure, colours, actions and group references', () => {
  const { errors } = parseConfig(JSON.stringify({
    format: 'bookmark-rules',
    version: 1,
    groups: [{ name: 'Dev', color: 'mauve' }, { name: 'dev', color: 'red' }, { name: '', color: 'red' }],
    bookmarkRules: [
      { folder: ['Dev'], action: 'teleport' },
      { folder: ['Dev'], url: 'https://x.example.com/', action: 'tab' },
      { action: 'tab' },
      { url: 'https://x.example.com/', action: 'group', group: 'Missing' },
    ],
    siteRules: [{ pattern: '', group: 'Dev' }, { pattern: 'x.*' }],
  }));
  const all = errors.join('\n');
  assert.match(all, /groups\[0\].*colour.*mauve/);
  assert.match(all, /groups\[1\].*more than once/);
  assert.match(all, /groups\[2\].*name/);
  assert.match(all, /bookmarkRules\[0\].*teleport/);
  assert.match(all, /bookmarkRules\[1\].*either/);
  assert.match(all, /bookmarkRules\[2\].*either/);
  assert.match(all, /bookmarkRules\[3\].*Missing/);
  assert.match(all, /siteRules\[0\].*pattern/);
  assert.match(all, /siteRules\[1\].*group/);
});

test('parseConfig rejects a file that is not a rules file', () => {
  assert.match(parseConfig('[1,2]').errors[0], /object/);
  assert.match(parseConfig('{"format":"other"}').errors[0], /format/);
  assert.match(parseConfig('{"format":"bookmark-rules","version":9}').errors[0], /version/);
});

test('a folder path given as a plain string is treated as one folder name', () => {
  const { config, errors } = parseConfig(JSON.stringify({
    format: 'bookmark-rules',
    version: 1,
    groups: [],
    bookmarkRules: [{ folder: 'Reports', action: 'none' }],
    siteRules: [],
  }));
  assert.deepEqual(errors, []);
  assert.deepEqual(config.bookmarkRules[0].folder, ['Reports']);
});

// --- Per-card JSON (one section at a time) ---

test('exportSection gives just that list', () => {
  assert.deepEqual(exportSection('siteRules', { ...state, tree: myTree }), [{ pattern: '*.qa.example.com', group: 'QA' }]);
  assert.equal(exportSection('bookmarkRules', { ...state, tree: myTree }).length, 2);
});

test('section round trip replaces only that section and keeps groups', () => {
  const text = JSON.stringify(exportSection('bookmarkRules', { ...state, tree: myTree }));
  const { entries, errors } = parseSection(text, 'bookmarkRules');
  assert.deepEqual(errors, []);
  const plan = planSection('bookmarkRules', entries, { tree: myTree, groups: state.groups, newId });
  assert.deepEqual(plan.rules, state.bookmarkRules);
  assert.deepEqual(plan.groups, state.groups);
  assert.deepEqual(plan.created, []);
});

test('section import creates groups it does not know, using colours from a whole file when given', () => {
  const plain = parseSection('[{"pattern":"*.live.example.com","group":"Live"}]', 'siteRules');
  const plan = planSection('siteRules', plain.entries, { tree: myTree, groups: state.groups, newId });
  assert.deepEqual(plan.created, ['Live']);
  const live = plan.groups.find((g) => g.name === 'Live');
  assert.equal(live.color, 'blue', 'first colour not already used by Dev (green) and QA (yellow)');
  assert.equal(plan.rules[0].groupId, live.id);
  assert.equal(plan.groups.length, 3);

  const whole = JSON.stringify({ groups: [{ name: 'Live', color: 'red' }], siteRules: [{ pattern: 'x.*', group: 'Live' }] });
  const parsed = parseSection(whole, 'siteRules');
  assert.deepEqual(parsed.errors, []);
  const plan2 = planSection('siteRules', parsed.entries, { tree: myTree, groups: [], groupHints: parsed.groupHints, newId });
  assert.equal(plan2.groups[0].color, 'red');
});

test('section import does not create a group for a rule that matches no bookmark', () => {
  const { entries } = parseSection('[{"folder":["Nope"],"action":"group","group":"Ghost"}]', 'bookmarkRules');
  const plan = planSection('bookmarkRules', entries, { tree: myTree, groups: [], newId });
  assert.deepEqual(plan.created, []);
  assert.equal(plan.warnings.length, 1);
});

test('parseSection errors use rule numbers and reject non-lists', () => {
  const { errors } = parseSection('[{"pattern":"","group":"Dev"},{"pattern":"x"}]', 'siteRules');
  assert.match(errors[0], /^Rule 1: needs a pattern/);
  assert.match(errors[1], /^Rule 2: needs a "group"/);
  assert.match(parseSection('{"nope":1}', 'siteRules').errors[0], /list of rules/);
  assert.match(parseSection('[1]', 'bookmarkRules').errors[0], /^Rule 1: must be an object/);
});

test('switched-off bookmark sites travel in the whole file, and only when there are some', () => {
  assert.equal('ignoredSites' in exportConfig({ ...state, tree: myTree }), false);
  const out = exportConfig({ ...state, tree: myTree, ignoredSites: ['wiki.example.com', 'Wiki.example.com', 'docs.example.com'] });
  assert.deepEqual(out.ignoredSites, ['docs.example.com', 'wiki.example.com']);

  const { config, errors } = parseConfig(JSON.stringify(out));
  assert.deepEqual(errors, []);
  const plan = planImport(config, { tree: myTree, groups: state.groups, newId });
  assert.deepEqual(plan.ignoredSites, ['docs.example.com', 'wiki.example.com']);

  const older = planImport(parseConfig(JSON.stringify({ ...out, ignoredSites: undefined })).config, { tree: myTree, groups: [], newId });
  assert.deepEqual(older.ignoredSites, [], 'a file without the list switches nothing off');

  assert.match(parseConfig(JSON.stringify({ ...out, ignoredSites: [42] })).errors[0], /ignoredSites\[0\]/);
});

test('a group emoji travels in exports and imports, and a bad one is an error', () => {
  const groups = [{ id: 'g1', name: 'Dev', color: 'green', emoji: '🧪' }, { id: 'g2', name: 'QA', color: 'yellow' }];
  const out = exportConfig({ ...state, groups, tree: myTree });
  assert.deepEqual(out.groups, [{ name: 'Dev', color: 'green', emoji: '🧪' }, { name: 'QA', color: 'yellow' }]);

  const plan = planImport(parseConfig(JSON.stringify(out)).config, { tree: myTree, groups: [], newId });
  assert.equal(plan.groups.find((g) => g.name === 'Dev').emoji, '🧪');
  assert.equal('emoji' in plan.groups.find((g) => g.name === 'QA'), false);

  const bad = parseConfig(JSON.stringify({ ...out, groups: [{ name: 'Dev', color: 'green', emoji: 'D' }] }));
  assert.match(bad.errors[0], /groups\[0\].*emoji/);

  const section = parseSection(JSON.stringify(out), 'siteRules');
  const created = planSection('siteRules', [{ pattern: 'x.example.com', group: 'Dev' }], { tree: myTree, groups: [], groupHints: section.groupHints, newId });
  assert.equal(created.groups[0].emoji, '🧪', 'a created group takes its emoji from the whole file');
});
