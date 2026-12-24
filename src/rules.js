// Pure rule logic, shared by the service worker, the options page and the tests.
// Nothing in this file touches the chrome.* APIs.

/** Colours Chrome allows for tab groups. */
export const GROUP_COLORS = ['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange'];

/** Colour for a new group: the first one not in use, trying grey last because it's hard to spot. */
export function pickNewGroupColor(usedColors = []) {
  const used = new Set(usedColors);
  return [...GROUP_COLORS.filter((c) => c !== 'grey'), 'grey'].find((c) => !used.has(c)) ?? 'grey';
}

// ---------------------------------------------------------------------------
// Optional emoji on a group. The tab group's title is "<emoji> <name>".

const EMOJI = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u;
const LEADING_EMOJI = /^(?:[\p{Extended_Pictographic}\p{Regional_Indicator}\u{1F3FB}-\u{1F3FF}\uFE0F\u200D\u20E3]+\s*)+/u;

/** The first character of `text` if it's an emoji (flags and joined emoji kept whole), else ''. */
export function cleanEmoji(text) {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) return '';
  const [first] = new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(trimmed);
  return first && EMOJI.test(first.segment) ? first.segment : '';
}

/** What the tab group is called in the tab strip. */
export function groupTitle(group) {
  return group.emoji ? `${group.emoji} ${group.name}` : group.name;
}

/** Whether an open tab group's title belongs to `group`, ignoring any emoji at the start of either. */
export function titleMatchesGroup(title, group) {
  const bare = (s) => String(s ?? '').replace(LEADING_EMOJI, '').trim();
  return bare(title) === bare(group.name);
}

export const ACTION_LABELS = {
  none: 'Open normally',
  tab: 'Open in new tab',
  window: 'Open in new window',
  group: 'Open in group',
};

/**
 * Canonical form used to compare a page URL with a bookmark URL:
 * lower-case host, no hash, no trailing slash. Non-web URLs return null.
 */
export function normalizeUrl(raw) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:' && u.protocol !== 'file:') return null;
  const path = u.pathname.replace(/\/+$/, '');
  return `${u.protocol}//${u.host}${path}${u.search}`;
}

/**
 * Walks the bookmark tree and returns Map<normalizedUrl, match> for every link
 * that has a rule, either its own or one inherited from the nearest folder above it.
 * A link's own rule beats an inherited one when the same URL is bookmarked twice;
 * otherwise the first one in tree order wins.
 *
 * @param {chrome.bookmarks.BookmarkTreeNode[]} tree
 * @param {Record<string, {action: string, groupId?: string}>} bookmarkRules keyed by bookmark id
 */
export function buildIndex(tree, bookmarkRules = {}) {
  const index = new Map();
  const walk = (node, inherited) => {
    const own = bookmarkRules[node.id];
    const effective = own
      ? { rule: own, sourceId: node.id, sourceTitle: node.title, inherited: false }
      : inherited
        ? { ...inherited, inherited: true }
        : null;
    if (node.url && effective) {
      const key = normalizeUrl(node.url);
      const existing = key && index.get(key);
      if (key && (!existing || (existing.inherited && !effective.inherited))) index.set(key, effective);
    }
    for (const child of node.children ?? []) walk(child, effective);
  };
  for (const root of tree) walk(root, null);
  return index;
}

/**
 * Site patterns: `*` is a wildcard and the scheme is optional.
 *   - No slash: matched against the host, e.g. `*.example.com`, `mail.*`, `localhost`.
 *   - With a slash: matched as a prefix of host + path, e.g. `example.com/docs`.
 */
export function sitePatternMatches(pattern, url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  const p = String(pattern ?? '')
    .trim()
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
  if (!p) return false;
  const body = p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  if (p.includes('/')) {
    return new RegExp(`^${body}`).test(`${u.host}${u.pathname}${u.search}`.toLowerCase());
  }
  const re = new RegExp(`^${body}$`);
  return re.test(u.hostname.toLowerCase()) || re.test(u.host.toLowerCase());
}

/** Lower-case host (with port) of a web URL, or null. */
export function hostOf(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.host.toLowerCase() : null;
  } catch {
    return null;
  }
}

/**
 * Sites taken from bookmarks: every link with a group rule (its own or its folder's)
 * also covers the rest of its host, so a deep link to the same app joins the same group.
 * Worked out from the bookmarks each time, never stored.
 *
 * A host whose bookmarks point at two different groups is a clash: it is left out of
 * `sites` and listed in `clashes`, so the user can write a site rule for it.
 * Hosts in `ignoredSites` stay in `sites` with `off: true` so the page can show them.
 *
 * @param {ReturnType<typeof buildIndex>} index
 * @param {string[]} ignoredSites hosts the user switched off
 */
export function deriveBookmarkSites(index, ignoredSites = []) {
  const ignored = new Set(ignoredSites.map((h) => String(h).trim().toLowerCase()));
  const byHost = new Map();
  for (const [url, hit] of index) {
    if (hit.rule.action !== 'group' || !hit.rule.groupId) continue;
    const host = hostOf(url);
    if (!host) continue;
    const entry = byHost.get(host);
    if (!entry) byHost.set(host, { host, groupIds: [hit.rule.groupId], sourceTitle: hit.sourceTitle });
    else if (!entry.groupIds.includes(hit.rule.groupId)) entry.groupIds.push(hit.rule.groupId);
  }
  const sites = [];
  const clashes = [];
  for (const { host, groupIds, sourceTitle } of byHost.values()) {
    if (groupIds.length > 1) clashes.push({ host, groupIds });
    else sites.push({ host, groupId: groupIds[0], sourceTitle, off: ignored.has(host) });
  }
  return { sites, clashes };
}

/**
 * Sites from bookmarks in display order: 'url' sorts by host, 'rule' by group label then host.
 * @param {(groupId: string) => string} groupLabel
 */
export function sortBookmarkSites(sites, by, groupLabel) {
  const byHost = (a, b) => a.host.localeCompare(b.host);
  const sorted = [...sites];
  if (by === 'rule') {
    sorted.sort((a, b) => String(groupLabel(a.groupId) ?? '').localeCompare(String(groupLabel(b.groupId) ?? ''), undefined, { sensitivity: 'base' }) || byHost(a, b));
  } else {
    sorted.sort(byHost);
  }
  return sorted;
}

/**
 * Finds the rule for a URL, in this order:
 *   1. a bookmark with this exact address (including "Open normally"),
 *   2. the user's own site rules, in list order,
 *   3. sites taken from bookmarks (see deriveBookmarkSites), skipping ones switched off.
 *
 * @returns {{rule: {action: string, groupId?: string}, source: {kind: 'bookmark'|'folder'|'site'|'bookmarkSite', id: string, title: string}} | null}
 */
export function resolveRule(url, { index, siteRules = [], bookmarkSites = [] }) {
  const key = normalizeUrl(url);
  if (!key) return null;
  const hit = index.get(key);
  if (hit) {
    return {
      rule: hit.rule,
      source: { kind: hit.inherited ? 'folder' : 'bookmark', id: hit.sourceId, title: hit.sourceTitle },
    };
  }
  const site = siteRules.find((r) => r.groupId && sitePatternMatches(r.pattern, url));
  if (site) {
    return {
      rule: { action: 'group', groupId: site.groupId },
      source: { kind: 'site', id: site.id, title: site.pattern },
    };
  }
  const host = hostOf(url);
  const fromBookmark = host && bookmarkSites.find((s) => !s.off && s.host === host);
  if (fromBookmark) {
    return {
      rule: { action: 'group', groupId: fromBookmark.groupId },
      source: { kind: 'bookmarkSite', id: fromBookmark.host, title: fromBookmark.sourceTitle },
    };
  }
  return null;
}

/**
 * Decides what to do with a tab whose top frame just committed a navigation that matched a rule.
 *
 * @returns {'none'|'group'|'reopenInNewTab'|'reopenInNewWindow'|'moveToNewWindow'}
 */
export function planAction({ rule, transitionType, transitionQualifiers = [], isFreshTab, windowTabCount }) {
  if (!rule || rule.action === 'none') return 'none';
  // Never fight the user on reloads or back/forward (this also covers our own goBack()).
  if (transitionType === 'reload' || transitionQualifiers.includes('forward_back')) return 'none';

  if (rule.action === 'group') return rule.groupId ? 'group' : 'none';

  // New-tab and new-window rules are about how a *bookmark* opens, so only react to bookmark clicks.
  if (transitionType !== 'auto_bookmark' || transitionQualifiers.includes('client_redirect')) return 'none';

  if (rule.action === 'tab') return isFreshTab ? 'none' : 'reopenInNewTab';
  if (rule.action === 'window') {
    if (!isFreshTab) return 'reopenInNewWindow';
    return windowTabCount > 1 ? 'moveToNewWindow' : 'none';
  }
  return 'none';
}

// Navigations the user started themselves. Redirects, form posts (sign-in pages),
// reloads and back/forward are left out so a login round trip never pulls a tab out.
const LEAVE_TRANSITIONS = new Set(['link', 'typed', 'auto_bookmark', 'generated', 'keyword']);
const NOT_USER_STARTED = ['server_redirect', 'client_redirect', 'forward_back'];

/** Should a tab already in one of our groups leave it after this navigation? */
export function planLeave({ rule, transitionType, transitionQualifiers = [] }) {
  if (rule?.action === 'group' && rule.groupId) return false;
  if (!LEAVE_TRANSITIONS.has(transitionType)) return false;
  return !transitionQualifiers.some((q) => NOT_USER_STARTED.includes(q));
}

/** A tab that was showing nothing worth keeping before this navigation. */
export function isBlankUrl(url) {
  return !url || /^(about:blank|chrome:\/\/newtab|chrome:\/\/new-tab-page|chrome-search:\/\/)/.test(url);
}

export function describeRule(rule, groups = []) {
  if (!rule) return 'No rule';
  if (rule.action === 'group') {
    const group = groups.find((g) => g.id === rule.groupId);
    return group ? `Group: ${groupTitle(group)}` : 'Group: (deleted)';
  }
  return ACTION_LABELS[rule.action] ?? rule.action;
}
