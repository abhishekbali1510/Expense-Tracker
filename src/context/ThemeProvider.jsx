import { useEffect, useMemo, useState } from 'react';
import { LS_KEYS } from '../config/constants';
import { ThemeContext } from './contexts';

export default function ThemeProvider({ children }) {
  const [theme, setTheme] = useState(() => localStorage.getItem(LS_KEYS.THEME) || 'dark'); // 'dark' | 'light'

  useEffect(() => {
    localStorage.setItem(LS_KEYS.THEME, theme);
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }, [theme]);

  const value = useMemo(() => ({ theme, setTheme }), [theme]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}
