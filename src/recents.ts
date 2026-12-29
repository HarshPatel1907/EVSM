import { create } from './store.ts';

const KEY = 'zs-recent';
const read = (): string[] => { try { const v = JSON.parse(localStorage.getItem(KEY) ?? '[]'); return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []; } catch { return []; } };
const store = create(read());
// Storage can be full or switched off. The list then lasts until the page closes.
const save = (v: string[]) => { store.set(v); try { if (v.length) localStorage.setItem(KEY, JSON.stringify(v)); else localStorage.removeItem(KEY); } catch { /* see above */ } };

/** The last few searches, kept on this device only and cleared on logging out. */
export const recents = {
  use: store.use,
  add: (q: string) => save([q, ...store.get().filter((x) => x.toLowerCase() !== q.toLowerCase())].slice(0, 4)),
  remove: (q: string) => save(store.get().filter((x) => x !== q)),
  clear: () => save([]),
};
