// Development only: a fake chrome.* API so src/options.html can be previewed as a plain web page.
// Loaded by options.js only when the real extension API is missing.

const STORE_KEY = 'bookmark-rules-mock-store';
const store = JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}');
const noopEvent = { addListener() {} };

const link = (id, title, url) => ({ id, title, url });

const TREE = [{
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
            link('11', 'Mail', 'https://mail.example.com/'),
            link('12', 'Calendar', 'https://calendar.example.com/'),
            link('13', 'Team wiki', 'https://wiki.example.com/home'),
          ],
        },
        {
          id: '20',
          title: 'Personal',
          children: [
            link('21', 'Photos', 'https://photos.example.org/'),
            link('22', 'Bank', 'https://bank.example.org/'),
          ],
        },
        {
          id: '30',
          title: 'Projects',
          children: [link('31', 'Garden plan', 'https://garden.example.net/plan')],
        },
        {
          id: '40',
          title: 'Shopping',
          children: [link('41', 'Shop', 'https://shop.example.com/')],
        },
        link('50', 'News', 'https://news.example.com/'),
      ],
    },
    { id: '2', title: 'Other bookmarks', children: [] },
  ],
}];

globalThis.chrome = {
  storage: {
    local: {
      async get(keys) {
        const list = Array.isArray(keys) ? keys : [keys];
        return Object.fromEntries(list.filter((k) => k in store).map((k) => [k, structuredClone(store[k])]));
      },
      async set(items) {
        Object.assign(store, structuredClone(items));
        localStorage.setItem(STORE_KEY, JSON.stringify(store));
      },
    },
    onChanged: noopEvent,
  },
  bookmarks: {
    async getTree() {
      return structuredClone(TREE);
    },
    onCreated: noopEvent,
    onRemoved: noopEvent,
    onChanged: noopEvent,
    onMoved: noopEvent,
    onChildrenReordered: noopEvent,
    onImportEnded: noopEvent,
  },
};
