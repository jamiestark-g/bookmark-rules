// Drives src/background.js with a fake chrome.* API and checks what it asks Chrome to do.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const event = () => {
  const listeners = [];
  return { addListener: (fn) => listeners.push(fn), fire: (...args) => Promise.all(listeners.map((fn) => fn(...args))) };
};

const calls = [];
const fake = {
  local: {},
  session: {},
  tabs: new Map(),
  groups: [],
  nextGroupId: 100,
};

const TREE = [{
  id: '0',
  title: '',
  children: [{
    id: '1',
    title: 'Bookmarks bar',
    children: [
      { id: 'dev', title: 'Dev', children: [{ id: 'dev-ga', title: 'Tracker dev', url: 'https://dev.tracker.example.com/' }] },
      { id: 'qa', title: 'QA', children: [{ id: 'qa-ga', title: 'Tracker qa', url: 'https://qa.tracker.example.com/' }] },
      { id: 'win', title: 'Window link', url: 'https://reports.example.com/' },
    ],
  }],
}];

const pick = (obj, keys) => {
  const list = Array.isArray(keys) ? keys : [keys];
  return Object.fromEntries(list.filter((k) => k in obj).map((k) => [k, structuredClone(obj[k])]));
};

globalThis.chrome = {
  storage: {
    local: { get: async (k) => pick(fake.local, k), set: async (o) => Object.assign(fake.local, structuredClone(o)) },
    session: {
      get: async (k) => pick(fake.session, k),
      set: async (o) => Object.assign(fake.session, o),
      remove: async (k) => delete fake.session[k],
    },
    onChanged: event(),
  },
  bookmarks: {
    getTree: async () => structuredClone(TREE),
    onCreated: event(), onChanged: event(), onMoved: event(), onChildrenReordered: event(), onImportEnded: event(), onRemoved: event(),
  },
  tabs: {
    get: async (id) => {
      const tab = fake.tabs.get(id);
      if (!tab) throw new Error('No tab');
      return { ...tab };
    },
    query: async ({ windowId }) => [...fake.tabs.values()].filter((t) => t.windowId === windowId),
    create: async (props) => { calls.push(['tabs.create', props]); return { id: 999 }; },
    goBack: async (id) => { calls.push(['tabs.goBack', id]); },
    group: async ({ tabIds, groupId, createProperties }) => {
      const id = groupId ?? fake.nextGroupId++;
      if (!groupId) fake.groups.push({ id, windowId: createProperties.windowId, title: '', color: 'grey' });
      fake.tabs.get(tabIds).groupId = id;
      calls.push(['tabs.group', { tabIds, groupId }]);
      return id;
    },
    ungroup: async (tabIds) => {
      for (const id of [tabIds].flat()) fake.tabs.get(id).groupId = -1;
      calls.push(['tabs.ungroup', tabIds]);
    },
    onRemoved: event(),
  },
  tabGroups: {
    get: async (id) => {
      const group = fake.groups.find((g) => g.id === id);
      if (!group) throw new Error('No group');
      return { ...group };
    },
    query: async ({ windowId }) => fake.groups.filter((g) => g.windowId === windowId).map((g) => ({ ...g })),
    update: async (id, props) => { Object.assign(fake.groups.find((g) => g.id === id), props); calls.push(['tabGroups.update', id, props]); },
  },
  windows: { create: async (props) => { calls.push(['windows.create', props]); } },
  webNavigation: { onBeforeNavigate: event(), onCommitted: event() },
  action: { onClicked: event() },
  runtime: { openOptionsPage: () => {}, onInstalled: event() },
};

await import('../src/background.js');

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

async function navigate(tabId, url, { transitionType = 'auto_bookmark', transitionQualifiers = [], finalUrl = url } = {}) {
  await chrome.webNavigation.onBeforeNavigate.fire({ tabId, frameId: 0, url });
  await chrome.webNavigation.onCommitted.fire({ tabId, frameId: 0, url: finalUrl, transitionType, transitionQualifiers });
  await settle();
}

beforeEach(async () => {
  calls.length = 0;
  fake.session = {};
  fake.groups = [];
  fake.tabs = new Map([
    [1, { id: 1, windowId: 7, index: 0, groupId: -1, pinned: false }],
    [2, { id: 2, windowId: 7, index: 1, groupId: -1, pinned: false }],
    [3, { id: 3, windowId: 7, index: 2, groupId: -1, pinned: false }],
  ]);
  fake.local = {
    groups: [{ id: 'g-dev', name: 'Dev Apps', color: 'green' }],
    bookmarkRules: { dev: { action: 'group', groupId: 'g-dev' }, win: { action: 'window' } },
    siteRules: [],
  };
  await chrome.storage.onChanged.fire({}, 'local'); // drop the cached state
});

test('dev bookmark opens into a new "Dev Apps" group; a second dev tab joins it', async () => {
  await navigate(1, 'https://dev.tracker.example.com/');
  assert.equal(fake.groups.length, 1);
  assert.equal(fake.groups[0].title, 'Dev Apps');
  assert.equal(fake.groups[0].color, 'green');
  assert.equal(fake.tabs.get(1).groupId, fake.groups[0].id);

  await navigate(2, 'https://dev.tracker.example.com/', { transitionType: 'link' });
  assert.equal(fake.groups.length, 1, 'reuses the existing group');
  assert.equal(fake.tabs.get(2).groupId, fake.groups[0].id);
});

test('qa bookmark with no rule is left alone', async () => {
  await navigate(1, 'https://qa.tracker.example.com/');
  assert.equal(calls.length, 0);
  assert.equal(fake.tabs.get(1).groupId, -1);
});

test('matches the bookmark URL even when SSO redirects somewhere else first', async () => {
  await navigate(1, 'https://dev.tracker.example.com/', { finalUrl: 'https://login.example.com/authorize?x=1' });
  assert.equal(fake.tabs.get(1).groupId, fake.groups[0]?.id);
});

test('opening two dev tabs at once still makes only one group', async () => {
  await Promise.all([
    navigate(1, 'https://dev.tracker.example.com/'),
    navigate(2, 'https://dev.tracker.example.com/'),
  ]);
  assert.equal(fake.groups.length, 1);
  assert.equal(fake.tabs.get(1).groupId, fake.tabs.get(2).groupId);
});

test('reload does not regroup a tab', async () => {
  await navigate(1, 'https://dev.tracker.example.com/', { transitionType: 'reload' });
  assert.equal(calls.length, 0);
});

test('"new window" bookmark clicked in a fresh tab moves that tab to a new window', async () => {
  await navigate(3, 'https://reports.example.com/');
  assert.deepEqual(calls, [['windows.create', { tabId: 3, focused: true }]]);
});

test('"new window" bookmark clicked in a tab that was showing a page reopens it and sends the tab back', async () => {
  await navigate(3, 'https://qa.tracker.example.com/', { transitionType: 'typed' });
  calls.length = 0;
  await navigate(3, 'https://reports.example.com/');
  assert.deepEqual(calls, [
    ['windows.create', { url: 'https://reports.example.com/', focused: true }],
    ['tabs.goBack', 3],
  ]);
});

test('rules of a deleted bookmark folder are removed', async () => {
  await chrome.bookmarks.onRemoved.fire('dev', { node: { id: 'dev', children: [{ id: 'dev-ga' }] } });
  assert.equal('dev' in fake.local.bookmarkRules, false);
  assert.equal('win' in fake.local.bookmarkRules, true);
});

test('a deep link on a grouped bookmark\'s site joins the group, wherever it was opened from', async () => {
  await navigate(1, 'https://dev.tracker.example.com/orders/42', { transitionType: 'link' });
  assert.equal(fake.groups.length, 1);
  assert.equal(fake.groups[0].title, 'Dev Apps');
  assert.equal(fake.tabs.get(1).groupId, fake.groups[0].id);
});

test('a site switched off in "From your bookmarks" is left alone', async () => {
  fake.local.ignoredSites = ['dev.tracker.example.com'];
  await chrome.storage.onChanged.fire({}, 'local');
  await navigate(1, 'https://dev.tracker.example.com/orders/42', { transitionType: 'link' });
  assert.equal(calls.length, 0);
});

test('a group with an emoji gets it in the tab group title', async () => {
  fake.local.groups = [{ id: 'g-dev', name: 'Dev Apps', color: 'green', emoji: '🧪' }];
  await chrome.storage.onChanged.fire({}, 'local');
  await navigate(1, 'https://dev.tracker.example.com/');
  assert.equal(fake.groups[0].title, '🧪 Dev Apps');
});

test('adding an emoji later renames the open tab group instead of starting a second one', async () => {
  await navigate(1, 'https://dev.tracker.example.com/');
  fake.local.groups = [{ id: 'g-dev', name: 'Dev Apps', color: 'green', emoji: '🧪' }];
  await chrome.storage.onChanged.fire({}, 'local');
  await navigate(2, 'https://dev.tracker.example.com/', { transitionType: 'link' });
  assert.equal(fake.groups.length, 1);
  assert.equal(fake.groups[0].title, '🧪 Dev Apps');
  assert.equal(fake.tabs.get(2).groupId, fake.groups[0].id);
});

test('a grouped tab that moves to a site with no group rule leaves the group', async () => {
  await navigate(1, 'https://dev.tracker.example.com/');
  calls.length = 0;
  await navigate(1, 'https://news.example.com/', { transitionType: 'link' });
  assert.deepEqual(calls, [['tabs.ungroup', 1]]);
  assert.equal(fake.tabs.get(1).groupId, -1);
});

test('a grouped tab that opens a bookmark with no rule leaves the group', async () => {
  await navigate(1, 'https://dev.tracker.example.com/');
  await navigate(1, 'https://qa.tracker.example.com/');
  assert.equal(fake.tabs.get(1).groupId, -1);
});

test('redirects, form posts and back/forward keep a tab in its group (sign-in flows)', async () => {
  await navigate(1, 'https://dev.tracker.example.com/');
  const groupId = fake.tabs.get(1).groupId;
  await navigate(1, 'https://login.example.com/authorize', { transitionType: 'link', transitionQualifiers: ['server_redirect'] });
  await navigate(1, 'https://login.example.com/mfa', { transitionType: 'form_submit' });
  await navigate(1, 'https://news.example.com/', { transitionType: 'link', transitionQualifiers: ['forward_back'] });
  assert.equal(fake.tabs.get(1).groupId, groupId);
});

test('a tab in a group you made yourself is never ungrouped', async () => {
  fake.groups.push({ id: 50, windowId: 7, title: 'Research', color: 'blue' });
  fake.tabs.get(1).groupId = 50;
  await navigate(1, 'https://news.example.com/', { transitionType: 'link' });
  assert.equal(fake.tabs.get(1).groupId, 50);
  assert.equal(calls.length, 0);
});

test('a grouped tab that clicks a "new window" bookmark keeps its group', async () => {
  await navigate(1, 'https://dev.tracker.example.com/');
  calls.length = 0;
  await navigate(1, 'https://reports.example.com/');
  assert.deepEqual(calls.map((c) => c[0]), ['windows.create', 'tabs.goBack']);
  assert.notEqual(fake.tabs.get(1).groupId, -1);
});
