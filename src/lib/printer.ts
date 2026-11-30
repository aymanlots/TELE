import { Product, ReceiptPaperWidth, StoreSettings } from '../types';
import { generateCode128Svg, generateQrCodeDataUrl, printHtmlContent } from './code128';
import { nowMA } from './dateUtils';

function escapeHtml(text: string): string {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function getPageCssForWidth(paperWidth: ReceiptPaperWidth): string {
  if (paperWidth === '58mm') {
    return `
      @page {
        size: 58mm auto;
        margin: 0mm;
      }
      body {
        width: 58mm;
        max-width: 58mm;
        padding: 1.5mm 2mm;
        font-size: 10.5px;
      }
      table { width: 100%; border-collapse: collapse; }
      th, td { padding: 2px 2px; font-size: 9.5px; }
    `;
  }
  if (paperWidth === '80mm') {
    return `
      @page {
        size: 80mm auto;
        margin: 0mm;
      }
      body {
        width: 80mm;
        max-width: 80mm;
        padding: 2.5mm 3mm;
        font-size: 11.5px;
      }
      table { width: 100%; border-collapse: collapse; }
      th, td { padding: 3px 3px; font-size: 10.5px; }
    `;
  }
  return `
    @page {
      size: A4 portrait;
      margin: 10mm;
    }
    body {
      width: 100%;
      max-width: 190mm;
      margin: 0 auto;
      padding: 4mm;
      font-size: 12.5px;
    }
    table { width: 100%; border-collapse: collapse; }
    th, td { padding: 6px 8px; font-size: 11.5px; }
  `;
}

function buildStorePrintHeader(settings: StoreSettings, isAr: boolean, compact: boolean): string {
  const storeName = escapeHtml(settings.storeName?.trim() || (isAr ? 'متجري' : 'Mon Magasin'));
  const subtitle = settings.storeSubtitle?.trim() ? escapeHtml(settings.storeSubtitle.trim()) : '';
  const address = settings.address?.trim() ? escapeHtml(settings.address.trim()) : '';
  const phone = settings.phone?.trim() ? escapeHtml(settings.phone.trim()) : '';

  const logoHtml = settings.logo
    ? `<img src="${settings.logo}" alt="Logo" style="width:${compact ? '36px' : '46px'};height:${compact ? '36px' : '46px'};object-fit:contain;margin:0 auto 4px;display:block;border-radius:6px;" />`
    : '';

  return `
    <div style="text-align:center;margin-bottom:6px;">
      ${logoHtml}
      <div style="font-size:${compact ? '13px' : '16px'};font-weight:800;line-height:1.2;">${storeName}</div>
      ${subtitle ? `<div style="font-size:${compact ? '9px' : '10.5px'};color:#4b5563;">${subtitle}</div>` : ''}
      ${address ? `<div style="font-size:${compact ? '8.5px' : '10px'};color:#4b5563;">${address}</div>` : ''}
      ${phone ? `<div style="font-size:${compact ? '9px' : '10.5px'};font-family:monospace;font-weight:700;" dir="ltr">${phone}</div>` : ''}
    </div>
    <div style="border-top:1px dashed #111827;margin:6px 0;"></div>
  `;
}

/**
 * Print a diagnostic & alignment test slip in 58mm, 80mm, or A4.
 */
export async function printStoreTestPage(
  settings: StoreSettings,
  paperWidth: ReceiptPaperWidth,
  language: 'ar' | 'fr'
): Promise<void> {
  const isAr = language === 'ar';
  const dir = isAr ? 'rtl' : 'ltr';
  const compact = paperWidth === '58mm';
  const nowStr = nowMA();
  const sampleBarcode = generateCode128Svg('TEST-88001234', {
    height: compact ? 28 : 34,
    moduleWidth: compact ? 1.15 : 1.4,
    showText: true,
    fontSize: 9,
  });
  const qrUrl = await generateQrCodeDataUrl(`PRINTER-TEST-${paperWidth}-${nowStr}`, compact ? 90 : 120);

  const html = `
    <div dir="${dir}" style="color:#000;background:#fff;">
      ${buildStorePrintHeader(settings, isAr, compact)}
      <div style="text-align:center;font-weight:800;font-size:${compact ? '11.5px' : '14px'};margin-bottom:6px;padding:4px;border:1px solid #000;">
        ${isAr ? 'ورقة تجربة الطابعة' : 'PAGE DE TEST IMPRIMANTE'} (${paperWidth})
      </div>
      <div style="font-size:${compact ? '9.5px' : '11px'};line-height:1.5;margin-bottom:6px;">
        <div><strong>${isAr ? 'التاريخ:' : 'Date:'}</strong> <span dir="ltr" style="font-family:monospace;">${escapeHtml(nowStr)}</span></div>
        <div><strong>${isAr ? 'حجم الورق:' : 'Format:'}</strong> <span style="font-family:monospace;">${paperWidth}</span></div>
        <div><strong>${isAr ? 'اختبار العربية:' : 'Test Arabe:'}</strong> مرحباً بكم — المخزون والبيع شغّال 100%</div>
        <div><strong>${isAr ? 'اختبار الفرنسية:' : 'Test Français:'}</strong> Impression thermique & A4 OK</div>
      </div>
      <div style="border-top:1px dashed #111827;margin:6px 0;"></div>
      <div style="margin:6px auto;max-width:100%;">
        ${sampleBarcode}
      </div>
      ${
        qrUrl
          ? `<div style="text-align:center;margin-top:6px;"><img src="${qrUrl}" alt="QR Test" style="width:${compact ? '68px' : '84px'};height:${compact ? '68px' : '84px'};margin:0 auto;display:block;" /></div>`
          : ''
      }
      <div style="border-top:1px dashed #111827;margin:6px 0;"></div>
      <div style="text-align:center;font-size:${compact ? '9px' : '10px'};font-weight:700;">
        ${isAr ? 'إذا كانت الكتابة والباركود واضحين، الطابعة مضبوطة بنجاح ✓' : 'Si le texte et le code-barres sont nets, imprimante prête ✓'}
      </div>
    </div>
  `;

  printHtmlContent(html, getPageCssForWidth(paperWidth));
}

export interface InventoryAuditReportItem {
  name: string;
  barcode?: string;
  theoreticalQty: number;
  countedQty: number;
  diff: number;
  purchasePrice: number;
}

export interface InventoryPhoneAuditItem {
  productName: string;
  imei: string;
  verified: boolean;
}

export interface PrintInventoryAuditParams {
  settings: StoreSettings;
  paperWidth: ReceiptPaperWidth;
  language: 'ar' | 'fr';
  reason: string;
  operatorName: string;
  items: InventoryAuditReportItem[];
  phoneImeis: InventoryPhoneAuditItem[];
  onlyDiscrepancies?: boolean;
  canViewCostPrice?: boolean;
}

/**
 * Print Fast Barcode Inventory Audit Report (محضر الجرد الفعلي بالباركود)
 * Supports 58mm, 80mm thermal POS receipts and A4 sheets.
 */
export async function printInventoryAuditReport(params: PrintInventoryAuditParams): Promise<void> {
  const {
    settings,
    paperWidth,
    language,
    reason,
    operatorName,
    items,
    phoneImeis,
    onlyDiscrepancies = false,
    canViewCostPrice = false,
  } = params;

  const isAr = language === 'ar';
  const dir = isAr ? 'rtl' : 'ltr';
  const compact = paperWidth === '58mm';
  const isThermal = paperWidth === '58mm' || paperWidth === '80mm';
  const nowStr = nowMA();

  const visibleItems = onlyDiscrepancies ? items.filter((i) => i.diff !== 0) : items;
  const totalTheoretical = items.reduce((acc, i) => acc + i.theoreticalQty, 0);
  const totalCounted = items.reduce((acc, i) => acc + i.countedQty, 0);
  const surplusUnits = items.reduce((acc, i) => acc + (i.diff > 0 ? i.diff : 0), 0);
  const shortageUnits = items.reduce((acc, i) => acc + (i.diff < 0 ? Math.abs(i.diff) : 0), 0);
  const netValueDiff = items.reduce((acc, i) => acc + i.diff * (i.purchasePrice || 0), 0);

  const phonesVerified = phoneImeis.filter((p) => p.verified).length;
  const phonesMissing = phoneImeis.filter((p) => !p.verified);

  const rowsHtml = visibleItems
    .map((item) => {
      const diffStr = item.diff > 0 ? `+${item.diff}` : String(item.diff);
      const diffWeight = item.diff !== 0 ? '800' : '500';
      return `
        <tr style="border-bottom:1px solid #d1d5db;">
          <td style="text-align:${isAr ? 'right' : 'left'};font-weight:700;">
            ${escapeHtml(item.name)}
            ${
              item.barcode && !compact
                ? `<div style="font-size:8.5px;color:#4b5563;font-family:monospace;" dir="ltr">${escapeHtml(item.barcode)}</div>`
                : ''
            }
          </td>
          <td style="text-align:center;font-family:monospace;">${item.theoreticalQty}</td>
          <td style="text-align:center;font-family:monospace;font-weight:700;">${item.countedQty}</td>
          <td style="text-align:center;font-family:monospace;font-weight:${diffWeight};">${diffStr}</td>
        </tr>
      `;
    })
    .join('');

  const missingPhonesHtml =
    phonesMissing.length > 0
      ? `
      <div style="margin-top:8px;">
        <div style="font-weight:800;font-size:${compact ? '10px' : '11.5px'};margin-bottom:4px;">
          ${isAr ? `هواتف IMEI غير ممسوحة (${phonesMissing.length}):` : `IMEI non scannés (${phonesMissing.length}):`}
        </div>
        ${phonesMissing
          .map(
            (p) =>
              `<div style="font-size:${compact ? '8.5px' : '10px'};border-bottom:1px dotted #d1d5db;padding:2px 0;display:flex;justify-content:space-between;gap:4px;">
                <span>${escapeHtml(p.productName)}</span>
                <span style="font-family:monospace;" dir="ltr">${escapeHtml(p.imei)}</span>
              </div>`
          )
          .join('')}
      </div>
    `
      : '';

  const html = `
    <div dir="${dir}" style="color:#000;background:#fff;">
      ${buildStorePrintHeader(settings, isAr, compact)}

      <div style="text-align:center;font-weight:800;font-size:${compact ? '11.5px' : '15px'};margin-bottom:6px;padding:4px;border:1.5px solid #000;">
        ${isAr ? 'محضر الجرد الفعلي بالباركود' : 'RAPPORT D’INVENTAIRE CODE-BARRES'}
      </div>

      <div style="font-size:${compact ? '9px' : '11px'};line-height:1.45;margin-bottom:6px;">
        <div><strong>${isAr ? 'التاريخ:' : 'Date:'}</strong> <span dir="ltr" style="font-family:monospace;">${escapeHtml(nowStr)}</span></div>
        <div><strong>${isAr ? 'المسؤول:' : 'Opérateur:'}</strong> ${escapeHtml(operatorName)}</div>
        <div><strong>${isAr ? 'السبب / الملاحظة:' : 'Motif:'}</strong> ${escapeHtml(reason || '-')}</div>
      </div>

      <div style="border-top:1px dashed #111827;margin:6px 0;"></div>

      <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px;font-size:${compact ? '9.5px' : '11px'};margin-bottom:6px;">
        <div>${isAr ? 'المخزون النظري:' : 'Théorique:'} <strong style="font-family:monospace;">${totalTheoretical}</strong></div>
        <div>${isAr ? 'المعدود الفعلي:' : 'Compté:'} <strong style="font-family:monospace;">${totalCounted}</strong></div>
        <div>${isAr ? 'الفائض (+):' : 'Surplus (+):'} <strong style="font-family:monospace;">+${surplusUnits}</strong></div>
        <div>${isAr ? 'العجز (-):' : 'Manquant (-):'} <strong style="font-family:monospace;">-${shortageUnits}</strong></div>
        ${
          phoneImeis.length > 0
            ? `<div style="grid-column:span 2;">${isAr ? 'جرد الهواتف (IMEI):' : 'Contrôle IMEI:'} <strong style="font-family:monospace;">${phonesVerified} / ${phoneImeis.length}</strong></div>`
            : ''
        }
        ${
          canViewCostPrice
            ? `<div style="grid-column:span 2;">${isAr ? 'صافي الفارق المالي (التكلفة):' : 'Écart valeur achat:'} <strong style="font-family:monospace;" dir="ltr">${netValueDiff >= 0 ? '+' : ''}${netValueDiff.toFixed(0)} DH</strong></div>`
            : ''
        }
      </div>

      <div style="border-top:1px dashed #111827;margin:6px 0;"></div>

      ${
        visibleItems.length > 0
          ? `
        <table>
          <thead>
            <tr style="border-bottom:1.5px solid #000;background:#f3f4f6;">
              <th style="text-align:${isAr ? 'right' : 'left'};">${isAr ? 'المنتج' : 'Article'}</th>
              <th style="text-align:center;">${isAr ? 'نظري' : 'Théo'}</th>
              <th style="text-align:center;">${isAr ? 'فعلي' : 'Réel'}</th>
              <th style="text-align:center;">${isAr ? 'فرق' : 'Écart'}</th>
            </tr>
          </thead>
          <tbody>
            ${rowsHtml}
          </tbody>
        </table>
      `
          : `<div style="text-align:center;padding:8px;font-size:10.5px;font-weight:700;">${
              isAr ? 'لا توجد فروقات — جميع المنتجات مطابقة 100% ✓' : 'Aucun écart détecté — Stock conforme 100% ✓'
            }</div>`
      }

      ${missingPhonesHtml}

      <div style="border-top:1px dashed #111827;margin:10px 0 6px;"></div>
      <div style="display:flex;justify-content:space-between;font-size:${compact ? '9px' : '10.5px'};margin-top:${isThermal ? '10px' : '18px'};">
        <span>${isAr ? 'توقيع المسؤول:' : 'Signature:'} ____________</span>
        <span>${isAr ? 'الختم:' : 'Cachet:'}</span>
      </div>
    </div>
  `;

  printHtmlContent(html, getPageCssForWidth(paperWidth));
}

/**
 * Print current Stock Catalog Sheet in 58mm, 80mm, or A4.
 */
export async function printStockCatalogReport(params: {
  settings: StoreSettings;
  paperWidth: ReceiptPaperWidth;
  language: 'ar' | 'fr';
  products: Product[];
  canViewCostPrice?: boolean;
}): Promise<void> {
  const { settings, paperWidth, language, products, canViewCostPrice = false } = params;
  const isAr = language === 'ar';
  const dir = isAr ? 'rtl' : 'ltr';
  const compact = paperWidth === '58mm';
  const nowStr = nowMA();

  const totalUnits = products.reduce((acc, p) => acc + Math.max(0, p.quantity || 0), 0);
  const totalCost = products.reduce((acc, p) => acc + (p.purchasePrice || 0) * Math.max(0, p.quantity || 0), 0);
  const totalRetail = products.reduce((acc, p) => acc + (p.retailPrice || 0) * Math.max(0, p.quantity || 0), 0);

  const rowsHtml = products
    .map(
      (p) => `
      <tr style="border-bottom:1px solid #d1d5db;">
        <td style="text-align:${isAr ? 'right' : 'left'};font-weight:700;">
          ${escapeHtml(p.name)}
          ${
            p.barcode && !compact
              ? `<div style="font-size:8.5px;color:#4b5563;font-family:monospace;" dir="ltr">${escapeHtml(p.barcode)}</div>`
              : ''
          }
        </td>
        <td style="text-align:center;font-family:monospace;font-weight:800;">${p.quantity}</td>
        ${
          canViewCostPrice && !compact
            ? `<td style="text-align:center;font-family:monospace;">${(p.purchasePrice || 0).toFixed(0)}</td>`
            : ''
        }
        <td style="text-align:center;font-family:monospace;font-weight:700;">${(p.retailPrice || 0).toFixed(0)}</td>
      </tr>
    `
    )
    .join('');

  const html = `
    <div dir="${dir}" style="color:#000;background:#fff;">
      ${buildStorePrintHeader(settings, isAr, compact)}
      <div style="text-align:center;font-weight:800;font-size:${compact ? '11.5px' : '15px'};margin-bottom:6px;padding:4px;border:1.5px solid #000;">
        ${isAr ? 'لائحة جرد المخزون الحالي' : 'ÉTAT ACTUEL DU STOCK'}
      </div>
      <div style="font-size:${compact ? '9px' : '11px'};margin-bottom:6px;display:flex;justify-content:space-between;flex-wrap:wrap;gap:4px;">
        <span><strong>${isAr ? 'التاريخ:' : 'Date:'}</strong> <span dir="ltr" style="font-family:monospace;">${escapeHtml(nowStr)}</span></span>
        <span><strong>${isAr ? 'الأصناف:' : 'SKU:'}</strong> ${products.length} · <strong>${isAr ? 'القطع:' : 'Unités:'}</strong> ${totalUnits}</span>
      </div>
      ${
        canViewCostPrice
          ? `<div style="font-size:${compact ? '9px' : '10.5px'};margin-bottom:6px;display:flex;justify-content:space-between;padding:4px;background:#f3f4f6;">
              <span>${isAr ? 'قيمة الشراء:' : 'Val. Achat:'} <strong style="font-family:monospace;">${totalCost.toFixed(0)} DH</strong></span>
              <span>${isAr ? 'قيمة البيع:' : 'Val. Vente:'} <strong style="font-family:monospace;">${totalRetail.toFixed(0)} DH</strong></span>
            </div>`
          : ''
      }
      <table>
        <thead>
          <tr style="border-bottom:1.5px solid #000;background:#f3f4f6;">
            <th style="text-align:${isAr ? 'right' : 'left'};">${isAr ? 'المنتج' : 'Article'}</th>
            <th style="text-align:center;">${isAr ? 'الكمية' : 'Qté'}</th>
            ${canViewCostPrice && !compact ? `<th style="text-align:center;">${isAr ? 'الشراء' : 'Achat'}</th>` : ''}
            <th style="text-align:center;">${isAr ? 'البيع' : 'Vente'}</th>
          </tr>
        </thead>
        <tbody>
          ${rowsHtml}
        </tbody>
      </table>
    </div>
  `;

  printHtmlContent(html, getPageCssForWidth(paperWidth));
}

// ---------------------------------------------------------------------------
// Direct USB Thermal ESC/POS Printer Support (Web Serial API — Chrome / Edge)
// Uses monochrome raster bitmap (GS v 0) so Arabic RTL renders crisply on POS printers
// ---------------------------------------------------------------------------

let activeSerialPort: any = null;
let activeSerialLabel = '';

export function isWebSerialSupported(): boolean {
  return typeof navigator !== 'undefined' && 'serial' in navigator;
}

export function getConnectedUsbPrinterLabel(): string | null {
  return activeSerialPort ? activeSerialLabel || 'USB ESC/POS Printer' : null;
}

export async function connectUsbThermalPrinter(baudRate: number = 9600): Promise<{
  success: boolean;
  label?: string;
  error?: string;
}> {
  if (!isWebSerialSupported()) {
    return { success: false, error: 'Web Serial non supporté sur ce navigateur.' };
  }
  try {
    const port = await (navigator as any).serial.requestPort();
    if (!port.readable && !port.writable) {
      await port.open({ baudRate });
    }
    const info = port.getInfo ? port.getInfo() : {};
    const label = info.usbVendorId
      ? `USB Thermal (${Number(info.usbVendorId).toString(16)}:${Number(info.usbProductId || 0).toString(16)})`
      : 'USB ESC/POS Printer';
    activeSerialPort = port;
    activeSerialLabel = label;
    return { success: true, label };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Connexion annulée ou échouée.' };
  }
}

export async function disconnectUsbThermalPrinter(): Promise<void> {
  if (activeSerialPort) {
    try {
      await activeSerialPort.close();
    } catch {}
    activeSerialPort = null;
    activeSerialLabel = '';
  }
}

function canvasToEscPosRaster(canvas: HTMLCanvasElement): Uint8Array {
  const ctx = canvas.getContext('2d');
  if (!ctx) return new Uint8Array(0);

  const width = canvas.width;
  const height = canvas.height;
  const widthBytes = Math.ceil(width / 8);
  const imgData = ctx.getImageData(0, 0, width, height).data;

  // Header: ESC @ (init) + GS v 0 m xL xH yL yH
  const header = [
    0x1b, 0x40, // ESC @
    0x1d, 0x76, 0x30, 0x00, // GS v 0 mode=0
    widthBytes & 0xff,
    (widthBytes >> 8) & 0xff,
    height & 0xff,
    (height >> 8) & 0xff,
  ];

  const rasterBytes = new Uint8Array(header.length + widthBytes * height + 6);
  rasterBytes.set(header, 0);

  let offset = header.length;
  for (let y = 0; y < height; y++) {
    for (let xByte = 0; xByte < widthBytes; xByte++) {
      let byteVal = 0;
      for (let bit = 0; bit < 8; bit++) {
        const x = xByte * 8 + bit;
        if (x < width) {
          const idx = (y * width + x) * 4;
          const r = imgData[idx];
          const g = imgData[idx + 1];
          const b = imgData[idx + 2];
          const a = imgData[idx + 3];
          const lum = 0.299 * r + 0.587 * g + 0.114 * b;
          if (a > 128 && lum < 170) {
            byteVal |= 0x80 >> bit;
          }
        }
      }
      rasterBytes[offset++] = byteVal;
    }
  }

  // Feed 3 lines + Partial cut (GS V 66 0)
  rasterBytes[offset++] = 0x1b;
  rasterBytes[offset++] = 0x64;
  rasterBytes[offset++] = 0x04;
  rasterBytes[offset++] = 0x1d;
  rasterBytes[offset++] = 0x56;
  rasterBytes[offset++] = 0x42;
  rasterBytes[offset++] = 0x00;

  return rasterBytes.slice(0, offset);
}

export async function printTestEscPosSerial(
  settings: StoreSettings,
  paperWidth: '58mm' | '80mm',
  language: 'ar' | 'fr'
): Promise<{ success: boolean; error?: string }> {
  if (!activeSerialPort || !activeSerialPort.writable) {
    const conn = await connectUsbThermalPrinter();
    if (!conn.success) return { success: false, error: conn.error };
  }

  try {
    const widthPx = paperWidth === '58mm' ? 384 : 576;
    const canvas = document.createElement('canvas');
    canvas.width = widthPx;
    canvas.height = 220;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable');

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, widthPx, canvas.height);
    ctx.fillStyle = '#000000';
    ctx.textAlign = 'center';

    const title = settings.storeName?.trim() || (language === 'ar' ? 'متجري' : 'Mon Magasin');
    ctx.font = 'bold 26px Cairo, sans-serif';
    ctx.fillText(title, widthPx / 2, 42);

    ctx.font = 'bold 18px Cairo, sans-serif';
    ctx.fillText(
      language === 'ar' ? `تجربة الطابعة المباشرة (${paperWidth})` : `TEST DIRECT USB (${paperWidth})`,
      widthPx / 2,
      82
    );

    ctx.font = '16px monospace';
    ctx.fillText(nowMA(), widthPx / 2, 118);

    ctx.strokeStyle = '#000000';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(20, 140);
    ctx.lineTo(widthPx - 20, 140);
    ctx.stroke();

    ctx.font = 'bold 18px Cairo, sans-serif';
    ctx.fillText(
      language === 'ar' ? 'الطابعة USB الحرارية جاهزة ✓' : 'Imprimante USB ESC/POS prête ✓',
      widthPx / 2,
      178
    );

    const payload = canvasToEscPosRaster(canvas);
    const writer = activeSerialPort.writable.getWriter();
    try {
      await writer.write(payload);
    } finally {
      writer.releaseLock();
    }
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Erreur écriture port série USB.' };
  }
}
