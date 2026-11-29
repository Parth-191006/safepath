export type Theme = 'light' | 'dark';

const THEME_KEY = 'safepath.theme.v1';

const THEME_COLORS: Record<Theme, string> = {
  light: '#f5f7fa',
  dark: '#0b1220',
};

/** Stored choice wins; otherwise follow the phone's appearance setting. */
export function initialTheme(): Theme {
  try {
    const stored = window.localStorage.getItem(THEME_KEY);
    if (stored === 'light' || stored === 'dark') return stored;
  } catch {
    // Storage blocked: fall through to the system preference.
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

/** Applies the theme to <html> so both the app and native form controls follow it. */
export function applyTheme(theme: Theme): void {
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.style.colorScheme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEME_COLORS[theme]);
  try {
    window.localStorage.setItem(THEME_KEY, theme);
  } catch {
    // A blocked store only means the choice lasts this session.
  }
}

/** The explicit user choice, if any — used when the map needs to know the theme. */
export function hasStoredTheme(): boolean {
  try {
    return window.localStorage.getItem(THEME_KEY) !== null;
  } catch {
    return false;
  }
}
