import React, { useState, useEffect, useRef, Suspense } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Search,
  Menu,
  ShieldCheck,
  Sun,
  Moon,
  Globe,
  Monitor,
  Smartphone,
  Lock,
  Crown,
  Bell,
  X,
  UserCog,
  SlidersHorizontal,
  ChevronDown,
  Calculator,
  List,
  Wrench,
  Cog,
  Users,
  Truck,
  BarChart3,
  Banknote,
  Sparkles,
} from 'lucide-react';
import { db, initializeDatabaseIfNeeded, getStoreSettings, saveStoreSettings } from './db';
import { AppTab, AdminApprovalRequest, PlanFeatureKey } from './types';
import { I18nProvider, useI18n } from './i18n';
import { ThemeProvider, useTheme } from './lib/theme';
import { ViewModeProvider, useViewMode } from './lib/viewMode';
import { ToastProvider } from './components/Toast';
import { Sidebar } from './components/Sidebar';
import { BottomNav } from './components/BottomNav';
import { OfflineIndicator } from './components/OfflineIndicator';
import { GlobalSearchModal } from './components/GlobalSearchModal';
import { AccessAuthProvider, useAccessAuth } from './lib/accessAuth';
import { LicensePlanProvider, useLicensePlan } from './lib/licensePlan';
import { MasterLicenseModal } from './components/MasterLicenseModal';
import { ProUpgradeModal } from './components/ProUpgradeModal';
import { LockScreen } from './components/LockScreen';
import { RepairTrackerPublicView } from './components/RepairTrackerPublicView';
import { AdminApprovalsQueueModal } from './components/AdminApprovalModal';
import { PWAInstallButton } from './components/PWAInstallButton';
import { getDefaultTabForRole } from './lib/permissions';
import { initFirebaseSync } from './lib/firebaseSync';

function lazyWithRetry<T extends React.ComponentType<any>>(
  factory: () => Promise<{ default: T }>
): React.LazyExoticComponent<T> {
  return React.lazy(async () => {
    try {
      return await factory();
    } catch (err) {
      try {
        const lastRetry = Number(sessionStorage.getItem('golden_lazy_retry') || '0');
        if (Date.now() - lastRetry > 15000) {
          sessionStorage.setItem('golden_lazy_retry', String(Date.now()));
          if ('caches' in window) {
            const keys = await caches.keys();
            await Promise.all(keys.map((k) => caches.delete(k)));
          }
          window.location.reload();
          return new Promise(() => {}) as never;
        }
      } catch {}
      throw err;
    }
  });
}

// Lazy-loaded Pages
const DashboardPage = lazyWithRetry(() => import('./pages/DashboardPage').then((m) => ({ default: m.DashboardPage })));
const StockPage = lazyWithRetry(() => import('./pages/StockPage').then((m) => ({ default: m.StockPage })));
const PosPage = lazyWithRetry(() => import('./pages/PosPage').then((m) => ({ default: m.PosPage })));
const BonsHistoryPage = lazyWithRetry(() => import('./pages/BonsHistoryPage').then((m) => ({ default: m.BonsHistoryPage })));
const WarrantySavPage = lazyWithRetry(() => import('./pages/WarrantySavPage').then((m) => ({ default: m.WarrantySavPage })));
const CustomersPage = lazyWithRetry(() => import('./pages/CustomersPage').then((m) => ({ default: m.CustomersPage })));
const SuppliersPage = lazyWithRetry(() => import('./pages/SuppliersPage').then((m) => ({ default: m.SuppliersPage })));
const SettingsPage = lazyWithRetry(() => import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })));
const RepairsPage = lazyWithRetry(() => import('./pages/RepairsPage').then((m) => ({ default: m.RepairsPage })));
const SparePartsPage = lazyWithRetry(() => import('./pages/SparePartsPage').then((m) => ({ default: m.SparePartsPage })));
const ExpensesPage = lazyWithRetry(() => import('./pages/ExpensesPage').then((m) => ({ default: m.ExpensesPage })));
const ReportsPage = lazyWithRetry(() => import('./pages/ReportsPage').then((m) => ({ default: m.ReportsPage })));
const SuperAdminDashboard = lazyWithRetry(() => import('./pages/SuperAdminDashboard'));

// URL Path <-> AppTab Mapping
const TAB_TO_PATH: Record<AppTab, string> = {
  dashboard: '/dashboard',
  pos: '/pos',
  stock: '/inventory',
  'spare-parts': '/spare-parts',
  repairs: '/repair',
  expenses: '/expenses',
  reports: '/reports',
  activity: '/activities',
  bons: '/orders',
  warranty: '/warranty',
  customers: '/customers',
  suppliers: '/suppliers',
  settings: '/settings',
  'platform-admin': '/platform-admin',
};

function getTabFromPathname(pathname: string): AppTab | null {
  const clean = pathname.replace(/\/+$/, '') || '/';
  const entries = Object.entries(TAB_TO_PATH) as [AppTab, string][];
  for (const [tab, path] of entries) {
    if (clean === path) return tab;
  }
  if (clean === '/stock') return 'stock';
  if (clean === '/repairs') return 'repairs';
  if (clean === '/bons') return 'bons';
  if (clean === '/activity') return 'activity';
  return null;
}

export function AppContent() {
  const { language, setLanguage } = useI18n();
  const { theme, toggleTheme, setTheme } = useTheme();
  const { isMobileMode, toggleViewMode } = useViewMode();
  const { isUnlocked, userRole, isOwnerMode, canAccess, lock } = useAccessAuth();
  const {
    planTier,
    daysRemaining,
    isExpired,
    subscriptionType,
    isFeatureAllowed,
    openUpgradeModal,
    closeUpgradeModal,
    refreshSettings,
  } = useLicensePlan();

  const TAB_FEATURE_MAP: Partial<Record<AppTab, PlanFeatureKey>> = {
    'spare-parts': 'spare_parts',
    repairs: 'repairs',
    expenses: 'expenses',
    reports: 'advanced_reports',
    activity: 'multi_employee',
  };

  const [trackRepairParam, setTrackRepairParam] = useState<string | null>(() => {
    try {
      return new URLSearchParams(window.location.search).get('track_repair');
    } catch {
      return null;
    }
  });
  const [trackRepairNo, setTrackRepairNo] = useState<string | null>(() => {
    try {
      return new URLSearchParams(window.location.search).get('no');
    } catch {
      return null;
    }
  });

  const [activeTab, setActiveTab] = useState<AppTab>(() => {
    const fromUrl = getTabFromPathname(window.location.pathname);
    return fromUrl || 'dashboard';
  });
  const [isSidebarOpenMobile, setIsSidebarOpenMobile] = useState(false);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [isApprovalsOpen, setIsApprovalsOpen] = useState(false);
  const [isQuickMenuOpen, setIsQuickMenuOpen] = useState(false);
  const quickMenuRef = useRef<HTMLDivElement | null>(null);
  const [navParams, setNavParams] = useState<any>(null);
  const [isInitialized, setIsInitialized] = useState(false);
  const [_hasBackupWarning, setHasBackupWarning] = useState(false);

  useEffect(() => {
    if (!isQuickMenuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (quickMenuRef.current && !quickMenuRef.current.contains(e.target as Node)) {
        setIsQuickMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [isQuickMenuOpen]);

  // In-App Broadcast Notice from Platform Admin
  const [inAppBroadcastNotice, setInAppBroadcastNotice] = useState<any>(() => {
    try {
      const saved = localStorage.getItem('golden_shop_broadcast_notice');
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  });

  useEffect(() => {
    const handleNoticeUpdate = (e: any) => {
      setInAppBroadcastNotice(e.detail);
    };
    window.addEventListener('golden_broadcast_notice_update', handleNoticeUpdate);
    return () => window.removeEventListener('golden_broadcast_notice_update', handleNoticeUpdate);
  }, []);

  // Enforce role-based tab restrictions when user unlocks or switches role
  useEffect(() => {
    if (isUnlocked && !canAccess(activeTab)) {
      const fallbackTab = getDefaultTabForRole(userRole);
      setActiveTab(fallbackTab);
      const targetPath = TAB_TO_PATH[fallbackTab] || '/dashboard';
      try {
        window.history.replaceState({ tab: fallbackTab }, '', targetPath);
      } catch {}
    }
  }, [isUnlocked, userRole, activeTab, canAccess]);

  // Refresh license plan whenever the user unlocks or switches shop account
  useEffect(() => {
    if (isUnlocked) {
      refreshSettings();
    }
  }, [isUnlocked, refreshSettings]);

  // Auto-open Plan Selection & Activation Modal when the trial/subscription expires
  useEffect(() => {
    if (isUnlocked && isExpired) {
      openUpgradeModal('repairs');
    } else if (isUnlocked && !isExpired) {
      closeUpgradeModal();
    }
  }, [isUnlocked, isExpired, openUpgradeModal, closeUpgradeModal]);

  // Sync browser Back/Forward navigation with activeTab
  useEffect(() => {
    const handlePopState = () => {
      const tab = getTabFromPathname(window.location.pathname);
      if (tab) {
        setActiveTab(tab);
      }
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  // Initialize DB on first mount
  useEffect(() => {
    async function init() {
      await initializeDatabaseIfNeeded();
      if (navigator.storage && navigator.storage.persist) {
        try {
          await navigator.storage.persist();
        } catch {}
      }
      const settings = await getStoreSettings();
      if (settings.theme && !localStorage.getItem('golden_shop_theme')) {
        setTheme(settings.theme);
      }
      if (settings.language && !localStorage.getItem('golden_shop_language')) {
        setLanguage(settings.language);
      }
      if (settings.lastBackupDate) {
        const last = new Date(settings.lastBackupDate);
        const diffDays = Math.floor((Date.now() - last.getTime()) / (1000 * 60 * 60 * 24));
        setHasBackupWarning(diffDays >= 7);
      } else {
        setHasBackupWarning(true);
      }
      setIsInitialized(true);
      // Start Firebase real-time sync & outbox processor
      try {
        initFirebaseSync();
      } catch (err) {
        console.warn('Firebase sync startup:', err);
      }
    }
    init();
  }, [setTheme, setLanguage]);

  // Global keydown shortcut for search (Ctrl+K or Cmd+K)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
        e.preventDefault();
        setIsSearchOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Real-time store branding from settings via useLiveQuery
  const storeSettings = useLiveQuery(async () => {
    try {
      const record = await db.settings.get('store_settings');
      return record?.value;
    } catch {
      return null;
    }
  }, []);

  const storeName = storeSettings?.storeName?.trim() || '';
  const storeLogo = storeSettings?.logo;
  const pendingApprovals: AdminApprovalRequest[] = Array.isArray(storeSettings?.pendingApprovals)
    ? storeSettings.pendingApprovals.filter((r: AdminApprovalRequest) => r.status === 'pending')
    : [];
  const fallbackName = language === 'ar' ? 'المحل الذهبي' : 'Golden Shop';
  const displayName = storeName || fallbackName;

  useEffect(() => {
    document.title = displayName;
  }, [displayName]);

  // Sidebar badge queries
  const lowStockCount =
    useLiveQuery(async () => {
      try {
        const prods = await db.products.toArray();
        return prods.filter((p) => !p.deleted_at && (p.quantity ?? 0) <= (p.minAlertQty ?? 5)).length;
      } catch {
        return 0;
      }
    }, []) ?? 0;

  const openSavCount =
    useLiveQuery(async () => {
      try {
        const tickets = await db.savTickets.toArray();
        return tickets.filter((t) => !t.deleted_at && t.status !== 'resolved').length;
      } catch {
        return 0;
      }
    }, []) ?? 0;

  const openRepairsCount =
    useLiveQuery(async () => {
      try {
        const repairs = await db.repairs.toArray();
        return repairs.filter((r) => !r.deleted_at && r.status !== 'delivered').length;
      } catch {
        return 0;
      }
    }, []) ?? 0;

  const lowSparePartsCount =
    useLiveQuery(async () => {
      try {
        const parts = await db.spareParts.toArray();
        return parts.filter((p) => !p.deleted_at && p.quantity <= (p.minAlertQty ?? 2)).length;
      } catch {
        return 0;
      }
    }, []) ?? 0;

  // Navigate to tab & update URL path (with Feature Gating)
  const handleNavigate = (tab: AppTab, params?: any) => {
    const fKey = TAB_FEATURE_MAP[tab];
    if (fKey && !isFeatureAllowed(fKey)) {
      openUpgradeModal(fKey);
      return;
    }
    setActiveTab(tab);
    setNavParams(params || null);
    const targetPath = TAB_TO_PATH[tab] || '/dashboard';
    try {
      if (window.location.pathname !== targetPath) {
        window.history.pushState({ tab }, '', targetPath);
      }
    } catch {}
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  if (!isInitialized) {
    return (
      <div className="h-screen w-screen flex flex-col items-center justify-center bg-transparent text-white gap-4 relative z-10">
        <div className="fixed inset-0 z-0 pointer-events-none overflow-hidden no-print">
          <img
            src="/shop-bg.jpg"
            alt=""
            className="w-full h-full object-cover object-top"
          />
          <div className="absolute inset-0 bg-black/25" />
        </div>
        <div className="w-14 h-14 rounded-2xl bg-black border border-amber-400/60 flex items-center justify-center animate-pulse relative z-10 overflow-hidden shadow-lg">
          <img src="/assets/aistudio/image_e43ac3cd.png" alt="Golden Shop" className="w-full h-full object-cover" />
        </div>
        <p className="text-xs text-neutral-200 font-medium relative z-10">
          {language === 'ar' ? 'جاري التحميل...' : 'Chargement...'}
        </p>
      </div>
    );
  }

  // Public Customer QR Repair Tracking View (No shop PIN required)
  if (trackRepairParam) {
    return (
      <RepairTrackerPublicView
        rawTrackParam={trackRepairParam}
        repairNoParam={trackRepairNo}
        onExitPublicView={() => {
          setTrackRepairParam(null);
          setTrackRepairNo(null);
          try {
            window.history.replaceState({}, '', window.location.pathname);
          } catch {}
        }}
      />
    );
  }

  if (!isUnlocked) {
    return <LockScreen />;
  }

  const activeFeatureKey = TAB_FEATURE_MAP[activeTab];
  const isFeatureRestricted = activeFeatureKey ? !isFeatureAllowed(activeFeatureKey) : false;
  const effectiveTab: AppTab = canAccess(activeTab)
    ? isFeatureRestricted
      ? 'pos'
      : activeTab
    : getDefaultTabForRole(userRole);

  return (
    <div
      dir="rtl"
      className={`min-h-screen bg-transparent flex flex-col relative ${
        theme === 'light' ? 'text-stone-900' : 'text-white'
      }`}
    >
      {/* FIXED LUXURY SHOP INTERIOR BACKGROUND (object-cover object-top so luxury lamps, Golden Shop logo & TVs are framed cleanly) */}
      <div aria-hidden="true" className="fixed inset-0 z-0 pointer-events-none overflow-hidden no-print">
        <img
          src="/shop-bg.jpg"
          alt=""
          className="w-full h-full object-cover object-top"
        />
        <div
          className={`absolute inset-0 transition-colors duration-300 ${
            theme === 'light'
              ? 'bg-[#F4F6F9]/92'
              : 'bg-black/25'
          }`}
        />
      </div>

      {/* Offline Connectivity Status Pill */}
      <OfflineIndicator />

      {/* Global Search Dialog */}
      <GlobalSearchModal
        isOpen={isSearchOpen}
        onClose={() => setIsSearchOpen(false)}
        onNavigate={handleNavigate}
      />

      {/* Admin Approvals Queue Modal */}
      {isOwnerMode && (
        <AdminApprovalsQueueModal
          isOpen={isApprovalsOpen}
          onClose={() => setIsApprovalsOpen(false)}
          requests={storeSettings?.pendingApprovals || []}
        />
      )}

      {/* MAIN LAYOUT: Full-Width Screen (Sidebar docked right against screen edge, content fills 100% with no empty voids) */}
      <div
        className={`relative z-10 w-full ${
          isMobileMode
            ? 'max-w-[640px] mx-auto px-2.5 pt-2 pb-4'
            : 'w-full max-w-none px-2 sm:px-3 lg:px-5 pt-2.5 sm:pt-3.5 pb-8'
        } flex-1 flex flex-row items-start gap-3 lg:gap-4`}
      >
        {/* RIGHT SIDEBAR (Visible in PC Mode) */}
        {!isMobileMode && (
          <Sidebar
            activeTab={effectiveTab}
            onSelectTab={(tab) => handleNavigate(tab)}
            isOpen={isSidebarOpenMobile}
            onCloseMobile={() => setIsSidebarOpenMobile(false)}
            isCollapsed={isSidebarCollapsed}
            onToggleCollapse={() => setIsSidebarCollapsed((prev) => !prev)}
            lowStockCount={lowStockCount}
            lowSparePartsCount={lowSparePartsCount}
            openSavCount={openSavCount}
            openRepairsCount={openRepairsCount}
            storeName={storeName}
            storeLogo={storeLogo}
          />
        )}

        {/* LEFT CONTENT AREA: Top Control & Search Bar -> Active Page */}
        <div className={`flex-1 min-w-0 flex flex-col ${isMobileMode ? 'gap-2.5' : 'gap-4'}`}>
          {/* TOP SEARCH & UTILITY BAR (Responsive: Search + PC/Mobile + Day/Night + Language + Approvals + Lock) */}
          <div className="w-full flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
            {/* Search Row */}
            <div className="flex-1 flex items-center gap-2 min-w-0">
              {!isMobileMode && (
                <button
                  type="button"
                  onClick={() => setIsSidebarOpenMobile((prev) => !prev)}
                  className="p-3 rounded-[18px] bg-black/35 backdrop-blur-md border border-amber-500/30 text-amber-300 hover:bg-black/50 transition md:hidden cursor-pointer shrink-0"
                  aria-label="Menu"
                  title={language === 'ar' ? 'القائمة الجانبية' : 'Menu'}
                >
                  <Menu className="w-5 h-5" />
                </button>
              )}

              <button
                type="button"
                onClick={() => setIsSearchOpen(true)}
                className="flex-1 min-w-0 bg-black/35 hover:bg-black/45 backdrop-blur-md border border-amber-500/30 hover:border-amber-400/50 rounded-2xl px-4 py-2.5 sm:py-3 flex items-center justify-start gap-3 shadow-[0_8px_32px_rgba(0,0,0,0.45)] transition cursor-pointer"
              >
                <div className="w-7 h-7 rounded-lg bg-white/10 backdrop-blur-md border border-white/15 flex items-center justify-center text-amber-400 shrink-0">
                  <Search className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                </div>
                <span className="text-xs sm:text-sm font-bold text-white/95 truncate drop-shadow">
                  {language === 'ar'
                    ? 'ابحث بالاسم أو الباركود أو IMEI'
                    : 'Rechercher par nom, code-barres ou IMEI'}
                </span>
              </button>
            </div>

            {/* Utility Controls Row (Decluttered: Quick Options Dropdown + Install App + Urgent Approvals + Account + Lock) */}
            <div className="flex items-center justify-end gap-1.5 shrink-0">
              <PWAInstallButton />

              {/* Urgent Pending Worker Approvals Shortcut (Shown prominently only when requests > 0) */}
              {isOwnerMode && pendingApprovals.length > 0 && (
                <button
                  type="button"
                  onClick={() => setIsApprovalsOpen(true)}
                  className="px-3 py-2 sm:py-2.5 rounded-2xl bg-amber-400 text-neutral-950 border border-amber-300 animate-pulse flex items-center gap-2 text-xs font-black transition cursor-pointer shadow-md"
                  title={
                    language === 'ar'
                      ? 'مراجعة طلبات التعديل والحذف من العامل'
                      : "Demandes d'approbation de l'employé"
                  }
                >
                  <ShieldCheck className="w-4 h-4 shrink-0" />
                  <span className="hidden sm:inline">
                    {language === 'ar' ? 'موافقات' : 'Approbations'}
                  </span>
                  <span className="px-1.5 py-0.5 rounded-full bg-neutral-950 text-amber-400 font-mono text-[10px] font-black">
                    {pendingApprovals.length}
                  </span>
                </button>
              )}

              {/* Quick Preferences Menu (PC/Mobile, Day/Night, AR/FR, Approvals, VIP Plan) */}
              <div className="relative" ref={quickMenuRef}>
                <button
                  type="button"
                  onClick={() => setIsQuickMenuOpen((prev) => !prev)}
                  className={`px-3 py-2 sm:py-2.5 rounded-2xl backdrop-blur-md border flex items-center gap-2 text-xs font-black transition cursor-pointer shadow-md ${
                    isQuickMenuOpen
                      ? 'bg-amber-400 text-neutral-950 border-amber-300'
                      : 'bg-black/35 hover:bg-black/45 text-amber-400 border-amber-500/30'
                  }`}
                  title={language === 'ar' ? 'خيارات العرض واللغة والباقة' : 'Options, Thème, Langue & Pack'}
                >
                  <SlidersHorizontal className="w-4 h-4 shrink-0" />
                  <span className="hidden sm:inline">{language === 'ar' ? 'خيارات' : 'Options'}</span>
                  <ChevronDown className={`w-3.5 h-3.5 transition-transform ${isQuickMenuOpen ? 'rotate-180' : ''}`} />
                </button>

                {isQuickMenuOpen && (
                  <div
                    dir={language === 'ar' ? 'rtl' : 'ltr'}
                    className="absolute end-0 mt-2 w-60 rounded-2xl bg-neutral-950/95 backdrop-blur-xl border border-amber-500/35 shadow-[0_18px_40px_rgba(0,0,0,0.7)] p-2 z-50 space-y-1 text-xs"
                  >
                    {/* PC / Mobile Mode */}
                    <button
                      type="button"
                      onClick={() => {
                        toggleViewMode();
                        setIsQuickMenuOpen(false);
                      }}
                      className="w-full px-3 py-2.5 rounded-xl hover:bg-white/10 text-neutral-100 font-bold flex items-center justify-between transition cursor-pointer"
                    >
                      <span className="flex items-center gap-2.5">
                        {isMobileMode ? (
                          <Monitor className="w-4 h-4 text-amber-400" />
                        ) : (
                          <Smartphone className="w-4 h-4 text-amber-400" />
                        )}
                        <span>
                          {isMobileMode
                            ? language === 'ar'
                              ? 'التحويل إلى وضع PC'
                              : 'Passer en Mode PC'
                            : language === 'ar'
                            ? 'التحويل إلى وضع الهاتف'
                            : 'Passer en Mode Mobile'}
                        </span>
                      </span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 font-mono">
                        {isMobileMode ? 'Mobile' : 'PC'}
                      </span>
                    </button>

                    {/* Day / Night Theme */}
                    <button
                      type="button"
                      onClick={async () => {
                        const next = theme === 'dark' ? 'light' : 'dark';
                        toggleTheme();
                        setIsQuickMenuOpen(false);
                        try {
                          const s = await getStoreSettings();
                          await saveStoreSettings({ ...s, theme: next });
                        } catch {}
                      }}
                      className="w-full px-3 py-2.5 rounded-xl hover:bg-white/10 text-neutral-100 font-bold flex items-center justify-between transition cursor-pointer"
                    >
                      <span className="flex items-center gap-2.5">
                        {theme === 'dark' ? (
                          <Sun className="w-4 h-4 text-amber-400" />
                        ) : (
                          <Moon className="w-4 h-4 text-amber-400" />
                        )}
                        <span>
                          {theme === 'dark'
                            ? language === 'ar'
                              ? 'الوضع النهاري (فاتح)'
                              : 'Mode Clair'
                            : language === 'ar'
                            ? 'الوضع الليلي (داكن)'
                            : 'Mode Sombre'}
                        </span>
                      </span>
                    </button>

                    {/* Language AR / FR */}
                    <button
                      type="button"
                      onClick={async () => {
                        const nextLang = language === 'ar' ? 'fr' : 'ar';
                        setLanguage(nextLang);
                        setIsQuickMenuOpen(false);
                        try {
                          const s = await getStoreSettings();
                          await saveStoreSettings({ ...s, language: nextLang });
                        } catch {}
                      }}
                      className="w-full px-3 py-2.5 rounded-xl hover:bg-white/10 text-neutral-100 font-bold flex items-center justify-between transition cursor-pointer"
                    >
                      <span className="flex items-center gap-2.5">
                        <Globe className="w-4 h-4 text-amber-400" />
                        <span>{language === 'ar' ? 'اللغة: Français' : 'Langue : العربية'}</span>
                      </span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-white/10 text-amber-300 font-mono">
                        {language === 'ar' ? 'FR' : 'AR'}
                      </span>
                    </button>

                    {/* Admin Approvals Queue (Owner) */}
                    {isOwnerMode && (
                      <button
                        type="button"
                        onClick={() => {
                          setIsApprovalsOpen(true);
                          setIsQuickMenuOpen(false);
                        }}
                        className="w-full px-3 py-2.5 rounded-xl hover:bg-white/10 text-neutral-100 font-bold flex items-center justify-between transition cursor-pointer"
                      >
                        <span className="flex items-center gap-2.5">
                          <ShieldCheck className="w-4 h-4 text-emerald-400" />
                          <span>{language === 'ar' ? 'موافقات العمال' : 'Approbations'}</span>
                        </span>
                        {pendingApprovals.length > 0 && (
                          <span className="px-1.5 py-0.5 rounded-full bg-amber-400 text-neutral-950 font-mono text-[10px] font-black">
                            {pendingApprovals.length}
                          </span>
                        )}
                      </button>
                    )}

                    {/* Subscription VIP Plan */}
                    <button
                      type="button"
                      onClick={() => {
                        openUpgradeModal('repairs');
                        setIsQuickMenuOpen(false);
                      }}
                      className="w-full px-3 py-2.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-amber-300 font-black flex items-center justify-between transition cursor-pointer mt-1"
                    >
                      <span className="flex items-center gap-2">
                        <Crown className="w-4 h-4 fill-current text-amber-400" />
                        <span>
                          {subscriptionType === 'trial'
                            ? language === 'ar'
                              ? 'تجريبي VIP'
                              : 'ESSAI VIP'
                            : planTier === 'pro'
                            ? 'PRO VIP'
                            : 'STANDARD'}
                        </span>
                      </span>
                      {daysRemaining !== null && (
                        <span className="text-[10px] font-mono text-white/80">
                          {daysRemaining}j
                        </span>
                      )}
                    </button>

                    {/* Platform Super Admin Direct Link - Strictly for Super Admin 0618961387 */}
                    {canAccess('platform-admin') && (
                      <button
                        type="button"
                        onClick={() => {
                          handleNavigate('platform-admin');
                          setIsQuickMenuOpen(false);
                        }}
                        className="w-full px-3 py-2.5 rounded-xl bg-gradient-to-r from-amber-400 to-amber-500 hover:from-amber-300 hover:to-amber-400 text-neutral-950 font-black flex items-center justify-between transition cursor-pointer mt-1 shadow-md"
                      >
                        <span className="flex items-center gap-2">
                          <Crown className="w-4 h-4 fill-current text-neutral-950" />
                          <span>
                            {language === 'ar'
                              ? 'إدارة المنصة والمحلات'
                              : 'Admin Plateforme'}
                          </span>
                        </span>
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-neutral-950/20 text-neutral-950 font-mono font-black">
                          Super
                        </span>
                      </button>
                    )}
                  </div>
                )}
              </div>

              {/* Account Management / Settings Shortcut (Owner only) */}
              {canAccess('settings') && (
                <button
                  type="button"
                  onClick={() => handleNavigate('settings')}
                  className={`px-3 py-2 sm:py-2.5 rounded-2xl backdrop-blur-md border flex items-center gap-2 text-xs font-black transition cursor-pointer shadow-md ${
                    effectiveTab === 'settings'
                      ? 'bg-amber-400 text-neutral-950 border-amber-300'
                      : 'bg-black/35 hover:bg-black/45 text-amber-400 border-amber-500/30'
                  }`}
                  title={
                    language === 'ar'
                      ? 'إدارة الحساب، تغيير الكود، وإعدادات المتجر'
                      : 'Gestion du compte, changer le code & paramètres'
                  }
                >
                  <UserCog className="w-4 h-4 shrink-0" />
                  <span className="hidden sm:inline">{language === 'ar' ? 'إدارة الحساب' : 'Compte'}</span>
                </button>
              )}

              {/* Lock / Switch Account Button */}
              <button
                type="button"
                onClick={lock}
                className="px-3 py-2 sm:py-2.5 rounded-2xl bg-black/35 hover:bg-rose-500/25 backdrop-blur-md border border-amber-500/30 hover:border-rose-500/50 text-amber-400 hover:text-rose-300 flex items-center gap-2 text-xs font-black transition cursor-pointer shadow-md"
                title={language === 'ar' ? 'قفل الشاشة / تبديل الحساب' : 'Verrouiller / Changer de compte'}
              >
                <Lock className="w-4 h-4 shrink-0" />
                <span className="hidden sm:inline">{language === 'ar' ? 'قفل' : 'Verrouiller'}</span>
              </button>
            </div>
          </div>

          {/* IN-APP BROADCAST NOTICE BANNER FROM PLATFORM ADMIN */}
          {inAppBroadcastNotice && inAppBroadcastNotice.message && (
            <div
              dir={language === 'ar' ? 'rtl' : 'ltr'}
              className={`w-full rounded-2xl p-3.5 sm:px-4 backdrop-blur-xl border flex items-center justify-between gap-3 shadow-lg animate-in fade-in duration-300 ${
                inAppBroadcastNotice.type === 'urgent'
                  ? 'bg-rose-950/85 border-rose-500/80 text-rose-100'
                  : inAppBroadcastNotice.type === 'info'
                  ? 'bg-sky-950/85 border-sky-500/80 text-sky-100'
                  : 'bg-amber-950/85 border-amber-500/80 text-amber-100'
              }`}
            >
              <div className="flex items-center gap-3 min-w-0">
                <div
                  className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 font-black shadow ${
                    inAppBroadcastNotice.type === 'urgent'
                      ? 'bg-rose-500 text-white'
                      : inAppBroadcastNotice.type === 'info'
                      ? 'bg-sky-500 text-white'
                      : 'bg-amber-400 text-neutral-950'
                  }`}
                >
                  <Bell className="w-4 h-4 animate-bounce" />
                </div>
                <div className="text-xs sm:text-sm font-bold leading-relaxed min-w-0">
                  <span className="font-black text-amber-300 me-2">
                    {language === 'ar' ? '📢 إشعار من إدارة المنصة:' : '📢 Alerte de la plateforme :'}
                  </span>
                  <span>{inAppBroadcastNotice.message}</span>
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  setInAppBroadcastNotice(null);
                  localStorage.removeItem('golden_shop_broadcast_notice');
                }}
                className="p-1 rounded-lg hover:bg-white/10 text-white/70 hover:text-white cursor-pointer shrink-0"
                title={language === 'ar' ? 'إخفاء' : 'Fermer'}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* 3-DAY SUBSCRIPTION EXPIRY NOTIFICATION BANNER (Silent for first 27 days, only appears when <= 3 days remain) */}
          {daysRemaining !== null && daysRemaining <= 3 && (
            <div
              dir={language === 'ar' ? 'rtl' : 'ltr'}
              className="w-full rounded-[20px] p-3.5 sm:px-5 bg-gradient-to-r from-amber-500/25 via-rose-500/20 to-amber-500/25 border-2 border-yellow-400/70 backdrop-blur-xl shadow-[0_8px_30px_rgba(245,208,76,0.25)] flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 animate-pulse"
            >
              <div className="flex items-center gap-3 text-white">
                <div className="w-9 h-9 rounded-xl bg-gradient-to-b from-yellow-400 to-amber-600 text-black flex items-center justify-center shrink-0 font-black">
                  <Crown className="w-5 h-5 fill-current" />
                </div>
                <div>
                  <div className="text-xs sm:text-sm font-black text-yellow-300">
                    {daysRemaining > 0
                      ? language === 'ar'
                        ? `⏳ إشعار الاشتراك: بقي لك ${daysRemaining} ${daysRemaining === 1 ? 'يوم واحد' : 'أيام'} فقط على انتهاء الفترة التجريبية (30 يوماً)!`
                        : `⏳ Alerte Abonnement : Il vous reste ${daysRemaining} jour(s) d'essai gratuit (30 jours) !`
                      : language === 'ar'
                      ? '⚠️ انتهت الفترة التجريبية (30 يوماً) — المرجو اختيار باقتك وتفعيل الاشتراك للاستمرار'
                      : "⚠️ Période d'essai de 30 jours terminée — Choisissez votre pack pour continuer"}
                  </div>
                  <div className="text-[11px] text-neutral-200 mt-0.5">
                    {language === 'ar'
                      ? 'اختر الآن ما بين النسخة العادية (Standard) أو النسخة الاحترافية الشاملة (PRO VIP) لتجنب توقف التطبيق.'
                      : 'Choisissez maintenant entre la Version Standard ou la Version PRO VIP pour éviter toute interruption.'}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => openUpgradeModal('repairs')}
                className="px-4 py-2 rounded-xl bg-gradient-to-r from-yellow-400 to-amber-500 hover:from-yellow-300 hover:to-amber-400 text-neutral-950 font-black text-xs shrink-0 shadow-lg cursor-pointer transition"
              >
                {language === 'ar' ? 'اختيار الباقة وتفعيل الاشتراك' : 'Choisir un Pack & Activer'}
              </button>
            </div>
          )}

          {/* GROUPED HUB SUB-TAB BAR (Shown when active page belongs to a grouped hub) */}
          {(() => {
            const hubGroups: {
              tabs: AppTab[];
              items: { id: AppTab; label: string; icon: React.FC<{ className?: string }>; badge?: number }[];
            }[] = [
              {
                tabs: ['pos', 'bons'],
                items: [
                  { id: 'pos', label: language === 'ar' ? 'نقطة البيع (الكاشة)' : 'Point de Vente', icon: Calculator },
                  { id: 'bons', label: language === 'ar' ? 'سجل المبيعات والبونات' : 'Historique des Bons', icon: List },
                ],
              },
              {
                tabs: ['repairs', 'spare-parts', 'warranty'],
                items: [
                  {
                    id: 'repairs',
                    label: language === 'ar' ? 'ورشة الإصلاح' : 'Atelier Réparation',
                    icon: Wrench,
                    badge: openRepairsCount > 0 ? openRepairsCount : undefined,
                  },
                  {
                    id: 'spare-parts',
                    label: language === 'ar' ? 'قطع الغيار' : 'Pièces Détachées',
                    icon: Cog,
                    badge: lowSparePartsCount > 0 ? lowSparePartsCount : undefined,
                  },
                  {
                    id: 'warranty',
                    label: language === 'ar' ? 'الضمان (SAV)' : 'Garantie & SAV',
                    icon: ShieldCheck,
                    badge: openSavCount > 0 ? openSavCount : undefined,
                  },
                ],
              },
              {
                tabs: ['customers', 'suppliers'],
                items: [
                  { id: 'customers', label: language === 'ar' ? 'الزبناء والكريدي' : 'Clients & Crédits', icon: Users },
                  { id: 'suppliers', label: language === 'ar' ? 'الموردين' : 'Fournisseurs', icon: Truck },
                ],
              },
              {
                tabs: ['reports', 'expenses', 'activity'],
                items: [
                  { id: 'reports', label: language === 'ar' ? 'التقارير والأرباح' : 'Rapports & Bénéfices', icon: BarChart3 },
                  { id: 'expenses', label: language === 'ar' ? 'المصاريف والديون' : 'Dépenses & Charges', icon: Banknote },
                  { id: 'activity', label: language === 'ar' ? 'سجل الأنشطة' : "Journal d'Activité", icon: Sparkles },
                ],
              },
            ];

            const activeGroup = hubGroups.find((g) => g.tabs.includes(effectiveTab));
            if (!activeGroup) return null;
            const visibleItems = activeGroup.items.filter((i) => canAccess(i.id));
            if (visibleItems.length <= 1) return null;

            return (
              <div
                dir={language === 'ar' ? 'rtl' : 'ltr'}
                className={`flex items-center gap-1.5 p-1.5 rounded-2xl bg-black/35 backdrop-blur-md border border-amber-500/30 shadow-[0_8px_24px_rgba(0,0,0,0.35)] ${
                  isMobileMode ? 'flex-nowrap overflow-x-auto' : 'flex-wrap'
                }`}
              >
                {visibleItems.map((sub) => {
                  const SubIcon = sub.icon;
                  const isSubActive = effectiveTab === sub.id;
                  return (
                    <button
                      key={sub.id}
                      type="button"
                      onClick={() => handleNavigate(sub.id)}
                      className={`flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-xl text-xs font-black transition cursor-pointer ${
                        isMobileMode ? 'px-3 py-1.5' : 'px-3.5 py-2'
                      } ${
                        isSubActive
                          ? 'bg-amber-400 text-neutral-950 shadow-sm'
                          : 'text-white/85 hover:text-white hover:bg-white/10'
                      }`}
                    >
                      <SubIcon className={`w-3.5 h-3.5 ${isSubActive ? 'text-neutral-950' : 'text-amber-400'}`} />
                      <span>{sub.label}</span>
                      {sub.badge !== undefined && sub.badge > 0 && (
                        <span
                          className={`px-1.5 py-0.5 rounded-full text-[10px] font-mono font-bold ${
                            isSubActive ? 'bg-neutral-950 text-amber-400' : 'bg-rose-500 text-white'
                          }`}
                        >
                          {sub.badge}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            );
          })()}

          {/* ACTIVE PAGE VIEWPORT */}
          <main className={`flex-1 w-full ${isMobileMode ? 'pb-28' : ''}`}>
            <Suspense
              fallback={
                <div className="py-20 flex flex-col items-center justify-center gap-3 text-neutral-200">
                  <div className="w-8 h-8 rounded-lg border-2 border-amber-400 border-t-transparent animate-spin" />
                  <span className="text-xs font-medium">
                    {language === 'ar' ? 'جاري التحميل...' : 'Chargement...'}
                  </span>
                </div>
              }
            >
              {effectiveTab === 'dashboard' && <DashboardPage onNavigate={handleNavigate} />}
              {effectiveTab === 'stock' && (
                <StockPage
                  initialSearch={navParams?.search}
                  initialAction={navParams?.action}
                />
              )}
              {effectiveTab === 'spare-parts' && (
                <SparePartsPage
                  initialSearch={navParams?.search}
                  initialAction={navParams?.action}
                />
              )}
              {effectiveTab === 'pos' && (
                <PosPage onNavigateToBons={() => handleNavigate('bons')} />
              )}
              {effectiveTab === 'bons' && (
                <BonsHistoryPage initialSearch={navParams?.search} />
              )}
              {effectiveTab === 'repairs' && (
                <RepairsPage
                  initialSearch={navParams?.search}
                  initialAction={navParams?.action}
                />
              )}
              {effectiveTab === 'expenses' && <ExpensesPage />}
              {effectiveTab === 'reports' && (
                <ReportsPage key="reports-overview" initialSubTab="overview" />
              )}
              {effectiveTab === 'activity' && (
                <ReportsPage key="reports-activity" initialSubTab="activity" />
              )}
              {effectiveTab === 'warranty' && <WarrantySavPage />}
              {effectiveTab === 'customers' && (
                <CustomersPage initialSearch={navParams?.search} />
              )}
              {effectiveTab === 'suppliers' && <SuppliersPage />}
              {effectiveTab === 'settings' && (
                <SettingsPage
                  initialTab={navParams?.tab}
                  onNavigateTab={handleNavigate}
                  onSettingsSaved={async () => {
                    const settings = await getStoreSettings();
                    if (settings.lastBackupDate) {
                      const last = new Date(settings.lastBackupDate);
                      const diffDays = Math.floor(
                        (Date.now() - last.getTime()) / (1000 * 60 * 60 * 24)
                      );
                      setHasBackupWarning(diffDays >= 7);
                    }
                  }}
                />
              )}
              {effectiveTab === 'platform-admin' &&
                (canAccess('platform-admin') ? (
                  <SuperAdminDashboard onNavigateBack={() => handleNavigate('dashboard')} />
                ) : (
                  <div className="p-8 text-center text-white bg-black/60 rounded-3xl border border-rose-500/40 max-w-lg mx-auto my-12 space-y-4">
                    <div className="w-16 h-16 rounded-2xl bg-rose-500/20 border border-rose-500/40 text-rose-400 flex items-center justify-center mx-auto">
                      <Lock className="w-8 h-8" />
                    </div>
                    <h2 className="text-lg font-black text-rose-400">
                      {language === 'ar' ? 'منطقة محظورة' : 'Accès Interdit'}
                    </h2>
                    <p className="text-xs text-neutral-300 leading-relaxed font-medium">
                      {language === 'ar'
                        ? 'لوحة تحكم المنصة مخصصة حصرياً للمدير العام (0618961387). لا يمكن لأي حساب آخر الوصول إليها.'
                        : 'Accès réservé exclusivement au Super Admin de la plateforme (0618961387).'}
                    </p>
                    <button
                      type="button"
                      onClick={() => handleNavigate('dashboard')}
                      className="px-6 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-neutral-950 font-black text-xs cursor-pointer transition shadow"
                    >
                      {language === 'ar' ? 'الرجوع إلى لوحة المتجر' : 'Retour à la boutique'}
                    </button>
                  </div>
                ))}
            </Suspense>
          </main>
        </div>
      </div>

      {/* Mobile Mode Bottom Navigation Bar */}
      {isMobileMode && (
        <BottomNav
          activeTab={effectiveTab}
          onSelectTab={handleNavigate}
          lowStockCount={lowStockCount}
          lowSparePartsCount={lowSparePartsCount}
          openSavCount={openSavCount}
          openRepairsCount={openRepairsCount}
        />
      )}

      {/* Developer Master License Modal */}
      <MasterLicenseModal />

      {/* Customer PRO Feature Upgrade Modal */}
      <ProUpgradeModal />
    </div>
  );
}

export function App() {
  return (
    <ThemeProvider>
      <I18nProvider>
        <ViewModeProvider>
          <AccessAuthProvider>
            <LicensePlanProvider>
              <ToastProvider>
                <AppContent />
              </ToastProvider>
            </LicensePlanProvider>
          </AccessAuthProvider>
        </ViewModeProvider>
      </I18nProvider>
    </ThemeProvider>
  );
}

export default App;
