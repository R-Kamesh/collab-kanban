import { create } from 'zustand';

const STORAGE_KEY = 'ck-theme';
const media = typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)') : null;

function readPreference() {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    return value === 'light' || value === 'dark' ? value : 'system';
  } catch (err) {
    return 'system';
  }
}

function resolve(preference) {
  if (preference === 'system') return media && media.matches ? 'dark' : 'light';
  return preference;
}

function apply(resolved) {
  document.documentElement.classList.toggle('dark', resolved === 'dark');
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', resolved === 'dark' ? '#0a0a0b' : '#f7f7f5');
}

/** Theme preference: 'light' | 'dark' | 'system' (follows the OS). */
export const useThemeStore = create((set, get) => {
  const preference = readPreference();
  const resolved = resolve(preference);
  apply(resolved);

  if (media) {
    media.addEventListener('change', () => {
      if (get().preference !== 'system') return;
      const next = resolve('system');
      apply(next);
      set({ resolved: next });
    });
  }

  return {
    preference,
    resolved,
    setPreference(next) {
      try {
        localStorage.setItem(STORAGE_KEY, next);
      } catch (err) {
        // Storage can be unavailable (private mode); the choice still applies for this session.
      }
      const value = resolve(next);
      apply(value);
      set({ preference: next, resolved: value });
    },
    toggle() {
      get().setPreference(get().resolved === 'dark' ? 'light' : 'dark');
    },
  };
});
