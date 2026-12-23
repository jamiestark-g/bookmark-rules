import {
  GROUP_COLORS,
  ACTION_LABELS,
  buildIndex,
  deriveBookmarkSites,
  sortBookmarkSites,
  resolveRule,
  describeRule,
  pickNewGroupColor,
  cleanEmoji,
  groupTitle,
} from './rules.js';
import { exportConfig, exportSection, parseConfig, parseSection, planImport, planSection } from './portable.js';

// Opened as a plain web page (for development), there is no extension API: use sample data.
if (!globalThis.chrome?.storage?.local) await import('../dev/mock-chrome.js');

const $ = (selector, root = document) => root.querySelector(selector);

let groups = [];
let bookmarkRules = {};
let siteRules = [];
let ignoredSites = []; // hosts switched off in "From your bookmarks"
let tree = [];

const openFolders = new Set(JSON.parse(localStorage.getItem('openFolders') ?? '["1"]'));

// ---------------------------------------------------------------------------
// Helpers

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value == null || value === false) continue;
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key === 'class') node.className = value;
    else if (key === 'style') node.style.cssText = value;
    else node.setAttribute(key, value === true ? '' : value);
  }
  node.append(...children.flat(Infinity).filter((c) => c != null && c !== false));
  return node;
}

const swatch = (color) => el('span', { class: 'swatch', style: `--swatch: var(--c-${color})`, 'aria-hidden': 'true' });
const groupById = (id) => groups.find((g) => g.id === id);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

let savedTimer;
async function save(partial) {
  await chrome.storage.local.set(partial);
  const badge = $('#saved');
  badge.textContent = 'Saved';
  badge.classList.add('show');
  clearTimeout(savedTimer);
  savedTimer = setTimeout(() => badge.classList.remove('show'), 1200);
}

function downloadText(text, fileName) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const link = el('a', { href: url, download: fileName });
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function pickFile(input) {
  return new Promise((resolve) => {
    input.onchange = async () => {
      const file = input.files?.[0];
      input.value = '';
      resolve(file ? await file.text() : null);
    };
    input.click();
  });
}

function render({ focusSelector } = {}) {
  renderTree();
  renderSiteRules();
  renderBookmarkSites();
  renderGroups();
  renderTest();
  for (const editor of jsonEditors) editor.refresh();
  if (focusSelector) document.querySelector(focusSelector)?.focus();
}

// ---------------------------------------------------------------------------
// Cards: collapsible, and Visual | JSON where offered. State is remembered per card.

const cardState = JSON.parse(localStorage.getItem('cardState') ?? '{}');
const saveCardState = () => localStorage.setItem('cardState', JSON.stringify(cardState));

function setCardOpen(card, open) {
  const name = card.dataset.card;
  cardState[name] = { ...cardState[name], open };
  saveCardState();
  $('.card-toggle', card).setAttribute('aria-expanded', String(open));
  $('.card-body', card).hidden = !open;
}

function setCardView(card, view) {
  const name = card.dataset.card;
  cardState[name] = { ...cardState[name], view };
  saveCardState();
  for (const button of card.querySelectorAll('.view-switch button')) {
    button.setAttribute('aria-pressed', String(button.dataset.view === view));
  }
  for (const pane of card.querySelectorAll('[data-pane]')) pane.hidden = pane.dataset.pane !== view;
}

for (const card of document.querySelectorAll('.card')) {
  const state = cardState[card.dataset.card] ?? {};
  setCardOpen(card, state.open ?? true);
  if ($('.view-switch', card)) setCardView(card, state.view ?? 'visual');

  $('.card-toggle', card).addEventListener('click', () => setCardOpen(card, $('.card-body', card).hidden));
  for (const button of card.querySelectorAll('.view-switch button')) {
    button.addEventListener('click', () => {
      setCardView(card, button.dataset.view);
      setCardOpen(card, true);
    });
  }
}

// "Check an address" disclosure inside Site rules.
function setCheckerOpen(open) {
  cardState.checker = open;
  saveCardState();
  $('#checker-toggle').setAttribute('aria-expanded', String(open));
  $('#checker-panel').hidden = !open;
}
setCheckerOpen(cardState.checker ?? false);
$('#checker-toggle').addEventListener('click', () => {
  const open = $('#checker-panel').hidden;
  setCheckerOpen(open);
  if (open) $('#test-url').focus();
});

// "From your bookmarks" inside Site rules: collapsed by default, sortable by URL or rule.
function setBookmarkSitesOpen(open) {
  cardState.bookmarkSites = open;
  saveCardState();
  $('#bsites-toggle').setAttribute('aria-expanded', String(open));
  $('#bsites-panel').hidden = !open;
}
setBookmarkSitesOpen(cardState.bookmarkSites ?? false);
$('#bsites-toggle').addEventListener('click', () => setBookmarkSitesOpen($('#bsites-panel').hidden));

let bookmarkSitesSort = cardState.bookmarkSitesSort === 'rule' ? 'rule' : 'url';
function setBookmarkSitesSort(sort) {
  bookmarkSitesSort = sort;
  cardState.bookmarkSitesSort = sort;
  saveCardState();
  for (const button of document.querySelectorAll('[data-sort]')) {
    button.setAttribute('aria-pressed', String(button.dataset.sort === sort));
  }
}
setBookmarkSitesSort(bookmarkSitesSort);
for (const button of document.querySelectorAll('[data-sort]')) {
  button.addEventListener('click', () => {
    setBookmarkSitesSort(button.dataset.sort);
    renderBookmarkSites();
  });
}

// ---------------------------------------------------------------------------
// Bookmark rules (visual)

function ruleValue(rule) {
  if (!rule) return '';
  return rule.action === 'group' ? `group:${rule.groupId}` : rule.action;
}

function parseRuleValue(value) {
  if (!value) return null;
  if (value.startsWith('group:')) return { action: 'group', groupId: value.slice(6) };
  return { action: value };
}

function rulePill(effective) {
  if (!effective) return el('span', { class: 'pill-spacer' });
  const { rule, inherited, fromTitle } = effective;
  const group = rule.action === 'group' ? groupById(rule.groupId) : null;
  const label = group ? groupTitle(group) : describeRule(rule, groups);
  return el(
    'span',
    {
      class: `pill${inherited ? ' inherited' : ''}`,
      title: inherited ? `From folder "${fromTitle}"` : 'Set here',
    },
    group ? swatch(group.color) : null,
    inherited ? `${label} · from ${fromTitle}` : label,
  );
}

function ruleSelect(node, inherited) {
  const own = bookmarkRules[node.id];
  const inheritLabel = inherited ? `Same as folder (${describeRule(inherited.rule, groups)})` : 'No rule';
  const select = el(
    'select',
    {
      class: `rule-select${own ? ' has-rule' : ''}`,
      'aria-label': `Rule for ${node.title || node.url}`,
      'data-focus': `rule-${node.id}`,
      onchange: async (e) => {
        const rule = parseRuleValue(e.target.value);
        if (rule) bookmarkRules[node.id] = rule;
        else delete bookmarkRules[node.id];
        await save({ bookmarkRules });
        render({ focusSelector: `[data-focus="rule-${node.id}"]` });
      },
    },
    el('option', { value: '' }, inheritLabel),
    el('option', { value: 'none' }, ACTION_LABELS.none),
    el('option', { value: 'tab' }, ACTION_LABELS.tab),
    el('option', { value: 'window' }, ACTION_LABELS.window),
    groups.length
      ? el('optgroup', { label: ACTION_LABELS.group }, groups.map((g) => el('option', { value: `group:${g.id}` }, groupTitle(g))))
      : el('option', { disabled: true }, `${ACTION_LABELS.group} (add one in Group manager)`),
  );
  select.value = ruleValue(own);
  // A rule pointing at a deleted group: show it rather than silently showing "No rule".
  if (own && select.value !== ruleValue(own)) {
    select.append(el('option', { value: ruleValue(own) }, 'Group: (deleted)'));
    select.value = ruleValue(own);
  }
  return select;
}

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}

function renderNode(node, inherited, depth) {
  const own = bookmarkRules[node.id];
  const effective = own
    ? { rule: own, inherited: false, fromTitle: node.title }
    : inherited
      ? { ...inherited, inherited: true }
      : null;
  const wrapper = el('div', { class: 'node' });

  if (node.url) {
    wrapper.append(
      el(
        'div',
        { class: 'node-row', style: `--depth: ${depth}` },
        el('span', { class: 'twisty-spacer' }),
        el('span', { class: 'node-icon', 'aria-hidden': 'true' }, '↗'),
        el('span', { class: 'node-title', title: node.url }, node.title || node.url, el('span', { class: 'node-host' }, hostOf(node.url))),
        rulePill(own ? null : effective),
        ruleSelect(node, inherited),
      ),
    );
    return wrapper;
  }

  const open = openFolders.has(node.id);
  const childBox = el('div', { class: 'children', id: `children-${node.id}`, hidden: !open });
  const toggle = () => {
    if (openFolders.has(node.id)) openFolders.delete(node.id);
    else openFolders.add(node.id);
    localStorage.setItem('openFolders', JSON.stringify([...openFolders]));
    render({ focusSelector: `[data-focus="twisty-${node.id}"]` });
  };
  const count = node.children?.length ?? 0;

  wrapper.append(
    el(
      'div',
      { class: 'node-row', style: `--depth: ${depth}` },
      el('button', {
        type: 'button',
        class: 'twisty',
        'aria-expanded': String(open),
        'aria-controls': `children-${node.id}`,
        'aria-label': `${open ? 'Collapse' : 'Expand'} ${node.title}`,
        'data-focus': `twisty-${node.id}`,
        onclick: toggle,
      }, '▸'),
      el('span', { class: 'node-icon', 'aria-hidden': 'true' }, '▣'),
      el('span', { class: 'node-title folder', onclick: toggle }, node.title || 'Untitled folder',
        el('span', { class: 'node-host' }, plural(count, 'item'))),
      rulePill(own ? null : effective),
      ruleSelect(node, inherited),
    ),
    childBox,
  );

  // Children are only built for open folders, so big bookmark collections stay fast.
  if (open) {
    if (!count) childBox.append(el('p', { class: 'empty node-row', style: `--depth: ${depth + 1}` }, 'Empty folder'));
    for (const child of node.children ?? []) childBox.append(renderNode(child, effective, depth + 1));
  }
  return wrapper;
}

function renderTree() {
  const container = $('#tree');
  container.replaceChildren();
  const roots = tree[0]?.children ?? [];
  if (!roots.length) container.append(el('p', { class: 'empty' }, 'No bookmarks found.'));
  // Root folders (Bookmarks bar, Other bookmarks…) can carry rules too.
  for (const node of roots) container.append(renderNode(node, null, 0));
}

// ---------------------------------------------------------------------------
// Site rules (visual)

function renderSiteRules() {
  const list = $('#site-list');
  list.replaceChildren();
  if (!siteRules.length) list.append(el('p', { class: 'empty' }, 'No site rules.'));
  for (const rule of siteRules) {
    const groupSelect = el(
      'select',
      {
        'aria-label': `Group for ${rule.pattern || 'new site rule'}`,
        onchange: async (e) => {
          rule.groupId = e.target.value;
          await save({ siteRules });
          render();
        },
      },
      el('option', { value: '', disabled: true }, 'Choose a group'),
      groups.map((g) => el('option', { value: g.id }, groupTitle(g))),
    );
    groupSelect.value = groupById(rule.groupId) ? rule.groupId : '';

    list.append(
      el(
        'div',
        { class: 'site-row' },
        el('span', { class: 'node-icon', 'aria-hidden': 'true' }, '◎'),
        el('input', {
          type: 'text',
          value: rule.pattern,
          placeholder: '*.example.com',
          spellcheck: 'false',
          'aria-label': 'Site pattern',
          'data-focus': `site-${rule.id}`,
          onchange: async (e) => {
            rule.pattern = e.target.value.trim();
            await save({ siteRules });
            renderTest();
            for (const editor of jsonEditors) editor.refresh();
          },
        }),
        el('span', { 'aria-hidden': 'true' }, '→'),
        groupSelect,
        el('button', {
          type: 'button',
          class: 'icon',
          title: 'Delete site rule',
          'aria-label': `Delete site rule ${rule.pattern}`,
          onclick: async () => {
            siteRules = siteRules.filter((r) => r !== rule);
            await save({ siteRules });
            render();
          },
        }, '✕'),
      ),
    );
  }
  $('#add-site').disabled = !groups.length;
  $('#add-site').title = groups.length ? '' : 'Add a group in Group manager first';
}

$('#add-site').addEventListener('click', async () => {
  const rule = { id: crypto.randomUUID(), pattern: '', groupId: groups[0]?.id ?? '' };
  siteRules.push(rule);
  await save({ siteRules });
  render({ focusSelector: `[data-focus="site-${rule.id}"]` });
});

// Sites from bookmarks: worked out from the bookmark rules; only the off switches are stored.

const groupPill = (group) => el('span', { class: 'pill' }, swatch(group.color), groupTitle(group));

function renderBookmarkSites() {
  const list = $('#bookmark-sites');
  list.replaceChildren();
  const { sites, clashes } = deriveBookmarkSites(buildIndex(tree, bookmarkRules), ignoredSites);
  const shown = sortBookmarkSites(
    sites.filter((s) => groupById(s.groupId)),
    bookmarkSitesSort,
    (id) => groupById(id)?.name,
  );
  const clashText = clashes.length === 1 ? '1 clash' : `${clashes.length} clashes`;
  $('#bsites-count').textContent = `· ${plural(shown.length, 'site')}${clashes.length ? `, ${clashText}` : ''}`;
  $('#bsites-toggle').classList.toggle('has-clash', clashes.length > 0);
  if (!shown.length && !clashes.length) {
    list.append(el('p', { class: 'empty' }, 'None yet. Give a bookmark or folder a group rule and its site appears here.'));
  }
  for (const site of shown) {
    list.append(
      el(
        'label',
        { class: `site-row bookmark-site${site.off ? ' off' : ''}`, title: site.off ? 'Switched off: not grouped' : '' },
        el('input', {
          type: 'checkbox',
          checked: !site.off,
          'aria-label': `Group ${site.host} with its bookmarks`,
          'data-focus': `bsite-${site.host}`,
          onchange: async (e) => {
            ignoredSites = e.target.checked
              ? ignoredSites.filter((h) => h !== site.host)
              : [...new Set([...ignoredSites, site.host])].sort();
            await save({ ignoredSites });
            render({ focusSelector: `[data-focus="bsite-${CSS.escape(site.host)}"]` });
          },
        }),
        el('span', { class: 'site-host' }, site.host),
        el('span', { 'aria-hidden': 'true' }, '→'),
        groupPill(groupById(site.groupId)),
        el('span', { class: 'usage' }, `from “${site.sourceTitle}”`),
      ),
    );
  }
  for (const clash of clashes) {
    const names = clash.groupIds.map((id) => (groupById(id) ? groupTitle(groupById(id)) : '(deleted group)'));
    list.append(
      el(
        'div',
        { class: 'site-row site-clash' },
        el('span', { class: 'node-icon', 'aria-hidden': 'true' }, '⚠'),
        el('span', { class: 'site-host' }, clash.host),
        el('span', {}, `is bookmarked under ${names.join(' and ')}, so it isn't grouped. Add a site rule above to choose.`),
      ),
    );
  }
}

// Check an address

function renderTest() {
  const url = $('#test-url').value.trim();
  const out = $('#test-result');
  out.replaceChildren();
  if (!url) return;
  const index = buildIndex(tree, bookmarkRules);
  const bookmarkSites = deriveBookmarkSites(index, ignoredSites).sites;
  const match = resolveRule(url, { index, siteRules, bookmarkSites });
  if (!match) {
    out.append('No rule: opens the way Chrome normally would.');
    return;
  }
  const where = {
    bookmark: `the bookmark "${match.source.title}"`,
    folder: `the folder "${match.source.title}"`,
    site: `the site rule "${match.source.title}"`,
    bookmarkSite: `${match.source.id}, a site in your "${match.source.title}" bookmarks`,
  }[match.source.kind];
  out.append(el('strong', {}, describeRule(match.rule, groups)), `, from ${where}.`);
}

$('#test-url').addEventListener('input', renderTest);

// ---------------------------------------------------------------------------
// Group manager

function usageCount(groupId) {
  const fromBookmarks = Object.values(bookmarkRules).filter((r) => r.action === 'group' && r.groupId === groupId).length;
  const fromSites = siteRules.filter((r) => r.groupId === groupId).length;
  return fromBookmarks + fromSites;
}

function renderGroups() {
  const list = $('#group-list');
  list.replaceChildren();
  if (!groups.length) {
    list.append(el('p', { class: 'empty' }, 'No groups yet. Add one to start.'));
  }
  for (const group of groups) {
    const colorSelect = el(
      'select',
      {
        'aria-label': `Colour for ${group.name}`,
        'data-focus': `group-color-${group.id}`,
        onchange: async (e) => {
          group.color = e.target.value;
          await save({ groups });
          render({ focusSelector: `[data-focus="group-color-${group.id}"]` });
        },
      },
      GROUP_COLORS.map((c) => el('option', { value: c }, c[0].toUpperCase() + c.slice(1))),
    );
    colorSelect.value = group.color;

    const used = usageCount(group.id);
    list.append(
      el(
        'div',
        { class: 'group-row' },
        swatch(group.color),
        emojiButton(group),
        el('input', {
          type: 'text',
          value: group.name,
          'aria-label': 'Group name',
          'data-focus': `group-name-${group.id}`,
          onchange: async (e) => {
            const name = e.target.value.trim();
            if (!name) {
              e.target.value = group.name;
              return;
            }
            group.name = name;
            await save({ groups });
            render();
          },
        }),
        colorSelect,
        el('span', { class: 'usage' }, used ? plural(used, 'rule') : 'unused'),
        el('button', {
          type: 'button',
          class: 'icon',
          title: 'Delete group',
          'aria-label': `Delete group ${group.name}`,
          onclick: () => deleteGroup(group),
        }, '✕'),
      ),
    );
  }
}

// Optional emoji per group: a button that opens a small picker. Any emoji can be typed or pasted too.

const EMOJI_CHOICES = [
  '💼', '🏠', '📚', '📝', '📁', '📊', '🗓️', '💬', '📧',
  '🛒', '💰', '✈️', '🎮', '🎵', '🎨', '🍳', '🌱', '🏃',
  '⭐', '❤️', '🔥', '🚀', '🔒', '⚙️', '🌐', '🧪', '🔍',
  '🟢', '🟡', '🟠', '🔴', '🔵', '🟣', '⚫', '⚪', '🟤',
];

const ADD_EMOJI_ICON =
  '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true">' +
  '<path d="M20.5 11.2A8.5 8.5 0 1 0 12.8 20.5"/><circle cx="9" cy="10" r=".6" fill="currentColor"/><circle cx="15" cy="10" r=".6" fill="currentColor"/>' +
  '<path d="M8.5 14.5c.9 1 2.1 1.5 3.5 1.5"/><path d="M18.5 15v6M15.5 18h6"/></svg>';

function emojiButton(group) {
  const button = el('button', {
    type: 'button',
    class: `emoji-button${group.emoji ? ' has-emoji' : ''}`,
    title: group.emoji ? 'Change or remove the emoji' : 'Add an emoji (optional)',
    'aria-label': group.emoji ? `Emoji for ${group.name}: ${group.emoji}. Change or remove` : `Add an emoji to ${group.name}`,
    'aria-haspopup': 'dialog',
    'data-focus': `group-emoji-${group.id}`,
    onclick: (e) => openEmojiPicker(group, e.currentTarget),
  });
  if (group.emoji) button.textContent = group.emoji;
  else button.innerHTML = ADD_EMOJI_ICON;
  return button;
}

const picker = el('div', { id: 'emoji-picker', class: 'emoji-picker', popover: 'auto', role: 'dialog', 'aria-label': 'Choose an emoji' });
document.body.append(picker);
let pickerGroup = null;

async function setGroupEmoji(group, emoji) {
  if (emoji) group.emoji = emoji;
  else delete group.emoji;
  picker.hidePopover();
  await save({ groups });
  render({ focusSelector: `[data-focus="group-emoji-${group.id}"]` });
}

function openEmojiPicker(group, anchor) {
  pickerGroup = group;
  const custom = el('input', {
    type: 'text',
    class: 'emoji-custom',
    placeholder: 'Or type or paste any emoji',
    'aria-label': 'Type or paste an emoji',
    onkeydown: (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      const emoji = cleanEmoji(e.target.value);
      if (emoji) setGroupEmoji(group, emoji);
      else e.target.setCustomValidity('That isn\'t an emoji.'), e.target.reportValidity();
    },
    oninput: (e) => e.target.setCustomValidity(''),
  });
  picker.replaceChildren(
    el(
      'div',
      { class: 'emoji-grid' },
      EMOJI_CHOICES.map((emoji) =>
        el('button', {
          type: 'button',
          class: `emoji-choice${emoji === group.emoji ? ' current' : ''}`,
          'aria-label': emoji,
          'aria-pressed': String(emoji === group.emoji),
          onclick: () => setGroupEmoji(group, emoji),
        }, emoji),
      ),
    ),
    el('div', { class: 'emoji-footer' },
      custom,
      group.emoji
        ? el('button', { type: 'button', class: 'secondary', onclick: () => setGroupEmoji(group, '') }, 'Remove')
        : null,
    ),
  );
  picker.showPopover();
  const box = anchor.getBoundingClientRect();
  const width = picker.offsetWidth;
  picker.style.left = `${Math.max(8, Math.min(box.left, window.innerWidth - width - 8))}px`;
  const below = box.bottom + 6;
  picker.style.top = `${below + picker.offsetHeight > window.innerHeight ? Math.max(8, box.top - picker.offsetHeight - 6) : below}px`;
  (picker.querySelector('.emoji-choice.current') ?? picker.querySelector('.emoji-choice')).focus();
}

picker.addEventListener('toggle', (e) => {
  if (e.newState === 'closed' && pickerGroup) {
    const id = pickerGroup.id;
    pickerGroup = null;
    document.querySelector(`[data-focus="group-emoji-${id}"]`)?.focus();
  }
});

// Arrow keys move around the grid.
picker.addEventListener('keydown', (e) => {
  const choices = [...picker.querySelectorAll('.emoji-choice')];
  const i = choices.indexOf(document.activeElement);
  if (i < 0) return;
  const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 9, ArrowUp: -9 }[e.key];
  if (!step) return;
  e.preventDefault();
  choices[Math.min(choices.length - 1, Math.max(0, i + step))].focus();
});

async function addGroup(name, color) {
  const group = { id: crypto.randomUUID(), name, color };
  groups.push(group);
  await save({ groups });
  return group;
}

async function deleteGroup(group) {
  const used = usageCount(group.id);
  if (used && !confirm(`"${group.name}" is used by ${plural(used, 'rule')}. Delete the group and those rules?`)) return;
  groups = groups.filter((g) => g.id !== group.id);
  for (const [id, rule] of Object.entries(bookmarkRules)) {
    if (rule.action === 'group' && rule.groupId === group.id) delete bookmarkRules[id];
  }
  siteRules = siteRules.filter((r) => r.groupId !== group.id);
  await save({ groups, bookmarkRules, siteRules });
  render();
}

$('#add-group').addEventListener('click', async () => {
  const group = await addGroup(`Group ${groups.length + 1}`, pickNewGroupColor(groups.map((g) => g.color)));
  render({ focusSelector: `[data-focus="group-name-${group.id}"]` });
  document.activeElement?.select?.();
});

// ---------------------------------------------------------------------------
// JSON view of one card. It mirrors the stored rules until you type in it; from then on
// it holds your edits until you Apply or Discard them.

function createJsonEditor({ key, mount, card, noun, fileName }) {
  let dirty = false;
  const textarea = el('textarea', {
    class: 'json-editor',
    spellcheck: 'false',
    autocomplete: 'off',
    'aria-label': `${noun} as JSON`,
  });
  const status = el('div', { class: 'json-status', role: 'status', 'aria-live': 'polite' });
  const fileInput = el('input', { type: 'file', accept: '.json,application/json', hidden: true });
  const button = (label, onclick, extra = {}) => el('button', { type: 'button', class: 'secondary', onclick, ...extra }, label);
  const revertButton = button('Discard edits', () => {
    setDirty(false);
    refresh();
  }, { disabled: true });
  const applyButton = el('button', { type: 'button', disabled: true, onclick: () => apply() }, 'Apply');
  const copyButton = button('Copy', async () => {
    await navigator.clipboard.writeText(textarea.value);
    copyButton.textContent = 'Copied';
    setTimeout(() => (copyButton.textContent = 'Copy'), 1200);
  });

  mount.append(
    el(
      'div',
      { class: 'actions json-toolbar' },
      copyButton,
      button('Download', () => downloadText(textarea.value, fileName)),
      button('Open file…', async () => {
        const text = await pickFile(fileInput);
        if (text != null) setText(text);
      }),
      fileInput,
      button('Tidy', () => {
        try {
          setText(JSON.stringify(JSON.parse(textarea.value), null, 2));
        } catch {
          validate(); // leaves the syntax error showing
        }
      }),
      el('span', { class: 'toolbar-gap' }),
      revertButton,
      applyButton,
    ),
    textarea,
    status,
  );

  const current = () => JSON.stringify(exportSection(key, { groups, bookmarkRules, siteRules, tree }), null, 2);

  function setDirty(value) {
    dirty = value;
    revertButton.disabled = !dirty;
    $('.view-switch [data-view="json"]', card).classList.toggle('dirty', dirty);
    $('.view-switch [data-view="json"]', card).title = dirty ? 'Unapplied JSON edits' : '';
  }

  function setText(text) {
    textarea.value = text;
    setDirty(text !== current());
    validate();
  }

  /** Shows errors, or what Apply would do; returns the plan when the text is valid. */
  function validate() {
    status.replaceChildren();
    const { entries, groupHints, errors } = parseSection(textarea.value, key);
    textarea.classList.toggle('invalid', errors.length > 0);
    applyButton.disabled = !dirty || errors.length > 0;
    if (errors.length) {
      status.append(
        el('span', { class: 'error' }, `Can't apply: ${plural(errors.length, 'problem')}.`),
        el('ul', { class: 'error' }, errors.map((e) => el('li', {}, e))),
      );
      return null;
    }
    const plan = planSection(key, entries, { tree, groups, groupHints });
    const count = plural(plan.count, 'rule');
    status.append(el('span', { class: 'ok' }, dirty ? `Apply will replace your ${noun} with ${count}.` : `These are your ${noun}: ${count}.`));
    const notes = [
      ...plan.created.map((name) => `Creates the group "${name}".`),
      ...plan.warnings,
    ];
    if (notes.length) status.append(el('ul', { class: 'warn' }, notes.map((n) => el('li', {}, n))));
    return plan;
  }

  async function apply() {
    const plan = validate();
    if (!plan) return;
    const extra = plan.created.length ? `\n\nThis also creates ${plural(plan.created.length, 'group')}: ${plan.created.join(', ')}.` : '';
    if (!confirm(`Replace your ${noun} with these ${plural(plan.count, 'rule')}?${extra}`)) return;
    groups = plan.groups;
    if (key === 'bookmarkRules') bookmarkRules = plan.rules;
    else siteRules = plan.rules;
    await save({ groups, [key]: plan.rules });
    setDirty(false);
    render();
  }

  function refresh() {
    if (!dirty) textarea.value = current();
    validate();
  }

  textarea.addEventListener('input', () => {
    setDirty(true);
    validate();
  });

  // Tab inserts two spaces; press Escape first to Tab out of the editor.
  let escaped = false;
  textarea.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      escaped = true;
      return;
    }
    if (e.key !== 'Tab' || e.shiftKey || escaped) {
      escaped = false;
      return;
    }
    e.preventDefault();
    textarea.setRangeText('  ', textarea.selectionStart, textarea.selectionEnd, 'end');
    textarea.dispatchEvent(new Event('input'));
  });

  return { refresh, discard: () => setDirty(false) };
}

const jsonEditors = [
  createJsonEditor({
    key: 'bookmarkRules',
    mount: $('#bookmarks-json'),
    card: $('[data-card="bookmarks"]'),
    noun: 'bookmark rules',
    fileName: 'bookmark-rules.bookmarks.json',
  }),
  createJsonEditor({
    key: 'siteRules',
    mount: $('#sites-json'),
    card: $('[data-card="sites"]'),
    noun: 'site rules',
    fileName: 'bookmark-rules.sites.json',
  }),
];

// ---------------------------------------------------------------------------
// Whole setup: Download all / Import file (header)

$('#export-all').addEventListener('click', () => {
  const text = JSON.stringify(exportConfig({ groups, bookmarkRules, siteRules, ignoredSites, tree }), null, 2);
  downloadText(text, 'bookmark-rules.json');
});

$('#import-all').addEventListener('click', async () => {
  const text = await pickFile($('#import-all-file'));
  if (text == null) return;
  const { config, errors } = parseConfig(text);
  if (errors.length) {
    alert(`Can't import this file:\n\n• ${errors.join('\n• ')}`);
    return;
  }
  const plan = planImport(config, { tree, groups });
  const { summary } = plan;
  const skipped = plan.warnings.length ? `\n\nSkipped, because nothing here matches:\n• ${plan.warnings.join('\n• ')}` : '';
  const ok = confirm(
    `Replace everything with ${plural(summary.groups, 'group')}, ${plural(summary.bookmarkRules, 'bookmark rule')} and ${plural(summary.siteRules, 'site rule')}?${skipped}`,
  );
  if (!ok) return;
  ({ groups, bookmarkRules, siteRules, ignoredSites } = plan);
  await save({ groups, bookmarkRules, siteRules, ignoredSites });
  for (const editor of jsonEditors) editor.discard();
  render();
});

// ---------------------------------------------------------------------------
// Load, and keep the tree current while the page is open.

async function load() {
  const data = await chrome.storage.local.get(['groups', 'bookmarkRules', 'siteRules', 'ignoredSites']);
  groups = data.groups ?? [];
  bookmarkRules = data.bookmarkRules ?? {};
  siteRules = data.siteRules ?? [];
  ignoredSites = data.ignoredSites ?? [];
  tree = await chrome.bookmarks.getTree();
  render();
}

async function reloadTree() {
  tree = await chrome.bookmarks.getTree();
  // The service worker prunes rules of deleted bookmarks; pick that up too.
  bookmarkRules = (await chrome.storage.local.get('bookmarkRules')).bookmarkRules ?? {};
  render();
}

for (const event of ['onCreated', 'onRemoved', 'onChanged', 'onMoved', 'onChildrenReordered', 'onImportEnded']) {
  chrome.bookmarks[event]?.addListener(reloadTree);
}

load();
