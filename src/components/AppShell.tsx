import type { ReactNode } from 'react';
import {
  Clock,
  Cloud,
  Eye,
  EyeOff,
  History,
  LayoutDashboard,
  LogIn,
  Mic,
  Settings,
  Store,
  UserPlus,
  Users,
} from 'lucide-react';
import type { StorageMode } from '../App';
import type { AppTab } from '../types/navigation';
import type { PrivacySettings } from '../utils/privacyMask';
import { isFullPrivacyMode } from '../utils/privacyMask';

interface AppShellProps {
  activeTab: AppTab;
  onSelectTab: (tab: AppTab) => void;
  shopName: string;
  storageMode: StorageMode;
  firebaseUserEmail: string | null;
  firebaseUserName: string | null;
  pendingCount: number;
  privacy: PrivacySettings;
  onTogglePrivacyMode: () => void;
  onOpenAuth: () => void;
  onOpenAddCustomer: () => void;
  children: ReactNode;
}

const TAB_META: Record<AppTab, { title: string; subtitle: string }> = {
  dashboard: {
    title: 'Overview',
    subtitle: 'Real-time store khata, pending collections, and cashflow trends',
  },
  customers: {
    title: 'Customers',
    subtitle: 'Search accounts, review balances, and manage customer profiles',
  },
  voice: {
    title: 'Voice Assistant',
    subtitle: 'Speak in Telugu, Hindi, English, or Tenglish and verify before saving',
  },
  pending: {
    title: 'Pending Payments',
    subtitle: 'Follow up on overdue and active credit balances',
  },
  history: {
    title: 'Transaction History',
    subtitle: 'Chronological ledger entries, itemized bills, and exports',
  },
  settings: {
    title: 'Settings & Profile',
    subtitle: 'Store identity, privacy masking, cloud sync, and data controls',
  },
};

export function AppShell({
  activeTab,
  onSelectTab,
  shopName,
  storageMode,
  firebaseUserEmail,
  firebaseUserName,
  pendingCount,
  privacy,
  onTogglePrivacyMode,
  onOpenAuth,
  onOpenAddCustomer,
  children,
}: AppShellProps) {
  const fullPrivacy = isFullPrivacyMode(privacy);
  const meta = TAB_META[activeTab];

  const navItems: Array<{
    id: AppTab;
    label: string;
    mobileLabel: string;
    Icon: typeof LayoutDashboard;
    badge?: number;
  }> = [
    { id: 'dashboard', label: 'Dashboard', mobileLabel: 'Home', Icon: LayoutDashboard },
    { id: 'customers', label: 'Customers', mobileLabel: 'Customers', Icon: Users },
    { id: 'voice', label: 'Voice Assistant', mobileLabel: 'Voice', Icon: Mic },
    { id: 'pending', label: 'Pending Dues', mobileLabel: 'Pending', Icon: Clock, badge: pendingCount > 0 ? pendingCount : undefined },
    { id: 'history', label: 'History', mobileLabel: 'History', Icon: History },
    { id: 'settings', label: 'Settings & Profile', mobileLabel: 'Settings', Icon: Settings },
  ];

  const storageLabel =
    storageMode === 'firestore'
      ? 'Cloud Sync Active'
      : storageMode === 'postgres'
        ? 'PostgreSQL Live'
        : 'Local Demo Mode';

  return (
    <div className="dd-app flex min-h-screen flex-col lg:flex-row">
      {/* Desktop Left Sidebar */}
      <aside className="hidden lg:fixed lg:inset-y-0 lg:left-0 lg:flex lg:w-64 lg:flex-col lg:border-r lg:border-(--dd-border) lg:bg-white">
        <div className="flex h-16 items-center gap-3 border-b border-(--dd-border) px-5">
          <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-slate-900 text-white">
            <Store className="h-4.5 w-4.5" />
          </div>
          <div className="min-w-0">
            <p className="dd-heading truncate text-sm font-bold text-slate-900">
              {privacy.hideCustomerDetails ? 'Store Khata' : shopName}
            </p>
            <p className="flex items-center gap-1.5 text-[11px] font-medium text-slate-500">
              <span
                className={`inline-block h-1.5 w-1.5 rounded-full ${
                  storageMode === 'local' ? 'bg-amber-500' : 'bg-emerald-600'
                }`}
              />
              {storageLabel}
            </p>
          </div>
        </div>

        <nav className="flex-1 space-y-1 px-3 py-4" aria-label="Primary navigation">
          {navItems.map(({ id, label, Icon, badge }) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => onSelectTab(id)}
                aria-current={active ? 'page' : undefined}
                className={`flex min-h-[44px] w-full items-center justify-between gap-2.5 rounded-xl px-3 py-2 text-left text-sm font-semibold transition-colors ${
                  active
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <span className="flex items-center gap-2.5 truncate">
                  <Icon className="h-4.5 w-4.5 shrink-0" />
                  <span className="truncate">{label}</span>
                </span>
                {typeof badge === 'number' && (
                  <span
                    className={`rounded-md px-1.5 py-0.5 text-[11px] font-bold tabular-nums ${
                      active ? 'bg-white/20 text-white' : 'bg-amber-100 text-amber-800'
                    }`}
                  >
                    {badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="border-t border-(--dd-border) p-3.5">
          {firebaseUserEmail ? (
            <button
              type="button"
              onClick={() => onSelectTab('settings')}
              className="flex min-h-[44px] w-full items-center gap-2.5 rounded-xl border border-(--dd-border) bg-(--dd-bg) px-3 py-2 text-left transition-colors hover:border-slate-300"
            >
              <div className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-emerald-100 text-xs font-bold text-emerald-800">
                {(firebaseUserName || firebaseUserEmail).charAt(0).toUpperCase()}
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-semibold text-slate-900">
                  {privacy.hideCustomerDetails ? 'Signed-in Account' : firebaseUserName || 'Shopkeeper'}
                </p>
                <p className="truncate text-[11px] text-slate-500">
                  {privacy.hideCustomerDetails ? 'Details hidden' : firebaseUserEmail}
                </p>
              </div>
            </button>
          ) : (
            <button
              type="button"
              onClick={onOpenAuth}
              className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 transition-colors hover:bg-slate-50"
            >
              <LogIn className="h-4 w-4 text-emerald-700" />
              Sign In / Cloud Sync
            </button>
          )}
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col lg:pl-64">
        {/* Top Header */}
        <header className="sticky top-0 z-30 border-b border-(--dd-border) bg-white/95 backdrop-blur-sm">
          <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-3 px-4 sm:px-6 lg:h-16 lg:px-8">
            <div className="flex min-w-0 items-center gap-2.5">
              <div className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-slate-900 text-white lg:hidden">
                <Store className="h-4 w-4" />
              </div>
              <div className="min-w-0">
                <h1 className="dd-heading truncate text-base font-bold text-slate-900 sm:text-lg">
                  {meta.title}
                </h1>
                <p className="hidden truncate text-xs text-slate-500 sm:block">
                  {meta.subtitle}
                </p>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={onTogglePrivacyMode}
                aria-pressed={fullPrivacy}
                title="Toggle screen privacy masking"
                className={`inline-flex min-h-[40px] items-center gap-1.5 whitespace-nowrap rounded-xl border px-3 py-1.5 text-xs font-semibold transition-colors ${
                  fullPrivacy
                    ? 'border-slate-900 bg-slate-900 text-white'
                    : 'border-(--dd-border) bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                {fullPrivacy ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                <span className="hidden sm:inline">{fullPrivacy ? 'Privacy ON' : 'Privacy'}</span>
              </button>

              <button
                type="button"
                onClick={onOpenAddCustomer}
                className="hidden min-h-[40px] items-center gap-1.5 whitespace-nowrap rounded-xl border border-(--dd-border) bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 transition-colors hover:bg-slate-50 sm:inline-flex"
              >
                <UserPlus className="h-4 w-4" />
                Add Customer
              </button>

              <button
                type="button"
                onClick={() => onSelectTab('voice')}
                className="hidden min-h-[40px] items-center gap-1.5 whitespace-nowrap rounded-xl bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-emerald-700 lg:inline-flex"
              >
                <Mic className="h-4 w-4" />
                Voice Entry
              </button>

              {/* Mobile quick access to Sign In & Settings */}
              {!firebaseUserEmail && (
                <button
                  type="button"
                  onClick={onOpenAuth}
                  aria-label="Sign in for cloud sync"
                  className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-xl border border-(--dd-border) bg-white px-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 lg:hidden"
                >
                  <Cloud className="h-4.5 w-4.5 text-emerald-700" />
                </button>
              )}

              <button
                type="button"
                onClick={() => onSelectTab('settings')}
                className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-xl border border-(--dd-border) bg-white px-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 lg:hidden"
                aria-label="Settings and profile"
              >
                <Settings className="h-4.5 w-4.5" />
              </button>
            </div>
          </div>
        </header>

        {/* Scrollable Workspace */}
        <main className="mx-auto w-full max-w-6xl flex-1 px-4 pt-5 pb-24 sm:px-6 lg:px-8 lg:pb-12">
          {children}
        </main>
      </div>

      {/* Mobile Bottom Navigation Bar (5 primary thumb destinations) */}
      <nav
        aria-label="Mobile navigation"
        className="fixed inset-x-0 bottom-0 z-40 border-t border-(--dd-border) bg-white lg:hidden"
      >
        <div className="mx-auto grid max-w-lg grid-cols-5 items-center px-1 py-1.5">
          {navItems
            .filter((item) => item.id !== 'settings')
            .map(({ id, mobileLabel, Icon, badge }) => {
              const active = activeTab === id;
              const isVoice = id === 'voice';
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => onSelectTab(id)}
                  aria-current={active ? 'page' : undefined}
                  className={`relative flex min-h-[50px] flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1 text-[11px] font-semibold transition-colors ${
                    isVoice
                      ? active
                        ? 'bg-emerald-600 text-white'
                        : 'bg-slate-900 text-white'
                      : active
                        ? 'text-slate-900'
                        : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  <span className="relative">
                    <Icon className="h-5 w-5" />
                    {typeof badge === 'number' && !isVoice && (
                      <span className="absolute -top-1.5 -right-2.5 rounded-full bg-amber-500 px-1 text-[9px] font-bold text-white tabular-nums">
                        {badge}
                      </span>
                    )}
                  </span>
                  <span className="truncate">{mobileLabel}</span>
                </button>
              );
            })}
        </div>
      </nav>
    </div>
  );
}
