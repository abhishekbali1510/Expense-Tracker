import { useCallback, useMemo, useState } from 'react';
import { DEFAULT_SECTION } from '../config/defaults';
import { UIContext } from './contexts';

/** Which modal is open, and with what */
export default function UIProvider({ children }) {
  const [modalState, setModalState] = useState({
    isOpen: false,
    mode: 'add', // 'add' | 'edit'
    defaultSection: DEFAULT_SECTION,
    defaultPerson: '',
    editingExpense: null,
  });
  const [isMonthConfigModalOpen, setIsMonthConfigModalOpen] = useState(false);
  const [activePersonLedger, setActivePersonLedger] = useState(null); // person name or null
  const [activeBankLedger, setActiveBankLedger] = useState(null); // bank key or null

  // Shared by all entry lists. In memory only, so the app always opens unfiltered.
  const [searchText, setSearchText] = useState('');

  const openAddModal = useCallback((section = DEFAULT_SECTION, person = '') => {
    setModalState({
      isOpen: true,
      mode: 'add',
      defaultSection: section.toLowerCase(),
      defaultPerson: person || '',
      editingExpense: null,
    });
  }, []);

  const openEditModal = useCallback((expense) => {
    setModalState({
      isOpen: true,
      mode: 'edit',
      defaultSection: expense.section?.toLowerCase() || DEFAULT_SECTION,
      defaultPerson: expense.person || '',
      editingExpense: expense,
    });
  }, []);

  const closeModal = useCallback(() => {
    setModalState((prev) => ({ ...prev, isOpen: false, editingExpense: null }));
  }, []);

  const value = useMemo(
    () => ({
      modalState,
      openAddModal,
      openEditModal,
      closeModal,
      isMonthConfigModalOpen,
      setIsMonthConfigModalOpen,
      activePersonLedger,
      setActivePersonLedger,
      activeBankLedger,
      setActiveBankLedger,
      searchText,
      setSearchText,
    }),
    [
      modalState,
      openAddModal,
      openEditModal,
      closeModal,
      isMonthConfigModalOpen,
      activePersonLedger,
      activeBankLedger,
      searchText,
    ]
  );
  return <UIContext.Provider value={value}>{children}</UIContext.Provider>;
}
