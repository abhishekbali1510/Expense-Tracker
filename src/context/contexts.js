import { createContext, useContext } from 'react';

export const DataContext = createContext(null);
export const SyncContext = createContext(null);
export const UIContext = createContext(null);
export const ThemeContext = createContext(null);

function useRequired(context, name) {
  const value = useContext(context);
  if (!value) throw new Error(`${name} must be used within AppProvider`);
  return value;
}

/** Months, entries, people, their calculated figures, and the actions that change them */
export const useData = () => useRequired(DataContext, 'useData');
/** Sync status and access key */
export const useSync = () => useRequired(SyncContext, 'useSync');
/** Which modal is open */
export const useUI = () => useRequired(UIContext, 'useUI');
/** Light / dark */
export const useTheme = () => useRequired(ThemeContext, 'useTheme');
