import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Barcode,
  Camera,
  Check,
  CheckCircle2,
  ClipboardCheck,
  Printer,
  RotateCcw,
  Search,
  Smartphone,
  AlertTriangle,
  Plus,
  Minus,
  Equal,
  Package,
} from 'lucide-react';
import { Modal } from './Modal';
import { BarcodeScannerModal } from './BarcodeScannerModal';
import { Product, ReceiptPaperWidth, StoreSettings } from '../types';
import {
  adjustProductStockTransaction,
  getCurrentUserContext,
  getStoreSettings,
  saveStoreSettings,
} from '../db';
import { useI18n } from '../i18n';
import { useToast } from './Toast';
import { useAccessAuth } from '../lib/accessAuth';
import { formatMAD } from '../lib/currency';
import { extractIMEIFromRaw, playScanErrorSound, playScanSuccessSound, triggerScanVibration } from '../lib/scanner';
import { printInventoryAuditReport } from '../lib/printer';

export interface BarcodeInventoryModalProps {
  isOpen: boolean;
  onClose: () => void;
  products: Product[];
}

type CountStartMode = 'zero' | 'theoretical';
type InventoryTab = 'items' | 'phones';
type ItemFilter = 'all' | 'scanned' | 'diff' | 'shortage';

interface ScanBannerState {
  type: 'success' | 'warning' | 'error';
  message: string;
  code: string;
}

export const BarcodeInventoryModal: React.FC<BarcodeInventoryModalProps> = ({
  isOpen,
  onClose,
  products,
}) => {
  const { language, t } = useI18n();
  const isAr = language === 'ar';
  const { success, error } = useToast();
  const { can } = useAccessAuth();
  const canViewCost = can('view_cost_price');

  const scanInputRef = useRef<HTMLInputElement | null>(null);

  const [startMode, setStartMode] = useState<CountStartMode>('zero');
  const [activeTab, setActiveTab] = useState<InventoryTab>('items');
  const [itemFilter, setItemFilter] = useState<ItemFilter>('all');
  const [listSearch, setListSearch] = useState('');
  const [scanInput, setScanInput] = useState('');
  const [reason, setReason] = useState(isAr ? 'جرد فعلي سريع بالباركود' : 'Inventaire rapide code-barres');

  // Counted quantities per product ID (non-phones)
  const [counts, setCounts] = useState<Record<number, number>>({});
  // Track which product IDs were explicitly scanned or touched
  const [scannedProductIds, setScannedProductIds] = useState<Record<number, number>>({});
  // Track verified IMEIs (set of 15-digit IMEIs physically scanned)
  const [verifiedImeis, setVerifiedImeis] = useState<Record<string, boolean>>({});
  const [recentlyScannedId, setRecentlyScannedId] = useState<number | null>(null);
  const [scanBanner, setScanBanner] = useState<ScanBannerState | null>(null);
  const [isCameraOpen, setIsCameraOpen] = useState(false);

  // Printer state
  const [settings, setSettings] = useState<StoreSettings | null>(null);
  const [paperWidth, setPaperWidth] = useState<ReceiptPaperWidth>('80mm');
  const [printOnlyDiffs, setPrintOnlyDiffs] = useState(false);
  const [autoPrintOnApply, setAutoPrintOnApply] = useState(false);
  const [isApplying, setIsApplying] = useState(false);

  const nonPhoneProducts = useMemo(
    () => products.filter((p) => p.category !== 'phone' && typeof p.id === 'number'),
    [products]
  );

  const phoneImeis = useMemo(() => {
    const list: { productId: number; productName: string; imei: string }[] = [];
    products
      .filter((p) => p.category === 'phone' && typeof p.id === 'number')
      .forEach((p) => {
        (p.imeiList || [])
          .filter((im) => im.status === 'in_stock')
          .forEach((im) => {
            list.push({
              productId: p.id!,
              productName: p.name,
              imei: im.imei,
            });
          });
      });
    return list;
  }, [products]);

  const initializeCounts = (mode: CountStartMode) => {
    const initial: Record<number, number> = {};
    nonPhoneProducts.forEach((p) => {
      if (p.id) {
        initial[p.id] = mode === 'zero' ? 0 : Math.max(0, p.quantity || 0);
      }
    });
    setCounts(initial);
    setScannedProductIds({});
    setVerifiedImeis({});
    setRecentlyScannedId(null);
    setScanBanner(null);
  };

  useEffect(() => {
    if (!isOpen) return;
    getStoreSettings().then((s) => {
      setSettings(s);
      if (s.receiptPaperWidth) {
        setPaperWidth(s.receiptPaperWidth);
      }
    });
    initializeCounts(startMode);
    setReason(isAr ? 'جرد فعلي سريع بالباركود' : 'Inventaire rapide code-barres');
    setListSearch('');
    setScanInput('');
    setTimeout(() => {
      scanInputRef.current?.focus();
    }, 120);
  }, [isOpen]);

  // Refocus USB scanner bar when camera modal closes
  useEffect(() => {
    if (isOpen && !isCameraOpen) {
      const id = setTimeout(() => scanInputRef.current?.focus(), 80);
      return () => clearTimeout(id);
    }
  }, [isOpen, isCameraOpen]);

  const handleSelectPaperWidth = async (width: ReceiptPaperWidth) => {
    setPaperWidth(width);
    if (settings) {
      const updated = { ...settings, receiptPaperWidth: width };
      setSettings(updated);
      await saveStoreSettings(updated);
    }
  };

  const handleSwitchStartMode = (nextMode: CountStartMode) => {
    setStartMode(nextMode);
    initializeCounts(nextMode);
    scanInputRef.current?.focus();
  };

  const handleMatchAllUntouched = () => {
    setCounts((prev) => {
      const next = { ...prev };
      nonPhoneProducts.forEach((p) => {
        if (p.id && !scannedProductIds[p.id]) {
          next[p.id] = Math.max(0, p.quantity || 0);
        }
      });
      return next;
    });
    success(isAr ? 'تمت مطابقة باقي السلع غير الممسوحة مع الكمية النظرية.' : 'Articles non scannés alignés sur le stock théorique.');
  };

  // Process a scanned code (USB scanner Enter OR Continuous Camera Scanner)
  const processScannedCode = (rawCode: string) => {
    const code = rawCode.trim();
    if (!code) return;
    const normalizedLower = code.toLowerCase();
    const extractedImei = extractIMEIFromRaw(code);

    // 1. Check in-stock IMEIs first
    const matchedPhoneImei = phoneImeis.find(
      (entry) => entry.imei === code || (extractedImei.length === 15 && entry.imei === extractedImei)
    );
    if (matchedPhoneImei) {
      setVerifiedImeis((prev) => ({ ...prev, [matchedPhoneImei.imei]: true }));
      setActiveTab('phones');
      playScanSuccessSound();
      triggerScanVibration();
      setScanBanner({
        type: 'success',
        code: matchedPhoneImei.imei,
        message: isAr
          ? `تم تأكيد وجود الهاتف: ${matchedPhoneImei.productName} (${matchedPhoneImei.imei})`
          : `Téléphone vérifié : ${matchedPhoneImei.productName} (${matchedPhoneImei.imei})`,
      });
      return;
    }

    // 2. Check if IMEI exists in a phone product but is sold/returned
    if (/^\d{15}$/.test(extractedImei)) {
      for (const p of products) {
        if (p.category === 'phone' && p.imeiList) {
          const found = p.imeiList.find((im) => im.imei === extractedImei && im.status !== 'in_stock');
          if (found) {
            playScanErrorSound();
            setActiveTab('phones');
            setScanBanner({
              type: 'warning',
              code: extractedImei,
              message: isAr
                ? `تنبيه: IMEI (${extractedImei}) لـ "${p.name}" مسجل في النظام كـ (${found.status === 'sold' ? 'مباع' : 'مرجع'})!`
                : `Attention : IMEI (${extractedImei}) de "${p.name}" est marqué "${found.status}" !`,
            });
            return;
          }
        }
      }
    }

    // 3. Check non-phone product barcode OR sticker fallback PROD-<id>
    const matchedProduct =
      nonPhoneProducts.find(
        (p) =>
          (p.barcode && p.barcode.trim().toLowerCase() === normalizedLower) ||
          `prod-${p.id}` === normalizedLower
      ) ||
      nonPhoneProducts.find((p) => p.name.trim().toLowerCase() === normalizedLower);

    if (matchedProduct && matchedProduct.id) {
      const pid = matchedProduct.id;
      const nextQty = (counts[pid] ?? 0) + 1;
      setCounts((prev) => ({
        ...prev,
        [pid]: (prev[pid] ?? 0) + 1,
      }));
      setScannedProductIds((prev) => ({
        ...prev,
        [pid]: (prev[pid] || 0) + 1,
      }));
      setRecentlyScannedId(pid);
      setActiveTab('items');
      playScanSuccessSound();
      triggerScanVibration();
      setScanBanner({
        type: 'success',
        code,
        message: isAr
          ? `+1 ${matchedProduct.name} (العدّ الفعلي: ${nextQty} / النظري: ${matchedProduct.quantity})`
          : `+1 ${matchedProduct.name} (Compté: ${nextQty} / Théo: ${matchedProduct.quantity})`,
      });
      return;
    }

    // 4. Unknown code
    playScanErrorSound();
    setScanBanner({
      type: 'error',
      code,
      message: isAr
        ? `الكود (${code}) غير مسجل في المخزون. تأكد من ربط الباركود بالمنتج.`
        : `Code (${code}) introuvable dans le stock.`,
    });
  };

  const handleUsbFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!scanInput.trim()) return;
    processScannedCode(scanInput);
    setScanInput('');
    scanInputRef.current?.focus();
  };

  // Build audit rows & statistics
  const auditItems = useMemo(() => {
    return nonPhoneProducts.map((p) => {
      const theoreticalQty = Math.max(0, p.quantity || 0);
      const countedQty = counts[p.id!] ?? 0;
      const diff = countedQty - theoreticalQty;
      const scanHits = scannedProductIds[p.id!] || 0;
      return {
        product: p,
        theoreticalQty,
        countedQty,
        diff,
        scanHits,
      };
    });
  }, [nonPhoneProducts, counts, scannedProductIds]);

  // Move recently scanned product to the top so operator always sees last scanned row immediately
  const filteredAuditItems = useMemo(() => {
    const q = listSearch.trim().toLowerCase();
    return auditItems
      .filter((row) => {
        if (itemFilter === 'scanned' && row.scanHits === 0) return false;
        if (itemFilter === 'diff' && row.diff === 0) return false;
        if (itemFilter === 'shortage' && row.diff >= 0) return false;
        if (!q) return true;
        return (
          row.product.name.toLowerCase().includes(q) ||
          (row.product.barcode && row.product.barcode.toLowerCase().includes(q))
        );
      })
      .sort((a, b) => {
        if (a.product.id === recentlyScannedId) return -1;
        if (b.product.id === recentlyScannedId) return 1;
        return 0;
      });
  }, [auditItems, itemFilter, listSearch, recentlyScannedId]);

  const filteredPhoneImeis = useMemo(() => {
    const q = listSearch.trim().toLowerCase();
    if (!q) return phoneImeis;
    return phoneImeis.filter(
      (p) => p.productName.toLowerCase().includes(q) || p.imei.toLowerCase().includes(q)
    );
  }, [phoneImeis, listSearch]);

  const stats = useMemo(() => {
    const totalCountedUnits = auditItems.reduce((acc, r) => acc + r.countedQty, 0);
    const matchedCount = auditItems.filter((r) => r.diff === 0).length;
    const surplusUnits = auditItems.reduce((acc, r) => acc + (r.diff > 0 ? r.diff : 0), 0);
    const shortageUnits = auditItems.reduce((acc, r) => acc + (r.diff < 0 ? Math.abs(r.diff) : 0), 0);
    const changedItemsCount = auditItems.filter((r) => r.diff !== 0).length;
    const netCostVariance = auditItems.reduce(
      (acc, r) => acc + r.diff * (r.product.purchasePrice || 0),
      0
    );
    const verifiedPhoneCount = phoneImeis.filter((p) => verifiedImeis[p.imei]).length;
    return {
      totalCountedUnits,
      matchedCount,
      surplusUnits,
      shortageUnits,
      changedItemsCount,
      netCostVariance,
      verifiedPhoneCount,
    };
  }, [auditItems, phoneImeis, verifiedImeis]);

  const handlePrintAudit = async () => {
    const s = settings || (await getStoreSettings());
    const operatorName = getCurrentUserContext().name || (isAr ? 'المدير' : 'Admin');
    await printInventoryAuditReport({
      settings: s,
      paperWidth,
      language,
      reason,
      operatorName,
      items: auditItems.map((r) => ({
        name: r.product.name,
        barcode: r.product.barcode,
        theoreticalQty: r.theoreticalQty,
        countedQty: r.countedQty,
        diff: r.diff,
        purchasePrice: r.product.purchasePrice || 0,
      })),
      phoneImeis: phoneImeis.map((p) => ({
        productName: p.productName,
        imei: p.imei,
        verified: Boolean(verifiedImeis[p.imei]),
      })),
      onlyDiscrepancies: printOnlyDiffs,
      canViewCostPrice: canViewCost,
    });
  };

  const handleApplyInventory = async () => {
    if (isApplying) return;
    setIsApplying(true);
    try {
      let adjustedCount = 0;
      for (const row of auditItems) {
        if (row.diff !== 0 && row.product.id) {
          await adjustProductStockTransaction({
            productId: row.product.id,
            newQuantity: row.countedQty,
            reason: reason.trim() || 'Inventaire physique code-barres',
          });
          adjustedCount++;
        }
      }

      if (autoPrintOnApply) {
        await handlePrintAudit();
      }

      success(
        isAr
          ? `تم تأكيد الجرد وتحديث المخزون (${adjustedCount} منتج معدّل).`
          : `Inventaire validé et stock mis à jour (${adjustedCount} article(s) ajusté(s)).`
      );
      onClose();
    } catch (err: any) {
      error(err?.message || (isAr ? 'تعذر تحديث المخزون' : 'Erreur mise à jour inventaire'));
    } finally {
      setIsApplying(false);
    }
  };

  return (
    <>
      <Modal
        isOpen={isOpen}
        onClose={onClose}
        title={isAr ? 'جرد المخزون السريع بالباركود و IMEI' : 'Inventaire Rapide par Code-Barres & IMEI'}
        maxWidth="3xl"
      >
        <div className="space-y-4 text-xs">
          {/* 1. Fast Barcode Scanner Bar (USB Gun + Phone Camera) */}
          <form
            onSubmit={handleUsbFormSubmit}
            className="p-3 rounded-xl bg-neutral-950 border border-amber-500/35 flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5"
          >
            <div className="relative flex-1 flex items-center">
              <Barcode className="w-4 h-4 text-amber-400 absolute start-3 pointer-events-none" />
              <input
                ref={scanInputRef}
                type="text"
                value={scanInput}
                onChange={(e) => setScanInput(e.target.value)}
                placeholder={
                  isAr
                    ? 'امسح الباركود أو IMEI بالسكانير (USB) أو اكتبه واضغط Enter...'
                    : 'Scannez un code-barres ou IMEI (douchette USB) + Entrée...'
                }
                className="w-full bg-neutral-900 border border-neutral-700 rounded-lg ps-9 pe-3 py-2.5 text-xs font-mono text-white placeholder-neutral-500 focus:outline-hidden focus:border-amber-400"
              />
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="submit"
                disabled={!scanInput.trim()}
                className="px-3.5 py-2.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 disabled:opacity-40 text-amber-300 border border-amber-500/40 font-bold transition whitespace-nowrap cursor-pointer"
              >
                {isAr ? '+ احتساب' : '+ Compter'}
              </button>

              <button
                type="button"
                onClick={() => setIsCameraOpen(true)}
                className="flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-gradient-to-r from-amber-500 to-yellow-400 hover:from-amber-400 hover:to-yellow-300 text-neutral-950 font-black transition shadow-sm whitespace-nowrap cursor-pointer"
              >
                <Camera className="w-4 h-4" />
                <span>{isAr ? 'مسح مستمر بالكاميرا' : 'Caméra continue'}</span>
              </button>
            </div>
          </form>

          {/* Last Scan Visual Feedback */}
          {scanBanner && (
            <div
              className={`px-3.5 py-2.5 rounded-xl border flex items-center justify-between gap-3 ${
                scanBanner.type === 'success'
                  ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-200'
                  : scanBanner.type === 'warning'
                  ? 'bg-amber-500/15 border-amber-500/40 text-amber-200'
                  : 'bg-rose-500/15 border-rose-500/40 text-rose-200'
              }`}
            >
              <div className="flex items-center gap-2 font-bold">
                {scanBanner.type === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                ) : (
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                )}
                <span>{scanBanner.message}</span>
              </div>
              <span className="font-mono text-[11px] opacity-80 shrink-0" dir="ltr">
                {scanBanner.code}
              </span>
            </div>
          )}

          {/* 2. KPI Summary Strip */}
          <div className={`grid grid-cols-2 ${canViewCost ? 'sm:grid-cols-5' : 'sm:grid-cols-4'} gap-2`}>
            <div className="p-2.5 rounded-xl bg-neutral-950 border border-neutral-800">
              <div className="text-[11px] text-neutral-400">{isAr ? 'الممسوح / المعدود' : 'Unités comptées'}</div>
              <div className="font-mono tabular-nums text-base font-black text-amber-400 mt-0.5">
                {stats.totalCountedUnits}
              </div>
            </div>
            <div className="p-2.5 rounded-xl bg-neutral-950 border border-neutral-800">
              <div className="text-[11px] text-neutral-400">{isAr ? 'مطابق' : 'Conformes'}</div>
              <div className="font-mono tabular-nums text-base font-black text-neutral-100 mt-0.5">
                {stats.matchedCount} / {auditItems.length}
              </div>
            </div>
            <div className="p-2.5 rounded-xl bg-neutral-950 border border-neutral-800">
              <div className="text-[11px] text-neutral-400">{isAr ? 'فائض (+)' : 'Surplus (+)'}</div>
              <div className="font-mono tabular-nums text-base font-black text-emerald-400 mt-0.5">
                +{stats.surplusUnits}
              </div>
            </div>
            <div className="p-2.5 rounded-xl bg-neutral-950 border border-neutral-800">
              <div className="text-[11px] text-neutral-400">{isAr ? 'عجز (-)' : 'Manquant (-)'}</div>
              <div className="font-mono tabular-nums text-base font-black text-rose-400 mt-0.5">
                -{stats.shortageUnits}
              </div>
            </div>
            {canViewCost && (
              <div className="p-2.5 rounded-xl bg-neutral-950 border border-neutral-800 col-span-2 sm:col-span-1">
                <div className="text-[11px] text-neutral-400">{isAr ? 'فارق التكلفة' : 'Écart valeur'}</div>
                <div
                  className={`font-mono tabular-nums text-sm font-black mt-0.5 ${
                    stats.netCostVariance >= 0 ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                  dir="ltr"
                >
                  {stats.netCostVariance >= 0 ? '+' : ''}
                  {formatMAD(stats.netCostVariance, language)}
                </div>
              </div>
            )}
          </div>

          {/* 3. Counting Mode + Audit Reason */}
          <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 items-end">
            <div className="md:col-span-5 space-y-1">
              <span className="block text-[11px] text-neutral-400 font-semibold">
                {isAr ? 'طريقة بداية العدّ:' : 'Mode de comptage :'}
              </span>
              <div className="flex items-center gap-1 p-1 rounded-lg bg-neutral-950 border border-neutral-800">
                <button
                  type="button"
                  onClick={() => handleSwitchStartMode('zero')}
                  className={`flex-1 py-1.5 px-2 rounded-md text-[11px] font-bold transition whitespace-nowrap cursor-pointer ${
                    startMode === 'zero'
                      ? 'bg-amber-500 text-neutral-950'
                      : 'text-neutral-400 hover:text-neutral-200'
                  }`}
                >
                  {isAr ? 'من الصفر (جرد فعلي)' : 'À zéro (Scan réel)'}
                </button>
                <button
                  type="button"
                  onClick={() => handleSwitchStartMode('theoretical')}
                  className={`flex-1 py-1.5 px-2 rounded-md text-[11px] font-bold transition whitespace-nowrap cursor-pointer ${
                    startMode === 'theoretical'
                      ? 'bg-amber-500 text-neutral-950'
                      : 'text-neutral-400 hover:text-neutral-200'
                  }`}
                >
                  {isAr ? 'من الكمية النظرية' : 'Depuis théorique'}
                </button>
              </div>
            </div>

            <div className="md:col-span-4 space-y-1">
              <label className="block text-[11px] text-neutral-400 font-semibold">
                {isAr ? 'سبب / ملاحظة الجرد' : "Motif de l'inventaire"}
              </label>
              <input
                type="text"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-1.5 text-neutral-100"
              />
            </div>

            <div className="md:col-span-3 flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleMatchAllUntouched}
                className="flex-1 py-2 px-2.5 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-neutral-200 border border-neutral-700 text-[11px] font-bold transition whitespace-nowrap cursor-pointer"
                title={isAr ? 'ملء السلع غير الممسوحة بكميتها النظرية' : 'Compléter le reste avec le stock théorique'}
              >
                {isAr ? 'مطابقة الباقي' : 'Aligner le reste'}
              </button>
              <button
                type="button"
                onClick={() => initializeCounts('zero')}
                className="p-2 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-neutral-300 border border-neutral-700 transition cursor-pointer"
                title={isAr ? 'تصفير العدّ' : 'Réinitialiser à 0'}
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* 4. Tabs (Items vs Phones IMEI) + Filter Search */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-1 border-t border-neutral-800">
            <div className="flex items-center gap-1 p-1 rounded-lg bg-neutral-950 border border-neutral-800">
              <button
                type="button"
                onClick={() => setActiveTab('items')}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-bold transition whitespace-nowrap cursor-pointer ${
                  activeTab === 'items' ? 'bg-amber-500 text-neutral-950' : 'text-neutral-400 hover:text-white'
                }`}
              >
                <Package className="w-3.5 h-3.5" />
                <span>
                  {isAr ? `السلع والملحقات (${nonPhoneProducts.length})` : `Articles (${nonPhoneProducts.length})`}
                </span>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('phones')}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-bold transition whitespace-nowrap cursor-pointer ${
                  activeTab === 'phones' ? 'bg-amber-500 text-neutral-950' : 'text-neutral-400 hover:text-white'
                }`}
              >
                <Smartphone className="w-3.5 h-3.5" />
                <span>
                  {isAr
                    ? `جرد الهواتف IMEI (${stats.verifiedPhoneCount}/${phoneImeis.length})`
                    : `IMEI Téléphones (${stats.verifiedPhoneCount}/${phoneImeis.length})`}
                </span>
              </button>
            </div>

            <div className="relative flex-1 sm:max-w-xs">
              <Search className="w-3.5 h-3.5 text-neutral-500 absolute start-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={listSearch}
                onChange={(e) => setListSearch(e.target.value)}
                placeholder={isAr ? 'بحث في القائمة...' : 'Filtrer la liste...'}
                className="w-full bg-neutral-950 border border-neutral-800 rounded-lg ps-8 pe-3 py-1.5 text-xs text-neutral-100 placeholder-neutral-500"
              />
            </div>
          </div>

          {/* Filter Bar for Items Tab */}
          {activeTab === 'items' && (
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: 'all', label: isAr ? 'الكل' : 'Tous' },
                  { id: 'scanned', label: isAr ? 'تم مسحها' : 'Scannés' },
                  { id: 'diff', label: isAr ? 'بها فارق (+/-)' : 'Avec écart' },
                  { id: 'shortage', label: isAr ? 'ناقصة (-)' : 'Manquants (-)' },
                ] as { id: ItemFilter; label: string }[]
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setItemFilter(f.id)}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-bold border transition cursor-pointer ${
                    itemFilter === f.id
                      ? 'bg-amber-500/20 text-amber-300 border-amber-500/50'
                      : 'bg-neutral-950 text-neutral-400 border-neutral-800 hover:text-neutral-200'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          )}

          {/* 5. Main Scrollable Table / List */}
          {activeTab === 'items' ? (
            <div className="max-h-64 overflow-y-auto rounded-xl border border-neutral-800 divide-y divide-neutral-800 bg-neutral-950/60">
              {filteredAuditItems.length === 0 ? (
                <div className="p-8 text-center text-neutral-500">
                  {isAr ? 'لا توجد منتجات مطابقة لهذا الفلتر.' : 'Aucun article correspondant.'}
                </div>
              ) : (
                filteredAuditItems.map(({ product: p, theoreticalQty, countedQty, diff, scanHits }) => {
                  const isHighlighted = p.id === recentlyScannedId;
                  return (
                    <div
                      key={p.id}
                      className={`p-2.5 flex items-center justify-between gap-2 transition ${
                        isHighlighted ? 'bg-emerald-500/10' : 'hover:bg-neutral-900/70'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="font-bold text-neutral-100 truncate flex items-center gap-2">
                          <span className="truncate">{p.name}</span>
                          {scanHits > 0 && (
                            <span className="text-[10px] font-mono font-bold text-emerald-400 shrink-0">
                              · {isAr ? `ممسوح ×${scanHits}` : `scanné ×${scanHits}`}
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-neutral-400 font-mono tabular-nums flex items-center gap-2 mt-0.5">
                          <span>
                            {isAr ? 'نظري:' : 'Théo:'} {theoreticalQty}
                          </span>
                          {p.barcode && (
                            <>
                              <span>·</span>
                              <span dir="ltr">{p.barcode}</span>
                            </>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <span
                          className={`min-w-[2.5rem] text-center font-mono tabular-nums font-bold text-xs ${
                            diff === 0 ? 'text-neutral-500' : diff > 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                          dir="ltr"
                        >
                          {diff > 0 ? `+${diff}` : diff}
                        </span>

                        <button
                          type="button"
                          onClick={() =>
                            setCounts((prev) => ({
                              ...prev,
                              [p.id!]: Math.max(0, (prev[p.id!] ?? 0) - 1),
                            }))
                          }
                          className="p-1.5 rounded-lg bg-neutral-900 hover:bg-neutral-800 border border-neutral-800 text-neutral-300 cursor-pointer"
                          title="-1"
                        >
                          <Minus className="w-3.5 h-3.5" />
                        </button>

                        <input
                          type="number"
                          min="0"
                          value={countedQty}
                          onChange={(e) =>
                            setCounts((prev) => ({
                              ...prev,
                              [p.id!]: Math.max(0, parseInt(e.target.value, 10) || 0),
                            }))
                          }
                          className="w-16 bg-neutral-900 border border-neutral-700 rounded-lg px-2 py-1 text-center font-mono tabular-nums font-bold text-amber-400"
                        />

                        <button
                          type="button"
                          onClick={() =>
                            setCounts((prev) => ({
                              ...prev,
                              [p.id!]: (prev[p.id!] ?? 0) + 1,
                            }))
                          }
                          className="p-1.5 rounded-lg bg-neutral-900 hover:bg-neutral-800 border border-neutral-800 text-neutral-300 cursor-pointer"
                          title="+1"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>

                        {diff !== 0 && (
                          <button
                            type="button"
                            onClick={() =>
                              setCounts((prev) => ({
                                ...prev,
                                [p.id!]: theoreticalQty,
                              }))
                            }
                            className="p-1.5 rounded-lg bg-neutral-900 hover:bg-amber-500/20 border border-neutral-800 text-amber-400 cursor-pointer"
                            title={isAr ? 'مطابقة مع الكمية النظرية' : 'Égaler le théorique'}
                          >
                            <Equal className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          ) : (
            <div className="max-h-64 overflow-y-auto rounded-xl border border-neutral-800 divide-y divide-neutral-800 bg-neutral-950/60">
              {filteredPhoneImeis.length === 0 ? (
                <div className="p-8 text-center text-neutral-500">
                  {isAr ? 'لا توجد هواتف مسجلة في المخزون.' : 'Aucun téléphone en stock.'}
                </div>
              ) : (
                filteredPhoneImeis.map((entry) => {
                  const isVerified = Boolean(verifiedImeis[entry.imei]);
                  return (
                    <div
                      key={`${entry.productId}-${entry.imei}`}
                      className={`p-2.5 flex items-center justify-between gap-3 ${
                        isVerified ? 'bg-emerald-500/10' : ''
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="font-bold text-neutral-100 truncate">{entry.productName}</div>
                        <div className="font-mono text-[11px] text-neutral-400 mt-0.5" dir="ltr">
                          IMEI: {entry.imei}
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() =>
                          setVerifiedImeis((prev) => ({
                            ...prev,
                            [entry.imei]: !prev[entry.imei],
                          }))
                        }
                        className={`px-3 py-1.5 rounded-lg text-[11px] font-bold border transition cursor-pointer flex items-center gap-1.5 shrink-0 ${
                          isVerified
                            ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                            : 'bg-neutral-900 text-neutral-400 border-neutral-700 hover:text-neutral-200'
                        }`}
                      >
                        {isVerified ? (
                          <>
                            <Check className="w-3.5 h-3.5" />
                            <span>{isAr ? 'موجود ✓' : 'Présent ✓'}</span>
                          </>
                        ) : (
                          <span>{isAr ? 'في انتظار المسح' : 'À scanner'}</span>
                        )}
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          )}

          {/* 6. Printer Options Toolbar */}
          <div className="p-3 rounded-xl bg-neutral-950 border border-neutral-800 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-neutral-300 font-bold flex items-center gap-1.5">
                <Printer className="w-3.5 h-3.5 text-amber-400" />
                <span>{isAr ? 'حجم الطابعة:' : 'Format imprimante :'}</span>
              </span>
              <div className="flex items-center bg-neutral-900 p-0.5 rounded-lg border border-neutral-800">
                {(['58mm', '80mm', 'A4'] as ReceiptPaperWidth[]).map((w) => (
                  <button
                    key={w}
                    type="button"
                    onClick={() => handleSelectPaperWidth(w)}
                    className={`px-2.5 py-1 rounded-md font-mono font-bold text-[11px] transition cursor-pointer ${
                      paperWidth === w ? 'bg-amber-500 text-neutral-950' : 'text-neutral-400 hover:text-white'
                    }`}
                  >
                    {w}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-4">
              <label className="flex items-center gap-1.5 text-neutral-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={printOnlyDiffs}
                  onChange={(e) => setPrintOnlyDiffs(e.target.checked)}
                  className="accent-amber-500 rounded"
                />
                <span>{isAr ? 'طباعة الفوارق فقط' : 'Écarts uniquement'}</span>
              </label>

              <label className="flex items-center gap-1.5 text-neutral-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={autoPrintOnApply}
                  onChange={(e) => setAutoPrintOnApply(e.target.checked)}
                  className="accent-amber-500 rounded"
                />
                <span>{isAr ? 'طباعة تلقائية عند التأكيد' : 'Imprimer après validation'}</span>
              </label>
            </div>
          </div>

          {/* 7. Action Buttons */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-neutral-800">
            <button
              type="button"
              onClick={handlePrintAudit}
              className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-neutral-800 hover:bg-neutral-700 text-amber-300 border border-amber-500/35 font-bold transition cursor-pointer"
            >
              <Printer className="w-4 h-4" />
              <span>
                {isAr ? `طباعة تقرير الجرد (${paperWidth})` : `Imprimer rapport (${paperWidth})`}
              </span>
            </button>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2.5 rounded-xl bg-neutral-800 hover:bg-neutral-700 text-neutral-300 font-semibold transition cursor-pointer"
              >
                {t.cancel}
              </button>
              <button
                type="button"
                disabled={isApplying}
                onClick={handleApplyInventory}
                className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-60 text-neutral-950 font-black transition shadow-md cursor-pointer"
              >
                <ClipboardCheck className="w-4 h-4" />
                <span>
                  {isAr
                    ? `تأكيد الجرد (${stats.changedItemsCount} تعديل)`
                    : `Valider l'inventaire (${stats.changedItemsCount} modif.)`}
                </span>
              </button>
            </div>
          </div>
        </div>
      </Modal>

      {/* Continuous Camera Scanner for Fast Barcode & IMEI Stocktaking */}
      <BarcodeScannerModal
        isOpen={isCameraOpen}
        onClose={() => setIsCameraOpen(false)}
        onScan={(code) => processScannedCode(code)}
        mode="any"
        continuous={true}
        allowDuplicateScans={true}
        title={isAr ? 'جرد سريع متواصل بالكاميرا' : 'Scan inventaire continu'}
        helperText={
          isAr
            ? 'وجّه الكاميرا نحو كل منتج (+1 تلقائياً) أو IMEI الهاتف'
            : 'Pointez la caméra vers chaque article (+1 auto) ou IMEI'
        }
      />
    </>
  );
};
