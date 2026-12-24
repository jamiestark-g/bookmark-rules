// Service worker: watches top-frame navigations and applies the matching rule to the tab.
//
// Chrome gives extensions no "bookmark clicked" event and no way to change how the
// native bookmark bar opens links, so we react right after the navigation commits.

import { buildIndex, deriveBookmarkSites, resolveRule, planAction, planLeave, isBlankUrl, groupTitle, titleMatchesGroup } from './rules.js';

const REQUEST_TTL_MS = 60_000;

/** tabId -> { url, at }: the URL a navigation started with, before any SSO/server redirects. */
const pendingRequests = new Map();

// ---------------------------------------------------------------------------
// Rule state (bookmark tree + stored rules), cached until something changes.

let statePromise = null;

function loadState() {
  statePromise ??= (async () => {
    const [{ groups = [], bookmarkRules = {}, siteRules = [], ignoredSites = [] }, tree] = await Promise.all([
      chrome.storage.local.get(['groups', 'bookmarkRules', 'siteRules', 'ignoredSites']),
      chrome.bookmarks.getTree(),
    ]);
    const index = buildIndex(tree, bookmarkRules);
    return { groups, siteRules, index, bookmarkSites: deriveBookmarkSites(index, ignoredSites).sites };
  })().catch((err) => {
    statePromise = null;
    throw err;
  });
  return statePromise;
}

const invalidate = () => {
  statePromise = null;
};

chrome.storage.onChanged.addListener((_changes, area) => {
  if (area === 'local') invalidate();
});
chrome.bookmarks.onCreated.addListener(invalidate);
chrome.bookmarks.onChanged.addListener(invalidate);
chrome.bookmarks.onMoved.addListener(invalidate);
chrome.bookmarks.onChildrenReordered.addListener(invalidate);
chrome.bookmarks.onImportEnded.addListener(invalidate);

// Drop rules that belonged to deleted bookmarks or folders.
chrome.bookmarks.onRemoved.addListener(async (_id, { node }) => {
  invalidate();
  const ids = [];
  const collect = (n) => {
    ids.push(n.id);
    n.children?.forEach(collect);
  };
  collect(node);
  const { bookmarkRules = {} } = await chrome.storage.local.get('bookmarkRules');
  if (ids.some((id) => id in bookmarkRules)) {
    for (const id of ids) delete bookmarkRules[id];
    await chrome.storage.local.set({ bookmarkRules });
  }
});

// ---------------------------------------------------------------------------
// Per-tab memory of the last committed URL, so we know whether a tab was blank
// (new tab page) or was showing something before this navigation. Session storage
// survives the service worker going to sleep.

const lastUrlKey = (tabId) => `lastUrl:${tabId}`;

async function swapLastUrl(tabId, url) {
  const key = lastUrlKey(tabId);
  const { [key]: previous } = await chrome.storage.session.get(key);
  await chrome.storage.session.set({ [key]: url });
  return previous;
}

chrome.tabs.onRemoved.addListener((tabId) => {
  pendingRequests.delete(tabId);
  chrome.storage.session.remove(lastUrlKey(tabId));
});

// ---------------------------------------------------------------------------
// Navigation handling.

const isTopFrame = (d) => d.frameId === 0 && d.documentLifecycle !== 'prerender' && d.tabId >= 0;

chrome.webNavigation.onBeforeNavigate.addListener((d) => {
  if (isTopFrame(d)) pendingRequests.set(d.tabId, { url: d.url, at: Date.now() });
});

chrome.webNavigation.onCommitted.addListener((d) => {
  if (!isTopFrame(d)) return;
  handleCommit(d).catch((err) => console.warn('[bookmark-rules]', err));
});

async function handleCommit(d) {
  const previousUrl = await swapLastUrl(d.tabId, d.url);

  // Match the URL the user asked for first (a bookmark), then where it landed.
  const request = pendingRequests.get(d.tabId);
  pendingRequests.delete(d.tabId);
  const candidates = [];
  if (request && Date.now() - request.at < REQUEST_TTL_MS) candidates.push(request.url);
  candidates.push(d.url);

  const state = await loadState();
  let match = null;
  let matchedUrl = null;
  for (const url of candidates) {
    match = resolveRule(url, state);
    if (match) {
      matchedUrl = url;
      break;
    }
  }
  const tab = await chrome.tabs.get(d.tabId).catch(() => null);
  if (!tab) return;

  const windowTabs = await chrome.tabs.query({ windowId: tab.windowId });

  const plan = planAction({
    rule: match?.rule,
    transitionType: d.transitionType,
    transitionQualifiers: d.transitionQualifiers,
    isFreshTab: isBlankUrl(previousUrl),
    windowTabCount: windowTabs.length,
  });

  // A tab that reopens its link elsewhere goes back, so it keeps its group.
  if (plan === 'none' && planLeave({ rule: match?.rule, transitionType: d.transitionType, transitionQualifiers: d.transitionQualifiers })) {
    await leaveOurGroup(tab, state.groups);
    return;
  }

  switch (plan) {
    case 'group': {
      const group = state.groups.find((g) => g.id === match.rule.groupId);
      if (group) await addToGroup(tab.id, group);
      break;
    }
    case 'moveToNewWindow':
      await chrome.windows.create({ tabId: tab.id, focused: true });
      break;
    case 'reopenInNewTab':
      await chrome.tabs.create({
        url: matchedUrl,
        windowId: tab.windowId,
        index: tab.index + 1,
        openerTabId: tab.id,
        active: true,
      });
      await chrome.tabs.goBack(tab.id).catch(() => {});
      break;
    case 'reopenInNewWindow':
      await chrome.windows.create({ url: matchedUrl, focused: true });
      await chrome.tabs.goBack(tab.id).catch(() => {});
      break;
    default:
      break;
  }
}

// ---------------------------------------------------------------------------
// Tab groups. Calls are serialised so "Open all" on a folder makes one group, not five.

let groupQueue = Promise.resolve();

function serialise(fn) {
  const run = groupQueue.then(fn, fn);
  groupQueue = run.catch(() => {});
  return run;
}

/** Chrome refuses tab edits while the user is dragging a tab; retry briefly. */
async function withRetry(fn, attempts = 5) {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (err) {
      if (i >= attempts - 1 || !/cannot be edited|dragging/i.test(String(err?.message))) throw err;
      await new Promise((resolve) => setTimeout(resolve, 150 * (i + 1)));
    }
  }
}

function addToGroup(tabId, group) {
  return serialise(() =>
    withRetry(async () => {
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (!tab || tab.pinned) return; // pinned tabs can't be grouped

      const groupsInWindow = await chrome.tabGroups.query({ windowId: tab.windowId });
      const title = groupTitle(group);
      // Match by name, ignoring any emoji, so adding or changing the emoji renames the open group.
      const existing =
        groupsInWindow.find((g) => g.title === title) ?? groupsInWindow.find((g) => titleMatchesGroup(g.title, group));
      if (existing) {
        if (tab.groupId !== existing.id) await chrome.tabs.group({ tabIds: tab.id, groupId: existing.id });
        const changes = {};
        if (existing.color !== group.color) changes.color = group.color;
        if (existing.title !== title) changes.title = title;
        if (Object.keys(changes).length) await chrome.tabGroups.update(existing.id, changes);
        return;
      }
      const groupId = await chrome.tabs.group({ tabIds: tab.id, createProperties: { windowId: tab.windowId } });
      await chrome.tabGroups.update(groupId, { title, color: group.color });
    }),
  );
}

/** Take a tab out of its group, but only a group this extension manages, never one made by hand. */
function leaveOurGroup(tab, groups) {
  if (tab.groupId === undefined || tab.groupId < 0) return;
  return serialise(() =>
    withRetry(async () => {
      const current = await chrome.tabs.get(tab.id).catch(() => null);
      if (!current || current.groupId !== tab.groupId) return;
      const tabGroup = await chrome.tabGroups.get(current.groupId).catch(() => null);
      if (!tabGroup || !groups.some((g) => titleMatchesGroup(tabGroup.title, g))) return;
      await chrome.tabs.ungroup(current.id);
    }),
  );
}

// ---------------------------------------------------------------------------
// Toolbar button and first install both open the rules page.

chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());
chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === 'install') chrome.runtime.openOptionsPage();
});
