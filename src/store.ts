import { useSyncExternalStore } from 'react';

/** A single shared value that components can read. */
export function create<T>(value: T) {
  const subs = new Set<() => void>();
  const get = () => value;
  return {
    get, set: (v: T) => { value = v; subs.forEach((f) => f()); },
    use: () => useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, get),
  };
}
