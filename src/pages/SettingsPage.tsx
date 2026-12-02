import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Settings,
  Download,
  Upload,
  RefreshCw,
  Store,
  Shield,
  Smartphone,
  Save,
  CheckCircle2,
  AlertTriangle,
  X,
  FileJson,
  Trash2,
  Lock,
  KeyRound,
  MessageCircle,
  RotateCcw,
  Eye,
  Users,
  UserPlus,
  Crown,
  LogOut,
  Cloud,
  Printer,
  Usb,
} from 'lucide-react';
import { useLicensePlan } from '../lib/licensePlan';
import { useAccessAuth } from '../lib/accessAuth';
import { useOnlineStatus } from '../lib/usePWAInstall';
import {
  db,
  getStoreSettings,
  saveStoreSettings,
  exportDatabaseJson,
  importDatabaseJson,
  wipeAllDataAndRestart,
  getCurrentShopId,
} from '../db';
import { StoreSettings, ReceiptPaperWidth, ShopMember, UserRole, SubscriptionStatus, AppTab } from '../types';
import { getRoleLabel } from '../lib/permissions';
import { generateUUID } from '../lib/cryptoUtils';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { useToast } from '../components/Toast';
import { useI18n } from '../i18n';
import { useTheme } from '../lib/theme';
import { compressImage } from '../lib/image';
import { usePWAInstall } from '../lib/usePWAInstall';
import { CompactDownloadButton, InstallGuideModal } from '../components/PWAInstallButton';
import { SyncStatusBadge } from '../components/SyncStatusBadge';
import { SyncConflictsModal } from '../components/SyncConflictsModal';
import {
  subscribeSyncStatus,
  getSyncStatusSnapshot,
  triggerCloudSync,
  retryFailedOutboxItems,
  clearFailedOutboxItems,
  MAX_OUTBOX_ATTEMPTS,
  SyncStatusSnapshot,
} from '../lib/firebaseSync';
import {
  DEFAULT_WHATSAPP_TEMPLATES_AR,
  DEFAULT_WHATSAPP_TEMPLATES_FR,
  renderWhatsAppMessage,
} from '../lib/whatsapp';
import {
  syncShopMembersPhoneIndex,
} from '../lib/whatsappCloudApi';
import { doc } from 'firebase/firestore';
import { firestore, normalizeShopPhoneNumber, safeSetDoc } from '../firebase';
import { todayMA, nowMA } from '../lib/dateUtils';
import {
  printStoreTestPage,
  isWebSerialSupported,
  connectUsbThermalPrinter,
  disconnectUsbThermalPrinter,
  getConnectedUsbPrinterLabel,
  printTestEscPosSerial,
} from '../lib/printer';

interface SettingsPageProps {
  onSettingsSaved?: () => void;
  initialTab?: 'store' | 'account' | 'data';
  onNavigateTab?: (tab: AppTab) => void;
}

export const SettingsPage: React.FC<SettingsPageProps> = ({ onSettingsSaved, initialTab, onNavigateTab }) => {
  const { language, setLanguage, t } = useI18n();
  const { theme, setTheme } = useTheme();
  const { success, error } = useToast();
  const {
    isInstallable,
    isInstalled,
    isIOS,
    isAndroid,
    handleInstallClick,
  } = usePWAInstall();
  const [showPwaGuideModal, setShowPwaGuideModal] = useState(false);

  useEffect(() => {
    if (isInstalled) {
      setShowPwaGuideModal(false);
    }
  }, [isInstalled]);
  const {
    planTier,
    subscriptionType,
    subscriptionEndsAt: planEndsAt,
    daysRemaining,
    licenseKey,
    openMasterModal,
    openUpgradeModal,
  } = useLicensePlan();

  // Settings State
  const [storeName, setStoreName] = useState('');
  const [storeSubtitle, setStoreSubtitle] = useState('');
  const [address, setAddress] = useState('');
  const [phone, setPhone] = useState('');
  const [ice, setIce] = useState('');
  const [rc, setRc] = useState('');
  const [instagramUrl, setInstagramUrl] = useState('');
  const [instagramHandle, setInstagramHandle] = useState('');
  const [logo, setLogo] = useState<string | undefined>(undefined);
  const [defaultWarrantyMonths, setDefaultWarrantyMonths] = useState<number>(12);
  const [receiptPaperWidth, setReceiptPaperWidth] = useState<ReceiptPaperWidth>('80mm');
  const [autoPrintReceipt, setAutoPrintReceipt] = useState<boolean>(false);
  const [defaultStickerSize, setDefaultStickerSize] = useState<'38x25mm' | '50x30mm' | '40x30mm' | 'A4-sheet'>('50x30mm');
  const [usbPrinterLabel, setUsbPrinterLabel] = useState<string | null>(() => getConnectedUsbPrinterLabel());
  const [lastBackupDate, setLastBackupDate] = useState<string | undefined>(undefined);
  const [autoLockMinutes, setAutoLockMinutes] = useState<number>(10);

  // Team & Account State
  const [shopId, setShopId] = useState<string>(() => getCurrentShopId());
  const [subscriptionStatus, setSubscriptionStatus] = useState<SubscriptionStatus>('active');
  const [subscriptionEndsAt, setSubscriptionEndsAt] = useState<string>('2027-12-31');
  const [adminName, setAdminName] = useState<string>('');
  const [adminPhone, setAdminPhone] = useState<string>('');
  const [localMembers, setLocalMembers] = useState<ShopMember[]>([]);
  const [newMemberName, setNewMemberName] = useState('');
  const [newMemberPhone, setNewMemberPhone] = useState('');
  const [newMemberRole, setNewMemberRole] = useState<UserRole>('employee');
  const [newMemberPin, setNewMemberPin] = useState('');

  // WhatsApp Message Templates State
  const [repairReadyTemplate, setRepairReadyTemplate] = useState('');
  const [creditReminderTemplate, setCreditReminderTemplate] = useState('');
  const [saleReceiptTemplate, setSaleReceiptTemplate] = useState('');
  const [activeTemplateTab, setActiveTemplateTab] = useState<'repair' | 'credit' | 'receipt'>('repair');

  const { setAutoLockMinutesState, changePin, can, canAccess, logout, activePhone } = useAccessAuth();
  const isOnline = useOnlineStatus();

  // Active Settings Tab (1: Store & Print, 2: Account & Team & Code, 3: WhatsApp & Data)
  const [activeSettingsTab, setActiveSettingsTab] = useState<'store' | 'account' | 'data'>(
    initialTab || 'store'
  );
  const [syncSnap, setSyncSnap] = useState<SyncStatusSnapshot>(() => getSyncStatusSnapshot());
  const [showConflictsModal, setShowConflictsModal] = useState(false);

  const outboxDiagnosticItems =
    useLiveQuery(async () => {
      try {
        const all = await db.outbox.toArray();
        return all.filter((item) => (item.attempts || 0) > 0 || Boolean(item.lastError));
      } catch {
        return [];
      }
    }, []) || [];

  useEffect(() => {
    return subscribeSyncStatus((next) => setSyncSnap(next));
  }, []);

  useEffect(() => {
    if (initialTab) {
      setActiveSettingsTab(initialTab);
    }
  }, [initialTab]);

  // Dialogs
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const [isClearingData, setIsClearingData] = useState(false);
  const [showImportConfirm, setShowImportConfirm] = useState(false);
  const [importJsonPayload, setImportJsonPayload] = useState<string | null>(null);

  // Change Access Code Modal State
  const [showChangePinModal, setShowChangePinModal] = useState(false);
  const [currentPinInput, setCurrentPinInput] = useState('');
  const [newPinInput, setNewPinInput] = useState('');
  const [confirmPinInput, setConfirmPinInput] = useState('');
  const [isChangingPin, setIsChangingPin] = useState(false);

  useEffect(() => {
    async function load() {
      const s = await getStoreSettings();
      setStoreName(s.storeName || '');
      setStoreSubtitle(s.storeSubtitle || '');
      setAddress(s.address || '');
      setPhone(s.phone || '');
      setIce(s.ice || '');
      setRc(s.rc || '');
      setInstagramUrl(s.instagramUrl || '');
      setInstagramHandle(s.instagramHandle || '');
      setLogo(s.logo);
      setDefaultWarrantyMonths(s.defaultWarrantyMonths || 12);
      setReceiptPaperWidth(s.receiptPaperWidth || '80mm');
      setAutoPrintReceipt(Boolean(s.autoPrintReceipt));
      setDefaultStickerSize(s.defaultStickerSize || '50x30mm');
      setLastBackupDate(s.lastBackupDate);
      if (s.autoLockMinutes !== undefined) {
        setAutoLockMinutes(s.autoLockMinutes);
      }
      setShopId(s.shopId || getCurrentShopId());
      setSubscriptionStatus(s.subscriptionStatus || 'active');
      setSubscriptionEndsAt(s.subscriptionEndsAt || '2027-12-31');
      setAdminName(s.adminName || '');
      setAdminPhone(s.adminPhone || s.phone || '');
      setLocalMembers(Array.isArray(s.shopMembers) ? s.shopMembers : []);

      // Load WhatsApp Templates
      const defaults =
        (s.language || language) === 'ar' ? DEFAULT_WHATSAPP_TEMPLATES_AR : DEFAULT_WHATSAPP_TEMPLATES_FR;
      const tpls = s.whatsappTemplates || {};
      setRepairReadyTemplate(tpls.repairReady || defaults.repairReady);
      setCreditReminderTemplate(tpls.creditReminder || defaults.creditReminder);
      setSaleReceiptTemplate(tpls.saleReceipt || defaults.saleReceipt);
    }
    load();
  }, [language]);

  // Save Store Settings
  const handleSaveSettings = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    try {
      const current = await getStoreSettings();
      const updated: StoreSettings = {
        ...current,
        shopId,
        subscriptionStatus,
        subscriptionEndsAt,
        adminName: adminName.trim() || undefined,
        adminPhone: adminPhone.trim() || phone.trim() || undefined,
        shopMembers: localMembers,
        storeName: storeName.trim(),
        storeSubtitle: storeSubtitle.trim() || undefined,
        address: address.trim(),
        phone: phone.trim(),
        ice: ice.trim() || undefined,
        rc: rc.trim() || undefined,
        instagramUrl: instagramUrl.trim() || undefined,
        instagramHandle: instagramHandle.trim() || undefined,
        logo,
        defaultWarrantyMonths: Number(defaultWarrantyMonths) || 12,
        receiptPaperWidth,
        autoPrintReceipt,
        defaultStickerSize,
        language,
        theme,
        lastBackupDate,
        autoLockMinutes: Number(autoLockMinutes),
        whatsappTemplates: {
          repairReady: repairReadyTemplate.trim(),
          creditReminder: creditReminderTemplate.trim(),
          saleReceipt: saleReceiptTemplate.trim(),
        },
      };
      await saveStoreSettings(updated);

      const targetShopPhone = normalizeShopPhoneNumber(activePhone || shopId || phone);
      if (targetShopPhone) {
        try {
          await safeSetDoc(
            doc(firestore, 'shops', targetShopPhone),
            {
              storeName: storeName.trim() || 'المحل الذهبي',
              adminName: adminName.trim() || 'المدير',
              adminPhone: adminPhone.trim() || targetShopPhone,
              shopMembers: localMembers,
              updated_at: new Date().toISOString(),
            },
            { merge: true }
          );
          await syncShopMembersPhoneIndex(targetShopPhone, storeName.trim(), localMembers);
        } catch {}
      }

      setAutoLockMinutesState(Number(autoLockMinutes));
      success(language === 'ar' ? "تم حفظ إعدادات المحل بنجاح." : "Paramètres du magasin enregistrés avec succès.");
      if (onSettingsSaved) onSettingsSaved();
    } catch {
      error(language === 'ar' ? "حدث خطأ أثناء حفظ الإعدادات." : "Erreur lors de l'enregistrement des paramètres.");
    }
  };

  const insertVariable = (variable: string) => {
    if (activeTemplateTab === 'repair') {
      setRepairReadyTemplate((prev) => prev + variable);
    } else if (activeTemplateTab === 'credit') {
      setCreditReminderTemplate((prev) => prev + variable);
    } else {
      setSaleReceiptTemplate((prev) => prev + variable);
    }
  };

  const handleResetTemplates = () => {
    const defaults = language === 'ar' ? DEFAULT_WHATSAPP_TEMPLATES_AR : DEFAULT_WHATSAPP_TEMPLATES_FR;
    setRepairReadyTemplate(defaults.repairReady);
    setCreditReminderTemplate(defaults.creditReminder);
    setSaleReceiptTemplate(defaults.saleReceipt);
    success(language === 'ar' ? 'تم استرجاع نصوص القوالب الافتراضية.' : 'Modèles réinitialisés par défaut.');
  };

  // Upload Logo with Compression
  const handleLogoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const compressed = await compressImage(file, 512, 0.92);
      setLogo(compressed);
      success(language === 'ar' ? "تم تحميل الشعار بنجاح." : "Logo chargé avec succès.");
    } catch {
      error(language === 'ar' ? "خطأ أثناء معالجة الشعار." : "Erreur lors du traitement du logo.");
    }
  };

  // Handle Change Access Code
  const handleChangePinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPinInput.trim().length < 4) {
      error(
        language === 'ar'
          ? 'كلمة المرور الجديدة يجب أن تتكون من 4 أرقام أو أحرف على الأقل.'
          : 'Le nouveau mot de passe doit contenir au moins 4 caractères.'
      );
      return;
    }
    if (newPinInput.trim() !== confirmPinInput.trim()) {
      error(t.lock.codeMismatch);
      return;
    }
    setIsChangingPin(true);
    try {
      const res = await changePin(currentPinInput.trim(), newPinInput.trim());
      if (res.success) {
        success(t.lock.codeChangedSuccess);
        setShowChangePinModal(false);
        setCurrentPinInput('');
        setNewPinInput('');
        setConfirmPinInput('');
      } else if (res.error === 'wrong_current') {
        error(t.lock.wrongCurrentCode);
      } else {
        error(t.lock.invalidCodeFormat);
      }
    } finally {
      setIsChangingPin(false);
    }
  };

  // Clear All Demo Data (Start fresh with empty DB)
  const handleConfirmClear = async () => {
    if (isClearingData) return;
    setIsClearingData(true);
    try {
      await wipeAllDataAndRestart();
      setShowClearConfirm(false);
      success(language === 'ar' ? t.settings.clearSuccess : "Toutes les données ont été effacées. Redémarrage...");
      if (onSettingsSaved) {
        try {
          await onSettingsSaved();
        } catch (e) {
          console.warn('[SettingsPage] onSettingsSaved warning:', e);
        }
      }
      setTimeout(() => {
        window.location.reload();
      }, 400);
    } catch (err) {
      console.error('[SettingsPage] Error in handleConfirmClear:', err);
      error(language === 'ar' ? "حدث خطأ أثناء مسح البيانات." : "Erreur lors de la suppression des données.");
    } finally {
      setIsClearingData(false);
    }
  };

  // Export Database JSON
  const handleExportBackup = async () => {
    try {
      const json = await exportDatabaseJson();
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const dateStr = todayMA();
      a.href = url;
      const safeName = (storeName.trim() || 'Shop').replace(/[^a-zA-Z0-9_-]/g, '_');
      a.download = `${safeName}_Backup_${dateStr}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);

      // Update last backup date
      const nowStr = nowMA();
      setLastBackupDate(nowStr);
      const current = await getStoreSettings();
      await saveStoreSettings({ ...current, lastBackupDate: nowStr });

      success("Sauvegarde JSON exportée avec succès !");
    } catch {
      error("Erreur lors de l'export de la sauvegarde.");
    }
  };

  // Handle Import JSON File Selection
  const handleSelectImportFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => {
      const content = event.target?.result as string;
      setImportJsonPayload(content);
      setShowImportConfirm(true);
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  // Confirm Import
  const handleConfirmImport = async () => {
    if (!importJsonPayload) return;
    try {
      await importDatabaseJson(importJsonPayload);
      success("Base de données restaurée avec succès !");
      setShowImportConfirm(false);
      setImportJsonPayload(null);
      // reload settings
      const s = await getStoreSettings();
      setStoreName(s.storeName);
      setStoreSubtitle(s.storeSubtitle || '');
      setAddress(s.address);
      setPhone(s.phone);
      setIce(s.ice || '');
      setRc(s.rc || '');
      setInstagramUrl(s.instagramUrl || '');
      setInstagramHandle(s.instagramHandle || '');
      setLogo(s.logo);
      setDefaultWarrantyMonths(s.defaultWarrantyMonths || 12);
      setLastBackupDate(s.lastBackupDate);
    } catch (err: any) {
      error(err.message || "Erreur lors de l'importation du fichier JSON.");
    }
  };

  // Check if backup is older than 7 days
  const isBackupOutdated = () => {
    if (!lastBackupDate) return true;
    const last = new Date(lastBackupDate);
    const now = new Date();
    const diffDays = Math.floor((now.getTime() - last.getTime()) / (1000 * 60 * 60 * 24));
    return diffDays >= 7;
  };

  return (
    <div className="space-y-6">
      {/* Header Banner + Prominent Account Management Bar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 p-5 rounded-2xl bg-black/35 backdrop-blur-md border border-amber-500/30 shadow-[0_8px_32px_rgba(0,0,0,0.45)]">
        <div>
          <h1 className="text-xl font-bold text-neutral-100 tracking-tight flex items-center gap-2">
            <Settings className="w-5 h-5 text-amber-400" />
            <span>
              {language === 'ar' ? 'إدارة الحساب والإعدادات' : `${t.settings.title} & Compte`}
            </span>
          </h1>
          <p className="text-xs text-neutral-400 mt-1">
            {language === 'ar'
              ? 'تغيير الكود السري، إدارة حسابات العمال، تخصيص معلومات المحل وحماية البيانات'
              : "Changer le code secret, gérer les employés et personnaliser la boutique"}
          </p>
        </div>

        {/* Quick Account Actions */}
        <div className="flex flex-wrap items-center gap-2">
          <SyncStatusBadge
            onOpenConflicts={() => setShowConflictsModal(true)}
            onOpenSettings={() => setActiveSettingsTab('data')}
          />

          <button
            type="button"
            onClick={() => {
              setCurrentPinInput('');
              setNewPinInput('');
              setConfirmPinInput('');
              setShowChangePinModal(true);
            }}
            className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-neutral-950 font-black text-xs transition cursor-pointer shadow-lg shadow-amber-500/20"
          >
            <KeyRound className="w-4 h-4 shrink-0" />
            <span>{language === 'ar' ? 'تغيير الكود السري' : 'Changer le code'}</span>
          </button>

          {can('manage_users') && (
            <button
              type="button"
              onClick={() => {
                setActiveSettingsTab('account');
                setTimeout(() => {
                  document
                    .getElementById('team-accounts-section')
                    ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                }, 60);
              }}
              className="flex items-center gap-2 px-3.5 py-2.5 rounded-xl bg-white/10 hover:bg-white/15 text-amber-300 border border-amber-500/30 font-bold text-xs transition cursor-pointer"
            >
              <Users className="w-4 h-4 shrink-0" />
              <span>{language === 'ar' ? 'حسابات العمال' : 'Employés'}</span>
            </button>
          )}

          <CompactDownloadButton />

          <button
            type="button"
            onClick={() => {
              logout();
              success(language === 'ar' ? 'تم تسجيل الخروج بنجاح.' : 'Déconnecté.');
            }}
            className="flex items-center gap-2 px-3.5 py-2.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/30 font-bold text-xs transition cursor-pointer"
          >
            <LogOut className="w-4 h-4 shrink-0" />
            <span>{language === 'ar' ? 'تبديل الحساب / خروج' : 'Changer de compte'}</span>
          </button>
        </div>
      </div>

      {/* 3 Clean Settings Tabs */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 p-1.5 rounded-2xl bg-black/35 backdrop-blur-md border border-amber-500/30 shadow-[0_8px_24px_rgba(0,0,0,0.4)]">
        <button
          type="button"
          onClick={() => setActiveSettingsTab('store')}
          className={`flex items-center justify-center gap-2 py-3 px-4 rounded-xl text-xs font-black transition cursor-pointer ${
            activeSettingsTab === 'store'
              ? 'bg-amber-400 text-neutral-950 shadow-md'
              : 'text-white/85 hover:text-white hover:bg-white/8'
          }`}
        >
          <Store className={`w-4 h-4 ${activeSettingsTab === 'store' ? 'text-neutral-950' : 'text-amber-400'}`} />
          <span>{language === 'ar' ? 'معلومات المحل والطباعة' : 'Magasin & Impression'}</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveSettingsTab('account')}
          className={`flex items-center justify-center gap-2 py-3 px-4 rounded-xl text-xs font-black transition cursor-pointer ${
            activeSettingsTab === 'account'
              ? 'bg-amber-400 text-neutral-950 shadow-md'
              : 'text-white/85 hover:text-white hover:bg-white/8'
          }`}
        >
          <Lock className={`w-4 h-4 ${activeSettingsTab === 'account' ? 'text-neutral-950' : 'text-amber-400'}`} />
          <span>{language === 'ar' ? 'الحساب والخدامة والكود' : 'Compte, Code & Équipe'}</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveSettingsTab('data')}
          className={`flex items-center justify-center gap-2 py-3 px-4 rounded-xl text-xs font-black transition cursor-pointer ${
            activeSettingsTab === 'data'
              ? 'bg-amber-400 text-neutral-950 shadow-md'
              : 'text-white/85 hover:text-white hover:bg-white/8'
          }`}
        >
          <MessageCircle className={`w-4 h-4 ${activeSettingsTab === 'data' ? 'text-neutral-950' : 'text-emerald-400'}`} />
          <span>{language === 'ar' ? 'الواتساب والبيانات' : 'WhatsApp & Données'}</span>
        </button>
      </div>

      {/* TAB 1: STORE INFO, PRINTING & DISPLAY */}
      {activeSettingsTab === 'store' && (
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-7 space-y-6">
          <form onSubmit={handleSaveSettings} className="p-5 rounded-2xl bg-black/35 backdrop-blur-md border border-amber-500/30 shadow-[0_8px_32px_rgba(0,0,0,0.45)] space-y-4 text-xs">
            <h2 className="text-sm font-bold text-neutral-100 flex items-center gap-2 border-b border-neutral-800 pb-3">
              <Store className="w-4 h-4 text-amber-400" />
              <span>{t.settings.storeInfo}</span>
            </h2>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {/* 1. Store Name */}
              <div className="sm:col-span-2">
                <label className="block text-neutral-300 font-medium mb-1">
                  {t.settings.storeName}
                </label>
                <input
                  type="text"
                  value={storeName}
                  onChange={(e) => setStoreName(e.target.value)}
                  placeholder={language === 'ar' ? 'اسم المحل (اتركه فارغاً للافتراضي: متجري)' : 'Nom du magasin (laisser vide pour: Mon Magasin)'}
                  className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-neutral-100 font-semibold focus:outline-hidden focus:border-amber-500/50"
                />
              </div>

              {/* 2. Custom Receipt/Bon Logo (Only for printed receipts, App UI always keeps its official icon) */}
              <div className="sm:col-span-2">
                <label className="block text-neutral-200 font-bold mb-1.5">
                  {language === 'ar'
                    ? 'شعار المحل في البونات والفواتير المطبوعة (اختياري)'
                    : 'Logo de la Boutique sur les Bons & Factures Imprimés (Optionnel)'}
                </label>
                <div className="flex flex-col sm:flex-row items-center gap-4 p-3.5 rounded-2xl bg-black/40 border border-amber-500/25">
                  {logo ? (
                    <div className="relative w-24 h-24 rounded-2xl overflow-hidden border-2 border-amber-500/60 shrink-0 shadow-lg bg-black group flex items-center justify-center p-1.5">
                      <img src={logo} alt="Receipt Logo" className="w-full h-full object-contain" />
                      <button
                        type="button"
                        onClick={() => setLogo(undefined)}
                        className="absolute inset-0 bg-black/70 flex items-center justify-center opacity-0 group-hover:opacity-100 text-rose-400 transition cursor-pointer"
                        title={language === 'ar' ? 'حذف شعار البونات' : 'Supprimer le logo des bons'}
                      >
                        <X className="w-6 h-6" />
                      </button>
                    </div>
                  ) : (
                    <div className="w-24 h-24 rounded-2xl bg-black/50 border-2 border-dashed border-amber-500/40 flex flex-col items-center justify-center text-amber-400 font-black text-2xl uppercase shrink-0 shadow-inner">
                      {(storeName.trim() || (language === 'ar' ? 'متجري' : 'Mon Magasin')).charAt(0).toUpperCase()}
                    </div>
                  )}

                  <div className="flex-1 flex flex-col gap-2 w-full">
                    <label className="cursor-pointer">
                      <span className="block px-3.5 py-2.5 rounded-xl bg-amber-400/15 hover:bg-amber-400/25 border border-amber-400/40 text-center text-amber-300 font-bold transition text-xs">
                        {logo
                          ? language === 'ar'
                            ? 'تغيير شعار البونات والفواتير'
                            : 'Remplacer le logo des bons'
                          : language === 'ar'
                          ? 'تحميل شعار المحل للبونات المطبوعة'
                          : 'Charger un logo pour les bons imprimés'}
                      </span>
                      <input
                        type="file"
                        accept="image/*"
                        onChange={handleLogoUpload}
                        className="hidden"
                      />
                    </label>

                    {logo && (
                      <button
                        type="button"
                        onClick={() => setLogo(undefined)}
                        className="px-3 py-2 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/30 text-xs font-bold transition cursor-pointer"
                      >
                        {language === 'ar' ? 'حذف شعار البونات' : 'Supprimer le logo des bons'}
                      </button>
                    )}

                    <p className="text-[10px] text-amber-300/90 font-semibold leading-relaxed">
                      {language === 'ar'
                        ? 'هذه الصورة تظهر فقط في البونات والفواتير المطبوعة (PDF).'
                        : 'Cette image apparaît uniquement sur les bons et factures imprimés (PDF).'}
                    </p>
                  </div>
                </div>
              </div>

              {/* 3. Address */}
              <div className="sm:col-span-2">
                <label className="block text-neutral-300 font-medium mb-1">
                  {t.settings.storeAddress}
                </label>
                <input
                  type="text"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  placeholder="ex: Boulevard Mohammed V, Casablanca"
                  className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-neutral-100 focus:outline-hidden focus:border-amber-500/50"
                />
              </div>

              {/* 4. Phone */}
              <div>
                <label className="block text-neutral-300 font-medium mb-1">
                  {t.settings.storePhone}
                </label>
                <input
                  type="text"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="+212 6 00 00 00 00"
                  className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-neutral-100 font-mono focus:outline-hidden focus:border-amber-500/50"
                />
              </div>

              {/* 5. Subtitle */}
              <div>
                <label className="block text-neutral-300 font-medium mb-1">
                  {t.settings.storeSubtitle}
                </label>
                <input
                  type="text"
                  value={storeSubtitle}
                  onChange={(e) => setStoreSubtitle(e.target.value)}
                  placeholder="ex: Vente & Réparation Smartphones"
                  className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-neutral-100 focus:outline-hidden focus:border-amber-500/50"
                />
              </div>

              {/* Warranty default */}
              <div>
                <label className="block text-neutral-300 font-medium mb-1">
                  {t.settings.defaultWarranty}
                </label>
                <select
                  value={defaultWarrantyMonths}
                  onChange={(e) => setDefaultWarrantyMonths(Number(e.target.value))}
                  className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-neutral-100 font-mono focus:outline-hidden focus:border-amber-500/50"
                >
                  <option value={0}>0 mois (Sans)</option>
                  <option value={3}>3 mois</option>
                  <option value={6}>6 mois</option>
                  <option value={12}>12 mois (1 an)</option>
                  <option value={24}>24 mois (2 ans)</option>
                </select>
              </div>

              {/* ICE */}
              <div>
                <label className="block text-neutral-300 font-medium mb-1">
                  {t.settings.storeIce}
                </label>
                <input
                  type="text"
                  value={ice}
                  onChange={(e) => setIce(e.target.value)}
                  placeholder="002891456000089"
                  className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-neutral-100 font-mono focus:outline-hidden focus:border-amber-500/50"
                />
              </div>

              {/* RC */}
              <div>
                <label className="block text-neutral-300 font-medium mb-1">
                  {t.settings.storeRc}
                </label>
                <input
                  type="text"
                  value={rc}
                  onChange={(e) => setRc(e.target.value)}
                  placeholder="458921 Casa"
                  className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-neutral-100 font-mono focus:outline-hidden focus:border-amber-500/50"
                />
              </div>

              {/* Instagram Link & Handle (Auto QR Code on Bons) */}
              <div className="sm:col-span-2 p-3.5 rounded-xl bg-black/40 border border-pink-500/25 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 font-bold text-neutral-100">
                    <span
                      className="w-5 h-5 rounded-md flex items-center justify-center shrink-0"
                      style={{
                        background: 'linear-gradient(45deg, #f58529, #dd2a7b, #8134af, #515bd4)',
                      }}
                    >
                      <svg viewBox="0 0 24 24" className="w-3.5 h-3.5 text-white" fill="none" stroke="currentColor" strokeWidth="2.2">
                        <rect x="3" y="3" width="18" height="18" rx="5" />
                        <circle cx="12" cy="12" r="4" />
                        <circle cx="17.5" cy="6.5" r="1" fill="currentColor" stroke="none" />
                      </svg>
                    </span>
                    <span>
                      {language === 'ar'
                        ? 'إنستغرام المحل (QR أوتوماتيك في البونات)'
                        : 'Instagram du Magasin (QR Auto sur les Bons)'}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-neutral-300 font-medium mb-1">
                      {language === 'ar' ? 'رابط إنستغرام (Lien Instagram)' : 'Lien Instagram'}
                    </label>
                    <input
                      type="text"
                      dir="ltr"
                      value={instagramUrl}
                      onChange={(e) => setInstagramUrl(e.target.value)}
                      placeholder="https://instagram.com/sp_phone1"
                      className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-neutral-100 font-mono focus:outline-hidden focus:border-pink-500/50"
                    />
                  </div>
                  <div>
                    <label className="block text-neutral-300 font-medium mb-1">
                      {language === 'ar' ? 'اسم الحساب @ (Nom Instagram @)' : 'Nom Instagram @'}
                    </label>
                    <input
                      type="text"
                      dir="ltr"
                      value={instagramHandle}
                      onChange={(e) => setInstagramHandle(e.target.value)}
                      placeholder="@SP_PHONE1"
                      className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-neutral-100 font-mono focus:outline-hidden focus:border-pink-500/50"
                    />
                  </div>
                </div>

                <p className="text-[10px] text-neutral-400 leading-relaxed">
                  {language === 'ar'
                    ? 'يتم إنشاء رمز QR إنستغرام أوتوماتيكياً أسفل كل وصل بيع وشهادة ضمان. إذا تركت الرابط فارغاً فلن يظهر رمز QR.'
                    : 'Un QR Code Instagram est généré automatiquement en bas des Bons de Vente et Bons de Garantie. Laissez le lien vide pour ne pas afficher de QR.'}
                </p>
              </div>

              {/* Receipt Paper Width (58mm, 80mm, A4) */}
              <div>
                <label className="block text-amber-400 font-bold mb-1">
                  {language === 'ar'
                    ? 'عرض ورق طباعة الوصل (الطابعة الحرارية / A4)'
                    : 'Format papier reçu (Imprimante thermique / A4)'}
                </label>
                <div className="grid grid-cols-3 gap-1.5">
                  {(['58mm', '80mm', 'A4'] as ReceiptPaperWidth[]).map((w) => (
                    <button
                      key={w}
                      type="button"
                      onClick={() => setReceiptPaperWidth(w)}
                      className={`py-2 px-3 rounded-lg font-mono font-bold text-xs border transition ${
                        receiptPaperWidth === w
                          ? 'bg-amber-500 text-neutral-950 border-amber-400 shadow-sm'
                          : 'bg-neutral-950 text-neutral-300 border-neutral-800 hover:border-neutral-700'
                      }`}
                    >
                      {w}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="pt-3 border-t border-neutral-800 flex justify-end">
              <button
                type="submit"
                className="flex items-center gap-2 px-5 py-2.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-neutral-950 font-bold transition shadow-sm"
              >
                <Save className="w-4 h-4" />
                <span>{t.save}</span>
              </button>
            </div>
          </form>
        </div>

        <div className="lg:col-span-5 space-y-6">
          {/* Preferences (Language & Theme) */}
          <div className="p-5 rounded-2xl bg-black/35 backdrop-blur-md border border-amber-500/30 shadow-[0_8px_32px_rgba(0,0,0,0.45)] space-y-4 text-xs">
            <h2 className="text-sm font-bold text-neutral-100 border-b border-neutral-800 pb-3">
              {language === 'ar' ? 'المظهر واللغة' : 'Affichage & Langue'}
            </h2>

            <div className="grid grid-cols-1 gap-4">
              <div>
                <label className="block text-neutral-300 font-medium mb-1.5">
                  {t.settings.languageSettings}
                </label>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={async () => {
                      setLanguage('fr');
                      try {
                        const s = await getStoreSettings();
                        await saveStoreSettings({ ...s, language: 'fr' });
                      } catch {}
                    }}
                    className={`flex-1 py-2 rounded-lg font-semibold border text-center transition cursor-pointer ${
                      language === 'fr'
                        ? 'bg-amber-500 text-neutral-950 font-bold border-amber-500'
                        : 'bg-neutral-950 text-neutral-400 border-neutral-800'
                    }`}
                  >
                    Français (FR)
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      setLanguage('ar');
                      try {
                        const s = await getStoreSettings();
                        await saveStoreSettings({ ...s, language: 'ar' });
                      } catch {}
                    }}
                    className={`flex-1 py-2 rounded-lg font-semibold border text-center transition cursor-pointer ${
                      language === 'ar'
                        ? 'bg-amber-500 text-neutral-950 font-bold border-amber-500'
                        : 'bg-neutral-950 text-neutral-400 border-neutral-800'
                    }`}
                  >
                    العربية (الدارجة)
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-neutral-300 font-medium mb-1.5">
                  {t.settings.themeSettings}
                </label>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={async () => {
                      setTheme('dark');
                      try {
                        const s = await getStoreSettings();
                        await saveStoreSettings({ ...s, theme: 'dark' });
                      } catch {}
                      success(language === 'ar' ? 'تم تفعيل الوضع الليلي (الداكن).' : 'Mode Sombre activé.');
                    }}
                    className={`flex-1 py-2 rounded-lg font-semibold border text-center transition cursor-pointer ${
                      theme === 'dark'
                        ? 'bg-amber-500 text-neutral-950 font-bold border-amber-500'
                        : 'bg-neutral-950 text-neutral-400 border-neutral-800'
                    }`}
                  >
                    {t.settings.dark}
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      setTheme('light');
                      try {
                        const s = await getStoreSettings();
                        await saveStoreSettings({ ...s, theme: 'light' });
                      } catch {}
                      success(language === 'ar' ? 'تم تفعيل الوضع النهاري (الأبيض) على جميع الصفحات.' : 'Mode Clair activé.');
                    }}
                    className={`flex-1 py-2 rounded-lg font-semibold border text-center transition cursor-pointer ${
                      theme === 'light'
                        ? 'bg-amber-500 text-neutral-950 font-bold border-amber-500'
                        : 'bg-neutral-950 text-neutral-400 border-neutral-800'
                    }`}
                  >
                    {t.settings.light}
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Printer Support & Thermal/A4 Configuration Card */}
          <div className="p-5 rounded-2xl bg-black/35 backdrop-blur-md border border-amber-500/30 shadow-[0_8px_32px_rgba(0,0,0,0.45)] space-y-4 text-xs">
            <h2 className="text-sm font-bold text-neutral-100 flex items-center gap-2 border-b border-neutral-800 pb-3">
              <Printer className="w-4 h-4 text-amber-400" />
              <span>
                {language === 'ar'
                  ? 'دعم الطابعة الحرارية و A4 (POS & Étiquettes)'
                  : 'Configuration Imprimante Thermique & A4'}
              </span>
            </h2>

            <div className="space-y-3.5">
              {/* Auto-print after POS sale */}
              <label className="flex items-center justify-between gap-3 p-3 rounded-xl bg-neutral-950 border border-neutral-800 cursor-pointer">
                <div>
                  <div className="font-bold text-neutral-100">
                    {language === 'ar'
                      ? 'طباعة الوصل تلقائياً بعد البيع'
                      : 'Impression automatique après vente'}
                  </div>
                  <div className="text-[11px] text-neutral-400 mt-0.5">
                    {language === 'ar'
                      ? 'يفتح نافذة الطباعة مباشرة بعد تأكيد أي عملية بيع في الكيس'
                      : 'Lance directement l’impression du reçu après validation en caisse'}
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={autoPrintReceipt}
                  onChange={async (e) => {
                    const checked = e.target.checked;
                    setAutoPrintReceipt(checked);
                    try {
                      const s = await getStoreSettings();
                      await saveStoreSettings({ ...s, autoPrintReceipt: checked });
                      success(
                        language === 'ar'
                          ? checked
                            ? 'تم تفعيل الطباعة التلقائية بعد البيع.'
                            : 'تم إيقاف الطباعة التلقائية.'
                          : checked
                          ? 'Impression automatique activée.'
                          : 'Impression automatique désactivée.'
                      );
                    } catch {}
                  }}
                  className="w-4 h-4 accent-amber-500 shrink-0 cursor-pointer"
                />
              </label>

              {/* Default Sticker Label Size */}
              <div>
                <label className="block text-neutral-300 font-medium mb-1.5">
                  {language === 'ar'
                    ? 'حجم ملصقات الباركود و QR الافتراضي'
                    : 'Format par défaut des étiquettes Code-Barres / QR'}
                </label>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                  {(['38x25mm', '50x30mm', '40x30mm', 'A4-sheet'] as const).map((sz) => (
                    <button
                      key={sz}
                      type="button"
                      onClick={async () => {
                        setDefaultStickerSize(sz);
                        try {
                          const s = await getStoreSettings();
                          await saveStoreSettings({ ...s, defaultStickerSize: sz });
                          success(
                            language === 'ar'
                              ? `تم ضبط حجم الملصقات على ${sz}`
                              : `Format étiquette défini sur ${sz}`
                          );
                        } catch {}
                      }}
                      className={`py-2 px-2 rounded-lg font-mono font-bold text-[11px] border transition cursor-pointer ${
                        defaultStickerSize === sz
                          ? 'bg-amber-500 text-neutral-950 border-amber-400'
                          : 'bg-neutral-950 text-neutral-300 border-neutral-800 hover:border-neutral-700'
                      }`}
                    >
                      {sz}
                    </button>
                  ))}
                </div>
              </div>

              {/* Test Print Button (System / Bluetooth / USB Driver) */}
              <div className="pt-1 flex flex-col gap-2">
                <button
                  type="button"
                  onClick={async () => {
                    const s = await getStoreSettings();
                    await printStoreTestPage(
                      { ...s, storeName: storeName || s.storeName, phone: phone || s.phone, address: address || s.address, logo },
                      receiptPaperWidth,
                      language
                    );
                  }}
                  className="w-full py-2.5 px-4 rounded-xl bg-amber-500 hover:bg-amber-400 text-neutral-950 font-black transition flex items-center justify-center gap-2 cursor-pointer"
                >
                  <Printer className="w-4 h-4" />
                  <span>
                    {language === 'ar'
                      ? `طباعة ورقة تجربة الطابعة (${receiptPaperWidth})`
                      : `Imprimer page de test (${receiptPaperWidth})`}
                  </span>
                </button>

                {/* Direct USB Thermal ESC/POS via Web Serial (Chrome/Edge) */}
                {isWebSerialSupported() && (
                  <div className="p-3 rounded-xl bg-neutral-950 border border-neutral-800 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-neutral-200 flex items-center gap-1.5">
                        <Usb className="w-3.5 h-3.5 text-amber-400" />
                        <span>
                          {language === 'ar'
                            ? 'طابعة USB حرارية مباشرة (ESC/POS)'
                            : 'Imprimante USB directe (ESC/POS)'}
                        </span>
                      </span>
                      {usbPrinterLabel && (
                        <span className="text-[10px] font-mono text-emerald-400">
                          {usbPrinterLabel}
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap gap-2">
                      {!usbPrinterLabel ? (
                        <button
                          type="button"
                          onClick={async () => {
                            const res = await connectUsbThermalPrinter();
                            if (res.success && res.label) {
                              setUsbPrinterLabel(res.label);
                              success(
                                language === 'ar'
                                  ? `تم ربط الطابعة: ${res.label}`
                                  : `Imprimante connectée : ${res.label}`
                              );
                            } else if (res.error) {
                              error(res.error);
                            }
                          }}
                          className="flex-1 py-2 px-3 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-amber-300 border border-amber-500/30 font-bold transition cursor-pointer"
                        >
                          {language === 'ar' ? 'توصيل طابعة USB' : 'Connecter USB'}
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={async () => {
                              const s = await getStoreSettings();
                              const thermalWidth = receiptPaperWidth === '58mm' ? '58mm' : '80mm';
                              const res = await printTestEscPosSerial(
                                { ...s, storeName: storeName || s.storeName },
                                thermalWidth,
                                language
                              );
                              if (res.success) {
                                success(language === 'ar' ? 'تم إرسال وصل التجربة للطابعة.' : 'Test envoyé à l’imprimante USB.');
                              } else if (res.error) {
                                error(res.error);
                              }
                            }}
                            className="flex-1 py-2 px-3 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/40 font-bold transition cursor-pointer"
                          >
                            {language === 'ar' ? 'تجربة ESC/POS' : 'Test ESC/POS'}
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              await disconnectUsbThermalPrinter();
                              setUsbPrinterLabel(null);
                            }}
                            className="py-2 px-3 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-neutral-300 font-bold transition cursor-pointer"
                          >
                            {language === 'ar' ? 'فصل' : 'Déconnecter'}
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
      )}

      {/* TAB 2: ACCOUNT, SECURITY, TEAM & SUBSCRIPTION */}
      {activeSettingsTab === 'account' && (
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-6 space-y-6">
          {/* Platform Super Admin Direct Access Card - Strictly for Super Admin 0618961387 */}
          {canAccess('platform-admin') && (
            <div className="p-5 rounded-2xl bg-gradient-to-r from-amber-500/20 via-yellow-500/10 to-amber-500/20 backdrop-blur-md border-2 border-amber-400/50 shadow-[0_8px_32px_rgba(245,158,11,0.25)] space-y-3.5 text-xs">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <div className="w-10 h-10 rounded-xl bg-gradient-to-tr from-yellow-500 via-amber-400 to-yellow-200 text-neutral-950 flex items-center justify-center shadow font-black shrink-0">
                    <Crown className="w-5 h-5 fill-current" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <h2 className="text-sm font-black text-white">
                        {language === 'ar' ? 'لوحة تحكم المنصة والاشتراكات' : 'Administration Plateforme & Abonnements'}
                      </h2>
                      <span className="px-2 py-0.5 rounded-full bg-amber-400 text-neutral-950 font-black text-[10px]">
                        Super Admin
                      </span>
                    </div>
                    <p className="text-[11px] text-amber-200/90 font-medium mt-0.5">
                      {language === 'ar'
                        ? 'التحكم بجميع المحلات في Firebase: زيادة/إنقاص المدة، تجميد وتفعيل الحسابات، إرسال إشعارات فورية'
                        : 'Gestion de toutes les boutiques : durées, suspensions, alertes directes'}
                    </p>
                  </div>
                </div>
              </div>

              <div className="p-3 rounded-xl bg-black/40 border border-amber-500/30 text-[11px] text-white/90 space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-neutral-400">{language === 'ar' ? 'حساب المدير العام:' : 'Compte Super Admin :'}</span>
                  <span className="font-mono font-bold text-amber-300">0618961387</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-neutral-400">{language === 'ar' ? 'كود الدخول المعتمد:' : 'Code d’accès :'}</span>
                  <span className="font-mono font-bold text-emerald-400">45454554 / 7788</span>
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  if (onNavigateTab) {
                    onNavigateTab('platform-admin');
                  } else {
                    window.location.pathname = '/platform-admin';
                  }
                }}
                className="w-full py-3 px-4 rounded-xl bg-gradient-to-r from-amber-400 to-amber-500 hover:from-amber-300 hover:to-amber-400 text-neutral-950 font-black text-xs transition cursor-pointer flex items-center justify-center gap-2 shadow-lg shadow-amber-500/20"
              >
                <Crown className="w-4 h-4 fill-current" />
                <span>{language === 'ar' ? 'دخول لوحة تحكم المنصة والاشتراكات ↗' : 'Ouvrir la Plateforme Super Admin ↗'}</span>
              </button>
            </div>
          )}

          {/* License & Plan Tier Management Card */}
          <div className="p-5 rounded-2xl bg-black/35 backdrop-blur-md border border-amber-500/30 shadow-[0_8px_32px_rgba(0,0,0,0.45)] space-y-4 text-xs">
            <div className="flex items-center justify-between border-b border-neutral-800 pb-3">
              <div className="flex items-center gap-2.5">
                <div
                  onClick={(e) => {
                    const el = e.currentTarget;
                    const count = Number(el.dataset.clicks || '0') + 1;
                    el.dataset.clicks = String(count);
                    const prevTimer = Number(el.dataset.timer || '0');
                    if (prevTimer) window.clearTimeout(prevTimer);
                    if (count >= 5) {
                      el.dataset.clicks = '0';
                      openMasterModal();
                    } else {
                      const tId = window.setTimeout(() => {
                        el.dataset.clicks = '0';
                      }, 1500);
                      el.dataset.timer = String(tId);
                    }
                  }}
                  className="w-8 h-8 rounded-lg bg-gradient-to-tr from-yellow-600 via-amber-400 to-yellow-200 text-neutral-950 flex items-center justify-center shadow select-none"
                >
                  <Crown className="w-4 h-4 stroke-[2.5]" />
                </div>
                <div>
                  <h2 className="text-sm font-black text-white">
                    {language === 'ar' ? 'ترخيص وباقة التطبيق' : 'Licence & Version du Logiciel'}
                  </h2>
                  <p className="text-[11px] text-neutral-400">
                    {language === 'ar'
                      ? 'حالة النسخة ومفتاح التفعيل الرسمي'
                      : "État de la version et clé d'activation"}
                  </p>
                </div>
              </div>

              <span
                className={`px-2.5 py-1 rounded-full font-black text-[11px] shadow ${
                  planTier === 'pro'
                    ? 'bg-gradient-to-r from-yellow-500 to-amber-400 text-neutral-950'
                    : 'bg-blue-500/20 text-blue-300 border border-blue-500/40'
                }`}
              >
                {subscriptionType === 'trial'
                  ? language === 'ar'
                    ? '👑 فترة تجريبية شاملة (30 يوم)'
                    : '👑 Essai Complet VIP (30j)'
                  : planTier === 'pro'
                  ? language === 'ar'
                    ? '👑 النسخة الاحترافية (PRO VIP)'
                    : '👑 Version PRO VIP'
                  : language === 'ar'
                  ? '🟢 النسخة العادية (Standard)'
                  : '🟢 Version Standard'}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-neutral-950/70 p-3.5 rounded-xl border border-white/5">
              <div>
                <span className="text-neutral-400 block text-[11px] mb-0.5">
                  {language === 'ar' ? 'نوع الاشتراك:' : "Type d'abonnement :"}
                </span>
                <span className="text-white font-bold text-xs">
                  {subscriptionType === 'lifetime'
                    ? language === 'ar'
                      ? 'دائم مدى الحياة (À vie)'
                      : 'À vie (Illimité)'
                    : subscriptionType === 'trial'
                    ? `${language === 'ar' ? 'الفترة التجريبية الأولى (30 يوم) تنتهي في:' : "Essai initial (30j) jusqu'au :"} ${planEndsAt}`
                    : subscriptionType === 'monthly'
                    ? `${language === 'ar' ? 'اشتراك شهري ينتهي في:' : 'Mensuel — Expire le :'} ${planEndsAt}`
                    : `${language === 'ar' ? 'اشتراك سنوي ينتهي في:' : 'Annuel — Expire le :'} ${planEndsAt}`}
                </span>
                {daysRemaining !== null && (
                  <span className="text-amber-400 block text-[10px] mt-0.5 font-bold">
                    ({daysRemaining} {language === 'ar' ? 'يوم متبقية' : 'jours restants'})
                  </span>
                )}
              </div>

              <div>
                <span className="text-neutral-400 block text-[11px] mb-0.5">
                  {language === 'ar' ? 'مفتاح التفعيل المسجل:' : "Clé d'activation :"}
                </span>
                <span className="text-amber-300 font-mono font-bold text-xs truncate block">
                  {licenseKey || 'TRIAL-30DAYS-FREE'}
                </span>
              </div>
            </div>

            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => openUpgradeModal('repairs')}
                className="w-full py-2.5 px-4 rounded-xl bg-white/10 hover:bg-white/15 text-yellow-300 border border-yellow-500/30 text-xs font-bold transition cursor-pointer flex items-center justify-center gap-2"
              >
                <KeyRound className="w-4 h-4" />
                <span>
                  {language === 'ar'
                    ? 'إدخال كود تفعيل / ترقية الباقة'
                    : "Entrer une clé d'activation / Passer au PRO"}
                </span>
              </button>
            </div>
          </div>

          {/* Access Security & Auto-Lock Card */}
          <div className="p-5 rounded-2xl bg-black/35 backdrop-blur-md border border-amber-500/30 shadow-[0_8px_32px_rgba(0,0,0,0.45)] space-y-4 text-xs">
            <h2 className="text-sm font-bold text-neutral-100 flex items-center justify-between border-b border-neutral-800 pb-3">
              <div className="flex items-center gap-2">
                <Lock className="w-4 h-4 text-amber-400" />
                <span>{t.lock.title}</span>
              </div>
              <button
                type="button"
                onClick={() => {
                  setCurrentPinInput('');
                  setNewPinInput('');
                  setConfirmPinInput('');
                  setShowChangePinModal(true);
                }}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/30 font-bold text-xs transition"
              >
                <KeyRound className="w-3.5 h-3.5" />
                <span>{t.lock.changeCodeBtn}</span>
              </button>
            </h2>

            <div className="space-y-3">
              <div>
                <label className="block text-neutral-300 font-medium mb-1.5">
                  {t.lock.autoLockOption}
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {[
                    { value: 5, label: t.lock.autoLock5min },
                    { value: 10, label: t.lock.autoLock10min },
                    { value: 15, label: t.lock.autoLock15min },
                  ].map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={async () => {
                        setAutoLockMinutes(opt.value);
                        setAutoLockMinutesState(opt.value);
                        try {
                          const s = await getStoreSettings();
                          await saveStoreSettings({ ...s, autoLockMinutes: opt.value });
                          success(language === 'ar' ? "تم تحديث وقت القفل التلقائي." : "Délai de verrouillage automatique mis à jour.");
                          if (onSettingsSaved) onSettingsSaved();
                        } catch {}
                      }}
                      className={`py-2 px-2 rounded-lg text-xs font-semibold border text-center transition ${
                        autoLockMinutes === opt.value
                          ? 'bg-amber-500 text-neutral-950 font-bold border-amber-500 shadow-md shadow-amber-500/20'
                          : 'bg-neutral-950 text-neutral-400 border-neutral-800 hover:border-neutral-700'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Admin WhatsApp Recovery & Approval Number */}
              <div className="pt-3 border-t border-neutral-800 space-y-2.5">
                <div className="text-[11px] font-bold text-amber-400 flex items-center gap-1.5">
                  <MessageCircle className="w-3.5 h-3.5 text-emerald-400" />
                  <span>
                    {language === 'ar'
                      ? 'رقم واتساب الأدمين (لاسترجاع كلمة المرور التلقائي وموافقات العامل)'
                      : 'WhatsApp Admin (Récupération mot de passe & Approbations)'}
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-neutral-400 text-[11px] mb-1">
                      {language === 'ar' ? 'اسم الأدمين (المدير)' : 'Nom Admin'}
                    </label>
                    <input
                      type="text"
                      value={adminName}
                      onChange={(e) => setAdminName(e.target.value)}
                      placeholder={language === 'ar' ? 'أحمد — مول المحل' : 'Ahmed — Admin'}
                      className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-neutral-100 text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-neutral-400 text-[11px] mb-1">
                      {language === 'ar' ? 'رقم واتساب الأدمين' : 'Téléphone WhatsApp Admin'}
                    </label>
                    <input
                      type="tel"
                      value={adminPhone}
                      onChange={(e) => setAdminPhone(e.target.value)}
                      placeholder="06 00 00 00 00"
                      dir="ltr"
                      className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-amber-300 font-mono font-bold text-xs"
                    />
                  </div>
                </div>

                <div className="pt-2 flex justify-end">
                  <button
                    type="button"
                    onClick={() => handleSaveSettings()}
                    className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-neutral-950 font-bold transition shadow-sm cursor-pointer"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>{t.save}</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div className="lg:col-span-6 space-y-6">
          {/* Worker & Team Accounts Management + Phone Account Status */}
          {can('manage_users') && (
            <div
              id="team-accounts-section"
              className="p-5 rounded-2xl bg-black/35 backdrop-blur-md border border-amber-500/30 shadow-[0_8px_32px_rgba(0,0,0,0.45)] space-y-4 text-xs"
            >
              <h2 className="text-sm font-bold text-neutral-100 flex items-center justify-between border-b border-neutral-800 pb-3">
                <div className="flex items-center gap-2">
                  <Users className="w-4 h-4 text-amber-400" />
                  <span>
                    {language === 'ar'
                      ? 'إدارة حسابات العمال (فريق المحل)'
                      : 'Gestion des comptes employés'}
                  </span>
                </div>
              </h2>

              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!newMemberName.trim()) {
                    error(language === 'ar' ? 'المرجو إدخال اسم العامل أو الأدمين.' : 'Veuillez saisir le nom.');
                    return;
                  }
                  if (newMemberPin.trim().length < 4) {
                    error(
                      language === 'ar'
                        ? 'المرجو إدخال الكود السري الخاص بالعامل (4 أرقام على الأقل).'
                        : 'Le code secret doit contenir au moins 4 chiffres.'
                    );
                    return;
                  }
                  const newMember: ShopMember = {
                    id: generateUUID(),
                    shop_id: shopId,
                    full_name: newMemberName.trim(),
                    phone: newMemberPhone.trim(),
                    role: newMemberRole,
                    pin_code: newMemberPin.trim(),
                    active: true,
                    created_at: new Date().toISOString(),
                  };
                  const updatedMembers = [...localMembers, newMember];
                  setLocalMembers(updatedMembers);
                  const current = await getStoreSettings();
                  await saveStoreSettings({ ...current, shopMembers: updatedMembers });
                  const targetShopPhone = normalizeShopPhoneNumber(activePhone || shopId || phone);
                  if (targetShopPhone) {
                    try {
                      await safeSetDoc(
                        doc(firestore, 'shops', targetShopPhone),
                        { shopMembers: updatedMembers, updated_at: new Date().toISOString() },
                        { merge: true }
                      );
                      await syncShopMembersPhoneIndex(targetShopPhone, storeName.trim(), updatedMembers);
                    } catch {}
                  }
                  setNewMemberName('');
                  setNewMemberPhone('');
                  setNewMemberPin('');
                  success(
                    language === 'ar'
                      ? `تم إنشاء كود العامل (${newMember.pin_code}) لـ ${newMember.full_name} وربطه بحسابك بنجاح!`
                      : `Compte ${newMember.full_name} (Code: ${newMember.pin_code}) ajouté avec succès !`
                  );
                }}
                className="p-3.5 rounded-xl bg-neutral-950 border border-neutral-800 space-y-2.5"
              >
                <div className="font-bold text-amber-400 flex items-center gap-1.5 text-[11px]">
                  <UserPlus className="w-3.5 h-3.5" />
                  <span>
                    {language === 'ar'
                      ? 'إنشاء كود خاص بالعامل (يدخل به العامل عبر زر "دخول العامل" في شاشة البداية)'
                      : 'Créer un code secret pour un Employé (accès via le bouton Employé)'}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    type="text"
                    required
                    value={newMemberName}
                    onChange={(e) => setNewMemberName(e.target.value)}
                    placeholder={language === 'ar' ? 'اسم العامل (مثلاً: أمين — العامل)' : 'Nom complet'}
                    className="w-full bg-neutral-900 border border-neutral-800 rounded-lg px-2.5 py-2 text-neutral-100"
                  />
                  <input
                    type="tel"
                    value={newMemberPhone}
                    onChange={(e) => setNewMemberPhone(e.target.value)}
                    placeholder={language === 'ar' ? 'رقم واتساب العامل (اختياري 06...)' : 'Numéro WhatsApp (Optionnel)'}
                    dir="ltr"
                    className="w-full bg-neutral-900 border border-neutral-800 rounded-lg px-2.5 py-2 text-amber-300 font-mono"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <select
                    value={newMemberRole}
                    onChange={(e) => setNewMemberRole(e.target.value as UserRole)}
                    className="w-full bg-neutral-900 border border-neutral-800 rounded-lg px-2.5 py-2 text-neutral-100 font-bold"
                  >
                    <option value="employee">
                      {language === 'ar'
                        ? 'العامل (Employé) — الخدمة والستوك زيد/نقص بدون رؤية المال'
                        : 'Employé — Opérations & Stock (+/-) sans finances'}
                    </option>
                    <option value="owner">
                      {language === 'ar'
                        ? 'الأدمين (Admin) — صلاحية كاملة + الأرباح والمالية'
                        : 'Admin — Accès complet & Finances'}
                    </option>
                  </select>

                  <input
                    type="text"
                    inputMode="numeric"
                    required
                    value={newMemberPin}
                    onChange={(e) => setNewMemberPin(e.target.value)}
                    placeholder={language === 'ar' ? 'الكود الذي ستعطيه للعامل (مثال: 5566)' : 'Code secret à donner à l’employé'}
                    className="w-full bg-neutral-900 border border-emerald-500/40 rounded-lg px-2.5 py-2 text-center font-mono font-bold tracking-widest text-emerald-300"
                  />
                </div>

                <button
                  type="submit"
                  className="w-full py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-neutral-950 font-bold transition cursor-pointer"
                >
                  {language === 'ar' ? '+ إنشاء كود العامل وربطه بالمحل' : '+ Créer le code employé'}
                </button>
              </form>

              {localMembers.length > 0 && (
                <div className="space-y-2">
                  <div className="text-[11px] font-bold text-neutral-300">
                    {language === 'ar'
                      ? `حسابات وأكواد العمال المسجلة (${localMembers.length}) :`
                      : `Comptes et codes employés enregistrés (${localMembers.length}) :`}
                  </div>
                  {localMembers.map((m) => (
                    <div
                      key={m.id}
                      className="p-2.5 rounded-xl bg-neutral-950 border border-neutral-800 flex items-center justify-between gap-2"
                    >
                      <div>
                        <div className="font-bold text-neutral-100 flex items-center gap-2">
                          <span>{m.full_name}</span>
                          <span className="px-2 py-0.5 rounded-md bg-amber-500/15 text-amber-300 border border-amber-500/30 text-[10px]">
                            {getRoleLabel(m.role, language)}
                          </span>
                        </div>
                        <div className="text-[11px] text-neutral-300 font-mono mt-1 flex flex-wrap items-center gap-2">
                          <span className="px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 font-black">
                            {language === 'ar' ? `كود العامل: ${m.pin_code}` : `Code: ${m.pin_code}`}
                          </span>
                          {m.phone ? <span>WhatsApp: {m.phone}</span> : null}
                          <span className="text-[10px] text-neutral-400">
                            • {m.active ? (language === 'ar' ? 'نشط' : 'Actif') : (language === 'ar' ? 'معطل' : 'Inactif')}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={async () => {
                            const next = localMembers.map((item) =>
                              item.id === m.id ? { ...item, active: !item.active } : item
                            );
                            setLocalMembers(next);
                            const current = await getStoreSettings();
                            await saveStoreSettings({ ...current, shopMembers: next });
                            const targetShopPhone = normalizeShopPhoneNumber(activePhone || shopId || phone);
                            if (targetShopPhone) {
                              try {
                                await safeSetDoc(
                                  doc(firestore, 'shops', targetShopPhone),
                                  { shopMembers: next, updated_at: new Date().toISOString() },
                                  { merge: true }
                                );
                                await syncShopMembersPhoneIndex(targetShopPhone, storeName.trim(), next);
                              } catch {}
                            }
                          }}
                          className={`px-2.5 py-1 rounded-lg text-[10px] font-bold border transition cursor-pointer ${
                            m.active
                              ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
                              : 'bg-neutral-800 text-neutral-400 border-neutral-700'
                          }`}
                        >
                          {m.active
                            ? language === 'ar'
                              ? 'نشط'
                              : 'Actif'
                            : language === 'ar'
                            ? 'معطل'
                            : 'Inactif'}
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            const next = localMembers.filter((item) => item.id !== m.id);
                            setLocalMembers(next);
                            const current = await getStoreSettings();
                            await saveStoreSettings({ ...current, shopMembers: next });
                            const targetShopPhone = normalizeShopPhoneNumber(activePhone || shopId || phone);
                            if (targetShopPhone) {
                              try {
                                await safeSetDoc(
                                  doc(firestore, 'shops', targetShopPhone),
                                  { shopMembers: next, updated_at: new Date().toISOString() },
                                  { merge: true }
                                );
                                await syncShopMembersPhoneIndex(targetShopPhone, storeName.trim(), next);
                              } catch {}
                            }
                            success(language === 'ar' ? 'تم حذف المستخدم.' : 'Membre supprimé.');
                          }}
                          className="p-1.5 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 text-rose-400 border border-rose-500/30 transition cursor-pointer"
                          title={language === 'ar' ? 'حذف' : 'Supprimer'}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Clean Phone Account Status Card */}
              <div className="p-4 rounded-2xl bg-neutral-950 border border-neutral-800 flex items-center justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="text-neutral-300 font-bold text-xs">
                      {language === 'ar' ? 'رقم هاتف الحساب:' : 'Numéro du compte :'}
                    </span>
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 text-[10px] font-bold">
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          isOnline ? 'bg-emerald-400' : 'bg-amber-400'
                        }`}
                      />
                      <span>{isOnline ? (language === 'ar' ? 'متصل' : 'Connecté') : language === 'ar' ? 'محلي' : 'Local'}</span>
                    </span>
                  </div>
                  <div className="font-mono font-bold text-amber-400 text-sm" dir="ltr">
                    {activePhone || getCurrentShopId() || phone || '06xxxxxxxx'}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    logout();
                    success(language === 'ar' ? 'تم تسجيل الخروج بنجاح.' : 'Déconnecté.');
                  }}
                  className="px-3 py-2 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 text-xs font-bold border border-rose-500/30 cursor-pointer transition shrink-0"
                >
                  {language === 'ar' ? 'تسجيل الخروج / تبديل الرقم' : 'Changer de numéro'}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
      )}

      {/* TAB 3: WHATSAPP TEMPLATES & DATA PROTECTION */}
      {activeSettingsTab === 'data' && (
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-7 space-y-6">
          {/* WhatsApp Message Templates Customizer Card */}
          <div className="p-5 rounded-2xl bg-black/35 backdrop-blur-md border border-amber-500/30 shadow-[0_8px_32px_rgba(0,0,0,0.45)] space-y-4 text-xs">
            <div className="flex items-center justify-between border-b border-neutral-800 pb-3">
              <div className="flex items-center gap-2">
                <MessageCircle className="w-4 h-4 text-emerald-400" />
                <h2 className="text-sm font-bold text-neutral-100">
                  {t.whatsapp.templates}
                </h2>
              </div>
              <button
                type="button"
                onClick={handleResetTemplates}
                className="text-[11px] text-neutral-400 hover:text-amber-400 flex items-center gap-1 transition"
                title={t.whatsapp.resetDefaults}
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>{t.whatsapp.resetDefaults}</span>
              </button>
            </div>

            <p className="text-neutral-400 leading-relaxed text-[11px]">
              {t.whatsapp.templatesSubtitle}
            </p>

            {/* Template Selector Tabs */}
            <div className="grid grid-cols-3 gap-1.5 p-1 bg-neutral-950 rounded-xl border border-neutral-800">
              <button
                type="button"
                onClick={() => setActiveTemplateTab('repair')}
                className={`py-2 px-2 rounded-lg text-center font-bold text-[11px] transition ${
                  activeTemplateTab === 'repair'
                    ? 'bg-amber-500 text-neutral-950 shadow-sm'
                    : 'text-neutral-400 hover:text-neutral-200'
                }`}
              >
                {language === 'ar' ? 'الإصلاح واجد' : 'Réparation prête'}
              </button>
              <button
                type="button"
                onClick={() => setActiveTemplateTab('credit')}
                className={`py-2 px-2 rounded-lg text-center font-bold text-[11px] transition ${
                  activeTemplateTab === 'credit'
                    ? 'bg-amber-500 text-neutral-950 shadow-sm'
                    : 'text-neutral-400 hover:text-neutral-200'
                }`}
              >
                {language === 'ar' ? 'تذكير الكريدي' : 'Rappel Crédit'}
              </button>
              <button
                type="button"
                onClick={() => setActiveTemplateTab('receipt')}
                className={`py-2 px-2 rounded-lg text-center font-bold text-[11px] transition ${
                  activeTemplateTab === 'receipt'
                    ? 'bg-amber-500 text-neutral-950 shadow-sm'
                    : 'text-neutral-400 hover:text-neutral-200'
                }`}
              >
                {language === 'ar' ? 'وصل الشراء' : "Bon d'achat"}
              </button>
            </div>

            {/* Clickable Variable Chips */}
            <div>
              <div className="text-[10px] text-neutral-400 font-semibold mb-1.5">
                {t.whatsapp.availableVariables}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {(language === 'ar'
                  ? [
                      '{اسم_الزبون}',
                      '{الموديل}',
                      '{الباقي}',
                      '{اسم_المحل}',
                      '{رقم_البون}',
                      '{المبلغ_الإجمالي}',
                    ]
                  : [
                      '{client_name}',
                      '{modele}',
                      '{reste}',
                      '{nom_magasin}',
                      '{numero_bon}',
                      '{montant_total}',
                    ]
                ).map((v) => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => insertVariable(v)}
                    className="px-2 py-1 rounded-md bg-neutral-950 hover:bg-neutral-800 text-amber-300 border border-neutral-800 hover:border-amber-500/50 font-mono text-[11px] transition active:scale-95"
                    title={language === 'ar' ? 'اضغط للإدراج في الرسالة' : 'Cliquer pour insérer'}
                  >
                    + {v}
                  </button>
                ))}
              </div>
            </div>

            {/* Active Template Textarea */}
            <div>
              <label className="block text-neutral-300 font-medium mb-1.5">
                {activeTemplateTab === 'repair'
                  ? t.whatsapp.repairReadyTemplate
                  : activeTemplateTab === 'credit'
                  ? t.whatsapp.creditReminderTemplate
                  : t.whatsapp.saleReceiptTemplate}
              </label>
              <textarea
                rows={5}
                value={
                  activeTemplateTab === 'repair'
                    ? repairReadyTemplate
                    : activeTemplateTab === 'credit'
                    ? creditReminderTemplate
                    : saleReceiptTemplate
                }
                onChange={(e) => {
                  if (activeTemplateTab === 'repair') {
                    setRepairReadyTemplate(e.target.value);
                  } else if (activeTemplateTab === 'credit') {
                    setCreditReminderTemplate(e.target.value);
                  } else {
                    setSaleReceiptTemplate(e.target.value);
                  }
                }}
                className="w-full bg-neutral-950 border border-neutral-800 rounded-lg p-3 text-neutral-100 font-mono text-xs focus:outline-hidden focus:border-amber-500/50 leading-relaxed"
                placeholder="اكتب قالب الرسالة هنا..."
              />
            </div>

            {/* Live Message Simulation Preview */}
            <div className="p-3.5 rounded-xl bg-neutral-950/80 border border-emerald-500/20 space-y-2">
              <div className="flex items-center gap-1.5 text-[11px] font-bold text-emerald-400">
                <Eye className="w-3.5 h-3.5" />
                <span>{language === 'ar' ? 'معاينة تجريبية للرسالة في واتساب :' : 'Aperçu simulé du message WhatsApp :'}</span>
              </div>
              <div className="p-3 rounded-lg bg-emerald-950/30 border border-emerald-500/30 text-emerald-100 text-[11px] whitespace-pre-wrap leading-relaxed font-sans">
                {renderWhatsAppMessage(
                  activeTemplateTab === 'repair'
                    ? repairReadyTemplate
                    : activeTemplateTab === 'credit'
                    ? creditReminderTemplate
                    : saleReceiptTemplate,
                  {
                    clientName: language === 'ar' ? 'محمد بناني' : 'Mohammed Bennani',
                    model: 'Samsung Galaxy S23 Ultra',
                    remaining: 250,
                    total: 850,
                    storeName: storeName || (language === 'ar' ? 'المحل الذهبي' : 'PhoneStore VIP'),
                    bonNumber: 'G-0142',
                    repairNumber: 'R-0089',
                  }
                )}
              </div>
            </div>

            <div className="pt-2 border-t border-neutral-800 flex justify-end">
              <button
                type="button"
                onClick={() => handleSaveSettings()}
                className="flex items-center gap-2 px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-neutral-950 font-bold transition shadow-sm cursor-pointer"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{t.save}</span>
              </button>
            </div>
          </div>
        </div>

        {/* Right Column: Cloud Sync Status + Account Data Protection + PWA (5 cols) */}
        <div className="lg:col-span-5 space-y-6">
          {/* Cloud Sync Status & Diagnostics Panel */}
          <div className="p-5 rounded-2xl bg-black/35 backdrop-blur-md border border-amber-500/30 shadow-[0_8px_32px_rgba(0,0,0,0.45)] space-y-4 text-xs">
            <div className="flex items-center justify-between border-b border-neutral-800 pb-3">
              <h2 className="text-sm font-bold text-neutral-100 flex items-center gap-2">
                <Cloud className="w-4 h-4 text-amber-400" />
                <span>
                  {language === 'ar' ? 'حالة المزامنة السحابية (Sync Status)' : 'Statut Sync Cloud'}
                </span>
              </h2>
              <SyncStatusBadge
                onOpenConflicts={() => setShowConflictsModal(true)}
                onOpenSettings={() => {}}
              />
            </div>

            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="p-2.5 rounded-xl bg-neutral-950 border border-neutral-800">
                <div className="text-[10px] text-neutral-400">
                  {language === 'ar' ? 'قيد الانتظار' : 'En attente'}
                </div>
                <div className="text-base font-mono font-black text-amber-300">
                  {syncSnap.pendingCount}
                </div>
              </div>
              <div className="p-2.5 rounded-xl bg-neutral-950 border border-neutral-800">
                <div className="text-[10px] text-neutral-400">
                  {language === 'ar' ? 'أخطاء' : 'Erreurs'}
                </div>
                <div className="text-base font-mono font-black text-rose-400">
                  {syncSnap.failedCount}
                </div>
              </div>
              <div className="p-2.5 rounded-xl bg-neutral-950 border border-neutral-800">
                <div className="text-[10px] text-neutral-400">
                  {language === 'ar' ? 'التعارضات' : 'Conflits'}
                </div>
                <div className="text-base font-mono font-black text-amber-400">
                  {syncSnap.conflictCount}
                </div>
              </div>
            </div>

            {syncSnap.lastSyncedAt && (
              <div className="text-[11px] text-neutral-300 flex items-center justify-between bg-neutral-950/70 px-3 py-2 rounded-lg border border-neutral-800">
                <span>{language === 'ar' ? 'آخر مزامنة ناجحة:' : 'Dernière sync :'}</span>
                <span className="font-mono text-emerald-300" dir="ltr">
                  {syncSnap.lastSyncedAt.slice(0, 19).replace('T', ' ')}
                </span>
              </div>
            )}

            {syncSnap.lastError && (
              <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/40 text-rose-200 text-[11px] space-y-1">
                <div className="font-black flex items-center gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                  <span>{language === 'ar' ? 'آخر خطأ مسجل (lastError):' : 'Dernière erreur :'}</span>
                </div>
                <div className="font-mono break-all text-rose-300" dir="ltr">
                  {syncSnap.lastError}
                </div>
              </div>
            )}

            {outboxDiagnosticItems.length > 0 && (
              <div className="space-y-2">
                <div className="text-[11px] font-bold text-rose-300">
                  {language === 'ar'
                    ? `تفاصيل العمليات لي تعثرت (${outboxDiagnosticItems.length}):`
                    : `Opérations en erreur (${outboxDiagnosticItems.length}) :`}
                </div>
                <div className="max-h-36 overflow-y-auto space-y-1.5 pe-1">
                  {outboxDiagnosticItems.map((item) => (
                    <div
                      key={item.id || item.uuid}
                      className="p-2 rounded-lg bg-neutral-950 border border-rose-500/30 text-[10px] space-y-0.5"
                    >
                      <div className="flex items-center justify-between font-mono text-amber-300">
                        <span>
                          {item.table} ({item.operation})
                        </span>
                        <span
                          className={
                            item.attempts >= MAX_OUTBOX_ATTEMPTS ? 'text-rose-400 font-bold' : 'text-neutral-400'
                          }
                        >
                          {item.attempts}/{MAX_OUTBOX_ATTEMPTS}
                        </span>
                      </div>
                      {item.lastError && (
                        <div className="font-mono text-rose-300 break-all" dir="ltr">
                          {item.lastError}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={syncSnap.isSyncing || !isOnline}
                onClick={async () => {
                  const res = await triggerCloudSync();
                  if (res.success) {
                    success(language === 'ar' ? 'تمت المزامنة بنجاح ✓' : 'Synchronisation réussie ✓');
                  } else {
                    error(language === 'ar' ? 'تعذرت المزامنة، تحقق من التفاصيل.' : 'Erreur de synchronisation.');
                  }
                }}
                className="flex-1 py-2 px-3 rounded-xl bg-amber-400 hover:bg-amber-300 text-neutral-950 font-black text-xs transition cursor-pointer disabled:opacity-50 flex items-center justify-center gap-1.5"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncSnap.isSyncing ? 'animate-spin' : ''}`} />
                <span>{language === 'ar' ? 'مزامنة دابا' : 'Synchroniser'}</span>
              </button>

              {outboxDiagnosticItems.length > 0 && (
                <button
                  type="button"
                  disabled={!isOnline}
                  onClick={async () => {
                    const res = await retryFailedOutboxItems();
                    if (res.errors === 0) {
                      success(language === 'ar' ? 'تمت إعادة المحاولة بنجاح ✓' : 'Nouvelle tentative réussie ✓');
                    } else {
                      error(language === 'ar' ? 'مازال كاين أخطاء فالإرسال.' : 'Erreurs persistantes.');
                    }
                  }}
                  className="py-2 px-3 rounded-xl bg-sky-500/20 hover:bg-sky-500/30 border border-sky-500/40 text-sky-300 font-bold text-xs transition cursor-pointer disabled:opacity-50"
                >
                  {language === 'ar' ? 'إعادة المحاولة' : 'Réessayer'}
                </button>
              )}

              {syncSnap.failedCount > 0 && (
                <button
                  type="button"
                  onClick={async () => {
                    const count = await clearFailedOutboxItems();
                    success(
                      language === 'ar'
                        ? `تم تجاهل ${count} عملية فاشلة.`
                        : `${count} élément(s) échoué(s) ignoré(s).`
                    );
                  }}
                  className="py-2 px-3 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-rose-300 font-bold text-xs transition cursor-pointer"
                >
                  {language === 'ar' ? 'تجاهل الفاشلة' : 'Ignorer échecs'}
                </button>
              )}

              {syncSnap.conflictCount > 0 && (
                <button
                  type="button"
                  onClick={() => setShowConflictsModal(true)}
                  className="w-full py-2 px-3 rounded-xl bg-rose-500 hover:bg-rose-400 text-white font-black text-xs transition cursor-pointer flex items-center justify-center gap-1.5"
                >
                  <AlertTriangle className="w-3.5 h-3.5" />
                  <span>
                    {language === 'ar'
                      ? `كاين تعارض (${syncSnap.conflictCount}) - شوفو وحلو دابا`
                      : `Résoudre ${syncSnap.conflictCount} conflit(s)`}
                  </span>
                </button>
              )}
            </div>
          </div>

          {/* Automatic Account Protection & Reset Panel */}
          {can('manage_backups') && (
            <div className="p-5 rounded-2xl bg-black/35 backdrop-blur-md border border-amber-500/30 shadow-[0_8px_32px_rgba(0,0,0,0.45)] space-y-4 text-xs">
              <h2 className="text-sm font-bold text-neutral-100 flex items-center gap-2 border-b border-neutral-800 pb-3">
                <Shield className="w-4 h-4 text-amber-400" />
                <span>
                  {language === 'ar'
                    ? 'حماية البيانات المرتبطة برقم الهاتف'
                    : 'Protection Automatique liée au Numéro'}
                </span>
              </h2>

              <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex items-start gap-2.5 text-emerald-200 leading-relaxed text-[11px]">
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                <div>
                  {language === 'ar'
                    ? 'جميع بيانات المحل (السلعة، المبيعات، الزبناء، الإصلاحات، والأرباح) محفوظة ومحمية تلقائياً في حساب رقم هاتفك. عند فتح حسابك بنفس الرقم والكود السري من أي هاتف أو حاسوب آخر، ستجد كافة بياناتك كاملة دون الحاجة لأي نسخ يدوي.'
                    : 'Toutes les données de votre boutique (stock, ventes, clients, réparations) sont sauvegardées et synchronisées automatiquement sur votre numéro de téléphone.'}
                </div>
              </div>

              {/* Clear All Data Button */}
              {can('delete_records') && (
                <div className="pt-2 border-t border-neutral-800">
                  <button
                    type="button"
                    onClick={() => setShowClearConfirm(true)}
                    className="w-full flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 text-rose-400 text-xs font-semibold border border-rose-500/30 transition cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>{t.settings.clearAllData}</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {/* PWA Section */}
          <div className="p-5 rounded-2xl bg-black/35 backdrop-blur-md border border-amber-500/30 shadow-[0_8px_32px_rgba(0,0,0,0.45)] space-y-3 text-xs">
            <h2 className="text-sm font-bold text-neutral-100 flex items-center gap-2 border-b border-neutral-800 pb-3">
              <Smartphone className="w-4 h-4 text-amber-400" />
              <span>{t.settings.pwaTitle}</span>
            </h2>

            <p className="text-neutral-400 text-[11px] leading-relaxed">
              {t.settings.pwaDesc}
            </p>

            {isInstalled ? (
              <div className="flex items-center gap-2 p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 text-xs">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>{t.settings.alreadyInstalled}</span>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => {
                  void handleInstallClick({
                    onIOS: () => setShowPwaGuideModal(true),
                    onUnavailable: () => setShowPwaGuideModal(true),
                    onAccepted: () => setShowPwaGuideModal(false),
                  });
                }}
                className="w-full py-2.5 px-4 rounded-lg bg-amber-500 hover:bg-amber-400 text-neutral-950 font-bold transition flex items-center justify-center gap-2 cursor-pointer"
              >
                <Download className="w-4 h-4" />
                <span>{t.settings.installApp}</span>
              </button>
            )}

            <InstallGuideModal
              isOpen={showPwaGuideModal}
              onClose={() => setShowPwaGuideModal(false)}
              isIOS={isIOS}
              isAndroid={isAndroid}
              isInstalled={isInstalled}
              isInstallable={isInstallable}
              onTriggerInstall={() => {
                void handleInstallClick({
                  onIOS: () => setShowPwaGuideModal(true),
                  onUnavailable: () => setShowPwaGuideModal(true),
                  onAccepted: () => setShowPwaGuideModal(false),
                });
              }}
            />
          </div>
        </div>
      </div>
      )}

      {/* Clear All Data Confirm Dialog */}
      <ConfirmDialog
        isOpen={showClearConfirm}
        onClose={() => setShowClearConfirm(false)}
        onConfirm={handleConfirmClear}
        title={t.settings.clearAllData}
        message={t.settings.clearAllWarning}
        confirmLabel={
          isClearingData
            ? language === 'ar'
              ? 'جاري المسح...'
              : 'Suppression...'
            : undefined
        }
        isLoading={isClearingData}
        keepOpenOnConfirm={true}
        isDestructive={true}
      />

      {/* Change Access Code Modal */}
      {showChangePinModal &&
        createPortal(
          <div className="fixed inset-0 z-[95] flex items-center justify-center p-3 sm:p-4 bg-black/75 backdrop-blur-xs">
            <div className="w-full max-w-sm rounded-2xl bg-neutral-900 border border-amber-500/30 p-5 shadow-2xl space-y-4 text-xs max-h-[92dvh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-neutral-800 pb-3">
              <div className="flex items-center gap-2 font-bold text-sm text-neutral-100">
                <KeyRound className="w-4 h-4 text-amber-400" />
                <span>{t.lock.changeCodeTitle}</span>
              </div>
              <button
                type="button"
                onClick={() => setShowChangePinModal(false)}
                className="p-1.5 rounded-lg text-neutral-400 hover:text-neutral-200 hover:bg-neutral-800 transition"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleChangePinSubmit} className="space-y-3">
              <div>
                <label className="block text-neutral-300 font-medium mb-1">
                  {t.lock.currentCodeLabel}
                </label>
                <input
                  type="password"
                  required
                  value={currentPinInput}
                  onChange={(e) => setCurrentPinInput(e.target.value)}
                  placeholder="••••"
                  className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-center text-base font-mono tracking-widest text-neutral-100 focus:outline-hidden focus:border-amber-500/50"
                />
              </div>

              <div>
                <label className="block text-neutral-300 font-medium mb-1">
                  {t.lock.newCodeLabel}
                </label>
                <input
                  type="password"
                  required
                  value={newPinInput}
                  onChange={(e) => setNewPinInput(e.target.value)}
                  placeholder="••••"
                  className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-center text-base font-mono tracking-widest text-neutral-100 focus:outline-hidden focus:border-amber-500/50"
                />
              </div>

              <div>
                <label className="block text-neutral-300 font-medium mb-1">
                  {t.lock.confirmCodeLabel}
                </label>
                <input
                  type="password"
                  required
                  value={confirmPinInput}
                  onChange={(e) => setConfirmPinInput(e.target.value)}
                  placeholder="••••"
                  className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-center text-base font-mono tracking-widest text-neutral-100 focus:outline-hidden focus:border-amber-500/50"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-neutral-800">
                <button
                  type="button"
                  onClick={() => setShowChangePinModal(false)}
                  className="px-4 py-2 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-neutral-300 font-semibold transition"
                >
                  {t.cancel}
                </button>
                <button
                  type="submit"
                  disabled={isChangingPin}
                  className="px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-neutral-950 font-bold transition disabled:opacity-50"
                >
                  {t.save}
                </button>
              </div>
            </form>
            </div>
          </div>,
          document.body
        )}

      {/* Sync Conflicts Manual Resolver Modal */}
      <SyncConflictsModal
        isOpen={showConflictsModal}
        onClose={() => setShowConflictsModal(false)}
      />
    </div>
  );
};
