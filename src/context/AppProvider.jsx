import DataProvider from './DataProvider.jsx';
import ThemeProvider from './ThemeProvider.jsx';
import UIProvider from './UIProvider.jsx';

export default function AppProvider({ children }) {
  return (
    <ThemeProvider>
      <UIProvider>
        <DataProvider>{children}</DataProvider>
      </UIProvider>
    </ThemeProvider>
  );
}
