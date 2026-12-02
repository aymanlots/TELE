import React, { useEffect, useState, useMemo } from 'react';
import { createPortal } from 'react-dom';
import {
  Printer,
  QrCode,
  X,
  Plus,
  Minus,
  Check,
  Search,
  Layers,
  Wrench,
  Sparkles,
} from 'lucide-react';
import { Product, SparePart } from '../types';
import { db, getStoreSettings } from '../db';
import { useI18n } from '../i18n';
import {
  generateCode128Svg,
  generateQrCodeDataUrl,
  printHtmlContent,
} from '../lib/code128';

export type StickerSize = '38x25mm' | '50x30mm' | '40x30mm' | 'A4-sheet';
export type StickerCodeMode = 'both' | 'barcode' | 'qr';
export type StickerSourceTab = 'products' | 'spare_parts' | 'custom';

export interface StickerItemSelection {
  id: string;
  productId: number;
  productName: string;
  subtitle?: string;
  price: number;
  code: string; // Full QR payload (e.g. URL, IMEI, Barcode, or custom text)
  displayCode?: string; // Short human-readable & Code128 barcode text
  isImei?: boolean;
  hidePrice?: boolean;
  copies: number;
}

export interface StickerPrintModalProps {
  isOpen: boolean;
  onClose: () => void;
  products: Product[];
  initialProduct?: Product | null;
  initialImei?: string;
  initialCustomItems?: StickerItemSelection[];
  initialCodeMode?: StickerCodeMode;
  initialSourceTab?: StickerSourceTab;
}

export const StickerPrintModal: React.FC<StickerPrintModalProps> = ({
  isOpen,
  onClose,
  products,
  initialProduct,
  initialImei,
  initialCustomItems,
  initialCodeMode,
  initialSourceTab,
}) => {
  const { language } = useI18n();
  const isAr = language === 'ar';

  const [storeName, setStoreName] = useState('');
  const [stickerSize, setStickerSize] = useState<StickerSize>('50x30mm');
  const [codeMode, setCodeMode] = useState<StickerCodeMode>('both');
  const [sourceTab, setSourceTab] = useState<StickerSourceTab>('products');
  const [showPrice, setShowPrice] = useState(true);
  const [showStoreName, setShowStoreName] = useState(true);
  const [catalogSearch, setCatalogSearch] = useState('');
  const [spareParts, setSpareParts] = useState<SparePart[]>([]);

  // Custom QR Sticker builder inputs
  const [customTitle, setCustomTitle] = useState('');
  const [customSubtitle, setCustomSubtitle] = useState('');
  const [customCode, setCustomCode] = useState('');
  const [customPrice, setCustomPrice] = useState<string>('');
  const [customCopies, setCustomCopies] = useState<number>(1);

  // Selected sticker items to print
  const [selectedItems, setSelectedItems] = useState<StickerItemSelection[]>([]);
  // Pre-rendered QR code data URLs keyed by code string
  const [qrMap, setQrMap] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!isOpen) return;
    getStoreSettings().then((s) => {
      setStoreName(s.storeName?.trim() || '');
      if (s.defaultStickerSize) {
        setStickerSize(s.defaultStickerSize);
      }
    });
    db.spareParts
      .toArray()
      .then((arr) => setSpareParts(arr.filter((p) => !p.deleted_at)))
      .catch(() => setSpareParts([]));
  }, [isOpen]);

  // Populate initial custom items, product, or IMEI when modal opens
  useEffect(() => {
    if (!isOpen) return;

    if (initialCodeMode) {
      setCodeMode(initialCodeMode);
    } else {
      setCodeMode('both');
    }

    if (initialSourceTab) {
      setSourceTab(initialSourceTab);
    } else if (initialCustomItems && initialCustomItems.length > 0) {
      setSourceTab('custom');
    } else {
      setSourceTab('products');
    }

    if (initialCustomItems && initialCustomItems.length > 0) {
      setSelectedItems(initialCustomItems);
      return;
    }

    if (initialProduct) {
      if (initialImei) {
        setSelectedItems([
          {
            id: `${initialProduct.id}_${initialImei}`,
            productId: initialProduct.id!,
            productName: initialProduct.name,
            price: initialProduct.retailPrice,
            code: initialImei,
            isImei: true,
            copies: 1,
          },
        ]);
      } else if (
        initialProduct.category === 'phone' &&
        initialProduct.imeiList &&
        initialProduct.imeiList.filter((i) => i.status === 'in_stock').length > 0
      ) {
        const inStockImeis = initialProduct.imeiList.filter((i) => i.status === 'in_stock');
        setSelectedItems(
          inStockImeis.map((im) => ({
            id: `${initialProduct.id}_${im.imei}`,
            productId: initialProduct.id!,
            productName: initialProduct.name,
            price: initialProduct.retailPrice,
            code: im.imei,
            isImei: true,
            copies: 1,
          }))
        );
      } else {
        const code = initialProduct.barcode?.trim() || `PROD-${initialProduct.id || 1}`;
        setSelectedItems([
          {
            id: `${initialProduct.id}_main`,
            productId: initialProduct.id!,
            productName: initialProduct.name,
            price: initialProduct.retailPrice,
            code,
            isImei: false,
            copies: 1,
          },
        ]);
      }
    } else {
      setSelectedItems([]);
    }
  }, [isOpen, initialProduct, initialImei, initialCustomItems, initialCodeMode, initialSourceTab]);

  // Generate QR codes for all unique codes in selectedItems
  useEffect(() => {
    let active = true;
    async function buildQrs() {
      const nextMap: Record<string, string> = { ...qrMap };
      let changed = false;
      for (const item of selectedItems) {
        if (!nextMap[item.code]) {
          nextMap[item.code] = await generateQrCodeDataUrl(item.code, 140);
          changed = true;
        }
      }
      if (active && changed) {
        setQrMap(nextMap);
      }
    }
    buildQrs();
    return () => {
      active = false;
    };
  }, [selectedItems]);

  // Toggle a product from the catalog list
  const handleToggleProduct = (p: Product) => {
    const existingForProduct = selectedItems.some((item) => item.productId === p.id);
    if (existingForProduct) {
      setSelectedItems((prev) => prev.filter((item) => item.productId !== p.id));
      return;
    }

    if (p.category === 'phone' && p.imeiList) {
      const inStock = p.imeiList.filter((i) => i.status === 'in_stock');
      if (inStock.length > 0) {
        const toAdd: StickerItemSelection[] = inStock.map((im) => ({
          id: `${p.id}_${im.imei}`,
          productId: p.id!,
          productName: p.name,
          price: p.retailPrice,
          code: im.imei,
          isImei: true,
          copies: 1,
        }));
        setSelectedItems((prev) => [...prev, ...toAdd]);
        return;
      }
    }

    const code = p.barcode?.trim() || `PROD-${p.id || 1}`;
    setSelectedItems((prev) => [
      ...prev,
      {
        id: `${p.id}_main`,
        productId: p.id!,
        productName: p.name,
        price: p.retailPrice,
        code,
        isImei: false,
        copies: 1,
      },
    ]);
  };

  // Toggle a spare part
  const handleToggleSparePart = (sp: SparePart) => {
    const itemId = `part_${sp.id}`;
    if (selectedItems.some((i) => i.id === itemId)) {
      setSelectedItems((prev) => prev.filter((i) => i.id !== itemId));
      return;
    }
    const code = `PART-${sp.id || Date.now()}`;
    setSelectedItems((prev) => [
      ...prev,
      {
        id: itemId,
        productId: -(sp.id || 1),
        productName: `${sp.name} (${sp.compatibleBrand} ${sp.compatibleModel})`,
        subtitle: sp.quality.toUpperCase(),
        price: sp.sellingPrice,
        code,
        copies: 1,
      },
    ]);
  };

  // Add a custom free-form QR / accessory sticker
  const handleAddCustomSticker = () => {
    const title = customTitle.trim();
    if (!title) return;
    const generatedCode =
      customCode.trim() || `QR-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
    const parsedPrice = customPrice.trim() ? Math.max(0, Number(customPrice) || 0) : 0;

    setSelectedItems((prev) => [
      ...prev,
      {
        id: `custom_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        productId: -Math.floor(Math.random() * 1000000),
        productName: title,
        subtitle: customSubtitle.trim() || undefined,
        price: parsedPrice,
        hidePrice: !customPrice.trim(),
        code: generatedCode,
        displayCode:
          generatedCode.length > 24
            ? generatedCode.slice(0, 22) + '..'
            : generatedCode,
        copies: Math.max(1, customCopies),
      },
    ]);
    setCustomTitle('');
    setCustomSubtitle('');
    setCustomCode('');
    setCustomPrice('');
    setCustomCopies(1);
  };

  const handleUpdateCopies = (id: string, delta: number) => {
    setSelectedItems((prev) =>
      prev
        .map((item) =>
          item.id === id ? { ...item, copies: Math.max(0, item.copies + delta) } : item
        )
        .filter((item) => item.copies > 0)
    );
  };

  // Expand items according to copies count
  const expandedStickers = useMemo(() => {
    const list: StickerItemSelection[] = [];
    for (const item of selectedItems) {
      for (let c = 0; c < item.copies; c++) {
        list.push(item);
      }
    }
    return list;
  }, [selectedItems]);

  // Filter catalog products
  const filteredCatalog = useMemo(() => {
    const q = catalogSearch.toLowerCase().trim();
    if (!q) return products;
    return products.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        (p.barcode && p.barcode.toLowerCase().includes(q)) ||
        (p.imeiList && p.imeiList.some((im) => im.imei.includes(q)))
    );
  }, [products, catalogSearch]);

  // Filter spare parts
  const filteredSpareParts = useMemo(() => {
    const q = catalogSearch.toLowerCase().trim();
    if (!q) return spareParts;
    return spareParts.filter(
      (sp) =>
        sp.name.toLowerCase().includes(q) ||
        sp.compatibleBrand.toLowerCase().includes(q) ||
        sp.compatibleModel.toLowerCase().includes(q)
    );
  }, [spareParts, catalogSearch]);

  // Print Stickers via isolated iframe
  const handlePrintStickers = () => {
    if (expandedStickers.length === 0) return;

    const dims =
      stickerSize === '38x25mm'
        ? { w: '38mm', h: '25mm', isSmall: true }
        : stickerSize === '40x30mm'
        ? { w: '40mm', h: '30mm', isSmall: false }
        : { w: '50mm', h: '30mm', isSmall: false };

    const isSheet = stickerSize === 'A4-sheet';

    const pageCss = isSheet
      ? `
        @page {
          size: A4 portrait;
          margin: 8mm;
        }
        .stickers-wrapper {
          display: grid;
          grid-template-columns: repeat(3, 1fr);
          gap: 3mm;
          width: 100%;
        }
        .sticker-box {
          width: 100%;
          height: 34mm;
          border: 1px dashed #666666;
          padding: 1.5mm 2mm;
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          align-items: center;
          text-align: center;
          page-break-inside: avoid;
          overflow: hidden;
        }
      `
      : `
        @page {
          size: ${dims.w} ${dims.h};
          margin: 0mm;
        }
        .stickers-wrapper {
          margin: 0;
          padding: 0;
        }
        .sticker-box {
          width: ${dims.w};
          height: ${dims.h};
          padding: 1mm 1.5mm;
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          align-items: center;
          text-align: center;
          page-break-after: always;
          break-after: page;
          overflow: hidden;
        }
      `;

    const stickersHtml = expandedStickers
      .map((st) => {
        const barcodeText = st.displayCode || (st.code.startsWith('http') ? st.productName : st.code);
        const barcodeSvg =
          codeMode === 'barcode' || codeMode === 'both'
            ? generateCode128Svg(barcodeText, {
                height: dims.isSmall ? 18 : 22,
                moduleWidth: dims.isSmall ? 1.05 : 1.2,
                showText: false,
              })
            : '';
        const qrImgUrl = qrMap[st.code] || '';
        const visibleLabelCode = st.displayCode || (st.code.startsWith('http') ? 'QR TRACKING' : st.code);

        return `
          <div class="sticker-box">
            <div style="width:100%;line-height:1.1;">
              ${
                showStoreName && storeName
                  ? `<div style="font-size:${dims.isSmall ? '7px' : '8px'};font-weight:700;text-transform:uppercase;letter-spacing:0.03em;">${storeName}</div>`
                  : ''
              }
              <div style="font-size:${dims.isSmall ? '8.5px' : '9.5px'};font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%;">
                ${st.productName}
              </div>
              ${
                st.subtitle
                  ? `<div style="font-size:${dims.isSmall ? '6.5px' : '7.5px'};font-weight:700;color:#333;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${st.subtitle}</div>`
                  : ''
              }
            </div>

            <div style="display:flex;align-items:center;justify-content:center;gap:3px;width:100%;margin:1px 0;">
              ${
                (codeMode === 'qr' || codeMode === 'both') && qrImgUrl
                  ? `<img src="${qrImgUrl}" style="width:${
                      codeMode === 'qr'
                        ? dims.isSmall
                          ? '38px'
                          : '46px'
                        : dims.isSmall
                        ? '26px'
                        : '32px'
                    };height:${
                      codeMode === 'qr'
                        ? dims.isSmall
                          ? '38px'
                          : '46px'
                        : dims.isSmall
                        ? '26px'
                        : '32px'
                    };object-fit:contain;flex-shrink:0;" />`
                  : ''
              }
              ${
                codeMode === 'barcode' || codeMode === 'both'
                  ? `<div style="flex:1;max-width:${codeMode === 'both' ? '72%' : '95%'};overflow:hidden;">${barcodeSvg}</div>`
                  : ''
              }
            </div>

            <div style="width:100%;display:flex;align-items:center;justify-content:space-between;gap:2px;font-family:monospace;line-height:1;">
              <span style="font-size:${dims.isSmall ? '7.5px' : '8.5px'};font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
                ${visibleLabelCode}
              </span>
              ${
                showPrice && !st.hidePrice
                  ? `<span style="font-size:${dims.isSmall ? '8.5px' : '10px'};font-weight:900;background:#000;color:#fff;padding:1px 3px;border-radius:2px;flex-shrink:0;">
                      ${st.price} DH
                    </span>`
                  : ''
              }
            </div>
          </div>
        `;
      })
      .join('');

    printHtmlContent(`<div class="stickers-wrapper">${stickersHtml}</div>`, pageCss);
  };

  if (!isOpen) return null;

  return createPortal(
    <div className="fixed inset-0 z-[90] flex items-center justify-center p-2 sm:p-4 bg-black/85 backdrop-blur-md animate-in fade-in duration-150">
      <div className="relative w-full max-w-5xl bg-neutral-900 border border-amber-500/40 rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[92dvh]">
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 bg-neutral-950 border-b border-neutral-800 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-amber-500/20 border border-amber-500/40 flex items-center justify-center text-amber-400 shrink-0">
              <QrCode className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 className="text-xs sm:text-sm font-bold text-neutral-100 truncate">
                {isAr
                  ? 'إنشاء وطباعة ملصقات QR Code والباركود (للمنتجات، الإكسسوارات، الإصلاح)'
                  : 'Création & Impression Étiquettes QR Code & Code-Barres'}
              </h3>
              <p className="text-[11px] text-neutral-400">
                {isAr
                  ? `مجموع الملصقات الجاهزة للطباعة: ${expandedStickers.length} ملصق`
                  : `Total d'étiquettes prêtes à imprimer : ${expandedStickers.length}`}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label={isAr ? 'إغلاق' : 'Fermer'}
            className="p-2 rounded-xl bg-neutral-800 hover:bg-rose-500/20 hover:text-rose-300 text-neutral-400 border border-neutral-700 transition cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Main Body: Left = Picker / Custom QR & Settings | Right = Live Sticker Preview */}
        <div className="flex-1 min-h-0 overflow-y-auto grid grid-cols-1 lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x rtl:lg:divide-x-reverse divide-neutral-800">
          {/* Left Column (5 cols): Sticker Options & Source Tabs */}
          <div className="lg:col-span-5 p-4 space-y-4 text-xs bg-neutral-900/60">
            {/* 1. Sticker Dimensions & Code Format */}
            <div className="p-3.5 rounded-xl bg-neutral-950 border border-neutral-800 space-y-3">
              <div>
                <label className="block font-bold text-amber-400 mb-1.5">
                  {isAr ? 'مقاس الملصق / الورق:' : "Format de l'étiquette :"}
                </label>
                <div className="grid grid-cols-2 gap-1.5">
                  {(
                    [
                      { id: '38x25mm', label: '38 × 25 mm (صغير)' },
                      { id: '50x30mm', label: '50 × 30 mm (قياسي)' },
                      { id: '40x30mm', label: '40 × 30 mm (متوسط)' },
                      { id: 'A4-sheet', label: 'A4 (صفحة ملصقات)' },
                    ] as { id: StickerSize; label: string }[]
                  ).map((sz) => (
                    <button
                      key={sz.id}
                      type="button"
                      onClick={() => setStickerSize(sz.id)}
                      className={`px-2.5 py-1.5 rounded-lg font-mono text-[11px] font-bold border transition ${
                        stickerSize === sz.id
                          ? 'bg-amber-500 text-neutral-950 border-amber-400'
                          : 'bg-neutral-900 text-neutral-300 border-neutral-800 hover:border-neutral-700'
                      }`}
                    >
                      {sz.label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block font-bold text-amber-400 mb-1.5">
                  {isAr ? 'نوع الكود المطبوع:' : 'Type de code :'}
                </label>
                <div className="grid grid-cols-3 gap-1.5">
                  <button
                    type="button"
                    onClick={() => setCodeMode('both')}
                    className={`px-2 py-1.5 rounded-lg font-bold text-[11px] border transition ${
                      codeMode === 'both'
                        ? 'bg-amber-500 text-neutral-950 border-amber-400'
                        : 'bg-neutral-900 text-neutral-300 border-neutral-800'
                    }`}
                  >
                    QR + Code128
                  </button>
                  <button
                    type="button"
                    onClick={() => setCodeMode('qr')}
                    className={`px-2 py-1.5 rounded-lg font-bold text-[11px] border transition ${
                      codeMode === 'qr'
                        ? 'bg-amber-500 text-neutral-950 border-amber-400'
                        : 'bg-neutral-900 text-neutral-300 border-neutral-800'
                    }`}
                  >
                    QR Code فقط
                  </button>
                  <button
                    type="button"
                    onClick={() => setCodeMode('barcode')}
                    className={`px-2 py-1.5 rounded-lg font-bold text-[11px] border transition ${
                      codeMode === 'barcode'
                        ? 'bg-amber-500 text-neutral-950 border-amber-400'
                        : 'bg-neutral-900 text-neutral-300 border-neutral-800'
                    }`}
                  >
                    Code128 فقط
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-4 pt-1">
                <label className="flex items-center gap-1.5 cursor-pointer text-neutral-300">
                  <input
                    type="checkbox"
                    checked={showPrice}
                    onChange={(e) => setShowPrice(e.target.checked)}
                    className="accent-amber-500"
                  />
                  <span>{isAr ? 'إظهار الثمن' : 'Afficher le prix'}</span>
                </label>

                <label className="flex items-center gap-1.5 cursor-pointer text-neutral-300">
                  <input
                    type="checkbox"
                    checked={showStoreName}
                    onChange={(e) => setShowStoreName(e.target.checked)}
                    className="accent-amber-500"
                  />
                  <span>{isAr ? 'إظهار اسم المحل' : 'Nom du magasin'}</span>
                </label>
              </div>
            </div>

            {/* 2. Source Selector Tabs: Products/Accessories | Spare Parts | Custom QR */}
            <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-neutral-950 border border-neutral-800">
              <button
                type="button"
                onClick={() => setSourceTab('products')}
                className={`py-2 px-2 rounded-lg font-bold text-[11px] flex items-center justify-center gap-1 transition cursor-pointer ${
                  sourceTab === 'products'
                    ? 'bg-amber-500 text-neutral-950'
                    : 'text-neutral-300 hover:bg-neutral-900'
                }`}
              >
                <Layers className="w-3.5 h-3.5" />
                <span>{isAr ? 'السلع والإكسسوارات' : 'Produits'}</span>
              </button>
              <button
                type="button"
                onClick={() => setSourceTab('spare_parts')}
                className={`py-2 px-2 rounded-lg font-bold text-[11px] flex items-center justify-center gap-1 transition cursor-pointer ${
                  sourceTab === 'spare_parts'
                    ? 'bg-amber-500 text-neutral-950'
                    : 'text-neutral-300 hover:bg-neutral-900'
                }`}
              >
                <Wrench className="w-3.5 h-3.5" />
                <span>{isAr ? 'قطع الغيار' : 'Pièces'}</span>
              </button>
              <button
                type="button"
                onClick={() => setSourceTab('custom')}
                className={`py-2 px-2 rounded-lg font-bold text-[11px] flex items-center justify-center gap-1 transition cursor-pointer ${
                  sourceTab === 'custom'
                    ? 'bg-amber-500 text-neutral-950'
                    : 'text-neutral-300 hover:bg-neutral-900'
                }`}
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>{isAr ? 'ملصق QR مخصص' : 'QR Libre'}</span>
              </button>
            </div>

            {/* Source Tab Content */}
            {sourceTab === 'products' && (
              <div className="p-3.5 rounded-xl bg-neutral-950 border border-neutral-800 space-y-2.5">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-neutral-500 absolute start-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={catalogSearch}
                    onChange={(e) => setCatalogSearch(e.target.value)}
                    placeholder={
                      isAr
                        ? 'ابحث في الهواتف والإكسسوارات...'
                        : 'Filtrer produits & accessoires...'
                    }
                    className="w-full bg-neutral-900 border border-neutral-800 rounded-lg ps-8 pe-3 py-1.5 text-xs text-neutral-200"
                  />
                </div>

                <div className="max-h-48 overflow-y-auto space-y-1 pr-1">
                  {filteredCatalog.map((p) => {
                    const isSelected = selectedItems.some((item) => item.productId === p.id);
                    return (
                      <div
                        key={p.id}
                        onClick={() => handleToggleProduct(p)}
                        className={`p-2 rounded-lg border cursor-pointer flex items-center justify-between gap-2 transition ${
                          isSelected
                            ? 'bg-amber-500/15 border-amber-500/50 text-amber-300'
                            : 'bg-neutral-900/70 border-neutral-800/80 text-neutral-300 hover:bg-neutral-800'
                        }`}
                      >
                        <div className="truncate">
                          <div className="font-semibold truncate">{p.name}</div>
                          <div className="text-[10px] text-neutral-400 font-mono">
                            {p.retailPrice} DH ·{' '}
                            {p.category === 'phone'
                              ? `${p.imeiList?.filter((i) => i.status === 'in_stock').length || 0} IMEI`
                              : p.barcode || `ID #${p.id}`}
                          </div>
                        </div>
                        <div
                          className={`w-5 h-5 rounded-md flex items-center justify-center border shrink-0 ${
                            isSelected
                              ? 'bg-amber-500 border-amber-400 text-neutral-950'
                              : 'border-neutral-700 bg-neutral-950'
                          }`}
                        >
                          {isSelected && <Check className="w-3.5 h-3.5 stroke-[3]" />}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {sourceTab === 'spare_parts' && (
              <div className="p-3.5 rounded-xl bg-neutral-950 border border-neutral-800 space-y-2.5">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-neutral-500 absolute start-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={catalogSearch}
                    onChange={(e) => setCatalogSearch(e.target.value)}
                    placeholder={isAr ? 'ابحث في قطع الغيار...' : 'Filtrer les pièces...'}
                    className="w-full bg-neutral-900 border border-neutral-800 rounded-lg ps-8 pe-3 py-1.5 text-xs text-neutral-200"
                  />
                </div>

                <div className="max-h-48 overflow-y-auto space-y-1 pr-1">
                  {filteredSpareParts.length === 0 ? (
                    <div className="py-6 text-center text-neutral-500">
                      {isAr ? 'لا توجد قطع غيار مسجلة.' : 'Aucune pièce enregistrée.'}
                    </div>
                  ) : (
                    filteredSpareParts.map((sp) => {
                      const isSelected = selectedItems.some((item) => item.id === `part_${sp.id}`);
                      return (
                        <div
                          key={sp.id}
                          onClick={() => handleToggleSparePart(sp)}
                          className={`p-2 rounded-lg border cursor-pointer flex items-center justify-between gap-2 transition ${
                            isSelected
                              ? 'bg-amber-500/15 border-amber-500/50 text-amber-300'
                              : 'bg-neutral-900/70 border-neutral-800/80 text-neutral-300 hover:bg-neutral-800'
                          }`}
                        >
                          <div className="truncate">
                            <div className="font-semibold truncate">
                              {sp.name} · {sp.compatibleBrand} {sp.compatibleModel}
                            </div>
                            <div className="text-[10px] text-neutral-400 font-mono">
                              {sp.sellingPrice} DH · PART-{sp.id}
                            </div>
                          </div>
                          <div
                            className={`w-5 h-5 rounded-md flex items-center justify-center border shrink-0 ${
                              isSelected
                                ? 'bg-amber-500 border-amber-400 text-neutral-950'
                                : 'border-neutral-700 bg-neutral-950'
                            }`}
                          >
                            {isSelected && <Check className="w-3.5 h-3.5 stroke-[3]" />}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            )}

            {sourceTab === 'custom' && (
              <div className="p-3.5 rounded-xl bg-neutral-950 border border-neutral-800 space-y-2.5">
                <p className="text-[11px] text-amber-300 font-semibold">
                  {isAr
                    ? 'أنشئ ملصق QR لأي إكسسوار، منتج سريع، رابط، أو بطاقة خاصة:'
                    : 'Créez un QR Code personnalisé pour un accessoire, lien ou article :'}
                </p>

                <div>
                  <label className="block text-neutral-300 font-semibold mb-1">
                    {isAr ? 'العنوان / اسم الإكسسوار أو الغرض *' : "Nom de l'article / Titre *"}
                  </label>
                  <input
                    type="text"
                    value={customTitle}
                    onChange={(e) => setCustomTitle(e.target.value)}
                    placeholder={isAr ? 'مثال: شاحن سريع 20W أو كيبل Type-C' : 'ex: Câble Type-C / Chargeur 20W'}
                    className="w-full bg-neutral-900 border border-neutral-800 rounded-lg px-3 py-1.5 text-xs text-neutral-100"
                  />
                </div>

                <div>
                  <label className="block text-neutral-300 font-semibold mb-1">
                    {isAr ? 'وصف صغير (اختياري)' : 'Sous-titre (optionnel)'}
                  </label>
                  <input
                    type="text"
                    value={customSubtitle}
                    onChange={(e) => setCustomSubtitle(e.target.value)}
                    placeholder={isAr ? 'مثال: أصلي / ضمان 3 أشهر' : 'ex: Original / Garantie'}
                    className="w-full bg-neutral-900 border border-neutral-800 rounded-lg px-3 py-1.5 text-xs text-neutral-100"
                  />
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-neutral-300 font-semibold mb-1">
                      {isAr ? 'الثمن (DH) اختياري' : 'Prix (DH) optionnel'}
                    </label>
                    <input
                      type="number"
                      min="0"
                      value={customPrice}
                      onChange={(e) => setCustomPrice(e.target.value)}
                      placeholder="120"
                      className="w-full bg-neutral-900 border border-neutral-800 rounded-lg px-3 py-1.5 text-xs font-mono text-amber-400"
                    />
                  </div>
                  <div>
                    <label className="block text-neutral-300 font-semibold mb-1">
                      {isAr ? 'عدد النسخ' : 'Copies'}
                    </label>
                    <input
                      type="number"
                      min="1"
                      max="100"
                      value={customCopies}
                      onChange={(e) => setCustomCopies(Math.max(1, Number(e.target.value) || 1))}
                      className="w-full bg-neutral-900 border border-neutral-800 rounded-lg px-3 py-1.5 text-xs font-mono text-neutral-100"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-neutral-300 font-semibold mb-1">
                    {isAr
                      ? 'محتوى QR / الباركود (اتركه فارغاً للتوليد التلقائي)'
                      : 'Contenu QR / Code (laisser vide = auto)'}
                  </label>
                  <input
                    type="text"
                    value={customCode}
                    onChange={(e) => setCustomCode(e.target.value)}
                    placeholder="https://... / ACC-001"
                    className="w-full bg-neutral-900 border border-neutral-800 rounded-lg px-3 py-1.5 text-xs font-mono text-neutral-100"
                  />
                </div>

                <button
                  type="button"
                  disabled={!customTitle.trim()}
                  onClick={handleAddCustomSticker}
                  className="w-full py-2 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-neutral-950 font-black text-xs flex items-center justify-center gap-1.5 transition cursor-pointer"
                >
                  <Plus className="w-4 h-4 stroke-[3]" />
                  <span>{isAr ? 'إضافة لقائمة الطباعة' : 'Ajouter à la file'}</span>
                </button>
              </div>
            )}
          </div>

          {/* Right Column (7 cols): Selected Items Copies & Live Sticker Preview */}
          <div className="lg:col-span-7 p-4 space-y-4 flex flex-col bg-neutral-950/60">
            {/* Copies controller */}
            {selectedItems.length > 0 && (
              <div className="p-3 rounded-xl bg-neutral-900 border border-neutral-800 space-y-2 max-h-44 overflow-y-auto">
                <div className="text-xs font-bold text-neutral-300 mb-1">
                  {isAr ? 'عدد النسخ لكل ملصق:' : "Nombre d'exemplaires par étiquette :"}
                </div>
                {selectedItems.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-2 py-1 px-2 rounded-lg bg-neutral-950 border border-neutral-800 text-xs"
                  >
                    <div className="truncate">
                      <span className="font-bold text-neutral-200">{item.productName}</span>
                      <span className="text-amber-400 font-mono text-[11px] ms-2">
                        [{item.displayCode || (item.code.startsWith('http') ? 'QR' : item.code)}]
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleUpdateCopies(item.id, -1)}
                        className="w-6 h-6 rounded bg-neutral-800 hover:bg-neutral-700 flex items-center justify-center text-neutral-300"
                      >
                        <Minus className="w-3 h-3" />
                      </button>
                      <span className="w-6 text-center font-mono font-bold text-amber-400">
                        {item.copies}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleUpdateCopies(item.id, 1)}
                        className="w-6 h-6 rounded bg-neutral-800 hover:bg-neutral-700 flex items-center justify-center text-neutral-300"
                      >
                        <Plus className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Live Visual Preview of Stickers */}
            <div className="flex-1 p-4 rounded-xl bg-neutral-900/50 border border-neutral-800 overflow-y-auto">
              <div className="text-xs font-bold text-neutral-400 mb-3 flex items-center justify-between">
                <span>{isAr ? 'معاينة الملصقات:' : 'Aperçu des étiquettes :'}</span>
                <span className="font-mono text-amber-400">{stickerSize}</span>
              </div>

              {expandedStickers.length === 0 ? (
                <div className="py-16 text-center text-xs text-neutral-500">
                  {isAr
                    ? 'اختر منتجاً، قطعة غيار، أو أنشئ ملصق QR مخصصاً من القائمة الجانبية'
                    : 'Sélectionnez un article ou créez un QR libre à gauche pour générer les étiquettes'}
                </div>
              ) : (
                <div className="flex flex-wrap gap-3 justify-center">
                  {expandedStickers.map((st, idx) => {
                    const barcodeText =
                      st.displayCode || (st.code.startsWith('http') ? st.productName : st.code);
                    const barcodeSvg =
                      codeMode === 'barcode' || codeMode === 'both'
                        ? generateCode128Svg(barcodeText, {
                            height: 24,
                            moduleWidth: 1.15,
                            showText: false,
                          })
                        : '';
                    const qrUrl = qrMap[st.code];
                    const visibleLabelCode =
                      st.displayCode || (st.code.startsWith('http') ? 'QR TRACKING' : st.code);

                    return (
                      <div
                        key={`${st.id}_${idx}`}
                        className="bg-white text-black rounded-md shadow-md border border-neutral-300 p-2 flex flex-col justify-between items-center text-center"
                        style={{
                          width: stickerSize === '38x25mm' ? '165px' : '215px',
                          height: stickerSize === '38x25mm' ? '112px' : '132px',
                        }}
                      >
                        <div className="w-full leading-tight">
                          {showStoreName && storeName && (
                            <div className="text-[8px] font-bold uppercase tracking-wider text-neutral-700 truncate">
                              {storeName}
                            </div>
                          )}
                          <div className="text-[10px] font-extrabold truncate w-full">
                            {st.productName}
                          </div>
                          {st.subtitle && (
                            <div className="text-[8px] font-bold text-neutral-600 truncate w-full">
                              {st.subtitle}
                            </div>
                          )}
                        </div>

                        <div className="flex items-center justify-center gap-1.5 w-full my-0.5">
                          {(codeMode === 'qr' || codeMode === 'both') && qrUrl && (
                            <img
                              src={qrUrl}
                              alt="QR"
                              className={
                                codeMode === 'qr'
                                  ? 'w-12 h-12 object-contain'
                                  : 'w-9 h-9 object-contain shrink-0'
                              }
                            />
                          )}
                          {(codeMode === 'barcode' || codeMode === 'both') && (
                            <div
                              className="flex-1 overflow-hidden"
                              dangerouslySetInnerHTML={{ __html: barcodeSvg }}
                            />
                          )}
                        </div>

                        <div className="w-full flex items-center justify-between gap-1 font-mono leading-none pt-0.5 border-t border-neutral-200">
                          <span className="text-[9px] font-bold truncate">{visibleLabelCode}</span>
                          {showPrice && !st.hidePrice && (
                            <span className="text-[10px] font-black bg-black text-white px-1.5 py-0.5 rounded-xs shrink-0">
                              {st.price} DH
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="p-3 sm:p-3.5 bg-neutral-950 border-t border-neutral-800 flex flex-wrap items-center justify-between gap-2.5 shrink-0">
          <div className="text-xs text-neutral-400">
            {expandedStickers.length}{' '}
            {isAr ? 'ملصق جاهز للطباعة' : 'étiquette(s) prête(s) à imprimer'}
          </div>
          <div className="flex items-center gap-2 ms-auto">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 sm:px-4 py-2 rounded-xl bg-neutral-800 hover:bg-neutral-700 text-neutral-300 font-medium text-xs transition cursor-pointer"
            >
              {isAr ? 'إغلاق' : 'Fermer'}
            </button>
            <button
              type="button"
              disabled={expandedStickers.length === 0}
              onClick={handlePrintStickers}
              className="flex items-center gap-2 px-4 sm:px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-neutral-950 font-black text-xs transition shadow-md active:scale-95 cursor-pointer"
            >
              <Printer className="w-4 h-4" />
              <span>
                {isAr
                  ? `طباعة الملصقات (${expandedStickers.length})`
                  : `Imprimer (${expandedStickers.length})`}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};
