import { useState } from 'react';

const STORAGE_KEY = 'fpm-theme';

/** The saved choice; index.html applies it before the first paint. */
function savedDark() {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'dark';
  } catch {
    return document.documentElement.dataset.theme === 'dark';
  }
}

export function ThemeToggle() {
  const [dark, setDark] = useState(savedDark);
  const toggle = () => {
    const next = !dark;
    setDark(next);
    document.documentElement.dataset.theme = next ? 'dark' : 'light';
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', next ? '#1c2028' : '#eef2f6');
    try {
      localStorage.setItem(STORAGE_KEY, next ? 'dark' : 'light');
    } catch {
      // The choice lasts until the page reloads.
    }
  };
  return (
    <button
      type="button"
      className="theme-toggle"
      role="switch"
      aria-checked={dark}
      onClick={toggle}
    >
      <span className="theme-toggle-track" aria-hidden="true" />
      Dark mode
    </button>
  );
}
