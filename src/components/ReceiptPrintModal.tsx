import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Printer,
  Eye,
  X,
  FileDown,
  Receipt,
  Wrench,
  Languages,
  Maximize2,
  ShieldCheck,
} from 'lucide-react';
import { Sale, RepairOrder, StoreSettings, ReceiptPaperWidth } from '../types';
import { getStoreSettings, saveStoreSettings } from '../db';
import { useI18n } from '../i18n';
import {
  generateQrCodeDataUrl,
  generateInstagramQrDataUrl,
  formatInstagramHandle,
  normalizeInstagramUrl,
  printHtmlContent,
} from '../lib/code128';
import { addMonthsClamped } from '../lib/dateUtils';
import { buildRepairTrackingUrl } from '../lib/whatsapp';

export interface ReceiptPrintModalProps {
  isOpen: boolean;
  onClose: () => void;
  sale?: Sale | null;
  repair?: RepairOrder | null;
  repairType?: 'deposit' | 'delivery';
  autoPrintOnOpen?: boolean;
}

export const ReceiptPrintModal: React.FC<ReceiptPrintModalProps> = ({
  isOpen,
  onClose,
  sale,
  repair,
  repairType = 'deposit',
  autoPrintOnOpen = false,
}) => {
  const { language } = useI18n();
  const [settings, setSettings] = useState<StoreSettings | null>(null);
  const [paperWidth, setPaperWidth] = useState<ReceiptPaperWidth>('80mm');
  const [receiptLang, setReceiptLang] = useState<'ar' | 'fr'>(language);
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [instagramQrDataUrl, setInstagramQrDataUrl] = useState<string>('');
  const receiptContainerRef = useRef<HTMLDivElement | null>(null);
  const hasAutoPrintedRef = useRef(false);

  useEffect(() => {
    setReceiptLang(language);
  }, [language]);

  useEffect(() => {
    if (!isOpen) return;
    let active = true;

    async function load() {
      const s = await getStoreSettings();
      if (!active) return;
      setSettings(s);
      if (s.receiptPaperWidth) {
        setPaperWidth(s.receiptPaperWidth);
      }

      const hasIg = Boolean(normalizeInstagramUrl(s.instagramUrl));
      const igPromise = hasIg
        ? generateInstagramQrDataUrl(s.instagramUrl, 260)
        : Promise.resolve('');

      // Generate Warranty / Live Repair Tracking QR Code + Instagram QR Code
      if (sale) {
        const qrPayload = sale.bonNumber;
        const [url, igUrl] = await Promise.all([
          generateQrCodeDataUrl(qrPayload, 160),
          igPromise,
        ]);
        if (active) {
          setQrDataUrl(url);
          setInstagramQrDataUrl(igUrl);
        }
      } else if (repair) {
        const qrPayload = buildRepairTrackingUrl(repair, s.storeName, s.phone, s.shopId);
        const [url, igUrl] = await Promise.all([
          generateQrCodeDataUrl(qrPayload, 180),
          igPromise,
        ]);
        if (active) {
          setQrDataUrl(url);
          setInstagramQrDataUrl(igUrl);
        }
      } else {
        const igUrl = await igPromise;
        if (active) setInstagramQrDataUrl(igUrl);
      }
    }

    load();
    return () => {
      active = false;
    };
  }, [isOpen, sale, repair]);

  // Handle changing paper size and persisting it to StoreSettings
  const handleSelectPaperWidth = async (width: ReceiptPaperWidth) => {
    setPaperWidth(width);
    if (settings) {
      const updated = { ...settings, receiptPaperWidth: width };
      setSettings(updated);
      await saveStoreSettings(updated);
    }
  };

  // Trigger browser print via hidden iframe with @page size matching 58mm, 80mm, or A4
  const handleBrowserPrint = () => {
    if (!receiptContainerRef.current) return;
    const htmlContent = receiptContainerRef.current.innerHTML;

    let pageSizeCss = '';
    if (paperWidth === '58mm') {
      pageSizeCss = `
        @page {
          size: 58mm auto;
          margin: 0mm;
        }
        body {
          width: 58mm;
          max-width: 58mm;
          padding: 1.5mm 2mm;
          font-size: 11px;
        }
      `;
    } else if (paperWidth === '80mm') {
      pageSizeCss = `
        @page {
          size: 80mm auto;
          margin: 0mm;
        }
        body {
          width: 80mm;
          max-width: 80mm;
          padding: 2mm 3mm;
          font-size: 12px;
        }
      `;
    } else {
      pageSizeCss = `
        @page {
          size: A4 portrait;
          margin: 8mm;
        }
        body {
          width: 100%;
          max-width: 190mm;
          margin: 0 auto;
          padding: 4mm;
          font-size: 13px;
        }
      `;
    }

    printHtmlContent(htmlContent, pageSizeCss);
  };

  useEffect(() => {
    if (!isOpen) {
      hasAutoPrintedRef.current = false;
    }
  }, [isOpen]);

  // Optional auto-print (fires once per modal open)
  useEffect(() => {
    if (isOpen && autoPrintOnOpen && !hasAutoPrintedRef.current && settings && qrDataUrl) {
      hasAutoPrintedRef.current = true;
      const timer = setTimeout(() => {
        handleBrowserPrint();
      }, 280);
      return () => clearTimeout(timer);
    }
  }, [isOpen, autoPrintOnOpen, settings, qrDataUrl]);

  // Download classic A4 PDF (Dynamic import - Partie 1 #11)
  const handleDownloadPdf = async () => {
    const s = settings || (await getStoreSettings());
    const {
      generateBonPDF,
      generateRepairDepositPDF,
      generateRepairDeliveryPDF,
    } = await import('../lib/pdfGenerator');
    if (sale) {
      await generateBonPDF(sale, s, 'save');
    } else if (repair) {
      if (repairType === 'delivery') {
        await generateRepairDeliveryPDF(repair, s, 'save');
      } else {
        await generateRepairDepositPDF(repair, s, 'save');
      }
    }
  };

  if (!isOpen || (!sale && !repair)) return null;

  const isAr = receiptLang === 'ar';
  const dir = isAr ? 'rtl' : 'ltr';
  const fallbackName = isAr ? 'متجري' : 'Mon Magasin';
  const storeName = settings?.storeName?.trim() || fallbackName;
  const storeSubtitle = settings?.storeSubtitle?.trim();
  const storeAddress = settings?.address?.trim();
  const storePhone = settings?.phone?.trim();
  const storeIce = settings?.ice?.trim();
  const storeRc = settings?.rc?.trim();
  const storeLogo = settings?.logo;
  const instagramHandle = formatInstagramHandle(
    settings?.instagramHandle,
    settings?.instagramUrl
  );

  const isCompact = paperWidth === '58mm';
  const isThermal = paperWidth === '58mm' || paperWidth === '80mm';

  // Preview width in modal
  const previewWidthClass =
    paperWidth === '58mm'
      ? 'w-[235px]'
      : paperWidth === '80mm'
      ? 'w-[315px]'
      : 'w-full max-w-[650px]';

  // Calculate warranty end date if sale has warranty (clamped month arithmetic - Partie 1 #7)
  const getWarrantyEndStr = (s: Sale) => {
    if (!s.hasWarranty || !s.warrantyMonths) return '';
    return addMonthsClamped(s.date, s.warrantyMonths);
  };

  return createPortal(
    <div className="fixed inset-0 z-[90] flex items-center justify-center p-2 sm:p-4 bg-black/85 backdrop-blur-md animate-in fade-in duration-150">
      <div className="relative w-full max-w-3xl bg-neutral-900 border border-amber-500/40 rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[92dvh]">
        {/* Top Controls Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 sm:px-4 py-3 bg-neutral-950 border-b border-neutral-800 shrink-0">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-lg bg-amber-500/20 border border-amber-500/40 flex items-center justify-center text-amber-400">
              <Eye className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-neutral-100">
                {language === 'ar' ? 'معاينة وطباعة الوصل' : 'Aperçu & Impression du Reçu'}
              </h3>
              <p className="text-[11px] text-neutral-400 font-mono">
                {sale ? sale.bonNumber : repair?.repairNumber} · {paperWidth}
              </p>
            </div>
          </div>

          {/* Paper Size & Language Switchers */}
          <div className="flex flex-wrap items-center gap-2">
            {/* Paper Width Selector: 58mm | 80mm | A4 */}
            <div className="flex items-center bg-neutral-900 p-1 rounded-xl border border-neutral-800 text-xs">
              <Maximize2 className="w-3.5 h-3.5 text-amber-400 mx-1.5" />
              {(['58mm', '80mm', 'A4'] as ReceiptPaperWidth[]).map((w) => (
                <button
                  key={w}
                  type="button"
                  onClick={() => handleSelectPaperWidth(w)}
                  className={`px-2.5 py-1 rounded-lg font-mono font-bold transition ${
                    paperWidth === w
                      ? 'bg-amber-500 text-neutral-950 shadow-xs'
                      : 'text-neutral-400 hover:text-neutral-200'
                  }`}
                >
                  {w}
                </button>
              ))}
            </div>

            {/* Receipt Language Toggle (RTL Darija / LTR French) */}
            <div className="flex items-center bg-neutral-900 p-1 rounded-xl border border-neutral-800 text-xs">
              <Languages className="w-3.5 h-3.5 text-amber-400 mx-1.5" />
              <button
                type="button"
                onClick={() => setReceiptLang('ar')}
                className={`px-2 py-1 rounded-lg font-bold transition ${
                  receiptLang === 'ar'
                    ? 'bg-amber-500 text-neutral-950'
                    : 'text-neutral-400 hover:text-neutral-200'
                }`}
              >
                عربي (RTL)
              </button>
              <button
                type="button"
                onClick={() => setReceiptLang('fr')}
                className={`px-2 py-1 rounded-lg font-bold transition ${
                  receiptLang === 'fr'
                    ? 'bg-amber-500 text-neutral-950'
                    : 'text-neutral-400 hover:text-neutral-200'
                }`}
              >
                FR (LTR)
              </button>
            </div>

            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-xl bg-neutral-800 hover:bg-rose-500/20 hover:text-rose-300 text-neutral-400 border border-neutral-700 transition"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Scrollable Receipt Paper Preview Area */}
        <div className="flex-1 min-h-0 overflow-y-auto p-3 sm:p-6 bg-neutral-950/90 flex justify-center items-start">
          <div
            className={`${previewWidthClass} bg-white text-black rounded-sm shadow-[0_10px_40px_rgba(0,0,0,0.85)] transition-all duration-200 overflow-hidden`}
            style={{
              padding: isCompact ? '8px 6px' : isThermal ? '12px 10px' : '24px 28px',
            }}
          >
            {/* Actual Printable HTML Container */}
            <div
              ref={receiptContainerRef}
              dir={dir}
              style={{
                direction: dir,
                textAlign: isAr ? 'right' : 'left',
                fontFamily: "'Cairo', system-ui, -apple-system, sans-serif",
                color: '#000000',
                backgroundColor: '#FFFFFF',
                lineHeight: 1.35,
                fontSize: isCompact ? '11px' : isThermal ? '12px' : '13px',
              }}
            >
              {/* 1. STORE HEADER (LOGO, NAME, ADDRESS, PHONE, ICE, RC) */}
              {!isThermal ? (
                <div
                  dir="ltr"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '15px',
                    gap: '20px',
                    backgroundColor: '#FFFFFF',
                    borderBottom: '2px solid #000000',
                    marginBottom: '12px',
                    overflow: 'hidden',
                    boxSizing: 'border-box',
                    width: '100%',
                    maxWidth: '100%',
                    pageBreakInside: 'avoid',
                  }}
                >
                  <div
                    dir={dir}
                    style={{
                      flex: 1,
                      minWidth: 0,
                      textAlign: isAr ? 'right' : 'left',
                    }}
                  >
                    <div
                      style={{
                        fontSize: '28px',
                        fontWeight: 900,
                        letterSpacing: '-0.02em',
                        color: '#000000',
                        lineHeight: 1.1,
                      }}
                    >
                      {storeName}
                    </div>

                    <div
                      style={{
                        width: '54px',
                        height: '3px',
                        background: 'linear-gradient(90deg, #D4AF37 0%, #D4AF37 65%, #000000 65%, #000000 100%)',
                        marginTop: '6px',
                        marginBottom: '7px',
                        marginInlineStart: isAr ? 'auto' : '0',
                      }}
                    />

                    {storeSubtitle && (
                      <div style={{ fontSize: '11.5px', fontWeight: 600, color: '#374151', marginBottom: '2px' }}>
                        {storeSubtitle}
                      </div>
                    )}

                    {(storeAddress || storePhone) && (
                      <div style={{ fontSize: '11px', color: '#374151', lineHeight: 1.4 }}>
                        {storeAddress && <span>{storeAddress}</span>}
                        {storeAddress && storePhone && <span> | </span>}
                        {storePhone && (
                          <span dir="ltr" style={{ fontWeight: 700, fontFamily: 'monospace' }}>
                            Tél: {storePhone}
                          </span>
                        )}
                      </div>
                    )}

                    {(storeIce || storeRc) && (
                      <div
                        style={{
                          fontSize: '10px',
                          fontFamily: 'monospace',
                          marginTop: '2px',
                          fontWeight: 600,
                          color: '#4b5563',
                        }}
                      >
                        {storeIce && <span>ICE: {storeIce}</span>}
                        {storeIce && storeRc && <span> · </span>}
                        {storeRc && <span>RC: {storeRc}</span>}
                      </div>
                    )}
                  </div>

                  {storeLogo && (
                    <div
                      style={{
                        width: '90px',
                        height: '90px',
                        minWidth: '90px',
                        maxWidth: '90px',
                        maxHeight: '90px',
                        flexShrink: 0,
                        padding: '4px',
                        border: '1px solid #e5e7eb',
                        borderRadius: '8px',
                        backgroundColor: '#FFFFFF',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        overflow: 'hidden',
                        boxSizing: 'border-box',
                      }}
                    >
                      <img
                        src={storeLogo}
                        alt={storeName}
                        style={{
                          width: '100%',
                          height: '100%',
                          maxWidth: '100%',
                          maxHeight: '100%',
                          objectFit: 'contain',
                          display: 'block',
                        }}
                      />
                    </div>
                  )}
                </div>
              ) : (
                <div style={{ textAlign: 'center', marginBottom: '6px' }}>
                  {storeLogo && (
                    <div
                      style={{
                        width: isCompact ? '44px' : '54px',
                        height: isCompact ? '44px' : '54px',
                        maxWidth: '100%',
                        margin: '0 auto 4px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        overflow: 'hidden',
                        boxSizing: 'border-box',
                      }}
                    >
                      <img
                        src={storeLogo}
                        alt={storeName}
                        style={{
                          width: '100%',
                          height: '100%',
                          maxWidth: '100%',
                          maxHeight: '100%',
                          objectFit: 'contain',
                          display: 'block',
                        }}
                      />
                    </div>
                  )}

                  <div
                    style={{
                      fontSize: isCompact ? '15px' : '17px',
                      fontWeight: 800,
                      letterSpacing: '-0.01em',
                    }}
                  >
                    {storeName}
                  </div>

                  {storeSubtitle && (
                    <div style={{ fontSize: isCompact ? '10px' : '11px', fontWeight: 600 }}>
                      {storeSubtitle}
                    </div>
                  )}

                  {storeAddress && (
                    <div style={{ fontSize: isCompact ? '9.5px' : '10.5px', marginTop: '2px' }}>
                      {storeAddress}
                    </div>
                  )}

                  {storePhone && (
                    <div
                      style={{
                        fontSize: isCompact ? '10.5px' : '11.5px',
                        fontWeight: 700,
                        fontFamily: 'monospace',
                        marginTop: '1px',
                      }}
                      dir="ltr"
                    >
                      Tél: {storePhone}
                    </div>
                  )}

                  {(storeIce || storeRc) && (
                    <div
                      style={{
                        fontSize: isCompact ? '9px' : '10px',
                        fontFamily: 'monospace',
                        marginTop: '2px',
                        fontWeight: 600,
                      }}
                    >
                      {storeIce && <span>ICE: {storeIce}</span>}
                      {storeIce && storeRc && <span> · </span>}
                      {storeRc && <span>RC: {storeRc}</span>}
                    </div>
                  )}
                </div>
              )}

              {/* Thin light-grey separator (thermal only, A4 header already has 2px solid black border-bottom) */}
              {isThermal && (
                <div
                  style={{
                    borderTop: '1px solid #e5e7eb',
                    margin: '8px 0',
                  }}
                />
              )}

              {/* 2. RECEIPT TYPE & META */}
              {sale && (
                <>
                  {!isThermal ? (
                    <div
                      style={{
                        padding: '10px 12px',
                        border: '1px solid #e5e7eb',
                        backgroundColor: '#f9fafb',
                        borderRadius: '6px',
                        marginBottom: '8px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '6px',
                      }}
                    >
                      {/* Ligne 1 : BON DE VENTE N° à gauche | Règlement à droite */}
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: '20px',
                          flexWrap: 'wrap',
                        }}
                      >
                        <div
                          style={{
                            fontSize: '13px',
                            fontWeight: 800,
                            color: '#111827',
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                        >
                          {isAr
                            ? `وصل بيع رقم: ${sale.bonNumber}`
                            : `BON DE VENTE N° : ${sale.bonNumber}`}
                        </div>
                        <div
                          style={{
                            fontSize: '11.5px',
                            fontWeight: 600,
                            color: '#374151',
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                        >
                          {isAr
                            ? `الأداء: ${
                                sale.paymentType === 'credit'
                                  ? 'كريدي'
                                  : sale.paymentType === 'installment'
                                  ? 'أقساط'
                                  : 'نقداً (كاش)'
                              }`
                            : `Règlement : ${
                                sale.paymentType === 'credit'
                                  ? 'À Crédit'
                                  : sale.paymentType === 'installment'
                                  ? 'Facilité (Échéances)'
                                  : 'Espèces (Comptant)'
                              }`}
                        </div>
                      </div>

                      {/* Ligne 2 : Date d'émission à gauche | Statut à droite */}
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: '20px',
                          flexWrap: 'wrap',
                        }}
                      >
                        <div
                          style={{
                            fontSize: '11.5px',
                            color: '#4b5563',
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                        >
                          {isAr
                            ? `تاريخ الإصدار: ${sale.date}`
                            : `Date d'émission : ${sale.date}`}
                        </div>
                        <div
                          style={{
                            fontSize: '11.5px',
                            fontWeight: 800,
                            color: sale.status === 'returned' ? '#b91c1c' : '#166534',
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                        >
                          {isAr
                            ? `الحالة: ${
                                sale.status === 'returned'
                                  ? 'مسترجع'
                                  : sale.status === 'partially_returned'
                                  ? 'استرجاع جزئي'
                                  : 'مؤكد'
                              }`
                            : `Statut : ${
                                sale.status === 'returned'
                                  ? 'RETOURNÉ'
                                  : sale.status === 'partially_returned'
                                  ? 'PARTIELLEMENT RETOURNÉ'
                                  : 'VALIDÉ'
                              }`}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div style={{ textAlign: 'center', marginBottom: '6px' }}>
                      <div
                        style={{
                          fontSize: isCompact ? '12px' : '14px',
                          fontWeight: 800,
                          textTransform: 'uppercase',
                          color: '#111827',
                        }}
                      >
                        {isAr ? 'وصل بيع / فاتورة' : 'BON DE VENTE'}
                      </div>
                      <div
                        style={{
                          fontSize: isCompact ? '12px' : '13px',
                          fontFamily: 'monospace',
                          fontWeight: 800,
                          color: '#374151',
                        }}
                      >
                        N° {sale.bonNumber}
                      </div>
                    </div>
                  )}

                  <div style={{ fontSize: isCompact ? '10px' : '11px', marginBottom: '6px', color: '#1f2937' }}>
                    {isThermal && (
                      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <span style={{ color: '#4b5563' }}>{isAr ? 'التاريخ:' : 'Date:'}</span>
                        <span style={{ fontFamily: 'monospace', fontWeight: 700 }}>{sale.date}</span>
                      </div>
                    )}
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span style={{ color: '#4b5563' }}>{isAr ? 'الزبون:' : 'Client:'}</span>
                      <span style={{ fontWeight: 700 }}>{sale.customerName}</span>
                    </div>
                    {sale.customerPhone && (
                      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <span style={{ color: '#4b5563' }}>{isAr ? 'الهاتف:' : 'Tél:'}</span>
                        <span style={{ fontFamily: 'monospace' }} dir="ltr">
                          {sale.customerPhone}
                        </span>
                      </div>
                    )}
                  </div>

                  <div style={{ borderTop: '1px solid #e5e7eb', margin: '6px 0' }} />

                  {/* 3. SALE ITEMS TABLE */}
                  <table
                    style={{
                      width: '100%',
                      borderCollapse: 'collapse',
                      fontSize: isCompact ? '10px' : '11px',
                    }}
                  >
                    <thead>
                      <tr style={{ borderBottom: '1px solid #d1d5db', fontWeight: 800, color: '#111827' }}>
                        <th style={{ textAlign: isAr ? 'right' : 'left', padding: '4px 0' }}>
                          {isAr ? 'السلعة' : 'Article'}
                        </th>
                        <th style={{ textAlign: 'center', padding: '4px 2px' }}>
                          {isAr ? 'كمية' : 'Qté'}
                        </th>
                        <th style={{ textAlign: isAr ? 'left' : 'right', padding: '4px 0' }}>
                          {isAr ? 'المجموع' : 'Total'}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {sale.items.map((item, idx) => (
                        <tr
                          key={idx}
                          style={{
                            borderBottom: '1px solid #f3f4f6',
                            textDecoration: item.isReturned ? 'line-through' : 'none',
                          }}
                        >
                          <td style={{ padding: '4px 0', verticalAlign: 'top', color: '#111827' }}>
                            <div style={{ fontWeight: 700, fontSize: '14px' }}>{item.name}</div>
                            {item.imei && (
                              <div
                                style={{
                                  fontFamily: 'monospace',
                                  fontSize: isCompact ? '9px' : '10px',
                                  fontWeight: 600,
                                  color: '#4b5563',
                                }}
                                dir="ltr"
                              >
                                IMEI: {item.imei}
                              </div>
                            )}
                            {item.quantity > 1 && (
                              <div style={{ fontSize: '9.5px', fontFamily: 'monospace', color: '#6b7280' }}>
                                {item.quantity} x {item.price} DH
                              </div>
                            )}
                          </td>
                          <td
                            style={{
                              textAlign: 'center',
                              padding: '4px 2px',
                              fontFamily: 'monospace',
                              fontWeight: 700,
                              verticalAlign: 'top',
                              color: '#111827',
                            }}
                          >
                            {item.quantity}
                          </td>
                          <td
                            style={{
                              textAlign: isAr ? 'left' : 'right',
                              padding: '4px 0',
                              fontFamily: 'monospace',
                              fontWeight: 800,
                              verticalAlign: 'top',
                              whiteSpace: 'nowrap',
                              color: '#111827',
                            }}
                          >
                            {(item.price * item.quantity).toFixed(0)} {isAr ? 'د.م' : 'DH'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>

                  <div style={{ borderTop: '1px solid #e5e7eb', margin: '6px 0' }} />

                  {/* 4. TOTALS */}
                  <div style={{ fontSize: isCompact ? '10.5px' : '11.5px', color: '#1f2937' }}>
                    {sale.discountAmount && sale.discountAmount > 0 ? (
                      <>
                        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                          <span>{isAr ? 'المجموع الفرعي:' : 'Sous-total:'}</span>
                          <span style={{ fontFamily: 'monospace', fontWeight: 700 }}>
                            {(sale.subtotal || sale.totalAmount + sale.discountAmount).toFixed(0)}{' '}
                            {isAr ? 'درهم' : 'DH'}
                          </span>
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                          <span>{isAr ? 'تخفيض (Remise):' : 'Remise:'}</span>
                          <span style={{ fontFamily: 'monospace', fontWeight: 700 }}>
                            -{sale.discountAmount.toFixed(0)} {isAr ? 'درهم' : 'DH'}
                          </span>
                        </div>
                      </>
                    ) : null}

                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        fontSize: isCompact ? '13px' : '15px',
                        fontWeight: 800,
                        margin: '4px 0',
                        color: '#111827',
                      }}
                    >
                      <span>{isAr ? 'المجموع الصافي:' : 'TOTAL NET:'}</span>
                      <span style={{ fontFamily: 'monospace' }}>
                        {sale.totalAmount.toFixed(0)} {isAr ? 'درهم' : 'DH'}
                      </span>
                    </div>

                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span>{isAr ? 'المبلغ المدفوع:' : 'Montant payé:'}</span>
                      <span style={{ fontFamily: 'monospace', fontWeight: 700 }}>
                        {sale.paidAmount.toFixed(0)} {isAr ? 'درهم' : 'DH'}
                      </span>
                    </div>

                    {sale.remainingAmount > 0 && (
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          fontWeight: 800,
                          borderTop: '1px solid #e5e7eb',
                          paddingTop: '3px',
                          marginTop: '3px',
                        }}
                      >
                        <span>{isAr ? 'الباقي (الكريدي):' : 'Reste à payer:'}</span>
                        <span style={{ fontFamily: 'monospace' }}>
                          {sale.remainingAmount.toFixed(0)} {isAr ? 'درهم' : 'DH'}
                        </span>
                      </div>
                    )}
                  </div>

                  {/* 5. WARRANTY SECTION */}
                  <div style={{ borderTop: '1px solid #e5e7eb', margin: '6px 0' }} />
                  <div style={{ textAlign: 'center', fontSize: isCompact ? '10px' : '11px', color: '#1f2937' }}>
                    {sale.hasWarranty && sale.warrantyMonths > 0 ? (
                      <div style={{ fontWeight: 800 }}>
                        {isAr
                          ? `ضمان لمدة ${sale.warrantyMonths} شهراً (إلى غاية ${getWarrantyEndStr(sale)})`
                          : `Garantie ${sale.warrantyMonths} mois (jusqu'au ${getWarrantyEndStr(sale)})`}
                      </div>
                    ) : (
                      <div style={{ fontWeight: 600, color: '#6b7280' }}>
                        {isAr ? 'بدون ضمان (Sans garantie)' : 'Vendu sans garantie'}
                      </div>
                    )}
                  </div>
                </>
              )}

              {/* REPAIR RECEIPT (DEPOSIT OR DELIVERY) */}
              {repair && (
                <>
                  <div style={{ textAlign: 'center', marginBottom: '6px' }}>
                    <div
                      style={{
                        fontSize: isCompact ? '12px' : '14px',
                        fontWeight: 800,
                        textTransform: 'uppercase',
                        color: '#111827',
                      }}
                    >
                      {repairType === 'delivery'
                        ? isAr
                          ? 'وصل تسليم إصلاح'
                          : 'BON DE LIVRAISON RÉPARATION'
                        : isAr
                        ? 'وصل إيداع للإصلاح'
                        : 'TICKET DE DÉPÔT RÉPARATION'}
                    </div>
                    <div
                      style={{
                        fontSize: isCompact ? '12px' : '13px',
                        fontFamily: 'monospace',
                        fontWeight: 800,
                        color: '#374151',
                      }}
                    >
                      N° {repair.repairNumber}
                    </div>
                  </div>

                  <div style={{ fontSize: isCompact ? '10px' : '11px', marginBottom: '6px', color: '#1f2937' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span style={{ color: '#4b5563' }}>{isAr ? 'تاريخ الإيداع:' : 'Date dépôt:'}</span>
                      <span style={{ fontFamily: 'monospace', fontWeight: 700 }}>
                        {repair.intakeDate}
                      </span>
                    </div>
                    {repair.expectedDeliveryDate && (
                      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <span style={{ color: '#4b5563' }}>{isAr ? 'تاريخ التسليم المتوقع:' : 'Livraison prévue:'}</span>
                        <span style={{ fontFamily: 'monospace', fontWeight: 700 }}>
                          {repair.expectedDeliveryDate}
                        </span>
                      </div>
                    )}
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span style={{ color: '#4b5563' }}>{isAr ? 'الزبون:' : 'Client:'}</span>
                      <span style={{ fontWeight: 700 }}>{repair.customerName}</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span style={{ color: '#4b5563' }}>{isAr ? 'الهاتف:' : 'Tél:'}</span>
                      <span style={{ fontFamily: 'monospace' }} dir="ltr">
                        {repair.customerPhone}
                      </span>
                    </div>
                  </div>

                  <div style={{ borderTop: '1px solid #e5e7eb', margin: '6px 0' }} />

                  {/* Device Info */}
                  <div style={{ fontSize: isCompact ? '10.5px' : '11.5px', marginBottom: '6px', color: '#1f2937' }}>
                    <div style={{ fontWeight: 800 }}>
                      {isAr ? 'الجهاز:' : 'Appareil:'} {repair.brand} {repair.model}
                    </div>
                    {repair.imei && (
                      <div style={{ fontFamily: 'monospace', fontSize: '10px', color: '#4b5563' }} dir="ltr">
                        IMEI / S/N: {repair.imei}
                      </div>
                    )}
                    <div style={{ marginTop: '3px' }}>
                      <strong>{isAr ? 'العطل المصرح به:' : 'Panne déclarée:'}</strong> {repair.issue}
                    </div>
                    {repair.conditionNotes && (
                      <div style={{ fontSize: '10px', marginTop: '2px', color: '#4b5563' }}>
                        <strong>{isAr ? 'حالة الجهاز:' : 'État:'}</strong> {repair.conditionNotes}
                      </div>
                    )}
                  </div>

                  <div style={{ borderTop: '1px solid #e5e7eb', margin: '6px 0' }} />

                  {/* Repair Financials */}
                  <div style={{ fontSize: isCompact ? '11px' : '12px', color: '#1f2937' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 800 }}>
                      <span>{isAr ? 'التكلفة المتفق عليها:' : 'Prix convenu:'}</span>
                      <span style={{ fontFamily: 'monospace' }}>
                        {repair.agreedPrice.toFixed(0)} {isAr ? 'درهم' : 'DH'}
                      </span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span>{isAr ? 'التسبيق (Avance):' : 'Avance reçue:'}</span>
                      <span style={{ fontFamily: 'monospace', fontWeight: 700 }}>
                        {repair.depositAmount.toFixed(0)} {isAr ? 'درهم' : 'DH'}
                      </span>
                    </div>
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        fontSize: isCompact ? '13px' : '14px',
                        fontWeight: 800,
                        marginTop: '3px',
                        borderTop: '1px solid #e5e7eb',
                        paddingTop: '3px',
                      }}
                    >
                      <span>{isAr ? 'الباقي للأداء:' : 'Reste à payer:'}</span>
                      <span style={{ fontFamily: 'monospace' }}>
                        {(repair.status === 'delivered' ? 0 : repair.remainingAmount).toFixed(0)}{' '}
                        {isAr ? 'درهم' : 'DH'}
                      </span>
                    </div>
                  </div>

                  <div style={{ borderTop: '1px solid #e5e7eb', margin: '6px 0' }} />
                  <div style={{ fontSize: '9px', textAlign: 'center', lineHeight: 1.25, color: '#4b5563' }}>
                    {isAr
                      ? 'يرجى إحضار هذا الوصل عند استلام الجهاز. المحل غير مسؤول عن الأجهزة المتروكة أكثر من 30 يوماً.'
                      : 'Veuillez présenter ce ticket lors du retrait. Le magasin décline toute responsabilité au-delà de 30 jours.'}
                  </div>
                </>
              )}

              {/* 6. QR CODE & FOOTER */}
              {sale && instagramQrDataUrl ? (
                <div style={{ textAlign: 'center', marginTop: '10px', pageBreakInside: 'avoid' }}>
                  <div
                    style={{
                      display: 'inline-block',
                      padding: isCompact ? '4px 6px' : '6px 10px',
                      border: '1px solid #e5e7eb',
                      borderRadius: '8px',
                      backgroundColor: '#ffffff',
                    }}
                  >
                    <img
                      src={instagramQrDataUrl}
                      alt="QR Instagram"
                      style={{
                        width: isCompact ? '74px' : isThermal ? '88px' : '96px',
                        height: isCompact ? '74px' : isThermal ? '88px' : '96px',
                        margin: '0 auto',
                        display: 'block',
                      }}
                    />
                    {instagramHandle && (
                      <div
                        dir="ltr"
                        style={{
                          fontFamily: 'monospace',
                          fontSize: isCompact ? '9.5px' : '10.5px',
                          fontWeight: 800,
                          color: '#111827',
                          marginTop: '3px',
                        }}
                      >
                        {instagramHandle}
                      </div>
                    )}
                    <div
                      style={{
                        fontSize: isCompact ? '8px' : '8.5px',
                        fontWeight: 600,
                        color: '#4b5563',
                        marginTop: '1px',
                      }}
                    >
                      {isAr ? 'تابعونا على إنستغرام' : 'Suivez-nous sur Instagram'}
                    </div>
                  </div>
                </div>
              ) : (
                qrDataUrl && (
                  <div style={{ textAlign: 'center', marginTop: '8px' }}>
                    <img
                      src={qrDataUrl}
                      alt="QR Code"
                      style={{
                        width: isCompact ? '76px' : '90px',
                        height: isCompact ? '76px' : '90px',
                        margin: '0 auto',
                        display: 'block',
                      }}
                    />
                    <div
                      style={{
                        fontFamily: 'monospace',
                        fontSize: '9px',
                        fontWeight: 700,
                        marginTop: '2px',
                      }}
                    >
                      {sale ? sale.bonNumber : repair?.repairNumber}
                    </div>
                    {repair && (
                      <div
                        style={{
                          fontSize: '8.5px',
                          fontWeight: 700,
                          color: '#374151',
                          marginTop: '2px',
                        }}
                      >
                        {isAr
                          ? 'امسح QR لمتابعة حالة الإصلاح مباشرة من هاتفك'
                          : 'Scannez ce QR pour suivre votre réparation en direct'}
                      </div>
                    )}
                  </div>
                )
              )}

              <div
                style={{
                  textAlign: 'center',
                  fontSize: isCompact ? '9.5px' : '10.5px',
                  fontWeight: 700,
                  marginTop: '6px',
                }}
              >
                {isAr ? 'شكراً لثقتكم وزيارتكم!' : 'Merci de votre confiance !'}
              </div>
            </div>
          </div>
        </div>

        {/* Bottom Action Bar */}
        <div className="p-3 sm:p-3.5 bg-neutral-950 border-t border-neutral-800 flex flex-wrap items-center justify-between gap-2 shrink-0">
          <button
            type="button"
            onClick={handleDownloadPdf}
            className="flex items-center gap-2 px-3.5 py-2.5 rounded-xl bg-neutral-800 hover:bg-neutral-700 text-neutral-200 border border-neutral-700 font-semibold text-xs transition cursor-pointer"
          >
            <FileDown className="w-4 h-4 text-amber-400" />
            <span>{language === 'ar' ? 'تحميل PDF A4' : 'Télécharger PDF A4'}</span>
          </button>

          <div className="flex items-center gap-2 ms-auto">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 rounded-xl bg-neutral-800 hover:bg-neutral-700 text-neutral-300 font-medium text-xs transition cursor-pointer"
            >
              {language === 'ar' ? 'إغلاق' : 'Fermer'}
            </button>

            <button
              type="button"
              onClick={handleBrowserPrint}
              className="flex items-center gap-2 px-4 sm:px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-neutral-950 font-black text-xs transition shadow-md active:scale-95 cursor-pointer"
            >
              <Printer className="w-4 h-4" />
              <span>
                {language === 'ar'
                  ? `طباعة الوصل (${paperWidth})`
                  : `Imprimer (${paperWidth})`}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};
