// Shareable JSON form of the rules.
//
// Bookmark ids are different on every machine, so the shared form refers to
//   - groups by name,
//   - folders by their path below a root folder (["Work", "Projects"]), matched in any root,
//   - links by URL.
//
// Two shapes:
//   - a whole setup file: { format, version, groups, bookmarkRules, siteRules, ignoredSites? }  (header Import/Download)
//   - one section: a plain list of bookmark rules or site rules                  (each card's JSON view)
// Pure functions: no chrome.* calls.

import { GROUP_COLORS, cleanEmoji, normalizeUrl, pickNewGroupColor } from './rules.js';

export const FORMAT = 'bookmark-rules';
export const VERSION = 1;
const ACTIONS = ['none', 'tab', 'window', 'group'];

const sameName = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

/** Hosts, lower-cased, without duplicates, sorted. */
function cleanHosts(list) {
  return [...new Set(list.map((h) => String(h).trim().toLowerCase()).filter(Boolean))].sort();
}

/** Visits every node with its path below the root folders. A root folder's own path is [its title]. */
function walkWithPaths(tree, visit) {
  const walk = (node, path) => {
    visit(node, path);
    for (const child of node.children ?? []) {
      walk(child, child.url ? path : [...path, child.title]);
    }
  };
  for (const top of tree) {
    for (const root of top.children ?? []) {
      visit(root, [root.title]);
      for (const child of root.children ?? []) walk(child, child.url ? [] : [child.title]);
    }
  }
}

// ---------------------------------------------------------------------------
// Export

/** Current state -> plain object ready for JSON.stringify. */
export function exportConfig({ groups = [], bookmarkRules = {}, siteRules = [], ignoredSites = [], tree = [] }) {
  const groupName = (id) => groups.find((g) => g.id === id)?.name;
  const toShared = (rule) => {
    if (rule.action !== 'group') return { action: rule.action };
    const name = groupName(rule.groupId);
    return name ? { action: 'group', group: name } : null; // rule points at a deleted group
  };

  const out = [];
  const seen = new Set();
  walkWithPaths(tree, (node, path) => {
    const rule = bookmarkRules[node.id];
    if (!rule) return;
    const shared = toShared(rule);
    if (!shared) return;
    const entry = node.url ? { url: node.url, title: node.title, ...shared } : { folder: path, ...shared };
    const key = node.url ? `u:${normalizeUrl(node.url)}` : `f:${path.join('\u0000').toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(entry);
  });

  const config = {
    format: FORMAT,
    version: VERSION,
    groups: groups.map(({ name, color, emoji }) => (emoji ? { name, color, emoji } : { name, color })),
    bookmarkRules: out,
    siteRules: siteRules
      .filter((r) => r.pattern && groupName(r.groupId))
      .map((r) => ({ pattern: r.pattern, group: groupName(r.groupId) })),
  };
  const ignored = cleanHosts(ignoredSites);
  if (ignored.length) config.ignoredSites = ignored; // sites switched off in "From your bookmarks"
  return config;
}

/** One section ('bookmarkRules' or 'siteRules') of the current state, as a plain list. */
export function exportSection(key, state) {
  return exportConfig(state)[key];
}

// ---------------------------------------------------------------------------
// Validation

function readJson(text) {
  try {
    return { data: JSON.parse(text) };
  } catch (err) {
    return { error: `Not valid JSON: ${err.message}` };
  }
}

function validateGroups(list, errors) {
  const groups = list.map((g, i) => {
    const at = `groups[${i}]`;
    const name = typeof g?.name === 'string' ? g.name.trim() : '';
    if (!name) errors.push(`${at}: needs a name.`);
    if (!GROUP_COLORS.includes(g?.color)) {
      errors.push(`${at}: colour ${JSON.stringify(g?.color)} isn't one of ${GROUP_COLORS.join(', ')}.`);
    }
    const group = { name, color: g?.color };
    if (g?.emoji !== undefined && g?.emoji !== '') {
      const emoji = cleanEmoji(g.emoji);
      if (emoji) group.emoji = emoji;
      else errors.push(`${at}: "emoji" must be a single emoji, like "💼", or left out.`);
    }
    return group;
  });
  groups.forEach((g, i) => {
    if (g.name && groups.findIndex((other) => sameName(other.name, g.name)) !== i) {
      errors.push(`groups[${i}]: the name "${g.name}" is used more than once.`);
    }
  });
  return groups;
}

/** checkGroup(at, name) pushes an error if a group reference is not acceptable. */
function validateBookmarkRules(list, errors, checkGroup, label = (i) => `bookmarkRules[${i}]`) {
  return list.map((r, i) => {
    const at = label(i);
    if (!r || typeof r !== 'object' || Array.isArray(r)) {
      errors.push(`${at}: must be an object like { "folder": ["Work"], "action": "group", "group": "Work" }.`);
      return null;
    }
    const hasFolder = r.folder !== undefined;
    const hasUrl = r.url !== undefined;
    let folder;
    if (hasFolder === hasUrl) {
      errors.push(`${at}: needs either "folder" or "url"${hasFolder ? ', not both' : ''}.`);
    } else if (hasFolder) {
      folder = typeof r.folder === 'string' ? [r.folder] : r.folder;
      if (!Array.isArray(folder) || !folder.length || folder.some((s) => typeof s !== 'string' || !s.trim())) {
        errors.push(`${at}: "folder" must be a list of folder names, e.g. ["Work", "Projects"].`);
      }
    } else if (typeof r.url !== 'string' || !normalizeUrl(r.url)) {
      errors.push(`${at}: "url" must be a web address.`);
    }
    if (!ACTIONS.includes(r.action)) {
      errors.push(`${at}: action ${JSON.stringify(r.action)} isn't one of ${ACTIONS.join(', ')}.`);
    } else if (r.action === 'group') {
      checkGroup(at, r.group);
    }
    return { ...(hasFolder ? { folder } : { url: r.url, title: r.title }), action: r.action, group: r.group };
  });
}

function validateSiteRules(list, errors, checkGroup, label = (i) => `siteRules[${i}]`) {
  return list.map((r, i) => {
    const at = label(i);
    if (typeof r?.pattern !== 'string' || !r.pattern.trim()) errors.push(`${at}: needs a pattern.`);
    checkGroup(at, r?.group);
    return { pattern: r?.pattern?.trim(), group: r?.group };
  });
}

const needsGroupName = (errors) => (at, name) => {
  if (typeof name !== 'string' || !name.trim()) {
    errors.push(`${at}: needs a "group".`);
    return false;
  }
  return true;
};

/**
 * Whole setup file text -> { config, errors }. config is null when there are errors.
 * Folder paths given as a single string are turned into a one-item array.
 */
export function parseConfig(text) {
  const { data, error } = readJson(text);
  if (error) return { config: null, errors: [error] };
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { config: null, errors: ['The file must be a JSON object, like { "groups": [...], "bookmarkRules": [...] }.'] };
  }
  if (data.format !== undefined && data.format !== FORMAT) {
    return { config: null, errors: [`"format" must be "${FORMAT}", not ${JSON.stringify(data.format)}.`] };
  }
  if (data.version !== undefined && data.version !== VERSION) {
    return { config: null, errors: [`This extension reads version ${VERSION} files; this one says version ${JSON.stringify(data.version)}.`] };
  }

  const errors = [];
  const list = (key) => {
    if (data[key] === undefined) return [];
    if (!Array.isArray(data[key])) {
      errors.push(`"${key}" must be a list ([ ... ]).`);
      return [];
    }
    return data[key];
  };

  const groups = validateGroups(list('groups'), errors);
  const hasName = needsGroupName(errors);
  const checkGroup = (at, name) => {
    if (hasName(at, name) && !groups.some((g) => g.name && sameName(g.name, name))) {
      errors.push(`${at}: group "${name}" isn't in "groups".`);
    }
  };
  const bookmarkRules = validateBookmarkRules(list('bookmarkRules'), errors, checkGroup);
  const siteRules = validateSiteRules(list('siteRules'), errors, checkGroup);
  const ignoredList = list('ignoredSites');
  ignoredList.forEach((h, i) => {
    if (typeof h !== 'string' || !h.trim()) errors.push(`ignoredSites[${i}]: must be a site address in quotes, like "wiki.example.com".`);
  });

  if (errors.length) return { config: null, errors };
  return { config: { groups, bookmarkRules, siteRules, ignoredSites: cleanHosts(ignoredList) }, errors: [] };
}

/**
 * One section's text -> { entries, groupHints, errors }. entries is null when there are errors.
 * Accepts the plain list, or a whole setup file (then only its `key` list is used, and its
 * groups' colours are kept as hints for any group that has to be created).
 * Unknown group names are allowed here: applying creates them.
 */
export function parseSection(text, key) {
  const { data, error } = readJson(text);
  if (error) return { entries: null, groupHints: [], errors: [error] };

  let list;
  let groupHints = [];
  if (Array.isArray(data)) {
    list = data;
  } else if (data && typeof data === 'object' && Array.isArray(data[key])) {
    list = data[key];
    if (Array.isArray(data.groups)) {
      groupHints = data.groups
        .filter((g) => typeof g?.name === 'string' && GROUP_COLORS.includes(g.color))
        .map(({ name, color, emoji }) => ({ name: name.trim(), color, ...(cleanEmoji(emoji) ? { emoji: cleanEmoji(emoji) } : {}) }));
    }
  } else {
    return { entries: null, groupHints: [], errors: ['Expected a list of rules: [ { ... }, { ... } ].'] };
  }

  const errors = [];
  const validate = key === 'bookmarkRules' ? validateBookmarkRules : validateSiteRules;
  const entries = validate(list, errors, needsGroupName(errors), (i) => `Rule ${i + 1}`);
  if (errors.length) return { entries: null, groupHints: [], errors };
  return { entries, groupHints, errors: [] };
}

// ---------------------------------------------------------------------------
// Import planning

/** Shared by whole-file and section imports. groupIdFor(name) is only called for rules that match. */
function matchBookmarkRules(entries, tree, groupIdFor) {
  const folders = [];
  const links = [];
  walkWithPaths(tree, (node, path) => (node.url ? links : folders).push({ node, path }));

  const bookmarkRules = {};
  const warnings = [];
  for (const rule of entries) {
    let targets;
    if (rule.folder) {
      targets = folders.filter(
        ({ path }) => path.length === rule.folder.length && path.every((p, i) => sameName(p, rule.folder[i])),
      );
      if (!targets.length) warnings.push(`No folder "${rule.folder.join(' / ')}" in your bookmarks, so its rule is skipped.`);
    } else {
      const key = normalizeUrl(rule.url);
      targets = links.filter(({ node }) => normalizeUrl(node.url) === key);
      if (!targets.length) warnings.push(`No bookmark for ${rule.url} in your bookmarks, so its rule is skipped.`);
    }
    if (!targets.length) continue;
    const local = rule.action === 'group' ? { action: 'group', groupId: groupIdFor(rule.group) } : { action: rule.action };
    for (const { node } of targets) bookmarkRules[node.id] = { ...local };
  }
  return { bookmarkRules, warnings };
}

/**
 * Parsed whole setup + this machine's bookmarks -> the state to store, replacing the current one.
 * Groups with a name that already exists keep their id. Rules that match nothing here
 * are skipped and listed in `warnings`.
 */
export function planImport(config, { tree, groups: currentGroups = [], newId = () => crypto.randomUUID() }) {
  const groups = config.groups.map((g) => {
    const existing = currentGroups.find((c) => sameName(c.name, g.name));
    return { id: existing?.id ?? newId(), name: g.name, color: g.color, ...(g.emoji ? { emoji: g.emoji } : {}) };
  });
  const groupIdFor = (name) => groups.find((g) => sameName(g.name, name))?.id;

  const { bookmarkRules, warnings } = matchBookmarkRules(config.bookmarkRules, tree, groupIdFor);
  const siteRules = config.siteRules.map((r) => ({ id: newId(), pattern: r.pattern, groupId: groupIdFor(r.group) }));

  return {
    groups,
    bookmarkRules,
    siteRules,
    ignoredSites: config.ignoredSites ?? [],
    warnings,
    summary: {
      groups: groups.length,
      bookmarkRules: Object.keys(bookmarkRules).length,
      siteRules: siteRules.length,
      skipped: warnings.length,
    },
  };
}

/**
 * Parsed section -> { groups, rules, warnings, created }. `rules` replaces that section only;
 * `groups` is the current groups plus any created for unknown names (never fewer).
 */
export function planSection(key, entries, { tree, groups: currentGroups = [], groupHints = [], newId = () => crypto.randomUUID() }) {
  const groups = currentGroups.map((g) => ({ ...g }));
  const created = [];
  const groupIdFor = (name) => {
    let group = groups.find((g) => sameName(g.name, name));
    if (!group) {
      const hint = groupHints.find((h) => sameName(h.name, name));
      const color = hint?.color ?? pickNewGroupColor(groups.map((g) => g.color));
      group = { id: newId(), name: name.trim(), color, ...(hint?.emoji ? { emoji: hint.emoji } : {}) };
      groups.push(group);
      created.push(group.name);
    }
    return group.id;
  };

  if (key === 'bookmarkRules') {
    const { bookmarkRules, warnings } = matchBookmarkRules(entries, tree, groupIdFor);
    return { groups, rules: bookmarkRules, warnings, created, count: Object.keys(bookmarkRules).length };
  }
  const siteRules = entries.map((r) => ({ id: newId(), pattern: r.pattern, groupId: groupIdFor(r.group) }));
  return { groups, rules: siteRules, warnings: [], created, count: siteRules.length };
}
