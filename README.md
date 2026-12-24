<p align="center"><img src="icons/icon-128.png" width="96" height="96" alt=""></p>

# Bookmark Rules (Chrome extension)

**Status:** v0.6 works in Chrome with the bookmark bar. It sends bookmarks into named, coloured tab groups (with an optional emoji), a new tab or a new window. Pages on a grouped bookmark's site join the same group, and a tab that moves to a page with no group rule leaves it.

**Next action:** load it in Chrome (about 2 min, below).

## 1. Install (about 2 min)

1. Open `chrome://extensions` and turn on **Developer mode** (top right).
2. Click **Load unpacked** and pick this folder (the one with `manifest.json` in it).
3. The rules page opens on its own. To open it again later, click the extension's toolbar icon (pin it from the puzzle-piece menu).

After you edit any file, click the ↻ reload icon on the extension's card in `chrome://extensions`.

## 2. Set up (about 5 min)

1. Under **Group manager**, add a group for each set of sites you want kept together, e.g. **Work**, **Personal**, **Projects**. Give each a colour, and an emoji if you like.
2. Under **Bookmark rules**, set a bookmark folder (or a single link) to **Open in group → Work**. Everything inside a folder follows its rule unless a link has its own.
3. Under **Site rules**, open **From your bookmarks**. Each grouped bookmark's site is listed, so any page on that site joins the same group, however it's opened. Untick a site that's shared, such as a wiki link inside a work folder.
4. Optional: add your own site rule, such as `*.example.com` → Work, for sites you haven't bookmarked.
5. Optional: open **Check an address** in Site rules and paste a URL to see which rule it hits.

Cards and lists collapse when you click their titles, and the page remembers how you left them.

## 3. Try it (about 2 min)

1. Open a bookmark from your grouped folder. It lands in that group, with the group's colour and emoji.
2. Open a second one from the same folder. It joins the same group.
3. Open a bookmark with no rule. It opens as a normal tab.

## 4. Share your setup (about 2 min)

**Everything at once:** click **Download all** at the top of the page and send the file. The other person clicks **Import file…**, checks the summary, then confirms. This **replaces** all their groups and rules.

**One card at a time:** switch **Bookmark rules** or **Site rules** from **Visual** to **JSON**. Use **Copy** or **Download** there. The other person pastes it into the same card's JSON view, or uses **Open file…**, then clicks **Apply**. This replaces only that card's rules. If a rule names a group they don't have, the group is created. A dot on the **JSON** switch means there are edits you haven't applied yet.

How matching works on their machine: groups match by name. Folders match by name path in any root folder, so `["Work", "Projects"]` matches `Bookmarks bar › Work › Projects` and `Other bookmarks › Work › Projects`. Links match by URL. A rule that matches nothing on their machine shows up as a warning and is skipped.

You can also edit the JSON by hand. Errors show under the box, and **Apply** stays off until they're fixed. A card's JSON is a plain list of its rules. The **Download all** file looks like this:

```json
{
  "format": "bookmark-rules",
  "version": 1,
  "groups": [
    { "name": "Work", "color": "blue", "emoji": "💼" },
    { "name": "Personal", "color": "green" }
  ],
  "bookmarkRules": [
    { "folder": ["Work"], "action": "group", "group": "Work" },
    { "url": "https://photos.example.org/", "action": "group", "group": "Personal" },
    { "url": "https://news.example.com/", "action": "window" }
  ],
  "siteRules": [
    { "pattern": "*.example.com", "group": "Work" }
  ],
  "ignoredSites": ["wiki.example.com"]
}
```

- `action` is one of `group`, `tab`, `window` or `none` ("Open normally").
- `color` is one of `grey`, `blue`, `red`, `yellow`, `green`, `pink`, `purple`, `cyan` or `orange`. These are the only colours Chrome allows for tab groups.
- `emoji` is optional: a single emoji shown before the group's name.
- `ignoredSites` is optional: the sites unticked in **From your bookmarks**. Only the **Download all** file carries it.

## What each rule does

| Rule | Effect |
|---|---|
| Same as folder / No rule | The link follows its folder's rule, or Chrome's normal behaviour if no folder above it has one. |
| Open normally | Turns off a folder rule (or a site rule) for this link. |
| Open in group → X | The tab joins group X in its window, or starts it with X's emoji, name and colour. This applies however the page gets opened. |
| Open in new tab | Only applies to bookmark clicks. A plain click would replace the page you're on, so the extension opens the bookmark in a new tab and sends your current tab back a page. |
| Open in new window | Only applies to bookmark clicks. A tab that was blank moves to a new window. A tab that was showing a page gets the same "reopen and send back" treatment as above. |

Which rule wins, first match:

1. A bookmark with this exact address, ignoring a trailing `/` and `#…`. A rule on a link beats its folder's rule.
2. Your own site rules, checked top to bottom.
3. Sites from your bookmarks: any page on the same host as a bookmark with a group rule. A host bookmarked under two different groups is skipped and flagged, so you can write a site rule for it.

## Known limits

- **It acts just after the page starts loading.** Chrome gives extensions no hook into the bookmark bar itself, so a tab can visibly jump into its group a moment after it opens.
- **There's no right-click menu on bookmarks.** Chrome doesn't allow extensions to add one, so rules are set on the rules page.
- **"New tab" and "New window" load the page twice:** once in the original tab, then again in the new one, before the original tab goes back.
- **Rules stay on this computer.** Bookmark IDs differ on each machine, so rules are saved locally (`chrome.storage.local`). Use **Download all** and **Import file…** to move them.
- **Groups belong to one window.** With two windows open, each gets its own copy of a group.
- **A tab leaves its group only when you move it yourself:** a link, a typed address, a search or a bookmark. Redirects, form posts, reloads and back/forward keep it in place, so sign-in pages don't pull it out. A sign-in that starts with you clicking a link can briefly take it out; it rejoins when the site loads.
- **Groups you make by hand are left alone.** Only groups named in **Group manager** ever lose a tab.

## Development

```bash
npm test
```

- `src/rules.js`: pure matching and decision logic, covered by `test/rules.test.js`.
- `src/portable.js`: the shareable JSON format (export, validation, import), covered by `test/portable.test.js`.
- `src/background.js`: the service worker that groups and moves tabs. `test/background.test.js` drives it with a fake `chrome` API.
- `src/options.*`: the rules page. Serve the folder (`python3 -m http.server 8765`) and open `/src/options.html` to preview it with sample bookmarks from `dev/mock-chrome.js`.
- `icons/`: `icon.svg` is the design; `python3 dev/make-icons.py` redraws the PNGs.

## Later

- A coloured banner on matching pages, so the group shows inside the page as well as in the tab strip.
