import { useRef } from 'react';
import { useUI } from '../hooks';

/** Search shared by all entry lists. The text stays until cleared or the app is reloaded. */
export default function SearchBox() {
  const { searchText, setSearchText } = useUI();
  const inputRef = useRef(null);

  return (
    <div className="flex-none relative border-b border-slate-200 dark:border-slate-800/60 px-3 py-2">
      <input
        ref={inputRef}
        type="text"
        enterKeyHint="search"
        autoComplete="off"
        aria-label="Search entries"
        placeholder="Search name, amount, person or date"
        value={searchText}
        onChange={(e) => setSearchText(e.target.value)}
        className="w-full rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 py-1.5 pl-3 pr-9 text-xs font-semibold text-slate-900 dark:text-white placeholder-slate-500 outline-none focus:border-sky-500"
      />
      {searchText && (
        <button
          type="button"
          aria-label="Clear search"
          onClick={() => {
            setSearchText('');
            inputRef.current?.focus();
          }}
          className="absolute right-3 top-1/2 flex h-8 w-9 -translate-y-1/2 items-center justify-center text-xs text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
        >
          ✕
        </button>
      )}
    </div>
  );
}
