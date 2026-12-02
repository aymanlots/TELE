import React, { useState, useEffect, useRef } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Boxes,
  Plus,
  Search,
  LayoutGrid,
  List,
  Edit,
  Trash2,
  History,
  Smartphone,
  Upload,
  AlertTriangle,
  X,
  Check,
  QrCode,
  ClipboardCheck,
  RefreshCw,
  FileText,
  Minus,
  ChevronDown,
  ChevronUp,
  Printer,
  ArrowUpDown,
} from 'lucide-react';
import {
  db,
  checkImeiUnique,
  deleteProductTransaction,
  adjustProductStockTransaction,
  withSyncMetadata,
  queueOutboxOperation,
  recordStockMovement,
  getStoreSettings,
} from '../db';
import { Product, ProductCategory, IMEIItem, ApprovalActionType } from '../types';
import { Modal } from '../components/Modal';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { AdminApprovalModal } from '../components/AdminApprovalModal';
import { useToast } from '../components/Toast';
import { useI18n } from '../i18n';
import { formatMAD } from '../lib/currency';
import { compressImage } from '../lib/image';
import { useViewMode } from '../lib/viewMode';
import { useAccessAuth } from '../lib/accessAuth';
import { getMoroccoDateString } from '../lib/dateUtils';
import { ScanButton } from '../components/ScanButton';
import { StickerPrintModal } from '../components/StickerPrintModal';
import { BarcodeInventoryModal } from '../components/BarcodeInventoryModal';
import { UsedPhoneTradeInModal, printUsedPhoneContractHtml } from '../components/UsedPhoneTradeInModal';
import { GlassKpiCard, GoldInventoryBox3D } from '../components/GoldenGlassUI';
import { printStockCatalogReport } from '../lib/printer';

interface StockPageProps {
  initialSearch?: string;
  initialAction?: 'add';
}

type StockSortOption =
  | 'name_asc'
  | 'name_desc'
  | 'stock_desc'
  | 'stock_asc'
  | 'price_desc'
  | 'price_asc'
  | 'newest';

export const StockPage: React.FC<StockPageProps> = ({ initialSearch, initialAction }) => {
  const { t, language } = useI18n();
  const { success, error } = useToast();
  const { isMobileMode } = useViewMode();
  const { can } = useAccessAuth();
  const isAr = language === 'ar';

  const [search, setSearch] = useState(initialSearch || '');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [viewMode, setViewMode] = useState<'grid' | 'table'>('table');
  const [visibleCount, setVisibleCount] = useState(() => (isMobileMode ? 36 : 24));
  const [mobileGridCols, setMobileGridCols] = useState<2 | 3 | 4 | 5 | 6>(3);
  const [sortBy, setSortBy] = useState<StockSortOption>('name_asc');
  const [isSortMenuOpen, setIsSortMenuOpen] = useState(false);
  const [showOutOfStockSection, setShowOutOfStockSection] = useState(true);
  const sortMenuRef = useRef<HTMLDivElement | null>(null);
  const [showMobileFinancials, setShowMobileFinancials] = useState(false);
  const [quickMobileProduct, setQuickMobileProduct] = useState<Product | null>(null);

  // Modals state
  const [isEditModalOpen, setIsEditModalOpen] = useState(initialAction === 'add');
  const [editingProduct, setEditingProduct] = useState<Partial<Product> | null>(null);
  const [historyProduct, setHistoryProduct] = useState<Product | null>(null);
  const [deleteProductId, setDeleteProductId] = useState<number | null>(null);
  const [isTradeInModalOpen, setIsTradeInModalOpen] = useState(false);
  const [isInventoryModalOpen, setIsInventoryModalOpen] = useState(false);
  const [stickerModalState, setStickerModalState] = useState<{
    isOpen: boolean;
    product?: Product | null;
    imei?: string;
  }>({ isOpen: false });
  const [approvalModal, setApprovalModal] = useState<{
    isOpen: boolean;
    actionType: ApprovalActionType;
    title: string;
    description: string;
    targetId?: number;
    payload?: any;
    onApproved: () => void;
  } | null>(null);

  // Form fields
  const [formName, setFormName] = useState('');
  const [formCategory, setFormCategory] = useState<ProductCategory>('phone');
  const [formPurchasePrice, setFormPurchasePrice] = useState<number>(0);
  const [formRetailPrice, setFormRetailPrice] = useState<number>(0);
  const [formWholesalePrice, setFormWholesalePrice] = useState<number>(0);
  const [formQuantity, setFormQuantity] = useState<number>(1);
  const [formMinAlertQty, setFormMinAlertQty] = useState<number>(5);
  const [formSupplierId, setFormSupplierId] = useState<number | undefined>(undefined);
  const [formBarcode, setFormBarcode] = useState('');
  const [formImage, setFormImage] = useState<string | undefined>(undefined);
  const [formNotes, setFormNotes] = useState('');
  const [showAdvancedFields, setShowAdvancedFields] = useState(false);

  // IMEI state for phones
  const [formImeiList, setFormImeiList] = useState<IMEIItem[]>([]);
  const formImeiListRef = useRef<IMEIItem[]>([]);
  formImeiListRef.current = formImeiList;
  const singleImeiInputRef = useRef<HTMLInputElement | null>(null);
  const [singleImeiInput, setSingleImeiInput] = useState('');
  const [multiImeiInput, setMultiImeiInput] = useState('');
  const [showMultiImeiModal, setShowMultiImeiModal] = useState(false);
  const [unmatchedScannedCode, setUnmatchedScannedCode] = useState<{ code: string; isImei: boolean } | null>(null);

  // Live queries from Dexie
  const products =
    useLiveQuery(async () => {
      const all = await db.products.toArray();
      return all.filter((p) => !p.deleted_at);
    }, []) || [];
  const suppliers =
    useLiveQuery(async () => {
      const all = await db.suppliers.toArray();
      return all.filter((s) => !s.deleted_at);
    }, []) || [];
  const sales =
    useLiveQuery(async () => {
      const all = await db.sales.toArray();
      return all.filter((s) => !s.deleted_at);
    }, []) || [];
  const stockMovements =
    useLiveQuery(async () => {
      return await db.stockMovements.toArray();
    }, []) || [];

  useEffect(() => {
    if (!isSortMenuOpen) return;
    const handleOutsideClick = (e: MouseEvent) => {
      if (sortMenuRef.current && !sortMenuRef.current.contains(e.target as Node)) {
        setIsSortMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, [isSortMenuOpen]);

  useEffect(() => {
    if (initialSearch) {
      setSearch(initialSearch);
    }
  }, [initialSearch]);

  useEffect(() => {
    if (initialAction === 'add') {
      resetForm();
      setIsEditModalOpen(true);
    }
  }, [initialAction]);

  const resetForm = () => {
    setEditingProduct(null);
    setFormName('');
    setFormCategory('phone');
    setFormPurchasePrice(0);
    setFormRetailPrice(0);
    setFormWholesalePrice(0);
    setFormQuantity(1);
    setFormMinAlertQty(5);
    setFormSupplierId(undefined);
    setFormBarcode('');
    setFormImage(undefined);
    setFormNotes('');
    setFormImeiList([]);
    setSingleImeiInput('');
    setShowAdvancedFields(false);
  };

  const handleOpenAdd = () => {
    resetForm();
    setIsEditModalOpen(true);
  };

  const openEditFormDirect = (p: Product) => {
    setEditingProduct(p);
    setFormName(p.name);
    setFormCategory(p.category);
    setFormPurchasePrice(p.purchasePrice);
    setFormRetailPrice(p.retailPrice);
    setFormWholesalePrice(p.wholesalePrice);
    setFormQuantity(p.quantity);
    setFormMinAlertQty(p.minAlertQty ?? 5);
    setFormSupplierId(p.supplierId);
    setFormBarcode(p.barcode || '');
    setFormImage(p.image);
    setFormNotes(p.notes || '');
    setFormImeiList(p.imeiList ? [...p.imeiList] : []);
    setShowAdvancedFields(false);
    setIsEditModalOpen(true);
  };

  const handleOpenEdit = (p: Product) => {
    if (!can('edit_records')) {
      setApprovalModal({
        isOpen: true,
        actionType: 'edit_product',
        title: `تعديل منتج: ${p.name}`,
        description: `يرغب العامل في فتح وتعديل بيانات المنتج "${p.name}" (السعر الحالي: ${p.retailPrice} DH، الكمية: ${p.quantity}).`,
        targetId: p.id,
        onApproved: () => openEditFormDirect(p),
      });
      return;
    }
    openEditFormDirect(p);
  };

  const handleRequestDeleteProduct = (p: Product) => {
    if (!p.id) return;
    if (!can('delete_records')) {
      setApprovalModal({
        isOpen: true,
        actionType: 'delete_product',
        title: `حذف منتج من المخزون: ${p.name}`,
        description: `يرغب العامل في حذف المنتج "${p.name}" من المخزون نهائياً.`,
        targetId: p.id,
        onApproved: async () => {
          try {
            await deleteProductTransaction(p.id!);
            success(isAr ? 'تم حذف المنتج بموافقة الأدمين.' : 'Produit supprimé.');
          } catch (err: any) {
            error(err.message || t.stock.cantDeleteLinked);
          }
        },
      });
      return;
    }
    setDeleteProductId(p.id);
  };

  // Quick Stock +1 / -1 ("زيد ونقص فـ الستوك") for Worker & Admin
  const handleQuickAdjustStock = async (p: Product, delta: number) => {
    if (!p.id || p.category === 'phone') return;
    const newQty = Math.max(0, (p.quantity || 0) + delta);
    if (newQty === p.quantity) return;
    try {
      await adjustProductStockTransaction({
        productId: p.id,
        newQuantity: newQty,
        reason: delta > 0 ? 'زيادة سريعة في الستوك (+)' : 'نقصان سريع من الستوك (-)',
      });
      success(
        isAr
          ? `تم تحديث كمية "${p.name}" إلى ${newQty} قطعة`
          : `Stock "${p.name}" mis à jour : ${newQty}`
      );
    } catch (err: any) {
      error(err.message || 'تعذر تعديل الكمية');
    }
  };

  // Handle single IMEI add (works for both manual/Add click and USB barcode gun Enter)
  const addImeiToFormList = async (rawCode: string): Promise<boolean> => {
    const imei = rawCode.replace(/\D/g, '').slice(0, 15);
    if (!imei) return false;

    if (imei.length !== 15 || !/^\d{15}$/.test(imei)) {
      error(t.stock.invalidImeiLength);
      return false;
    }

    // Check duplicate against latest ref state
    if (formImeiListRef.current.some((i) => i.imei === imei)) {
      error(t.stock.duplicateImeiError);
      return false;
    }

    // Check duplicate across DB
    const isUnique = await checkImeiUnique(imei, editingProduct?.id);
    if (!isUnique) {
      error(t.stock.duplicateImeiError);
      return false;
    }

    setFormImeiList((prev) => {
      if (prev.some((i) => i.imei === imei)) return prev;
      return [...prev, { imei, status: 'in_stock' as const }];
    });
    setSingleImeiInput('');
    return true;
  };

  const handleAddSingleImei = async () => {
    const ok = await addImeiToFormList(singleImeiInput);
    if (ok) {
      success(`IMEI ${singleImeiInput.trim()} ${isAr ? 'تمت إضافته!' : 'ajouté !'}`);
    }
    singleImeiInputRef.current?.focus();
  };

  const handleStockCodeScan = (scannedCode: string) => {
    const code = scannedCode.trim();
    if (!code) return;
    setSearch(code);
    const q = code.toLowerCase();
    const matched = products.find(
      (p) =>
        (p.barcode && p.barcode.toLowerCase() === q) ||
        (p.imeiList && p.imeiList.some((im) => im.imei === code)) ||
        p.name.toLowerCase() === q ||
        `prod-${p.id}` === q ||
        String(p.id) === code
    );
    if (matched) {
      setUnmatchedScannedCode(null);
      handleOpenEdit(matched);
      success(
        isAr
          ? `تم فتح صفحة المنتج: ${matched.name}`
          : `Fiche produit ouverte : ${matched.name}`
      );
    } else {
      const digitsOnly = code.replace(/\D/g, '');
      const isImei = /^\d{15}$/.test(digitsOnly);
      setUnmatchedScannedCode({
        code: isImei ? digitsOnly : code,
        isImei,
      });
    }
  };

  const handleOpenAddFromScanned = (code: string, isImei: boolean) => {
    resetForm();
    if (isImei) {
      setFormCategory('phone');
      setFormImeiList([{ imei: code, status: 'in_stock' }]);
    } else {
      setFormBarcode(code);
    }
    setUnmatchedScannedCode(null);
    setIsEditModalOpen(true);
  };

  // Handle multi IMEI paste
  const handleAddMultiImei = async () => {
    const lines = multiImeiInput
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0);

    let addedCount = 0;
    const newItems = [...formImeiList];

    for (const imei of lines) {
      if (imei.length === 15 && /^\d{15}$/.test(imei)) {
        if (!newItems.some((i) => i.imei === imei)) {
          const isUnique = await checkImeiUnique(imei, editingProduct?.id);
          if (isUnique) {
            newItems.push({ imei, status: 'in_stock' });
            addedCount++;
          }
        }
      }
    }

    setFormImeiList(newItems);
    setMultiImeiInput('');
    setShowMultiImeiModal(false);
    success(`${addedCount} IMEIs ajoutés avec succès.`);
  };

  const handleRemoveImei = (index: number) => {
    const updated = formImeiList.filter((_, idx) => idx !== index);
    setFormImeiList(updated);
  };

  // Handle Image Upload & Compression
  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const compressed = await compressImage(file, 400, 0.85);
      setFormImage(compressed);
      success("Photo compressée avec succès.");
    } catch {
      error("Erreur lors de la compression de la photo.");
    }
  };

  // Save product
  const handleSaveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formName.trim()) {
      error("Veuillez saisir un nom de produit.");
      return;
    }

    // Derived quantity for phones
    const derivedQuantity =
      formCategory === 'phone'
        ? formImeiList.filter((i) => i.status === 'in_stock').length
        : Math.max(0, formQuantity);

    const productPayload: Product = withSyncMetadata<Product>({
      ...(editingProduct as Product),
      name: formName.trim(),
      category: formCategory,
      purchasePrice:
        !can('view_cost_price') && editingProduct?.id
          ? editingProduct.purchasePrice || 0
          : Number(formPurchasePrice) || 0,
      retailPrice: Number(formRetailPrice) || 0,
      wholesalePrice: Number(formWholesalePrice) || 0,
      quantity: derivedQuantity,
      minAlertQty: Math.max(0, Number(formMinAlertQty) ?? 5),
      supplierId: formSupplierId ? Number(formSupplierId) : undefined,
      barcode: formBarcode.trim() || undefined,
      image: formImage,
      notes: formNotes.trim() || undefined,
      imeiList: formCategory === 'phone' ? formImeiList : [],
      createdAt: editingProduct?.createdAt || getMoroccoDateString(),
    });

    try {
      if (editingProduct?.id) {
        const prevQty = editingProduct.quantity ?? derivedQuantity;
        await db.products.put({ ...productPayload, id: editingProduct.id });
        await queueOutboxOperation('products', 'update', { ...productPayload, id: editingProduct.id });
        if (derivedQuantity !== prevQty) {
          await recordStockMovement({
            productId: editingProduct.id,
            productUuid: productPayload.uuid,
            productName: productPayload.name,
            type: 'adjustment',
            quantityDelta: derivedQuantity - prevQty,
            previousQty: prevQty,
            newQty: derivedQuantity,
            reason: 'Modification fiche produit',
          });
        }
        success(isAr ? 'تم تحديث المنتج بنجاح.' : 'Produit mis à jour avec succès.');
      } else {
        const newId = await db.products.add(productPayload);
        await queueOutboxOperation('products', 'insert', { ...productPayload, id: newId });
        await recordStockMovement({
          productId: newId,
          productUuid: productPayload.uuid,
          productName: productPayload.name,
          type: 'in',
          quantityDelta: derivedQuantity,
          previousQty: 0,
          newQty: derivedQuantity,
          reason: 'Entrée initiale au stock',
        });
        success(isAr ? 'تمت إضافة المنتج للمخزون.' : 'Nouveau produit ajouté au stock.');
      }
      setIsEditModalOpen(false);
      resetForm();
    } catch (err: any) {
      error(err.message || "Erreur lors de l'enregistrement.");
    }
  };

  // Print current stock sheet using store paper width (58mm / 80mm / A4)
  const handlePrintStockList = async () => {
    try {
      const s = await getStoreSettings();
      await printStockCatalogReport({
        settings: s,
        paperWidth: s.receiptPaperWidth || '80mm',
        language,
        products: sortedProducts,
        canViewCostPrice: can('view_cost_price'),
      });
    } catch (err: any) {
      error(err?.message || (isAr ? 'تعذر طباعة لائحة المخزون.' : 'Erreur impression du stock.'));
    }
  };

  // Delete product
  const handleConfirmDelete = async () => {
    if (!deleteProductId) return;
    if (!can('delete_records')) {
      error(isAr ? 'غير مسموح بحذف المنتجات.' : 'Action réservée au propriétaire.');
      setDeleteProductId(null);
      return;
    }
    try {
      await deleteProductTransaction(deleteProductId);
      success(isAr ? 'تم حذف المنتج من المخزون.' : 'Produit supprimé du stock.');
      setDeleteProductId(null);
    } catch (err: any) {
      error(err.message || t.stock.cantDeleteLinked);
    }
  };

  // Filtering & Sorting (Default: Name A->Z, with Out-of-Stock separated cleanly at the bottom)
  const filteredProducts = products.filter((p) => {
    const matchesCategory = selectedCategory === 'all' || p.category === selectedCategory;
    const q = search.toLowerCase().trim();
    const matchesSearch =
      !q ||
      p.name.toLowerCase().includes(q) ||
      (p.barcode && p.barcode.toLowerCase().includes(q)) ||
      (p.imeiList && p.imeiList.some((i) => i.imei.includes(q)));
    return matchesCategory && matchesSearch;
  });

  const compareProducts = (a: Product, b: Product): number => {
    const nameA = (a.name || '').trim();
    const nameB = (b.name || '').trim();
    switch (sortBy) {
      case 'name_asc':
        return nameA.localeCompare(nameB, undefined, { numeric: true, sensitivity: 'base' });
      case 'name_desc':
        return nameB.localeCompare(nameA, undefined, { numeric: true, sensitivity: 'base' });
      case 'stock_desc':
        return (b.quantity || 0) - (a.quantity || 0) || nameA.localeCompare(nameB, undefined, { numeric: true, sensitivity: 'base' });
      case 'stock_asc':
        return (a.quantity || 0) - (b.quantity || 0) || nameA.localeCompare(nameB, undefined, { numeric: true, sensitivity: 'base' });
      case 'price_desc':
        return (b.retailPrice || 0) - (a.retailPrice || 0) || nameA.localeCompare(nameB, undefined, { numeric: true, sensitivity: 'base' });
      case 'price_asc':
        return (a.retailPrice || 0) - (b.retailPrice || 0) || nameA.localeCompare(nameB, undefined, { numeric: true, sensitivity: 'base' });
      case 'newest':
        return (b.createdAt || '').localeCompare(a.createdAt || '') || (b.id || 0) - (a.id || 0);
      default:
        return nameA.localeCompare(nameB, undefined, { numeric: true, sensitivity: 'base' });
    }
  };

  const inStockSorted = [...filteredProducts.filter((p) => (p.quantity || 0) > 0)].sort(compareProducts);
  const outOfStockSorted = [...filteredProducts.filter((p) => (p.quantity || 0) <= 0)].sort(compareProducts);
  const sortedProducts = [...inStockSorted, ...outOfStockSorted];
  const paginatedProducts = inStockSorted.slice(0, visibleCount);

  const sortOptions: { id: StockSortOption; shortLabel: string; label: string }[] = [
    { id: 'name_asc', shortLabel: isAr ? 'الاسم' : 'Nom', label: isAr ? 'الاسم (أ ← ي)' : 'Nom (A → Z)' },
    { id: 'name_desc', shortLabel: isAr ? 'الاسم ↓' : 'Nom ↓', label: isAr ? 'الاسم (ي ← أ)' : 'Nom (Z → A)' },
    { id: 'stock_desc', shortLabel: isAr ? 'الأكثر ستوك' : 'Stock +', label: isAr ? 'الكمية: الأكثر أولاً' : 'Stock (Plus → Moins)' },
    { id: 'stock_asc', shortLabel: isAr ? 'الأقل ستوك' : 'Stock -', label: isAr ? 'الكمية: الأقل أولاً' : 'Stock (Moins → Plus)' },
    { id: 'price_desc', shortLabel: isAr ? 'الأغلى' : 'Prix +', label: isAr ? 'الثمن: الأغلى أولاً' : 'Prix (Plus cher → Moins)' },
    { id: 'price_asc', shortLabel: isAr ? 'الأرخص' : 'Prix -', label: isAr ? 'الثمن: الأرخص أولاً' : 'Prix (Moins cher → Plus)' },
    { id: 'newest', shortLabel: isAr ? 'الأحدث' : 'Récent', label: isAr ? 'الأحدث إضافة' : 'Plus récents' },
  ];
  const currentSortOption = sortOptions.find((o) => o.id === sortBy) || sortOptions[0];

  const renderSortDropdown = (compact: boolean = false) => (
    <div ref={sortMenuRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setIsSortMenuOpen((prev) => !prev)}
        className={`flex items-center gap-1 rounded-lg border transition cursor-pointer whitespace-nowrap ${
          compact
            ? 'px-2 py-1 text-[10px] font-black bg-black/60 border-amber-500/30 text-[#FFD700] hover:bg-black/80'
            : 'px-3 py-1.5 rounded-full text-xs font-bold bg-black/60 border-yellow-500/25 text-gray-200 hover:border-yellow-500/50 hover:text-[#FFD700]'
        }`}
        title={isAr ? 'ترتيب المنتجات' : 'Trier les produits'}
      >
        <ArrowUpDown className="w-3 h-3 text-[#FFD700] shrink-0" />
        <span>{compact ? currentSortOption.shortLabel : `${isAr ? 'ترتيب:' : 'Tri:'} ${currentSortOption.shortLabel}`}</span>
      </button>

      {isSortMenuOpen && (
        <div
          className="absolute end-0 top-full mt-1.5 z-50 w-52 rounded-xl bg-neutral-950/95 backdrop-blur-xl border border-amber-500/40 shadow-[0_12px_32px_rgba(0,0,0,0.75)] p-1.5 space-y-0.5 text-xs"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="px-2.5 py-1 text-[10px] font-bold text-neutral-400 border-b border-neutral-800 mb-1">
            {isAr ? 'ترتيب المخزون حسب:' : 'Trier le stock par :'}
          </div>
          {sortOptions.map((opt) => {
            const active = sortBy === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  setSortBy(opt.id);
                  setIsSortMenuOpen(false);
                }}
                className={`w-full px-2.5 py-2 rounded-lg text-start flex items-center justify-between gap-2 transition cursor-pointer ${
                  active
                    ? 'bg-amber-400 text-neutral-950 font-black'
                    : 'text-neutral-200 hover:bg-white/10 font-medium'
                }`}
              >
                <span>{opt.label}</span>
                {active && <Check className="w-3.5 h-3.5 shrink-0" />}
              </button>
            );
          })}
          <div className="px-2.5 pt-1.5 pb-1 mt-1 border-t border-neutral-800 text-[10px] text-amber-300/80">
            {isAr
              ? 'السلع النافذة (0) تنزل أوتوماتيكياً للأسفل.'
              : 'Ruptures (0) placées en bas.'}
          </div>
        </div>
      )}
    </div>
  );

  // Quantity Badge styling using configurable minAlertQty (Partie 1 #12)
  const getQuantityBadge = (qty: number, minAlertQty: number = 5) => {
    if (qty < minAlertQty) {
      return (
        <span className="px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-rose-500/20 text-rose-400 border border-rose-500/30">
          {qty} en stock
        </span>
      );
    }
    if (qty < minAlertQty * 2) {
      return (
        <span className="px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-amber-500/20 text-amber-400 border border-amber-500/30">
          {qty} en stock
        </span>
      );
    }
    return (
      <span className="px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-emerald-500/20 text-emerald-400 border border-emerald-500/30">
        {qty} en stock
      </span>
    );
  };

  const totalStockCost = products.reduce((acc, p) => acc + (p.purchasePrice || 0) * Math.max(0, p.quantity), 0);
  const totalStockRetail = products.reduce((acc, p) => acc + (p.retailPrice || 0) * Math.max(0, p.quantity), 0);
  const totalStockUnits = products.reduce((acc, p) => acc + Math.max(0, p.quantity), 0);
  const lowStockCount = products.filter((p) => (p.quantity || 0) <= (p.minAlertQty ?? 5)).length;

  return (
    <div className={isMobileMode ? 'space-y-2.5' : 'space-y-4'}>
      {/* Mobile Mode: Compact 1-Line Stock Summary (No giant KPI cards blocking products!) */}
      {isMobileMode ? (
        <div className={`relative space-y-1.5 ${isSortMenuOpen ? 'z-40' : 'z-30'}`}>
          <div className="px-2.5 py-2 rounded-xl bg-black/45 backdrop-blur-md border border-amber-500/30 text-xs space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 min-w-0">
                <Boxes className="w-4 h-4 text-[#FFD700] shrink-0" />
                <span className="font-black text-white truncate">
                  {filteredProducts.length} {isAr ? 'صنف' : 'SKU'}
                </span>
                <span className="text-neutral-500">•</span>
                <span className="font-mono font-bold text-[#FFD700] shrink-0">
                  {totalStockUnits} {isAr ? 'قطعة' : 'pcs'}
                </span>
                {lowStockCount > 0 && (
                  <span className="px-1.5 py-0.5 rounded-full bg-rose-500/20 text-rose-300 border border-rose-500/35 text-[10px] font-bold shrink-0">
                    {lowStockCount} {isAr ? 'ناقص' : 'bas'}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {renderSortDropdown(true)}
                {can('view_cost_price') && (
                  <button
                    type="button"
                    onClick={() => setShowMobileFinancials((prev) => !prev)}
                    className="flex items-center gap-1 px-2 py-1 rounded-lg bg-amber-400/15 border border-amber-400/30 text-[#FFD700] text-[11px] font-bold shrink-0 cursor-pointer"
                  >
                    <span>{isAr ? 'القيمة' : 'Valeur'}</span>
                    {showMobileFinancials ? (
                      <ChevronUp className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5" />
                    )}
                  </button>
                )}
              </div>
            </div>

            {/* Mobile Grid Density Switcher: 2× / 3× (with photos) and 4× / 5× / 6× (compact no-photo) */}
            <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-amber-500/20">
              <span className="text-[10px] text-neutral-400 font-semibold shrink-0">
                {mobileGridCols >= 4
                  ? isAr
                    ? 'عرض مصغر (بلا تصاور):'
                    : 'Compact (sans photos) :'
                  : isAr
                  ? 'حجم المربعات:'
                  : 'Grille :'}
              </span>
              <div className="flex items-center bg-black/65 p-0.5 rounded-lg border border-amber-500/30 text-[10px] font-black gap-0.5">
                {([2, 3, 4, 5, 6] as const).map((cols) => (
                  <button
                    key={cols}
                    type="button"
                    onClick={() => {
                      setMobileGridCols(cols);
                      if (cols >= 4 && visibleCount < 60) {
                        setVisibleCount(60);
                      }
                    }}
                    className={`px-2 py-1 rounded-md transition cursor-pointer tabular-nums ${
                      mobileGridCols === cols
                        ? 'bg-amber-400 text-black shadow-xs'
                        : 'text-gray-300 hover:text-white'
                    }`}
                    title={
                      cols >= 4
                        ? isAr
                          ? `${cols} في الصف (مضغوط بدون صور)`
                          : `${cols} par ligne (sans photos)`
                        : isAr
                        ? `${cols} مربعات في الصف`
                        : `${cols} par ligne`
                    }
                  >
                    {cols}×
                  </button>
                ))}
              </div>
            </div>
          </div>

          {showMobileFinancials && can('view_cost_price') && (
            <div className="grid grid-cols-2 gap-2 text-xs">
              <div className="p-2.5 rounded-xl bg-black/55 border border-amber-500/30">
                <div className="text-[10px] text-neutral-400">
                  {isAr ? 'قيمة الشراء' : 'Valeur Achat'}
                </div>
                <div className="font-mono font-black text-[#FFD700] mt-0.5">
                  {formatMAD(totalStockCost, language)}
                </div>
              </div>
              <div className="p-2.5 rounded-xl bg-black/55 border border-emerald-500/30">
                <div className="text-[10px] text-neutral-400">
                  {isAr ? 'قيمة البيع' : 'Valeur Vente'}
                </div>
                <div className="font-mono font-black text-emerald-400 mt-0.5">
                  {formatMAD(totalStockRetail, language)}
                </div>
              </div>
            </div>
          )}
        </div>
      ) : can('view_cost_price') ? (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <GlassKpiCard
            title={language === 'ar' ? 'قيمة المخزون بسعر الشراء' : 'Valeur Stock (Achat)'}
            value={formatMAD(totalStockCost, language)}
            subtitle={`${products.length} SKU • ${totalStockUnits} ${language === 'ar' ? 'قطعة' : 'unités'}`}
            variant="gold"
            iconType="money"
          />
          <GlassKpiCard
            title={language === 'ar' ? 'القيمة البيعية والربح المتوقع' : 'Valeur Vente & Marge'}
            value={formatMAD(totalStockRetail, language)}
            subtitle={`${language === 'ar' ? 'الربح المتوقع:' : 'Marge:'} ${formatMAD(Math.max(0, totalStockRetail - totalStockCost), language)}`}
            variant="green"
            iconType="trend"
          />
          <GlassKpiCard
            title={language === 'ar' ? 'إجمالي السلع المتوفرة' : 'Total Articles en Stock'}
            value={`${filteredProducts.length} SKU`}
            subtitle={`${totalStockUnits} ${language === 'ar' ? 'قطعة في المحل • 100%' : 'pièces en stock • 100%'}`}
            variant="white"
            iconType="box"
          />
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <GlassKpiCard
            title={language === 'ar' ? 'إجمالي الأصناف المسجلة' : 'Références en Stock'}
            value={`${filteredProducts.length} SKU`}
            subtitle={language === 'ar' ? 'سلع ومنتجات جاهزة للخدمة' : 'Articles disponibles'}
            variant="gold"
            iconType="box"
          />
          <GlassKpiCard
            title={language === 'ar' ? 'إجمالي القطع في الستوك (زيد ونقص)' : 'Total Unités en Stock'}
            value={`${totalStockUnits} PCS`}
            subtitle={language === 'ar' ? 'يمكنك زيادة أو نقصان الكمية مباشرة' : 'Ajustement rapide +/- activé'}
            variant="green"
            iconType="box"
          />
          <GlassKpiCard
            title={language === 'ar' ? 'تنبيهات نواقص الستوك' : 'Alertes Stock Faible'}
            value={`${lowStockCount}`}
            subtitle={
              lowStockCount > 0
                ? language === 'ar'
                  ? 'منتجات قاربت على النفاد'
                  : 'Articles sous le seuil'
                : language === 'ar'
                ? 'المخزون مكتمل • 100%'
                : 'Stock optimal'
            }
            variant="white"
            iconType="wrench"
          />
        </div>
      )}

      {/* Filter, Search & Actions Glass Bar */}
      <div
        className={`relative ${isSortMenuOpen && !isMobileMode ? 'z-40' : 'z-20'} bg-black/35 backdrop-blur-md border border-amber-500/30 rounded-2xl shadow-[0_8px_32px_rgba(0,0,0,0.55)] ${
          isMobileMode ? 'p-2.5 space-y-2' : 'p-5 space-y-4'
        }`}
      >
        <div className="pointer-events-none absolute inset-x-0 top-0 h-[1px] rounded-t-2xl bg-gradient-to-r from-transparent via-yellow-300/40 to-transparent" />
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
          {/* Search + Camera Scan (+ Quick Add on Mobile) */}
          <div className="flex items-center gap-1.5 w-full lg:w-96">
            <div className="relative flex-1 min-w-0">
              <Search className="w-4 h-4 text-[#FFD700] absolute start-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  if (!e.target.value.trim()) setUnmatchedScannedCode(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && search.trim()) {
                    e.preventDefault();
                    handleStockCodeScan(search);
                  }
                }}
                placeholder={language === 'ar' ? 'ابحث أو امسح الباركود / IMEI...' : 'Nom, IMEI, code-barres...'}
                className={`w-full bg-black/60 border border-yellow-500/25 rounded-full ps-9 pe-3 text-xs text-white placeholder-gray-400 focus:outline-hidden focus:border-[#FFD700] ${
                  isMobileMode ? 'py-2' : 'py-2.5'
                }`}
              />
            </div>
            <ScanButton
              onScan={handleStockCodeScan}
              mode="any"
              variant="compact"
              label={language === 'ar' ? '📷 مسح' : '📷 Scan'}
            />
            {isMobileMode && (
              <button
                type="button"
                onClick={handleOpenAdd}
                className="flex items-center justify-center gap-1 rounded-full bg-gradient-to-r from-yellow-500 to-amber-300 text-black font-black px-3 py-2 text-xs shrink-0 shadow-md active:scale-95"
              >
                <Plus className="w-4 h-4 stroke-[3]" />
                <span>{isAr ? 'جديد' : 'Ajout'}</span>
              </button>
            )}
          </div>

          {/* Action Buttons */}
          <div
            className={`flex flex-wrap items-center gap-1.5 ${
              isMobileMode ? 'w-full' : 'shrink-0'
            }`}
          >
            {!isMobileMode && (
              <>
                {renderSortDropdown(false)}
                <div className="flex items-center bg-black/60 p-1 rounded-full border border-yellow-500/25">
                  <button
                    onClick={() => setViewMode('table')}
                    className={`p-1.5 rounded-full transition ${
                      viewMode === 'table'
                        ? 'bg-gradient-to-r from-yellow-500 to-amber-300 text-black font-black'
                        : 'text-gray-400 hover:text-white'
                    }`}
                    title="Vue Tableau"
                  >
                    <List className="w-4 h-4" />
                  </button>
                  <button
                    onClick={() => setViewMode('grid')}
                    className={`p-1.5 rounded-full transition ${
                      viewMode === 'grid'
                        ? 'bg-gradient-to-r from-yellow-500 to-amber-300 text-black font-black'
                        : 'text-gray-400 hover:text-white'
                    }`}
                    title="Vue Grille"
                  >
                    <LayoutGrid className="w-4 h-4" />
                  </button>
                </div>
              </>
            )}

            <button
              type="button"
              onClick={() => setIsTradeInModalOpen(true)}
              className={`flex items-center justify-center gap-1.5 rounded-full bg-emerald-500/15 hover:bg-emerald-500/25 text-[#22c55e] border border-emerald-500/30 font-bold transition whitespace-nowrap shrink-0 cursor-pointer ${
                isMobileMode ? 'px-2.5 py-1.5 text-[11px]' : 'px-3.5 py-2 text-xs'
              }`}
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>{isMobileMode ? (isAr ? 'مستعمل (Reprise)' : 'Reprise') : isAr ? 'شراء هاتف مستعمل (La Reprise)' : 'Reprise Occasion'}</span>
            </button>

            <button
              type="button"
              onClick={() => setIsInventoryModalOpen(true)}
              className={`flex items-center justify-center gap-1.5 rounded-full bg-black/60 hover:bg-black/80 text-gray-200 border border-yellow-500/25 font-bold transition whitespace-nowrap shrink-0 cursor-pointer ${
                isMobileMode ? 'px-2.5 py-1.5 text-[11px]' : 'px-3.5 py-2 text-xs'
              }`}
            >
              <ClipboardCheck className="w-3.5 h-3.5 text-[#FFD700]" />
              <span>{isMobileMode ? (isAr ? 'جرد سريع' : 'Inventaire') : isAr ? 'جرد سريع بالباركود' : 'Inventaire Code-Barres'}</span>
            </button>

            <button
              type="button"
              onClick={handlePrintStockList}
              className={`flex items-center justify-center gap-1.5 rounded-full bg-black/60 hover:bg-black/80 text-gray-200 border border-yellow-500/25 font-bold transition whitespace-nowrap shrink-0 cursor-pointer ${
                isMobileMode ? 'px-2.5 py-1.5 text-[11px]' : 'px-3.5 py-2 text-xs'
              }`}
              title={isAr ? 'طباعة لائحة المخزون بالطابعة' : 'Imprimer l’état du stock'}
            >
              <Printer className="w-3.5 h-3.5 text-[#FFD700]" />
              <span>{isMobileMode ? (isAr ? 'طباعة' : 'Imprimer') : isAr ? 'طباعة المخزون' : 'Imprimer Stock'}</span>
            </button>

            <button
              type="button"
              onClick={() => setStickerModalState({ isOpen: true, product: null })}
              className={`flex items-center justify-center gap-1.5 rounded-full bg-amber-400/15 hover:bg-amber-400/25 text-[#FFD700] border border-yellow-500/35 font-bold transition whitespace-nowrap shrink-0 cursor-pointer ${
                isMobileMode ? 'px-2.5 py-1.5 text-[11px]' : 'px-3.5 py-2 text-xs'
              }`}
            >
              <QrCode className="w-3.5 h-3.5" />
              <span>{isMobileMode ? 'QR' : language === 'ar' ? 'ملصقات QR والباركود' : 'Étiquettes QR & Code-Barres'}</span>
            </button>

            {!isMobileMode && (
              <button
                onClick={handleOpenAdd}
                className="flex items-center justify-center gap-2 rounded-full bg-gradient-to-r from-yellow-500 to-amber-300 hover:from-yellow-400 hover:to-amber-200 text-black font-black transition shadow-[0_4px_15px_rgba(255,215,0,0.3)] px-4 py-2 text-xs"
              >
                <Plus className="w-4 h-4 stroke-[3]" />
                <span>{t.stock.addProduct}</span>
              </button>
            )}
          </div>
        </div>

        {/* Category Pills */}
        <div className="flex flex-wrap items-center gap-1.5 w-full py-0.5">
          <button
            onClick={() => setSelectedCategory('all')}
            className={`px-3 py-1.5 rounded-full text-xs font-bold whitespace-nowrap transition shrink-0 ${
              selectedCategory === 'all'
                ? 'bg-gradient-to-r from-yellow-500 to-amber-300 text-black font-black shadow-[0_4px_15px_rgba(255,215,0,0.3)]'
                : 'bg-black/50 text-gray-300 border border-yellow-500/20 hover:border-yellow-500/40 hover:text-white'
            }`}
          >
            {t.all}
          </button>
          {(['phone', 'accessory', 'tv', 'trotinette', 'other'] as ProductCategory[]).map((cat) => (
            <button
              key={cat}
              onClick={() => setSelectedCategory(cat)}
              className={`px-3 py-1.5 rounded-full text-xs font-bold whitespace-nowrap transition shrink-0 ${
                selectedCategory === cat
                  ? 'bg-gradient-to-r from-yellow-500 to-amber-300 text-black font-black shadow-[0_4px_15px_rgba(255,215,0,0.3)]'
                  : 'bg-black/50 text-gray-300 border border-yellow-500/20 hover:border-yellow-500/40 hover:text-white'
              }`}
            >
              {t.stock.categories[cat]}
            </button>
          ))}
        </div>

        {/* Unmatched Scanned Code Banner: 1-Click Add Product with Scanned IMEI/Barcode */}
        {unmatchedScannedCode && (
          <div className="p-3 rounded-xl bg-amber-500/15 border border-amber-400/50 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2 text-amber-200 font-bold">
              <Smartphone className="w-4 h-4 text-amber-400 shrink-0" />
              <span>
                {isAr
                  ? `${unmatchedScannedCode.isImei ? 'كود IMEI' : 'الباركود'} (${unmatchedScannedCode.code}) غير مسجل في المخزون بعد.`
                  : `${unmatchedScannedCode.isImei ? 'IMEI' : 'Code-barres'} (${unmatchedScannedCode.code}) introuvable dans le stock.`}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => handleOpenAddFromScanned(unmatchedScannedCode.code, unmatchedScannedCode.isImei)}
                className="px-3.5 py-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 text-neutral-950 font-black flex items-center gap-1.5 transition cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>
                  {isAr
                    ? unmatchedScannedCode.isImei
                      ? 'إضافة هاتف جديد بهذا الـ IMEI'
                      : 'إضافة منتوج جديد بهذا الباركود'
                    : unmatchedScannedCode.isImei
                    ? 'Ajouter un téléphone avec cet IMEI'
                    : 'Créer un produit avec ce code'}
                </span>
              </button>
              <button
                type="button"
                onClick={() => setUnmatchedScannedCode(null)}
                className="p-1.5 rounded-lg text-neutral-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Product Content: Grid View or Glassmorphism Table View */}
      {filteredProducts.length === 0 ? (
        <div className="text-center py-16 bg-black/65 backdrop-blur-xl rounded-[20px] border border-yellow-500/20 text-gray-400 text-xs flex flex-col items-center justify-center gap-3 shadow-[0_8px_32px_rgba(0,0,0,0.4)]">
          <GoldInventoryBox3D className="w-16 h-16" />
          <p className="text-sm font-bold text-white">
            {search || selectedCategory !== 'all'
              ? (language === 'ar' ? 'ما كاين حتى نتيجة لهاد البحث' : 'Aucun résultat trouvé pour cette recherche')
              : (language === 'ar' ? 'ما كاين والو، زيد أول سلعة فالمخزن' : 'Aucun produit en stock, ajoutez le premier')}
          </p>
          {!search && selectedCategory === 'all' && (
            <button
              onClick={handleOpenAdd}
              className="mt-1 px-5 py-2.5 bg-gradient-to-r from-yellow-500 to-amber-300 text-black font-black rounded-full text-xs transition flex items-center gap-1.5 shadow-[0_4px_15px_rgba(255,215,0,0.3)]"
            >
              <Plus className="w-4 h-4" />
              <span>{t.stock.addProduct}</span>
            </button>
          )}
        </div>
      ) : paginatedProducts.length === 0 ? null : isMobileMode ? (
        /* Mobile Mode: 2× / 3× E-Commerce Square Cards OR 4× / 5× / 6× Ultra-Compact No-Photo Tiles */
        <div
          className={
            mobileGridCols === 2
              ? 'grid grid-cols-2 gap-2'
              : mobileGridCols === 3
              ? 'grid grid-cols-3 gap-1.5'
              : mobileGridCols === 4
              ? 'grid grid-cols-4 gap-1'
              : mobileGridCols === 5
              ? 'grid grid-cols-5 gap-1'
              : 'grid grid-cols-6 gap-1'
          }
        >
          {paginatedProducts.map((p) => {
            const minQty = p.minAlertQty ?? 5;
            const isLow = p.quantity < minQty;
            const isMid = !isLow && p.quantity < minQty * 2;
            const inStockImeis =
              p.category === 'phone' && p.imeiList
                ? p.imeiList.filter((i) => i.status === 'in_stock').length
                : 0;
            const stockToneClass = isLow
              ? 'bg-rose-950/90 text-rose-300 border-rose-500/50'
              : isMid
              ? 'bg-amber-950/90 text-amber-300 border-amber-500/50'
              : 'bg-emerald-950/90 text-emerald-300 border-emerald-500/50';

            /* 4× / 5× / 6× Dense Micro-Card (No Photos, Tap for Quick Modal Actions) */
            if (mobileGridCols >= 4) {
              const isUltraTiny = mobileGridCols >= 5;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setQuickMobileProduct(p)}
                  className={`rounded-lg bg-black/75 backdrop-blur-md border border-yellow-500/25 hover:border-[#FFD700] active:scale-95 transition text-start flex flex-col justify-between overflow-hidden cursor-pointer ${
                    isUltraTiny ? 'p-1 min-h-[68px]' : 'p-1.5 min-h-[76px]'
                  }`}
                  title={p.name}
                >
                  <div className="flex items-center justify-between gap-0.5 w-full">
                    <span
                      className={`px-1 py-0.2 rounded border font-mono font-black tabular-nums leading-tight ${stockToneClass} ${
                        isUltraTiny ? 'text-[8px]' : 'text-[9px]'
                      }`}
                    >
                      {p.quantity}
                    </span>
                    {(inStockImeis > 0 || p.isTradeIn) && (
                      <span
                        className={`font-mono font-bold text-[#FFD700] truncate ${
                          isUltraTiny ? 'text-[7px]' : 'text-[8px]'
                        }`}
                      >
                        {p.isTradeIn ? 'Occ' : 'IMEI'}
                      </span>
                    )}
                  </div>

                  <div
                    className={`font-bold text-white leading-tight line-clamp-2 my-0.5 w-full ${
                      isUltraTiny ? 'text-[9px]' : 'text-[10px]'
                    }`}
                  >
                    {p.name}
                  </div>

                  <div
                    className={`font-mono font-black text-[#FFD700] tabular-nums truncate w-full ${
                      isUltraTiny ? 'text-[9px]' : 'text-[10px]'
                    }`}
                    dir="ltr"
                  >
                    {mobileGridCols === 6
                      ? `${p.retailPrice}`
                      : `${p.retailPrice} DH`}
                  </div>
                </button>
              );
            }

            /* 2× / 3× E-Commerce Square Cards (With Photo + Quick Shortcuts) */
            return (
              <div
                key={p.id}
                className="rounded-xl bg-black/70 backdrop-blur-xl border border-yellow-500/25 overflow-hidden flex flex-col justify-between shadow-[0_6px_18px_rgba(0,0,0,0.4)] hover:border-[#FFD700]/60 transition"
              >
                {/* Tappable Visual + Title + Price Area (Opens Quick Product Sheet) */}
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => setQuickMobileProduct(p)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setQuickMobileProduct(p);
                    }
                  }}
                  className="cursor-pointer flex flex-col flex-1 text-start focus:outline-hidden"
                >
                  {/* Square Product Thumbnail */}
                  <div className="relative aspect-square w-full bg-neutral-950/90 border-b border-yellow-500/15 flex items-center justify-center overflow-hidden">
                    {p.image ? (
                      <img
                        src={p.image}
                        alt={p.name}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <div className="flex flex-col items-center justify-center gap-1 p-2">
                        <GoldInventoryBox3D className={mobileGridCols === 3 ? 'w-10 h-10' : 'w-12 h-12'} />
                        <span className="text-[9px] font-bold text-amber-300/80 truncate max-w-full">
                          {t.stock.categories[p.category]}
                        </span>
                      </div>
                    )}

                    {/* Top-Start Stock Qty Indicator */}
                    <span
                      className={`absolute top-1 start-1 px-1.5 py-0.5 rounded-md text-[10px] font-mono font-black border backdrop-blur-md tabular-nums ${stockToneClass}`}
                    >
                      {p.quantity}
                    </span>

                    {/* Top-End IMEI / Trade-In Indicator */}
                    {(inStockImeis > 0 || p.isTradeIn) && (
                      <span className="absolute top-1 end-1 px-1 py-0.5 rounded-md bg-black/80 border border-yellow-500/35 text-[9px] font-mono font-bold text-[#FFD700] backdrop-blur-md">
                        {p.isTradeIn ? (isAr ? 'مستعمل' : 'Occ') : `${inStockImeis} IMEI`}
                      </span>
                    )}
                  </div>

                  {/* Card Body: Name + Retail Price + Wholesale/Subline */}
                  <div className={mobileGridCols === 3 ? 'p-1.5 space-y-1 flex-1 flex flex-col justify-between' : 'p-2 space-y-1 flex-1 flex flex-col justify-between'}>
                    <h3
                      className={`font-extrabold text-white leading-tight line-clamp-2 ${
                        mobileGridCols === 3 ? 'text-[11px] min-h-[28px]' : 'text-xs min-h-[32px]'
                      }`}
                      title={p.name}
                    >
                      {p.name}
                    </h3>

                    <div className="flex items-baseline justify-between gap-1 pt-0.5">
                      <span
                        className={`font-mono font-black text-[#FFD700] tabular-nums truncate ${
                          mobileGridCols === 3 ? 'text-[11px]' : 'text-xs'
                        }`}
                        dir="ltr"
                      >
                        {formatMAD(p.retailPrice, language)}
                      </span>
                      {mobileGridCols === 2 && p.wholesalePrice > 0 && (
                        <span className="text-[9px] font-mono text-gray-400 tabular-nums shrink-0" dir="ltr">
                          {isAr ? 'ج:' : 'G:'} {p.wholesalePrice}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {/* Compact Bottom Shortcut Strip */}
                <div className="px-1.5 pb-1.5 pt-1 border-t border-yellow-500/15 bg-black/45 flex items-center gap-1">
                  {p.category !== 'phone' ? (
                    <>
                      <button
                        type="button"
                        onClick={() => handleQuickAdjustStock(p, -1)}
                        disabled={p.quantity <= 0}
                        className="flex-1 h-7 rounded-md bg-rose-500/15 hover:bg-rose-500/30 border border-rose-500/35 text-rose-300 flex items-center justify-center transition disabled:opacity-30 cursor-pointer active:scale-95"
                        title={isAr ? 'نقصان (-1)' : '-1'}
                      >
                        <Minus className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleQuickAdjustStock(p, 1)}
                        className="flex-1 h-7 rounded-md bg-emerald-500/15 hover:bg-emerald-500/30 border border-emerald-500/35 text-emerald-300 flex items-center justify-center transition cursor-pointer active:scale-95"
                        title={isAr ? 'زيادة (+1)' : '+1'}
                      >
                        <Plus className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleOpenEdit(p)}
                        className="w-7 h-7 rounded-md bg-black/70 border border-yellow-500/25 text-[#FFD700] flex items-center justify-center shrink-0 cursor-pointer active:scale-95"
                        title={t.edit}
                      >
                        <Edit className="w-3 h-3" />
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => handleOpenEdit(p)}
                        className="flex-1 h-7 rounded-md bg-black/70 border border-yellow-500/25 text-white font-bold text-[10px] flex items-center justify-center gap-1 cursor-pointer active:scale-95 truncate px-1"
                        title={t.edit}
                      >
                        <Edit className="w-3 h-3 text-[#FFD700] shrink-0" />
                        <span className="truncate">{t.edit}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setStickerModalState({ isOpen: true, product: p })}
                        className="w-7 h-7 rounded-md bg-yellow-500/15 border border-yellow-500/35 text-[#FFD700] flex items-center justify-center shrink-0 cursor-pointer active:scale-95"
                        title="QR"
                      >
                        <QrCode className="w-3 h-3" />
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : viewMode === 'grid' ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
          {paginatedProducts.map((p) => (
            <div
              key={p.id}
              className="rounded-[20px] bg-black/65 backdrop-blur-xl border border-yellow-500/20 overflow-hidden flex flex-col justify-between hover:border-[#FFD700] hover:scale-[1.02] transition-all duration-300 shadow-[0_8px_32px_rgba(0,0,0,0.4)] group"
            >
              <div>
                <div className="h-44 bg-black/60 relative overflow-hidden flex items-center justify-center border-b border-yellow-500/20">
                  {p.image ? (
                    <img
                      src={p.image}
                      alt={p.name}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover group-hover:scale-105 transition duration-300"
                    />
                  ) : (
                    <div className="flex flex-col items-center justify-center gap-2">
                      <GoldInventoryBox3D className="w-16 h-16" />
                      <span className="text-[11px] font-mono uppercase tracking-wider text-[#FFD700]">
                        {p.category}
                      </span>
                    </div>
                  )}
                  <div className="absolute top-2 end-2">
                    {getQuantityBadge(p.quantity, p.minAlertQty ?? 5)}
                  </div>
                </div>

                <div className="p-4 space-y-2">
                  <div className="text-xs text-[#FFD700] uppercase tracking-wider font-bold">
                    {t.stock.categories[p.category]}
                  </div>
                  <h3 className="text-sm font-black text-white line-clamp-1" title={p.name}>
                    {p.name}
                  </h3>

                  {p.barcode && (
                    <div className="text-[11px] font-mono text-gray-400">
                      Réf: {p.barcode}
                    </div>
                  )}

                  <div className="pt-2 border-t border-yellow-500/20 flex items-center justify-between text-xs">
                    <div>
                      <div className="text-[10px] text-gray-400">Détail</div>
                      <div className="font-mono font-black text-[#FFD700]">
                        {formatMAD(p.retailPrice, language)}
                      </div>
                    </div>
                    <div className="text-end">
                      <div className="text-[10px] text-gray-400">Gros</div>
                      <div className="font-mono font-semibold text-gray-200">
                        {formatMAD(p.wholesalePrice, language)}
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              <div className="px-4 py-3 bg-black/60 border-t border-yellow-500/20 flex items-center justify-between">
                {p.category !== 'phone' ? (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => handleQuickAdjustStock(p, -1)}
                      disabled={p.quantity <= 0}
                      className="w-6 h-6 rounded-md bg-rose-500/15 hover:bg-rose-500/30 border border-rose-500/30 text-rose-300 flex items-center justify-center transition disabled:opacity-30 cursor-pointer"
                      title="نقصان قطعة (-1)"
                    >
                      <Minus className="w-3 h-3" />
                    </button>
                    <span className="font-mono font-black text-xs text-[#FFD700] px-1">
                      {p.quantity}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleQuickAdjustStock(p, 1)}
                      className="w-6 h-6 rounded-md bg-emerald-500/15 hover:bg-emerald-500/30 border border-emerald-500/30 text-emerald-300 flex items-center justify-center transition cursor-pointer"
                      title="زيادة قطعة (+1)"
                    >
                      <Plus className="w-3 h-3" />
                    </button>
                  </div>
                ) : (
                  <button
                    onClick={() => setHistoryProduct(p)}
                    className="flex items-center gap-1 text-[11px] text-gray-300 hover:text-[#FFD700] transition"
                    title={t.stock.viewHistory}
                  >
                    <History className="w-3.5 h-3.5" />
                    <span>Historique</span>
                  </button>
                )}
                <div className="flex items-center gap-1">
                  <button
                    onClick={() => setStickerModalState({ isOpen: true, product: p })}
                    className="p-1.5 rounded-lg text-[#FFD700] hover:bg-yellow-500/15 transition"
                    title={language === 'ar' ? 'طباعة ستيكر QR / باركود' : 'Imprimer étiquette QR / Code-barres'}
                  >
                    <QrCode className="w-3.5 h-3.5" />
                  </button>
                  <button
                    onClick={() => handleOpenEdit(p)}
                    className="p-1.5 rounded-lg text-gray-300 hover:text-white hover:bg-white/10 transition"
                    title={t.edit}
                  >
                    <Edit className="w-3.5 h-3.5" />
                  </button>
                  <button
                    onClick={() => handleRequestDeleteProduct(p)}
                    className="p-1.5 rounded-lg text-gray-400 hover:text-rose-400 hover:bg-rose-500/15 transition"
                    title={t.delete}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      ) : (
        /* Glassmorphism Table View (bg-black/60 backdrop-blur-xl with gold borders) */
        <div className="relative overflow-hidden rounded-[20px] bg-black/65 backdrop-blur-xl border border-yellow-500/25 shadow-[0_8px_32px_rgba(0,0,0,0.4)] overflow-x-auto">
          <div className="pointer-events-none absolute inset-x-0 top-0 h-[1px] bg-gradient-to-r from-transparent via-yellow-300/40 to-transparent" />
          <table className="w-full text-start text-xs">
            <thead className="bg-black/70 text-[#FFD700] uppercase text-[11px] font-black tracking-wider border-b border-yellow-500/25">
              <tr>
                <th className="py-3.5 px-4 text-start">{t.stock.productName}</th>
                <th className="py-3.5 px-4 text-start">{t.stock.category}</th>
                <th className="py-3.5 px-4 text-center">{t.stock.quantity}</th>
                {can('view_cost_price') && (
                  <th className="py-3.5 px-4 text-end">{t.stock.purchasePrice}</th>
                )}
                <th className="py-3.5 px-4 text-end">{t.stock.retailPrice}</th>
                <th className="py-3.5 px-4 text-end">{t.stock.wholesalePrice}</th>
                <th className="py-3.5 px-4 text-center">{t.actions}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-yellow-500/15">
              {paginatedProducts.map((p) => (
                <tr key={p.id} className="hover:bg-yellow-500/10 transition">
                  <td className="py-3.5 px-4 font-bold text-white flex items-center gap-3">
                    {p.image ? (
                      <img
                        src={p.image}
                        alt=""
                        className="w-9 h-9 rounded-xl object-cover border border-yellow-500/30 shrink-0"
                      />
                    ) : (
                      <div className="w-9 h-9 rounded-xl bg-yellow-500/10 border border-yellow-500/30 flex items-center justify-center shrink-0">
                        <GoldInventoryBox3D className="w-6 h-6" />
                      </div>
                    )}
                    <div>
                      <div className="flex items-center gap-1.5">
                        <span>{p.name}</span>
                        {p.isTradeIn && (
                          <span className="text-[9px] px-1.5 py-0.5 rounded bg-emerald-500/20 text-[#22c55e] border border-emerald-500/30 font-mono">
                            {isAr ? 'مستعمل' : 'Reprise'}
                          </span>
                        )}
                      </div>
                      {p.barcode && <div className="text-[10px] text-gray-400 font-mono">{p.barcode}</div>}
                    </div>
                  </td>
                  <td className="py-3.5 px-4 text-gray-300 font-semibold">
                    {t.stock.categories[p.category]}
                  </td>
                  <td className="py-3.5 px-4 text-center whitespace-nowrap">
                    <div className="inline-flex items-center justify-center gap-1.5">
                      {p.category !== 'phone' && (
                        <button
                          type="button"
                          onClick={() => handleQuickAdjustStock(p, -1)}
                          disabled={p.quantity <= 0}
                          className="w-6 h-6 rounded-lg bg-rose-500/15 hover:bg-rose-500/30 border border-rose-500/30 text-rose-300 flex items-center justify-center transition disabled:opacity-30 cursor-pointer"
                          title="نقصان من الستوك (-1)"
                        >
                          <Minus className="w-3 h-3" />
                        </button>
                      )}
                      {getQuantityBadge(p.quantity, p.minAlertQty ?? 5)}
                      {p.category !== 'phone' && (
                        <button
                          type="button"
                          onClick={() => handleQuickAdjustStock(p, 1)}
                          className="w-6 h-6 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/30 border border-emerald-500/30 text-emerald-300 flex items-center justify-center transition cursor-pointer"
                          title="زيادة في الستوك (+1)"
                        >
                          <Plus className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  </td>
                  {can('view_cost_price') && (
                    <td className="py-3.5 px-4 text-end font-mono text-gray-300 whitespace-nowrap">
                      {formatMAD(p.purchasePrice, language)}
                    </td>
                  )}
                  <td className="py-3.5 px-4 text-end font-mono font-black text-[#FFD700] whitespace-nowrap">
                    {formatMAD(p.retailPrice, language)}
                  </td>
                  <td className="py-3.5 px-4 text-end font-mono text-gray-200 whitespace-nowrap">
                    {formatMAD(p.wholesalePrice, language)}
                  </td>
                  <td className="py-3.5 px-4 text-center whitespace-nowrap">
                    <div className="flex items-center justify-center gap-1.5">
                      {p.isTradeIn && (
                        <button
                          type="button"
                          onClick={async () => {
                            const s = await getStoreSettings();
                            printUsedPhoneContractHtml(p, s, p.batteryHealth);
                          }}
                          className="px-2 py-1 rounded-lg bg-emerald-500/15 text-[#22c55e] hover:bg-emerald-500/25 border border-emerald-500/30 font-bold text-[11px] flex items-center gap-1 transition cursor-pointer"
                          title={isAr ? 'طبع التزام بيع هاتف مستعمل (CIN)' : 'Imprimer Contrat de Reprise (CIN)'}
                        >
                          <FileText className="w-3.5 h-3.5" />
                          <span>{isAr ? 'عقد CIN' : 'Contrat'}</span>
                        </button>
                      )}
                      <button
                        onClick={() => setStickerModalState({ isOpen: true, product: p })}
                        className="px-2 py-1 rounded-lg bg-yellow-500/15 text-[#FFD700] hover:bg-yellow-500/25 border border-yellow-500/30 font-bold text-[11px] flex items-center gap-1 transition cursor-pointer"
                        title={language === 'ar' ? 'طبع تيكيت الكود بار' : 'Imprimer étiquette Code-barres'}
                      >
                        <QrCode className="w-3.5 h-3.5" />
                        <span>{isAr ? 'تيكيت' : 'Code'}</span>
                      </button>
                      <button
                        onClick={() => setHistoryProduct(p)}
                        className="p-1.5 rounded-lg bg-black/50 text-gray-300 hover:text-[#FFD700] border border-yellow-500/20 transition"
                        title={t.stock.viewHistory}
                      >
                        <History className="w-4 h-4" />
                      </button>
                      <button
                        onClick={() => handleOpenEdit(p)}
                        className="p-1.5 rounded-lg bg-black/50 text-gray-300 hover:text-white border border-yellow-500/20 transition"
                        title={t.edit}
                      >
                        <Edit className="w-4 h-4" />
                      </button>
                      <button
                        onClick={() => handleRequestDeleteProduct(p)}
                        className="p-1.5 rounded-lg bg-rose-500/10 text-rose-400 hover:bg-rose-500/20 border border-rose-500/30 transition"
                        title={t.delete}
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Load More Pagination for In-Stock Products */}
      {inStockSorted.length > visibleCount && (
        <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
          <button
            type="button"
            onClick={() => setVisibleCount((prev) => prev + (isMobileMode ? 30 : 24))}
            className="px-5 py-2 rounded-full bg-black/65 backdrop-blur-xl hover:bg-black/80 border border-yellow-500/30 text-[#FFD700] text-xs font-black transition shadow-lg"
          >
            {isAr
              ? `عرض المزيد (${inStockSorted.length - visibleCount} متبقية)`
              : `Voir plus (${inStockSorted.length - visibleCount} restants)`}
          </button>
          <button
            type="button"
            onClick={() => setVisibleCount(inStockSorted.length)}
            className="px-4 py-2 rounded-full bg-amber-400/15 hover:bg-amber-400/25 border border-yellow-500/30 text-white text-xs font-bold transition"
          >
            {isAr ? `عرض الكل (${inStockSorted.length})` : `Tout afficher (${inStockSorted.length})`}
          </button>
        </div>
      )}

      {/* Dedicated Out-of-Stock Section at the Bottom (Separated cleanly from active stock) */}
      {outOfStockSorted.length > 0 && (
        <div className="pt-2 space-y-2.5">
          <button
            type="button"
            onClick={() => setShowOutOfStockSection((prev) => !prev)}
            className="w-full flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-rose-950/35 hover:bg-rose-950/50 border border-rose-500/35 text-xs transition cursor-pointer"
          >
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
              <span className="font-black text-rose-200">
                {isAr ? 'سلعة نافذة من المخزون (الكمية 0)' : 'Articles en rupture de stock (0)'}
              </span>
              <span className="px-2 py-0.5 rounded-full bg-rose-500/25 text-rose-300 font-mono font-black text-[11px] tabular-nums">
                {outOfStockSorted.length}
              </span>
            </div>
            <div className="flex items-center gap-1 text-[11px] text-rose-300 font-bold">
              <span>{showOutOfStockSection ? (isAr ? 'إخفاء' : 'Masquer') : (isAr ? 'عرض' : 'Afficher')}</span>
              {showOutOfStockSection ? (
                <ChevronUp className="w-4 h-4" />
              ) : (
                <ChevronDown className="w-4 h-4" />
              )}
            </div>
          </button>

          {showOutOfStockSection && (
            isMobileMode ? (
              <div
                className={`opacity-85 ${
                  mobileGridCols === 2
                    ? 'grid grid-cols-2 gap-2'
                    : mobileGridCols === 3
                    ? 'grid grid-cols-3 gap-1.5'
                    : mobileGridCols === 4
                    ? 'grid grid-cols-4 gap-1'
                    : mobileGridCols === 5
                    ? 'grid grid-cols-5 gap-1'
                    : 'grid grid-cols-6 gap-1'
                }`}
              >
                {outOfStockSorted.map((p) => {
                  if (mobileGridCols >= 4) {
                    const isUltraTiny = mobileGridCols >= 5;
                    return (
                      <button
                        key={`oos-${p.id}`}
                        type="button"
                        onClick={() => setQuickMobileProduct(p)}
                        className={`rounded-lg bg-black/60 backdrop-blur-md border border-rose-500/35 hover:border-rose-400 active:scale-95 transition text-start flex flex-col justify-between overflow-hidden cursor-pointer ${
                          isUltraTiny ? 'p-1 min-h-[68px]' : 'p-1.5 min-h-[76px]'
                        }`}
                        title={p.name}
                      >
                        <span
                          className={`px-1 py-0.2 rounded border bg-rose-950/95 text-rose-300 border-rose-500/60 font-mono font-black tabular-nums leading-tight self-start ${
                            isUltraTiny ? 'text-[8px]' : 'text-[9px]'
                          }`}
                        >
                          0
                        </span>
                        <div
                          className={`font-bold text-neutral-200 leading-tight line-clamp-2 my-0.5 w-full ${
                            isUltraTiny ? 'text-[9px]' : 'text-[10px]'
                          }`}
                        >
                          {p.name}
                        </div>
                        <div
                          className={`font-mono font-black text-amber-300/90 tabular-nums truncate w-full ${
                            isUltraTiny ? 'text-[9px]' : 'text-[10px]'
                          }`}
                          dir="ltr"
                        >
                          {mobileGridCols === 6 ? `${p.retailPrice}` : `${p.retailPrice} DH`}
                        </div>
                      </button>
                    );
                  }

                  return (
                    <div
                      key={`oos-${p.id}`}
                      className="rounded-xl bg-black/60 backdrop-blur-xl border border-rose-500/30 overflow-hidden flex flex-col justify-between"
                    >
                      <div
                        role="button"
                        tabIndex={0}
                        onClick={() => setQuickMobileProduct(p)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setQuickMobileProduct(p);
                          }
                        }}
                        className="cursor-pointer flex flex-col flex-1 text-start focus:outline-hidden"
                      >
                        <div className="relative aspect-square w-full bg-neutral-950/90 border-b border-rose-500/20 flex items-center justify-center overflow-hidden">
                          {p.image ? (
                            <img
                              src={p.image}
                              alt={p.name}
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-cover grayscale-[35%]"
                            />
                          ) : (
                            <div className="flex flex-col items-center justify-center gap-1 p-2">
                              <GoldInventoryBox3D className={mobileGridCols === 3 ? 'w-9 h-9 opacity-60' : 'w-11 h-11 opacity-60'} />
                              <span className="text-[9px] font-bold text-rose-300/80 truncate max-w-full">
                                {t.stock.categories[p.category]}
                              </span>
                            </div>
                          )}
                          <span className="absolute top-1 start-1 px-1.5 py-0.5 rounded-md text-[10px] font-mono font-black border bg-rose-950/95 text-rose-300 border-rose-500/60 tabular-nums">
                            0
                          </span>
                        </div>
                        <div className={mobileGridCols === 3 ? 'p-1.5 space-y-1 flex-1 flex flex-col justify-between' : 'p-2 space-y-1 flex-1 flex flex-col justify-between'}>
                          <h3
                            className={`font-extrabold text-neutral-200 leading-tight line-clamp-2 ${
                              mobileGridCols === 3 ? 'text-[11px] min-h-[28px]' : 'text-xs min-h-[32px]'
                            }`}
                            title={p.name}
                          >
                            {p.name}
                          </h3>
                          <span
                            className={`font-mono font-black text-amber-300/90 tabular-nums truncate ${
                              mobileGridCols === 3 ? 'text-[11px]' : 'text-xs'
                            }`}
                            dir="ltr"
                          >
                            {formatMAD(p.retailPrice, language)}
                          </span>
                        </div>
                      </div>
                      <div className="px-1.5 pb-1.5 pt-1 border-t border-rose-500/20 bg-black/50 flex items-center gap-1">
                        {p.category !== 'phone' ? (
                          <button
                            type="button"
                            onClick={() => handleQuickAdjustStock(p, 1)}
                            className="flex-1 h-7 rounded-md bg-emerald-500/20 hover:bg-emerald-500/35 border border-emerald-500/40 text-emerald-300 font-black text-[10px] flex items-center justify-center gap-1 cursor-pointer active:scale-95"
                            title={isAr ? 'إعادة للستوك (+1)' : 'Réapprovisionner (+1)'}
                          >
                            <Plus className="w-3 h-3" />
                            <span>+1</span>
                          </button>
                        ) : null}
                        <button
                          type="button"
                          onClick={() => handleOpenEdit(p)}
                          className="flex-1 h-7 rounded-md bg-black/70 border border-yellow-500/25 text-[#FFD700] font-bold text-[10px] flex items-center justify-center gap-1 cursor-pointer active:scale-95"
                          title={t.edit}
                        >
                          <Edit className="w-3 h-3" />
                          {p.category === 'phone' && <span>{t.edit}</span>}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="relative overflow-hidden rounded-[20px] bg-black/55 backdrop-blur-xl border border-rose-500/30 shadow-[0_8px_24px_rgba(0,0,0,0.4)] overflow-x-auto">
                <table className="w-full text-start text-xs">
                  <tbody className="divide-y divide-rose-500/15">
                    {outOfStockSorted.map((p) => (
                      <tr key={`oos-row-${p.id}`} className="hover:bg-rose-500/10 transition opacity-85">
                        <td className="py-3 px-4 font-bold text-neutral-200 flex items-center gap-3">
                          {p.image ? (
                            <img
                              src={p.image}
                              alt=""
                              className="w-8 h-8 rounded-lg object-cover border border-rose-500/30 shrink-0 grayscale-[35%]"
                            />
                          ) : (
                            <div className="w-8 h-8 rounded-lg bg-rose-500/10 border border-rose-500/30 flex items-center justify-center shrink-0">
                              <GoldInventoryBox3D className="w-5 h-5 opacity-70" />
                            </div>
                          )}
                          <div>
                            <div>{p.name}</div>
                            {p.barcode && <div className="text-[10px] text-gray-400 font-mono">{p.barcode}</div>}
                          </div>
                        </td>
                        <td className="py-3 px-4 text-gray-400 font-semibold">
                          {t.stock.categories[p.category]}
                        </td>
                        <td className="py-3 px-4 text-center whitespace-nowrap">
                          <div className="inline-flex items-center justify-center gap-1.5">
                            {getQuantityBadge(p.quantity, p.minAlertQty ?? 5)}
                            {p.category !== 'phone' && (
                              <button
                                type="button"
                                onClick={() => handleQuickAdjustStock(p, 1)}
                                className="w-6 h-6 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/35 border border-emerald-500/35 text-emerald-300 flex items-center justify-center transition cursor-pointer"
                                title={isAr ? 'زيادة في الستوك (+1)' : 'Ajouter (+1)'}
                              >
                                <Plus className="w-3 h-3" />
                              </button>
                            )}
                          </div>
                        </td>
                        <td className="py-3 px-4 text-end font-mono font-black text-[#FFD700] whitespace-nowrap">
                          {formatMAD(p.retailPrice, language)}
                        </td>
                        <td className="py-3 px-4 text-center whitespace-nowrap">
                          <div className="flex items-center justify-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleOpenEdit(p)}
                              className="p-1.5 rounded-lg bg-black/50 text-gray-300 hover:text-white border border-yellow-500/20 transition"
                              title={t.edit}
                            >
                              <Edit className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setHistoryProduct(p)}
                              className="p-1.5 rounded-lg bg-black/50 text-gray-300 hover:text-[#FFD700] border border-yellow-500/20 transition"
                              title={t.stock.viewHistory}
                            >
                              <History className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleRequestDeleteProduct(p)}
                              className="p-1.5 rounded-lg bg-rose-500/10 text-rose-400 hover:bg-rose-500/20 border border-rose-500/30 transition"
                              title={t.delete}
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          )}
        </div>
      )}

      {/* Add / Edit Product Modal */}
      <Modal
        isOpen={isEditModalOpen}
        onClose={() => setIsEditModalOpen(false)}
        title={editingProduct?.id ? t.stock.editProduct : t.stock.addProduct}
        maxWidth="2xl"
      >
        <form onSubmit={handleSaveProduct} className="space-y-4 text-xs">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Designation */}
            <div className="md:col-span-2">
              <label className="block font-medium text-neutral-300 mb-1">
                {t.stock.productName} *
              </label>
              <input
                type="text"
                required
                value={formName}
                onChange={(e) => setFormName(e.target.value)}
                placeholder="ex: iPhone 15 Pro Max 256GB"
                className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-neutral-100 focus:outline-hidden focus:border-amber-500/50"
              />
            </div>

            {/* Category */}
            <div>
              <label className="block font-medium text-neutral-300 mb-1">
                {t.stock.category}
              </label>
              <select
                value={formCategory}
                onChange={(e) => setFormCategory(e.target.value as ProductCategory)}
                className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-neutral-100 focus:outline-hidden focus:border-amber-500/50"
              >
                <option value="phone">{t.stock.categories.phone}</option>
                <option value="accessory">{t.stock.categories.accessory}</option>
                <option value="tv">{t.stock.categories.tv}</option>
                <option value="trotinette">{t.stock.categories.trotinette}</option>
                <option value="other">{t.stock.categories.other}</option>
              </select>
            </div>

            {/* Quantity (disabled if category = phone) */}
            <div>
              <label className="block font-medium text-neutral-300 mb-1">
                {t.stock.quantity} {formCategory === 'phone' && '(Calculée des IMEI)'}
              </label>
              <input
                type="number"
                min="0"
                disabled={formCategory === 'phone'}
                value={
                  formCategory === 'phone'
                    ? formImeiList.filter((i) => i.status === 'in_stock').length
                    : formQuantity
                }
                onChange={(e) => setFormQuantity(parseInt(e.target.value, 10) || 0)}
                className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-neutral-100 font-mono disabled:opacity-60 disabled:cursor-not-allowed focus:outline-hidden focus:border-amber-500/50"
              />
            </div>

            {/* Purchase Price */}
            {can('view_cost_price') && (
              <div>
                <label className="block font-medium text-neutral-300 mb-1">
                  {t.stock.purchasePrice} (DH) *
                </label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  required
                  value={formPurchasePrice || ''}
                  onChange={(e) => setFormPurchasePrice(parseFloat(e.target.value) || 0)}
                  className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-neutral-100 font-mono focus:outline-hidden focus:border-amber-500/50"
                />
              </div>
            )}

            {/* Retail Price */}
            <div>
              <label className="block font-medium text-neutral-300 mb-1">
                {t.stock.retailPrice} (DH) *
              </label>
              <input
                type="number"
                min="0"
                step="0.01"
                required
                value={formRetailPrice || ''}
                onChange={(e) => setFormRetailPrice(parseFloat(e.target.value) || 0)}
                className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-neutral-100 font-mono font-bold text-amber-400 focus:outline-hidden focus:border-amber-500/50"
              />
            </div>

            {/* Barcode */}
            <div className="md:col-span-2">
              <label className="block font-medium text-neutral-300 mb-1">
                {t.stock.barcode}
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={formBarcode}
                  onChange={(e) => setFormBarcode(e.target.value)}
                  placeholder="ex: 195949012831"
                  className="flex-1 bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-neutral-100 font-mono focus:outline-hidden focus:border-amber-500/50"
                />
                <ScanButton
                  onScan={(code) => {
                    const clean = code.trim();
                    setFormBarcode(clean);
                    success(`${t.scanner.scanSuccess}: ${clean}`);
                  }}
                  mode="barcode"
                  variant="compact"
                  label={isAr ? 'مسح (Scan)' : 'Scan'}
                />
              </div>
            </div>
          </div>

          {/* Progressive Disclosure Toggle for Secondary Product Fields */}
          <button
            type="button"
            onClick={() => setShowAdvancedFields((prev) => !prev)}
            className="w-full flex items-center justify-between px-3.5 py-2.5 rounded-xl bg-neutral-950/80 hover:bg-neutral-900 border border-neutral-800 hover:border-amber-500/40 text-amber-300 font-bold text-xs transition cursor-pointer"
          >
            <span>
              {isAr
                ? 'معلومات إضافية (المورد، سعر الجملة، حد التنبيه، الصورة)'
                : 'Options avancées (Fournisseur, Gros, Alerte, Photo)'}
            </span>
            {showAdvancedFields ? (
              <ChevronUp className="w-4 h-4 shrink-0" />
            ) : (
              <ChevronDown className="w-4 h-4 shrink-0" />
            )}
          </button>

          {showAdvancedFields && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 p-3.5 rounded-xl bg-neutral-950/60 border border-neutral-800">
              {/* Supplier */}
              <div>
                <label className="block font-medium text-neutral-300 mb-1">
                  {t.stock.supplier}
                </label>
                <select
                  value={formSupplierId || ''}
                  onChange={(e) => setFormSupplierId(e.target.value ? Number(e.target.value) : undefined)}
                  className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-neutral-100 focus:outline-hidden focus:border-amber-500/50"
                >
                  <option value="">{isAr ? 'بدون مورد محدد' : 'Aucun fournisseur sélectionné'}</option>
                  {suppliers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </div>

              {/* Wholesale Price */}
              <div>
                <label className="block font-medium text-neutral-300 mb-1">
                  {t.stock.wholesalePrice} (DH)
                </label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={formWholesalePrice || ''}
                  onChange={(e) => setFormWholesalePrice(parseFloat(e.target.value) || 0)}
                  className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-neutral-100 font-mono focus:outline-hidden focus:border-amber-500/50"
                />
              </div>

              {/* Low Stock Alert Threshold */}
              <div>
                <label className="block font-medium text-neutral-300 mb-1">
                  {isAr ? 'حد التنبيه بنفاد المخزون' : "Seuil d'alerte stock faible"}
                </label>
                <input
                  type="number"
                  min="0"
                  value={formMinAlertQty}
                  onChange={(e) => setFormMinAlertQty(parseInt(e.target.value, 10) || 0)}
                  className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-amber-400 font-mono focus:outline-hidden focus:border-amber-500/50"
                />
              </div>

              {/* Image Upload with Compression */}
              <div>
                <label className="block font-medium text-neutral-300 mb-1">
                  {t.stock.image}
                </label>
                <div className="flex items-center gap-3">
                  {formImage ? (
                    <div className="relative w-12 h-12 rounded-lg overflow-hidden border border-neutral-700 shrink-0">
                      <img src={formImage} alt="" className="w-full h-full object-cover" />
                      <button
                        type="button"
                        onClick={() => setFormImage(undefined)}
                        className="absolute inset-0 bg-black/60 flex items-center justify-center opacity-0 hover:opacity-100 text-rose-400 transition"
                        title={t.stock.removeImage}
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  ) : (
                    <div className="w-12 h-12 rounded-lg bg-neutral-950 border border-dashed border-neutral-800 flex items-center justify-center text-neutral-600 shrink-0">
                      <Upload className="w-4 h-4" />
                    </div>
                  )}
                  <label className="flex-1 cursor-pointer">
                    <span className="block px-3 py-2 rounded-lg bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 text-center text-neutral-300 font-medium transition">
                      {formImage ? t.stock.changeImage : t.stock.uploadImage}
                    </span>
                    <input
                      type="file"
                      accept="image/*"
                      onChange={handleImageUpload}
                      className="hidden"
                    />
                  </label>
                </div>
              </div>
            </div>
          )}

          {/* Special IMEI Management Section for Phones */}
          {formCategory === 'phone' && (
            <div className="p-4 rounded-xl bg-neutral-950/70 border border-amber-500/35 space-y-3 mt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h4 className="font-bold text-amber-400 flex items-center gap-2">
                    <Smartphone className="w-4 h-4" />
                    <span>{t.stock.imeiManagement}</span>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-black bg-amber-500/20 text-amber-300 border border-amber-500/40">
                      {formImeiList.filter((i) => i.status === 'in_stock').length} {isAr ? 'في المخزون' : 'en stock'}
                    </span>
                  </h4>
                  <p className="text-[11px] text-neutral-400 mt-0.5">
                    {isAr
                      ? 'امسح كودات IMEI بالكاميرا (متواصل للدفعات) أو بسكانير USB — كل هاتف يُحسب أوتوماتيكياً.'
                      : 'Scannez en continu par caméra ou douchette USB : chaque IMEI est ajouté directement.'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowMultiImeiModal(true)}
                  className="px-2.5 py-1 text-[11px] font-semibold bg-neutral-800 hover:bg-neutral-700 text-amber-400 rounded-md border border-neutral-700"
                >
                  {t.stock.pasteMultipleImei}
                </button>
              </div>

              {/* Single IMEI input row with Prominent Continuous Camera Scan + USB Enter Auto-Add */}
              <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                <input
                  ref={singleImeiInputRef}
                  type="text"
                  maxLength={15}
                  value={singleImeiInput}
                  onChange={(e) => setSingleImeiInput(e.target.value.replace(/\D/g, ''))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddSingleImei();
                    }
                  }}
                  placeholder={isAr ? 'امسح بسكانير USB أو اكتب 15 رقماً...' : 'Scan douchette USB ou 15 chiffres...'}
                  className="flex-1 min-w-[180px] bg-neutral-900 border border-neutral-800 rounded-lg px-3 py-2 text-neutral-100 font-mono tracking-wider focus:outline-hidden focus:border-amber-500/50"
                />
                <ScanButton
                  onScan={async (scannedCode) => {
                    const imei = scannedCode.replace(/\D/g, '').slice(0, 15);
                    setSingleImeiInput(imei);
                    if (imei.length !== 15 || !/^\d{15}$/.test(imei)) {
                      error(t.stock.invalidImeiLength);
                      return;
                    }
                    const ok = await addImeiToFormList(imei);
                    if (ok) {
                      success(`IMEI ${imei} ${isAr ? 'تمت إضافته!' : 'ajouté !'}`);
                    }
                  }}
                  mode="imei"
                  continuous={false}
                  variant="compact"
                  label={isAr ? 'مسح (Scan)' : 'Scan'}
                />
                <ScanButton
                  onScan={async (scannedCode) => {
                    const imei = scannedCode.replace(/\D/g, '').slice(0, 15);
                    setSingleImeiInput(imei);
                    if (imei.length !== 15 || !/^\d{15}$/.test(imei)) {
                      error(t.stock.invalidImeiLength);
                      return;
                    }
                    const ok = await addImeiToFormList(imei);
                    if (ok) {
                      success(`IMEI ${imei} ${isAr ? 'تمت إضافته!' : 'ajouté !'}`);
                    }
                  }}
                  mode="imei"
                  continuous={true}
                  variant="button"
                  label={isAr ? 'مسح متواصل (Lot)' : 'Scan Lot'}
                  helperText={
                    isAr
                      ? 'امسح علب الهواتف واحدة تلو الأخرى؛ يتم تسجيل كل IMEI تلقائياً بدون إغلاق الكاميرا'
                      : 'Scannez plusieurs boîtes à la suite ; chaque IMEI est ajouté automatiquement'
                  }
                />
                <button
                  type="button"
                  onClick={handleAddSingleImei}
                  disabled={singleImeiInput.trim().length !== 15}
                  className="px-3.5 py-2 bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-neutral-950 font-bold rounded-lg transition shrink-0"
                >
                  {t.stock.addImei}
                </button>
              </div>

              {/* List of current IMEIs */}
              <div className="max-h-36 overflow-y-auto space-y-1.5 pt-2">
                {formImeiList.length === 0 ? (
                  <p className="text-[11px] text-neutral-500 italic">
                    Aucun IMEI enregistré pour le moment.
                  </p>
                ) : (
                  formImeiList.map((item, idx) => (
                    <div
                      key={idx}
                      className="flex items-center justify-between px-3 py-1.5 rounded-lg bg-neutral-900 border border-neutral-800 font-mono text-[11px]"
                    >
                      <div className="flex items-center gap-2">
                        <span className="text-neutral-500">#{idx + 1}</span>
                        <span className="text-neutral-200">{item.imei}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] ${
                            item.status === 'in_stock'
                              ? 'bg-emerald-500/20 text-emerald-400'
                              : 'bg-neutral-800 text-neutral-400'
                          }`}
                        >
                          {item.status === 'in_stock' ? t.stock.inStock : t.stock.sold}
                        </span>
                        {item.status === 'in_stock' && (
                          <button
                            type="button"
                            onClick={() => handleRemoveImei(idx)}
                            className="text-neutral-500 hover:text-rose-400 transition"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {/* Form Actions */}
          <div className="flex items-center justify-end gap-3 pt-4 border-t border-neutral-800">
            <button
              type="button"
              onClick={() => setIsEditModalOpen(false)}
              className="px-4 py-2 text-neutral-300 bg-neutral-800 hover:bg-neutral-700 rounded-lg transition"
            >
              {t.cancel}
            </button>
            <button
              type="submit"
              className="px-5 py-2 font-bold text-neutral-950 bg-amber-500 hover:bg-amber-400 rounded-lg transition shadow-sm"
            >
              {t.save}
            </button>
          </div>
        </form>
      </Modal>

      {/* Paste Multi-IMEI Modal */}
      <Modal
        isOpen={showMultiImeiModal}
        onClose={() => setShowMultiImeiModal(false)}
        title={t.stock.pasteMultipleImei}
        maxWidth="md"
      >
        <div className="space-y-3 text-xs">
          <div className="flex items-center justify-between gap-2">
            <p className="text-neutral-400">
              {isAr
                ? 'ألصق أو امسح بالكاميرا أرقام IMEI (15 رقماً في كل سطر).'
                : 'Collez ou scannez des numéros IMEI de 15 chiffres par ligne.'}
            </p>
            <ScanButton
              mode="imei"
              continuous={true}
              variant="compact"
              label={isAr ? 'مسح (Scan)' : 'Scan'}
              onScan={(code) => {
                const clean = code.replace(/\D/g, '').slice(0, 15);
                if (!clean) return;
                setMultiImeiInput((prev) => (prev.trim() ? `${prev.trim()}\n${clean}` : clean));
              }}
            />
          </div>
          <textarea
            rows={8}
            value={multiImeiInput}
            onChange={(e) => setMultiImeiInput(e.target.value)}
            placeholder="359871234567891&#10;359871234567892&#10;359871234567893"
            className="w-full bg-neutral-950 border border-neutral-800 rounded-lg p-3 text-neutral-100 font-mono text-xs focus:outline-hidden focus:border-amber-500/50"
          />
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setShowMultiImeiModal(false)}
              className="px-3 py-1.5 bg-neutral-800 text-neutral-300 rounded-lg"
            >
              {t.cancel}
            </button>
            <button
              type="button"
              onClick={handleAddMultiImei}
              className="px-4 py-1.5 bg-amber-500 text-neutral-950 font-bold rounded-lg"
            >
              Ajouter les IMEIs
            </button>
          </div>
        </div>
      </Modal>

      {/* Product History Timeline Modal */}
      {historyProduct && (
        <Modal
          isOpen={!!historyProduct}
          onClose={() => setHistoryProduct(null)}
          title={`${t.stock.productHistory} : ${historyProduct.name}`}
          maxWidth="lg"
        >
          <div className="space-y-4 text-xs">
            <div className="p-3 rounded-lg bg-neutral-950 border border-neutral-800 flex items-center justify-between">
              <div>
                <span className="text-neutral-400">Stock actuel : </span>
                <span className="font-bold font-mono text-amber-400">{historyProduct.quantity}</span>
              </div>
              <div>
                <span className="text-neutral-400">Date d'ajout : </span>
                <span className="font-mono text-neutral-200">{historyProduct.createdAt}</span>
              </div>
            </div>

            {/* Sales linking to this product */}
            <div>
              <h4 className="font-bold text-neutral-200 mb-2">Ventes enregistrées</h4>
              {sales.filter((s) => s.items.some((it) => it.productId === historyProduct.id)).length === 0 ? (
                <p className="text-neutral-500 italic">Aucune vente enregistrée pour ce produit.</p>
              ) : (
                <div className="space-y-2">
                  {sales
                    .filter((s) => s.items.some((it) => it.productId === historyProduct.id))
                    .map((s) => {
                      const item = s.items.find((it) => it.productId === historyProduct.id);
                      return (
                        <div
                          key={s.id}
                          className="p-3 rounded-lg bg-neutral-800/60 border border-neutral-800 flex items-center justify-between"
                        >
                          <div>
                            <div className="font-bold text-amber-400 font-mono">{s.bonNumber}</div>
                            <div className="text-neutral-300 text-[11px] mt-0.5">
                              {s.customerName} · {s.date}
                            </div>
                            {item?.imei && (
                              <div className="font-mono text-[10px] text-neutral-400">
                                IMEI: {item.imei}
                              </div>
                            )}
                          </div>
                          <div className="text-end">
                            <span className="font-mono font-bold text-neutral-100">
                              {formatMAD(item ? item.price * item.quantity : 0, language)}
                            </span>
                            {item?.isReturned && (
                              <div className="text-[10px] text-rose-400 font-semibold mt-0.5">
                                RETOURNÉ
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                </div>
              )}
            </div>

            {/* If phone, show full IMEI inventory statuses */}
            {historyProduct.category === 'phone' && historyProduct.imeiList && (
              <div>
                <h4 className="font-bold text-neutral-200 mb-2">Statut des Numéros IMEI</h4>
                <div className="max-h-48 overflow-y-auto space-y-1.5">
                  {historyProduct.imeiList.map((item, idx) => (
                    <div
                      key={idx}
                      className="p-2 rounded bg-neutral-950 border border-neutral-800 flex items-center justify-between font-mono text-[11px]"
                    >
                      <span className="text-neutral-300">{item.imei}</span>
                      <div className="flex items-center gap-2">
                        {item.bonNumber && (
                          <span className="text-neutral-500">Bon {item.bonNumber}</span>
                        )}
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] ${
                            item.status === 'in_stock'
                              ? 'bg-emerald-500/20 text-emerald-400'
                              : 'bg-neutral-800 text-neutral-400'
                          }`}
                        >
                          {item.status === 'in_stock' ? t.stock.inStock : t.stock.sold}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setStickerModalState({
                              isOpen: true,
                              product: historyProduct,
                              imei: item.imei,
                            })
                          }
                          className="p-1 rounded text-amber-400 hover:bg-amber-500/20 transition"
                          title={language === 'ar' ? 'طباعة ستيكر لهذا الـ IMEI' : 'Imprimer étiquette pour cet IMEI'}
                        >
                          <QrCode className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
            {/* Stock Movements History (Partie 3 #8) */}
            <div>
              <h4 className="font-bold text-amber-400 mb-2">
                {isAr ? 'سجل حركات المخزون (دخول / خروج / جرد)' : 'Journal des Mouvements de Stock'}
              </h4>
              {stockMovements.filter((m) => m.productId === historyProduct.id).length === 0 ? (
                <p className="text-neutral-500 italic">
                  {isAr ? 'لا توجد حركات مسجلة بعد.' : 'Aucun mouvement enregistré.'}
                </p>
              ) : (
                <div className="space-y-1.5 max-h-44 overflow-y-auto">
                  {stockMovements
                    .filter((m) => m.productId === historyProduct.id)
                    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
                    .map((m) => (
                      <div
                        key={m.id}
                        className="p-2.5 rounded-lg bg-neutral-950 border border-neutral-800 flex items-center justify-between text-[11px]"
                      >
                        <div>
                          <div className="font-semibold text-neutral-200">{m.reason}</div>
                          <div className="text-[10px] text-neutral-500 font-mono">
                            {m.date} · {m.userName} ({m.previousQty} → {m.newQty})
                          </div>
                        </div>
                        <span
                          className={`font-mono font-bold ${
                            m.quantityDelta >= 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {m.quantityDelta >= 0 ? `+${m.quantityDelta}` : m.quantityDelta}
                        </span>
                      </div>
                    ))}
                </div>
              )}
            </div>
          </div>
        </Modal>
      )}

      {/* Fast Barcode & IMEI Inventory Audit Modal with Printer Support */}
      <BarcodeInventoryModal
        isOpen={isInventoryModalOpen}
        onClose={() => setIsInventoryModalOpen(false)}
        products={products}
      />

      {/* Used Phone Trade-In Modal (Partie 3 #5) */}
      <UsedPhoneTradeInModal
        isOpen={isTradeInModalOpen}
        onClose={() => setIsTradeInModalOpen(false)}
      />

      {/* Sticker QR & Code128 Label Print Modal */}
      <StickerPrintModal
        isOpen={stickerModalState.isOpen}
        onClose={() => setStickerModalState({ isOpen: false })}
        products={products}
        initialProduct={stickerModalState.product}
        initialImei={stickerModalState.imei}
      />

      {/* Delete Confirmation Dialog */}
      <ConfirmDialog
        isOpen={!!deleteProductId}
        onClose={() => setDeleteProductId(null)}
        onConfirm={handleConfirmDelete}
        title="Supprimer le Produit"
        message={t.stock.deleteConfirm}
        isDestructive={true}
      />

      {/* Mobile Quick Product Details & Actions Modal (triggered by tapping any square card) */}
      {quickMobileProduct && (
        <Modal
          isOpen={!!quickMobileProduct}
          onClose={() => setQuickMobileProduct(null)}
          title={quickMobileProduct.name}
          maxWidth="md"
        >
          {(() => {
            const liveProd = products.find((item) => item.id === quickMobileProduct.id) || quickMobileProduct;
            const inStockImeis =
              liveProd.category === 'phone' && liveProd.imeiList
                ? liveProd.imeiList.filter((i) => i.status === 'in_stock')
                : [];
            return (
              <div className="space-y-3 text-xs">
                <div className="flex items-center gap-3 p-3 rounded-xl bg-neutral-950 border border-neutral-800">
                  <div className="w-16 h-16 rounded-xl bg-black border border-yellow-500/25 flex items-center justify-center overflow-hidden shrink-0">
                    {liveProd.image ? (
                      <img
                        src={liveProd.image}
                        alt={liveProd.name}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <GoldInventoryBox3D className="w-10 h-10" />
                    )}
                  </div>
                  <div className="flex-1 min-w-0 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-bold text-amber-400">
                        {t.stock.categories[liveProd.category]}
                      </span>
                      {getQuantityBadge(liveProd.quantity, liveProd.minAlertQty ?? 5)}
                    </div>
                    {liveProd.barcode && (
                      <div className="text-[11px] font-mono text-neutral-400">
                        #{liveProd.barcode}
                      </div>
                    )}
                    <div className="flex flex-wrap items-center gap-3 pt-1 font-mono">
                      <div>
                        <span className="text-[10px] text-neutral-400">{isAr ? 'البيع:' : 'Détail:'} </span>
                        <span className="font-black text-[#FFD700]">{formatMAD(liveProd.retailPrice, language)}</span>
                      </div>
                      {liveProd.wholesalePrice > 0 && (
                        <div>
                          <span className="text-[10px] text-neutral-400">{isAr ? 'الجملة:' : 'Gros:'} </span>
                          <span className="font-bold text-neutral-200">{formatMAD(liveProd.wholesalePrice, language)}</span>
                        </div>
                      )}
                      {can('view_cost_price') && (
                        <div>
                          <span className="text-[10px] text-neutral-400">{isAr ? 'الشراء:' : 'Achat:'} </span>
                          <span className="font-bold text-emerald-400">{formatMAD(liveProd.purchasePrice, language)}</span>
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {liveProd.category !== 'phone' && (
                  <div className="flex items-center justify-between p-2.5 rounded-xl bg-neutral-950 border border-neutral-800">
                    <span className="font-bold text-neutral-300">
                      {isAr ? 'تعديل سريع للكمية:' : 'Ajuster quantité:'}
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleQuickAdjustStock(liveProd, -1)}
                        disabled={liveProd.quantity <= 0}
                        className="w-9 h-9 rounded-lg bg-rose-500/20 border border-rose-500/40 text-rose-300 flex items-center justify-center font-black disabled:opacity-30 cursor-pointer"
                      >
                        <Minus className="w-4 h-4" />
                      </button>
                      <span className="font-mono font-black text-base text-[#FFD700] min-w-[32px] text-center tabular-nums">
                        {liveProd.quantity}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleQuickAdjustStock(liveProd, 1)}
                        className="w-9 h-9 rounded-lg bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 flex items-center justify-center font-black cursor-pointer"
                      >
                        <Plus className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                )}

                {inStockImeis.length > 0 && (
                  <div className="p-2.5 rounded-xl bg-neutral-950 border border-neutral-800 space-y-1.5">
                    <div className="text-[11px] font-bold text-amber-400">
                      {isAr ? `أرقام IMEI المتوفرة (${inStockImeis.length}):` : `IMEI en stock (${inStockImeis.length}):`}
                    </div>
                    <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                      {inStockImeis.map((im) => (
                        <span
                          key={im.imei}
                          className="px-2 py-0.5 rounded bg-black border border-yellow-500/25 font-mono text-[10px] text-neutral-200"
                        >
                          {im.imei}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setQuickMobileProduct(null);
                      handleOpenEdit(liveProd);
                    }}
                    className="py-2.5 px-3 rounded-xl bg-amber-500 hover:bg-amber-400 text-neutral-950 font-black flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Edit className="w-4 h-4" />
                    <span>{t.edit}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setQuickMobileProduct(null);
                      setStickerModalState({ isOpen: true, product: liveProd });
                    }}
                    className="py-2.5 px-3 rounded-xl bg-yellow-500/15 border border-yellow-500/35 text-[#FFD700] font-bold flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <QrCode className="w-4 h-4" />
                    <span>{isAr ? 'تيكيت QR' : 'Étiquette QR'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setQuickMobileProduct(null);
                      setHistoryProduct(liveProd);
                    }}
                    className="py-2.5 px-3 rounded-xl bg-neutral-900 border border-neutral-700 text-neutral-200 font-bold flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <History className="w-4 h-4 text-amber-400" />
                    <span>{isAr ? 'سجل الحركات' : 'Historique'}</span>
                  </button>
                  {liveProd.isTradeIn ? (
                    <button
                      type="button"
                      onClick={async () => {
                        setQuickMobileProduct(null);
                        const s = await getStoreSettings();
                        printUsedPhoneContractHtml(liveProd, s, liveProd.batteryHealth);
                      }}
                      className="py-2.5 px-3 rounded-xl bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 font-bold flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <FileText className="w-4 h-4" />
                      <span>{isAr ? 'عقد CIN' : 'Contrat CIN'}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setQuickMobileProduct(null);
                        handleRequestDeleteProduct(liveProd);
                      }}
                      className="py-2.5 px-3 rounded-xl bg-rose-500/15 border border-rose-500/35 text-rose-400 font-bold flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                      <span>{t.delete}</span>
                    </button>
                  )}
                </div>

                {liveProd.isTradeIn && (
                  <button
                    type="button"
                    onClick={() => {
                      setQuickMobileProduct(null);
                      handleRequestDeleteProduct(liveProd);
                    }}
                    className="w-full py-2 px-3 rounded-xl bg-rose-500/15 border border-rose-500/35 text-rose-400 font-bold flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                    <span>{t.delete}</span>
                  </button>
                )}
              </div>
            );
          })()}
        </Modal>
      )}

      {/* Admin Approval Modal for Worker Edit/Delete */}
      {approvalModal && (
        <AdminApprovalModal
          isOpen={approvalModal.isOpen}
          onClose={() => setApprovalModal(null)}
          onApproved={approvalModal.onApproved}
          actionType={approvalModal.actionType}
          title={approvalModal.title}
          description={approvalModal.description}
          targetId={approvalModal.targetId}
          payload={approvalModal.payload}
        />
      )}
    </div>
  );
};
