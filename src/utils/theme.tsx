import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { Moon, Sun } from 'lucide-react';

export type ThemeMode = 'light' | 'dark';

const THEME_STORAGE_KEY = 'bloodhub_theme';

interface ThemeContextValue {
  theme: ThemeMode;
  isDark: boolean;
  setTheme: (next: ThemeMode) => void;
  toggleTheme: () => void;
}

const ThemeContext = createContext<ThemeContextValue>({
  theme: 'light',
  isDark: false,
  setTheme: () => undefined,
  toggleTheme: () => undefined,
});

function readStoredTheme(): ThemeMode {
  if (typeof window === 'undefined') return 'light';
  try {
    return window.localStorage.getItem(THEME_STORAGE_KEY) === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<ThemeMode>(readStoredTheme);

  useEffect(() => {
    const root = document.documentElement;
    const isDark = theme === 'dark';
    root.classList.toggle('dark', isDark);
    root.style.colorScheme = theme;
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore storage write errors
    }
  }, [theme]);

  const toggleTheme = () => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  };

  return (
    <ThemeContext.Provider
      value={{
        theme,
        isDark: theme === 'dark',
        setTheme,
        toggleTheme,
      }}
    >
      <svg
        width="0"
        height="0"
        className="w-0 h-0 overflow-hidden absolute pointer-events-none"
        aria-hidden="true"
        focusable="false"
      >
        <defs>
          <filter id="bh-logo-dark-filter" colorInterpolationFilters="sRGB">
            <feColorMatrix
              type="matrix"
              values="0 0 0 0 0.898  0 0 0 0 0.02  0 0 0 0 0.02  1.4 -1.4 0 0 -0.04"
            />
          </filter>
        </defs>
      </svg>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  return useContext(ThemeContext);
}

export function ThemeToggle({ className = '' }: { className?: string }) {
  const { isDark, toggleTheme } = useTheme();

  return (
    <button
      type="button"
      onClick={toggleTheme}
      aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
      title={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
      className={`min-h-[40px] min-w-[40px] w-10 h-10 rounded-xl border border-[#E2E8F0] dark:border-[#232A35] bg-white dark:bg-[#11151B] text-[#0F172A] dark:text-[#F8FAFC] hover:bg-[#F1F5F9] dark:hover:bg-[#1B212A] transition-colors duration-250 inline-flex items-center justify-center relative overflow-hidden shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#DC2626]/30 ${className}`}
    >
      <Sun
        className={`w-4 h-4 text-amber-400 absolute transition-[transform,opacity] duration-250 ease-out ${
          isDark ? 'opacity-100 rotate-0 scale-100' : 'opacity-0 -rotate-45 scale-75'
        }`}
        aria-hidden="true"
      />
      <Moon
        className={`w-4 h-4 text-[#475569] absolute transition-[transform,opacity] duration-250 ease-out ${
          isDark ? 'opacity-0 rotate-45 scale-75' : 'opacity-100 rotate-0 scale-100'
        }`}
        aria-hidden="true"
      />
    </button>
  );
}
