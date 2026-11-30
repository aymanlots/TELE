import type jsPDF from 'jspdf';
import QRCode from 'qrcode';
import { Sale, StoreSettings, Customer, CustomerPayment, RepairOrder, Product } from '../types';
import { getMoroccoDateString, addMonthsClamped } from './dateUtils';
import { getNetTotal } from '../db';
import { buildRepairTrackingUrl } from './whatsapp';
import {
  generateInstagramQrDataUrl,
  formatInstagramHandle,
  normalizeInstagramUrl,
} from './code128';

function detectPdfImageFormat(dataUrl: string): 'PNG' | 'JPEG' | 'WEBP' {
  const lower = dataUrl.slice(0, 40).toLowerCase();
  if (lower.includes('image/png')) return 'PNG';
  if (lower.includes('image/webp')) return 'WEBP';
  return 'JPEG';
}

function loadImageDimensions(dataUrl: string): Promise<{ width: number; height: number } | null> {
  return new Promise((resolve) => {
    try {
      const img = new Image();
      const timer = setTimeout(() => resolve(null), 1500);
      img.onload = () => {
        clearTimeout(timer);
        if (img.naturalWidth > 0 && img.naturalHeight > 0) {
          resolve({ width: img.naturalWidth, height: img.naturalHeight });
        } else {
          resolve(null);
        }
      };
      img.onerror = () => {
        clearTimeout(timer);
        resolve(null);
      };
      img.src = dataUrl;
    } catch {
      resolve(null);
    }
  });
}

/**
 * Draw store logo strictly inside a fixed top-right box in the PDF header
 * with aspect-ratio containment (object-fit: contain), zero overflow, and zero clipping.
 */
async function drawHeaderLogo(
  doc: jsPDF,
  settings: StoreSettings,
  storeName: string,
  pageWidth: number,
  margin: number,
  headerHeight: number = 38,
  withFallbackEmblem: boolean = true
): Promise<void> {
  const paddingY = 4;
  const paddingRight = 5;
  const maxBoxW = Math.min(30, headerHeight - paddingY * 2);
  const maxBoxH = headerHeight - paddingY * 2;
  const emblemLetter = storeName.charAt(0).toUpperCase() || 'M';

  if (settings.logo) {
    try {
      const dims = await loadImageDimensions(settings.logo);
      let drawW = maxBoxW;
      let drawH = maxBoxH;
      if (dims && dims.width > 0 && dims.height > 0) {
        const scale = Math.min(maxBoxW / dims.width, maxBoxH / dims.height);
        drawW = Math.max(4, dims.width * scale);
        drawH = Math.max(4, dims.height * scale);
      }
      const drawX = pageWidth - margin - paddingRight - drawW;
      const drawY = margin + (headerHeight - drawH) / 2;
      doc.addImage(settings.logo, detectPdfImageFormat(settings.logo), drawX, drawY, drawW, drawH);
      return;
    } catch {
      // Fall back to emblem below
    }
  }

  if (withFallbackEmblem) {
    const emblemX = pageWidth - margin - paddingRight - 32;
    const emblemY = margin + (headerHeight - 32) / 2;
    drawEmblem(doc, emblemX, emblemY, emblemLetter);
  }
}

/**
 * Draw a clean, centered Instagram QR block at the bottom of Bon de Vente & Bon de Garantie PDFs.
 * Does nothing when Instagram link is empty.
 */
async function drawInstagramQrFooterBlock(
  doc: jsPDF,
  settings: StoreSettings,
  pageWidth: number,
  pageHeight: number,
  margin: number,
  contentBottomY: number
): Promise<void> {
  const normalizedUrl = normalizeInstagramUrl(settings.instagramUrl);
  if (!normalizedUrl) return;

  const qrDataUrl = await generateInstagramQrDataUrl(normalizedUrl, 340);
  if (!qrDataUrl) return;

  const handle = formatInstagramHandle(settings.instagramHandle, normalizedUrl);
  const qrSize = 21;
  const cardW = 42;
  const cardH = handle ? 30 : 26;
  const footerBandTop = pageHeight - margin - 8;

  let blockY = Math.max(contentBottomY + 4, footerBandTop - cardH - 3);
  if (contentBottomY + 4 + cardH > footerBandTop - 2) {
    doc.addPage();
    doc.setDrawColor(229, 231, 235);
    doc.setLineWidth(0.4);
    doc.rect(margin, margin, pageWidth - margin * 2, pageHeight - margin * 2);
    blockY = footerBandTop - cardH - 6;
  }

  const centerX = pageWidth / 2;
  const cardX = centerX - cardW / 2;

  doc.setFillColor(255, 255, 255);
  doc.setDrawColor(229, 231, 235);
  doc.setLineWidth(0.3);
  doc.roundedRect(cardX, blockY, cardW, cardH, 2, 2, 'FD');

  const qrX = centerX - qrSize / 2;
  const qrY = blockY + 2.2;
  doc.addImage(qrDataUrl, 'PNG', qrX, qrY, qrSize, qrSize);

  if (handle) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(17, 24, 39);
    doc.text(handle, centerX, qrY + qrSize + 4.5, { align: 'center' });
  }
}

async function loadPdfLibs() {
  const [{ default: jsPDFCtor }, { default: autoTable }] = await Promise.all([
    import('jspdf'),
    import('jspdf-autotable'),
  ]);
  return { jsPDF: jsPDFCtor, autoTable };
}

/**
 * Check if text contains Arabic characters
 */
function containsArabic(text: string): boolean {
  return /[\u0600-\u06FF]/.test(text);
}

/**
 * Normalize common Unicode punctuation into WinAnsi-safe Latin characters for jsPDF helvetica.
 */
function normalizeLatinForPdf(text: string): string {
  return (text || '')
    .replace(/[\u2018\u2019\u201A\u2039\u203A]/g, "'")
    .replace(/[\u201C\u201D\u201E\u00AB\u00BB]/g, '"')
    .replace(/[\u2013\u2014\u2212]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/\u00A0/g, ' ')
    .replace(/\u00D7/g, 'x');
}

/**
 * True if string contains Arabic or any non-Latin-1 character that jsPDF's built-in helvetica would garble (e.g. "pUpZp...").
 */
function needsUnicodeCanvasRender(text: string): boolean {
  if (!text) return false;
  if (containsArabic(text)) return true;
  const normalized = normalizeLatinForPdf(text);
  return /[^\u0020-\u00FF]/.test(normalized);
}

/**
 * Render any text containing Arabic into high-resolution canvas image
 * to guarantee 100% offline correct cursive ligature shaping and RTL without font loading issues.
 */
function renderArabicTextToDataUrl(
  text: string,
  fontSize: number = 24,
  color: string = '#1E1E24',
  bold: boolean = false
): { dataUrl: string; widthMm: number; heightMm: number } {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return { dataUrl: '', widthMm: 0, heightMm: 0 };
  }

  const fontStyle = bold ? 'bold' : 'normal';
  ctx.font = `${fontStyle} ${fontSize}px "Cairo", system-ui, sans-serif`;
  ctx.direction = 'rtl';

  const metrics = ctx.measureText(text);
  const textWidth = Math.ceil(metrics.width) + 20;
  const textHeight = Math.ceil(fontSize * 1.5) + 10;

  canvas.width = textWidth * 2; // retina scaling
  canvas.height = textHeight * 2;

  ctx.scale(2, 2);
  ctx.font = `${fontStyle} ${fontSize}px "Cairo", system-ui, sans-serif`;
  ctx.direction = 'rtl';
  ctx.textAlign = 'right';
  ctx.fillStyle = color;
  ctx.textBaseline = 'middle';
  ctx.fillText(text, textWidth - 10, textHeight / 2);

  // Conversion: 1 px ≈ 0.264583 mm
  const widthMm = (textWidth * 0.264583);
  const heightMm = (textHeight * 0.264583);

  return {
    dataUrl: canvas.toDataURL('image/png'),
    widthMm,
    heightMm,
  };
}

/**
 * Render arbitrary Unicode / Arabic / mixed product designation into a high-DPI PNG sized to fit a PDF table cell.
 */
function renderCellTextToDataUrl(
  text: string,
  maxWidthMm: number,
  fontSizePx: number = 22,
  color: string = '#1F2937',
  bold: boolean = false
): { dataUrl: string; widthMm: number; heightMm: number } {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return { dataUrl: '', widthMm: 0, heightMm: 0 };
  }

  const isRtl = containsArabic(text);
  const fontStyle = bold ? 'bold' : 'normal';
  const fontFamily = '"Cairo", system-ui, -apple-system, sans-serif';
  // Render at ~2.6px per mm target scale
  const pxPerMm = 2.6;
  const maxWidthPx = Math.max(80, Math.floor(maxWidthMm * pxPerMm));

  ctx.font = `${fontStyle} ${fontSizePx}px ${fontFamily}`;
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let currentLine = '';

  for (const word of words) {
    const candidate = currentLine ? `${currentLine} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidthPx - 8) {
      currentLine = candidate;
    } else {
      if (currentLine) lines.push(currentLine);
      currentLine = word;
    }
  }
  if (currentLine) lines.push(currentLine);
  if (lines.length === 0) lines.push(text);

  const lineHeightPx = Math.ceil(fontSizePx * 1.42);
  const measuredWidths = lines.map((l) => Math.ceil(ctx.measureText(l).width));
  const contentWidthPx = Math.min(maxWidthPx, Math.max(...measuredWidths, 40) + 12);
  const contentHeightPx = lines.length * lineHeightPx + 6;

  canvas.width = contentWidthPx * 2;
  canvas.height = contentHeightPx * 2;

  ctx.scale(2, 2);
  ctx.font = `${fontStyle} ${fontSizePx}px ${fontFamily}`;
  ctx.direction = isRtl ? 'rtl' : 'ltr';
  ctx.textAlign = isRtl ? 'right' : 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = color;

  lines.forEach((line, idx) => {
    const y = 3 + idx * lineHeightPx + lineHeightPx / 2;
    const x = isRtl ? contentWidthPx - 6 : 6;
    ctx.fillText(line, x, y);
  });

  return {
    dataUrl: canvas.toDataURL('image/png'),
    widthMm: contentWidthPx / pxPerMm,
    heightMm: contentHeightPx / pxPerMm,
  };
}

/**
 * Generate a luxury A4 Bon de Vente PDF
 */
export async function generateBonPDF(sale: Sale, settings: StoreSettings, action: 'save' | 'print' = 'save'): Promise<void> {
  const { jsPDF, autoTable } = await loadPdfLibs();
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
  });

  const pageWidth = 210;
  const pageHeight = 297;
  const margin = 12;
  const contentWidth = pageWidth - margin * 2;

  // 1. Clean Thin Grey Border (Ink Saver)
  doc.setDrawColor(229, 231, 235); // #E5E7EB
  doc.setLineWidth(0.4);
  doc.rect(margin, margin, contentWidth, pageHeight - margin * 2);

  // 2. Modern White Header Top Bar (Clean White Background + 2px-style Black Bottom Line)
  const headerHeight = 38;
  doc.setFillColor(255, 255, 255); // Pure white background
  doc.rect(margin + 0.3, margin + 0.3, contentWidth - 0.6, headerHeight - 0.3, 'F');

  // Solid black bottom separator line under header
  doc.setDrawColor(0, 0, 0);
  doc.setLineWidth(0.7);
  doc.line(margin, margin + headerHeight, margin + contentWidth, margin + headerHeight);

  // Store Brand / Name (Large, Bold, Black)
  const fallbackStoreName = settings.language === 'ar' ? 'متجري' : 'Mon Magasin';
  const storeName = settings.storeName?.trim() || fallbackStoreName;
  if (containsArabic(storeName)) {
    const rendered = renderArabicTextToDataUrl(storeName, 36, '#000000', true);
    doc.addImage(rendered.dataUrl, 'PNG', margin + 6, margin + 3.5, rendered.widthMm * 0.78, rendered.heightMm * 0.78);
  } else {
    doc.setTextColor(0, 0, 0);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(23);
    doc.text(storeName.toUpperCase(), margin + 6, margin + 12.5);
  }

  // Petit trait doré / noir sous le nom du magasin
  doc.setFillColor(212, 175, 55); // Gold #D4AF37
  doc.rect(margin + 6, margin + 15, 16, 1, 'F');
  doc.setFillColor(17, 24, 39); // Black #111827
  doc.rect(margin + 22, margin + 15, 9, 1, 'F');

  // Store Subtitle & Details (small clean text below accent line)
  doc.setTextColor(55, 65, 81);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  let infoY = margin + 21;
  const sub = settings.storeSubtitle?.trim();
  if (sub) {
    if (containsArabic(sub)) {
      const renderedSub = renderArabicTextToDataUrl(sub, 16, '#374151', false);
      doc.addImage(renderedSub.dataUrl, 'PNG', margin + 6, infoY - 3.5, renderedSub.widthMm * 0.42, renderedSub.heightMm * 0.42);
    } else {
      doc.text(normalizeLatinForPdf(sub), margin + 6, infoY);
    }
    infoY += 5;
  }

  const contactParts: string[] = [];
  if (settings.address?.trim()) contactParts.push(settings.address.trim());
  if (settings.phone?.trim()) contactParts.push(`Tél: ${settings.phone.trim()}`);
  const contactText = contactParts.join('  |  ');
  if (contactText) {
    if (containsArabic(contactText)) {
      const renderedContact = renderArabicTextToDataUrl(contactText, 16, '#374151', false);
      doc.addImage(renderedContact.dataUrl, 'PNG', margin + 6, infoY - 3.5, renderedContact.widthMm * 0.4, renderedContact.heightMm * 0.4);
    } else {
      doc.text(normalizeLatinForPdf(contactText), margin + 6, infoY);
    }
    infoY += 5;
  }

  if (settings.ice || settings.rc) {
    doc.setFontSize(7.5);
    doc.setTextColor(75, 85, 99);
    const legalText = `ICE: ${settings.ice || 'N/A'}  -  RC: ${settings.rc || 'N/A'}`;
    doc.text(legalText, margin + 6, Math.min(infoY, margin + 35));
  }

  // Right side of Header: Logo in clean square frame (26x26mm, object-fit contain, zero distortion/clipping)
  const frameSize = 26;
  const frameX = pageWidth - margin - 6 - frameSize;
  const frameY = margin + (headerHeight - frameSize) / 2;
  if (settings.logo) {
    doc.setFillColor(255, 255, 255);
    doc.setDrawColor(229, 231, 235);
    doc.setLineWidth(0.3);
    doc.roundedRect(frameX, frameY, frameSize, frameSize, 1.5, 1.5, 'FD');
    try {
      const dims = await loadImageDimensions(settings.logo);
      const innerMax = frameSize - 3;
      let drawW = innerMax;
      let drawH = innerMax;
      if (dims && dims.width > 0 && dims.height > 0) {
        const scale = Math.min(innerMax / dims.width, innerMax / dims.height);
        drawW = Math.max(4, dims.width * scale);
        drawH = Math.max(4, dims.height * scale);
      }
      const drawX = frameX + (frameSize - drawW) / 2;
      const drawY = frameY + (frameSize - drawH) / 2;
      doc.addImage(settings.logo, detectPdfImageFormat(settings.logo), drawX, drawY, drawW, drawH);
    } catch {
      drawEmblem(doc, frameX - 3, frameY - 3, storeName.charAt(0).toUpperCase() || 'M');
    }
  } else {
    drawEmblem(doc, frameX - 3, frameY - 3, storeName.charAt(0).toUpperCase() || 'M');
  }

  // 3. Document Details Strip (2 clean rows, left & right aligned, zero overlap)
  let currentY = margin + 44;

  doc.setFillColor(249, 250, 251);
  doc.roundedRect(margin, currentY, contentWidth, 18, 1.5, 1.5, 'F');
  doc.setDrawColor(229, 231, 235);
  doc.setLineWidth(0.3);
  doc.roundedRect(margin, currentY, contentWidth, 18, 1.5, 1.5, 'S');

  const paymentLabels: Record<string, string> = {
    cash: 'Espèces (Comptant)',
    credit: 'À Crédit',
    installment: 'Facilité (Échéances)',
  };
  const modeLabel = paymentLabels[sale.paymentType] || 'Espèces';
  const statusLabel =
    sale.status === 'returned'
      ? 'RETOURNÉ'
      : sale.status === 'partially_returned'
      ? 'PARTIELLEMENT RETOURNÉ'
      : 'VALIDÉ';

  const isProvisionalBon = sale.bonNumber?.startsWith('G-L-');
  const bonLineText = `BON DE VENTE N° : ${sale.bonNumber}${isProvisionalBon ? ' (PROVISOIRE)' : ''}`;
  const modeLineText = `Règlement : ${modeLabel}`;
  const dateLineText = `Date d'émission : ${sale.date}`;
  const statusLineText = `Statut : ${statusLabel}`;

  const leftTextX = margin + 5;
  const rightTextX = pageWidth - margin - 5;

  // Ligne 1 : À gauche BON DE VENTE N° | À droite Règlement
  doc.setFont('helvetica', 'bold');
  let bonFontSize = 11;
  doc.setFontSize(bonFontSize);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  const modeW = doc.getTextWidth(modeLineText);
  const maxLeftWidth = contentWidth - 10 - modeW - 10;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(bonFontSize);
  while (bonFontSize > 8 && doc.getTextWidth(bonLineText) > maxLeftWidth) {
    bonFontSize -= 0.5;
    doc.setFontSize(bonFontSize);
  }
  doc.setTextColor(17, 24, 39);
  doc.text(bonLineText, leftTextX, currentY + 7);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(55, 65, 81);
  doc.text(modeLineText, rightTextX, currentY + 7, { align: 'right' });

  // Ligne 2 : À gauche Date d'émission | À droite Statut
  doc.setTextColor(75, 85, 99);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.text(dateLineText, leftTextX, currentY + 14.2);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(sale.status === 'returned' ? 185 : 22, sale.status === 'returned' ? 28 : 101, sale.status === 'returned' ? 28 : 52);
  doc.text(statusLineText, rightTextX, currentY + 14.2, { align: 'right' });

  // 4. Client Information Box
  currentY += 23;
  doc.setFillColor(249, 250, 251);
  doc.roundedRect(margin, currentY, contentWidth, 18, 1.5, 1.5, 'F');
  doc.setDrawColor(229, 231, 235);
  doc.roundedRect(margin, currentY, contentWidth, 18, 1.5, 1.5, 'S');

  doc.setFont('helvetica', 'bold');
  doc.setTextColor(17, 24, 39);
  doc.setFontSize(9);
  doc.text('CLIENT :', margin + 5, currentY + 6);

  // Customer name
  const custName = sale.customerName || 'Client Comptoir';
  if (needsUnicodeCanvasRender(custName)) {
    const rendered = renderArabicTextToDataUrl(custName, 20, '#111827', true);
    doc.addImage(rendered.dataUrl, 'PNG', margin + 25, currentY + 1, rendered.widthMm * 0.6, rendered.heightMm * 0.6);
  } else {
    doc.setFont('helvetica', 'bold');
    doc.text(normalizeLatinForPdf(custName), margin + 25, currentY + 6);
  }

  doc.setFont('helvetica', 'normal');
  doc.setTextColor(75, 85, 99);
  doc.setFontSize(8.5);
  if (sale.customerPhone) {
    doc.text(`Téléphone : ${normalizeLatinForPdf(sale.customerPhone)}`, margin + 5, currentY + 13);
  } else {
    doc.text(`Vente directe au comptoir`, margin + 5, currentY + 13);
  }

  // 5. Items Table with jsPDF AutoTable (Unicode/Arabic-safe designation rendering)
  currentY += 24;

  const renderedBonItemCells: Record<number, { dataUrl: string; widthMm: number; heightMm: number }> = {};

  const tableRows = sale.items.map((item, idx) => {
    const imeiDisplay = item.imei
      ? `IMEI: ${normalizeLatinForPdf(item.imei)}`
      : item.category === 'phone'
      ? 'IMEI standard'
      : '-';
    const typeTag = item.type === 'wholesale' ? ' (Gros)' : '';
    const returnedTag = item.isReturned ? ' [RETOURNÉ]' : '';
    const rawDesignation = `${item.name || ''}${typeTag}${returnedTag}`.trim() || '-';
    const lineTotal = item.quantity * item.price;

    let designationCell: string = normalizeLatinForPdf(rawDesignation);
    if (needsUnicodeCanvasRender(rawDesignation)) {
      renderedBonItemCells[idx] = renderCellTextToDataUrl(rawDesignation, 65, 22, '#1F2937', false);
      designationCell = '';
    }

    return [
      `${idx + 1}`,
      designationCell,
      imeiDisplay,
      `${item.quantity}`,
      `${item.price.toFixed(2)} DH`,
      `${lineTotal.toFixed(2)} DH`,
    ];
  });

  autoTable(doc, {
    startY: currentY,
    margin: { left: margin, right: margin },
    head: [['#', 'Désignation Produit', 'IMEI / Réf', 'Qté', 'Prix Unit.', 'Total']],
    body: tableRows,
    theme: 'grid',
    headStyles: {
      fillColor: [243, 244, 246],
      textColor: [17, 24, 39],
      fontStyle: 'bold',
      fontSize: 8.5,
      halign: 'left',
    },
    columnStyles: {
      0: { cellWidth: 8, halign: 'center' },
      1: { cellWidth: 70 },
      2: { cellWidth: 46, font: 'courier' },
      3: { cellWidth: 14, halign: 'center' },
      4: { cellWidth: 24, halign: 'right' },
      5: { cellWidth: 24, halign: 'right', fontStyle: 'bold' },
    },
    styles: {
      fontSize: 8,
      cellPadding: 2.5,
      textColor: [31, 41, 55],
      lineColor: [229, 231, 235],
      lineWidth: 0.2,
    },
    alternateRowStyles: {
      fillColor: [255, 255, 255],
    },
    didParseCell: (data) => {
      if (data.section === 'body' && data.column.index === 1) {
        const rendered = renderedBonItemCells[data.row.index];
        if (rendered) {
          data.cell.styles.minCellHeight = Math.max(data.cell.styles.minCellHeight || 0, rendered.heightMm + 3.5);
        }
      }
    },
    didDrawCell: (data) => {
      if (data.section === 'body' && data.column.index === 1) {
        const rendered = renderedBonItemCells[data.row.index];
        if (rendered && rendered.dataUrl) {
          const maxW = Math.max(10, data.cell.width - 4);
          const drawW = Math.min(maxW, rendered.widthMm);
          const drawH = rendered.heightMm * (drawW / rendered.widthMm);
          const drawX = data.cell.x + 2;
          const drawY = data.cell.y + Math.max(1.5, (data.cell.height - drawH) / 2);
          doc.addImage(rendered.dataUrl, 'PNG', drawX, drawY, drawW, drawH);
        }
      }
    },
  });

  // Get final Y from autoTable
  const autoTableDoc = doc as unknown as { lastAutoTable: { finalY: number } };
  currentY = autoTableDoc.lastAutoTable.finalY + 6;

  // 6. Totals Box & Order Terms (Warranty moved to dedicated certificate)
  const totalsBoxWidth = 84;
  const totalsBoxX = pageWidth - margin - totalsBoxWidth;
  const hasDiscount = Boolean(sale.discountAmount && sale.discountAmount > 0);
  const netTotal = getNetTotal(sale);
  const returnedSum = Math.max(0, Math.round(((sale.totalAmount ?? 0) - netTotal) * 100) / 100);
  const hasReturns = returnedSum > 0;
  const totalsBoxHeight = (hasDiscount ? 42 : 32) + (hasReturns ? 6 : 0);

  // Totals Summary Box
  doc.setFillColor(248, 248, 250);
  doc.roundedRect(totalsBoxX, currentY, totalsBoxWidth, totalsBoxHeight, 1.5, 1.5, 'F');
  doc.setDrawColor(212, 175, 55);
  doc.setLineWidth(0.5);
  doc.roundedRect(totalsBoxX, currentY, totalsBoxWidth, totalsBoxHeight, 1.5, 1.5, 'S');

  let boxY = currentY + 6;

  // If discount, show Subtotal first
  if (hasDiscount) {
    const rawSubtotal = sale.subtotal ?? (sale.totalAmount + (sale.discountAmount || 0));
    doc.setTextColor(90, 90, 95);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.text('SOUS-TOTAL :', totalsBoxX + 5, boxY);
    doc.setFont('helvetica', 'bold');
    doc.text(`${rawSubtotal.toFixed(2)} DH`, totalsBoxX + totalsBoxWidth - 5, boxY, { align: 'right' });
    boxY += 6;

    // Remise
    const discountTag = sale.discountType === 'percent' && sale.discountValue ? ` (${sale.discountValue}%)` : '';
    doc.setTextColor(200, 30, 30);
    doc.setFont('helvetica', 'normal');
    doc.text(`REMISE ACCORDÉE${discountTag} :`, totalsBoxX + 5, boxY);
    doc.setFont('helvetica', 'bold');
    doc.text(`- ${(sale.discountAmount || 0).toFixed(2)} DH`, totalsBoxX + totalsBoxWidth - 5, boxY, { align: 'right' });
    boxY += 7;

    // Divider
    doc.setDrawColor(220, 220, 225);
    doc.line(totalsBoxX + 4, boxY - 2, totalsBoxX + totalsBoxWidth - 4, boxY - 2);
  }

  if (hasReturns) {
    doc.setTextColor(200, 30, 30);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.text('RETOURS ENREGISTRÉS :', totalsBoxX + 5, boxY);
    doc.setFont('helvetica', 'bold');
    doc.text(`- ${returnedSum.toFixed(2)} DH`, totalsBoxX + totalsBoxWidth - 5, boxY, { align: 'right' });
    boxY += 6;
  }

  // Total Net / Global
  doc.setTextColor(30, 30, 35);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.text(hasDiscount || hasReturns ? 'TOTAL NET :' : 'TOTAL GLOBAL :', totalsBoxX + 5, boxY + 1);
  doc.setFont('helvetica', 'bold');
  doc.text(`${netTotal.toFixed(2)} DH`, totalsBoxX + totalsBoxWidth - 5, boxY + 1, { align: 'right' });
  boxY += 8;

  // Montant Versé
  doc.setFont('helvetica', 'normal');
  doc.text('MONTANT VERSÉ :', totalsBoxX + 5, boxY);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(22, 130, 60);
  doc.text(`${sale.paidAmount.toFixed(2)} DH`, totalsBoxX + totalsBoxWidth - 5, boxY, { align: 'right' });
  boxY += 5;

  // Divider inside totals
  doc.setDrawColor(220, 220, 225);
  doc.line(totalsBoxX + 4, boxY, totalsBoxX + totalsBoxWidth - 4, boxY);
  boxY += 5;

  // Reste Dû / Solde
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  if (sale.remainingAmount > 0) {
    doc.setTextColor(200, 30, 30);
    doc.text('RESTE DÛ (CRÉDIT) :', totalsBoxX + 5, boxY);
    doc.text(`${sale.remainingAmount.toFixed(2)} DH`, totalsBoxX + totalsBoxWidth - 5, boxY, { align: 'right' });
  } else {
    doc.setTextColor(22, 130, 60);
    doc.text('SOLDE :', totalsBoxX + 5, boxY);
    doc.text('RÉGLÉ 100% (0.00 DH)', totalsBoxX + totalsBoxWidth - 5, boxY, { align: 'right' });
  }

  // Left Box: Règlement & Conditions Commerciales (replaces old embedded warranty box)
  const leftBoxWidth = contentWidth - totalsBoxWidth - 6;
  doc.setFillColor(250, 250, 252);
  doc.roundedRect(margin, currentY, leftBoxWidth, totalsBoxHeight, 1.5, 1.5, 'F');
  doc.setDrawColor(220, 220, 225);
  doc.setLineWidth(0.3);
  doc.roundedRect(margin, currentY, leftBoxWidth, totalsBoxHeight, 1.5, 1.5, 'S');

  doc.setTextColor(30, 30, 35);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.text('RÈGLEMENT & CONDITIONS DE VENTE :', margin + 5, currentY + 6);

  doc.setFont('helvetica', 'normal');
  doc.setTextColor(70, 70, 75);
  doc.setFontSize(7.5);
  const paymentModeLabels: Record<string, string> = {
    cash: 'Au comptant (Espèces)',
    credit: 'À crédit (Compte client)',
    installment: 'Facilité de paiement',
  };
  const paymentStr = paymentModeLabels[sale.paymentType] || sale.paymentType;
  doc.text(`• Mode de règlement : ${paymentStr}`, margin + 5, currentY + 12);
  if (sale.notes) {
    doc.text(`• Note de vente : ${sale.notes.substring(0, 70)}`, margin + 5, currentY + 17);
  } else {
    doc.text(`• Marchandises vérifiées et délivrées en bon état de fonctionnement.`, margin + 5, currentY + 17);
  }
  doc.text(`• Les retours d'articles ne sont autorisés que sur présentation du bon original.`, margin + 5, currentY + 22);
  if (hasDiscount) {
    doc.text(`• Remise spéciale accordée sur la présente transaction commerciale.`, margin + 5, currentY + 27);
  }

  // 7. Signatures Area
  currentY += totalsBoxHeight + 8;
  const sigBoxWidth = (contentWidth - 10) / 2;

  // Signature Client
  doc.setDrawColor(210, 210, 215);
  doc.setLineWidth(0.3);
  doc.rect(margin, currentY, sigBoxWidth, 22);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.setTextColor(80, 80, 85);
  doc.text('Signature du Client (Mention "Bon pour accord")', margin + 4, currentY + 5);

  // Cachet Magasin
  doc.rect(margin + sigBoxWidth + 10, currentY, sigBoxWidth, 22);
  doc.text('Cachet & Signature du Magasin', margin + sigBoxWidth + 14, currentY + 5);

  // 7b. Automatic Instagram QR Code (centered at bottom if configured)
  await drawInstagramQrFooterBlock(doc, settings, pageWidth, pageHeight, margin, currentY + 22);

  // 8. Footer Band (Clean Latin text + crisp Arabic canvas image to prevent mojibake glyphs)
  doc.setFillColor(30, 30, 36);
  doc.rect(margin, pageHeight - margin - 8, contentWidth, 8, 'F');

  const rawBrand = settings.storeName?.trim() || 'GOLDEN SHOP';
  const cleanBrand = rawBrand.replace(/[\u0600-\u06FF]/g, '').trim() || 'GOLDEN SHOP';

  doc.setTextColor(212, 175, 55);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.text(
    `MERCI POUR VOTRE CONFIANCE  •  ${cleanBrand.toUpperCase()}`,
    margin + 6,
    pageHeight - margin - 2.8
  );

  const arabicFooter = renderArabicTextToDataUrl('شكراً لثقتكم بنا', 20, '#D4AF37', true);
  if (arabicFooter.dataUrl) {
    const imgW = arabicFooter.widthMm * 0.45;
    const imgH = arabicFooter.heightMm * 0.45;
    doc.addImage(
      arabicFooter.dataUrl,
      'PNG',
      pageWidth - margin - imgW - 6,
      pageHeight - margin - 6.5,
      imgW,
      imgH
    );
  }


  // Output
  if (action === 'print') {
    doc.autoPrint();
    const blobUrl = String(doc.output('bloburl'));
    const printFrame = document.createElement('iframe');
    printFrame.style.position = 'fixed';
    printFrame.style.right = '0';
    printFrame.style.bottom = '0';
    printFrame.style.width = '0';
    printFrame.style.height = '0';
    printFrame.style.border = '0';
    printFrame.src = blobUrl;
    document.body.appendChild(printFrame);
    setTimeout(() => {
      try {
        printFrame.contentWindow?.focus();
        printFrame.contentWindow?.print();
      } catch {
        doc.save(`Bon_${sale.bonNumber}_${sale.date}.pdf`);
      }
    }, 600);
  } else {
    doc.save(`Bon_${sale.bonNumber}_${sale.date}.pdf`);
  }
}

/**
 * Generate a separate Luxury A4 Warranty Certificate PDF (Ink Saver / Pure White)
 */
export async function generateWarrantyPDF(
  sale: Sale,
  settings: StoreSettings,
  action: 'save' | 'print' = 'save'
): Promise<void> {
  const { jsPDF, autoTable } = await loadPdfLibs();
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
  });

  const pageWidth = 210;
  const pageHeight = 297;
  const margin = 12;
  const contentWidth = pageWidth - margin * 2;

  // 1. Thin Grey Outer Border (Ink Saver)
  doc.setDrawColor(229, 231, 235); // #E5E7EB
  doc.setLineWidth(0.4);
  doc.rect(margin, margin, contentWidth, pageHeight - margin * 2);

  // 2. Header Top Bar (Light Tint / Pure White)
  doc.setFillColor(249, 250, 251); // #F9FAFB
  doc.roundedRect(margin, margin, contentWidth, 38, 2, 2, 'F');
  doc.setDrawColor(229, 231, 235);
  doc.setLineWidth(0.4);
  doc.roundedRect(margin, margin, contentWidth, 38, 2, 2, 'S');

  // Separator line under header
  doc.setDrawColor(209, 213, 219); // #D1D5DB
  doc.setLineWidth(0.3);
  doc.line(margin, margin + 38, margin + contentWidth, margin + 38);

  // Store Brand / Name
  const fallbackStoreName = settings.language === 'ar' ? 'متجري' : 'Mon Magasin';
  const storeName = settings.storeName?.trim() || fallbackStoreName;
  if (containsArabic(storeName)) {
    const rendered = renderArabicTextToDataUrl(storeName, 30, '#111827', true);
    doc.addImage(rendered.dataUrl, 'PNG', margin + 6, margin + 4, rendered.widthMm * 0.72, rendered.heightMm * 0.72);
  } else {
    doc.setTextColor(17, 24, 39);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(18);
    doc.text(storeName.toUpperCase(), margin + 6, margin + 12);
  }

  // Store Subtitle & Details
  doc.setTextColor(75, 85, 99);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  const contactParts: string[] = [];
  if (settings.address?.trim()) contactParts.push(settings.address.trim());
  if (settings.phone?.trim()) contactParts.push(`Tél: ${settings.phone.trim()}`);
  const contactText = contactParts.join('  |  ');
  if (contactText) {
    if (containsArabic(contactText)) {
      const renderedContact = renderArabicTextToDataUrl(contactText, 16, '#4B5563', false);
      doc.addImage(renderedContact.dataUrl, 'PNG', margin + 6, margin + 20, renderedContact.widthMm * 0.4, renderedContact.heightMm * 0.4);
    } else {
      doc.text(contactText, margin + 6, margin + 24);
    }
  }

  if (settings.ice || settings.rc) {
    const legalText = `ICE: ${settings.ice || 'N/A'}  -  RC: ${settings.rc || 'N/A'}`;
    doc.text(legalText, margin + 6, margin + 30);
  }

  // Right side of Header: Logo or Store Emblem (strictly contained inside header frame)
  await drawHeaderLogo(doc, settings, storeName, pageWidth, margin, 38, true);

  // 3. Document Title Banner
  let currentY = margin + 44;
  doc.setFillColor(249, 250, 251);
  doc.roundedRect(margin, currentY, contentWidth, 18, 1.5, 1.5, 'F');
  doc.setDrawColor(229, 231, 235);
  doc.setLineWidth(0.4);
  doc.roundedRect(margin, currentY, contentWidth, 18, 1.5, 1.5, 'S');

  doc.setTextColor(17, 24, 39);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.text('CERTIFICAT DE GARANTIE COMMERCIALE', margin + 6, currentY + 8);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(107, 114, 128);
  doc.text('DOCUMENT OFFICIEL DE SERVICE APRÈS-VENTE (SAV)', margin + 6, currentY + 14);

  // Right side of Banner: Bon Number & Date
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(17, 24, 39);
  doc.text(`Réf Bon : ${sale.bonNumber}`, pageWidth - margin - 6, currentY + 8, { align: 'right' });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(75, 85, 99);
  doc.text(`Date d'émission : ${sale.date}`, pageWidth - margin - 6, currentY + 14, { align: 'right' });

  // 4. Client & Dates Information Box
  currentY += 22;
  doc.setFillColor(249, 250, 251);
  doc.roundedRect(margin, currentY, contentWidth, 22, 1.5, 1.5, 'F');
  doc.setDrawColor(229, 231, 235);
  doc.setLineWidth(0.3);
  doc.roundedRect(margin, currentY, contentWidth, 22, 1.5, 1.5, 'S');

  // Customer block
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(17, 24, 39);
  doc.setFontSize(9);
  doc.text('BÉNÉFICIAIRE DE LA GARANTIE :', margin + 6, currentY + 6);

  const custName = sale.customerName || 'Client Comptoir';
  if (containsArabic(custName)) {
    const rendered = renderArabicTextToDataUrl(custName, 20, '#111827', true);
    doc.addImage(rendered.dataUrl, 'PNG', margin + 6, currentY + 8, rendered.widthMm * 0.5, rendered.heightMm * 0.5);
  } else {
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(17, 24, 39);
    doc.text(custName, margin + 6, currentY + 13);
  }

  doc.setFont('helvetica', 'normal');
  doc.setTextColor(75, 85, 99);
  doc.setFontSize(8);
  doc.text(`Tél : ${sale.customerPhone || 'Non renseigné'}`, margin + 6, currentY + 18);

  // Warranty duration & validity dates on the right
  const months = Math.max(1, sale.warrantyMonths || 12);
  const endStr = addMonthsClamped(sale.date, months);

  const colRightX = pageWidth - margin - 75;
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(17, 24, 39);
  doc.setFontSize(9);
  doc.text('DURÉE & PÉRIODE DE VALIDITÉ :', colRightX, currentY + 6);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(22, 101, 52);
  doc.text(`Durée accordée : ${months} MOIS`, colRightX, currentY + 12);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(75, 85, 99);
  doc.text(`Du ${sale.date} au ${endStr} inclus`, colRightX, currentY + 18);

  // 5. Covered Items Table (Unicode/Arabic-safe product rendering)
  currentY += 26;
  const warrantyItems = sale.items.filter((it) => !it.isReturned);
  const renderedWarrantyItemCells: Record<number, { dataUrl: string; widthMm: number; heightMm: number }> = {};

  const tableRows = warrantyItems.map((item, idx) => {
    const imeiDisplay = item.imei ? normalizeLatinForPdf(item.imei) : (item.category === 'phone' ? 'IMEI standard' : 'N/A');
    const rawName = (item.name || '').trim() || '-';
    let displayCell = normalizeLatinForPdf(rawName);
    if (needsUnicodeCanvasRender(rawName)) {
      renderedWarrantyItemCells[idx] = renderCellTextToDataUrl(rawName, 65, 28, '#1F2937', false);
      displayCell = '';
    }
    return [
      `${idx + 1}`,
      displayCell,
      imeiDisplay,
      `${months} mois`,
      sale.date,
      endStr,
    ];
  });

  autoTable(doc, {
    startY: currentY,
    margin: { left: margin, right: margin },
    head: [['#', 'Appareil / Désignation Produit', 'Numéro IMEI / Série', 'Garantie', 'Prise d\'effet', 'Date Expiration']],
    body: tableRows,
    theme: 'grid',
    headStyles: {
      fillColor: [243, 244, 246],
      textColor: [17, 24, 39],
      fontStyle: 'bold',
      fontSize: 8.5,
      halign: 'left',
    },
    columnStyles: {
      0: { cellWidth: 8, halign: 'center' },
      1: { cellWidth: 70 },
      2: { cellWidth: 46, font: 'courier' },
      3: { cellWidth: 20, halign: 'center', fontStyle: 'bold' },
      4: { cellWidth: 21, halign: 'center' },
      5: { cellWidth: 21, halign: 'center', fontStyle: 'bold' },
    },
    styles: {
      fontSize: 8,
      cellPadding: 2.5,
      textColor: [31, 41, 55],
      lineColor: [229, 231, 235],
      lineWidth: 0.2,
    },
    alternateRowStyles: {
      fillColor: [255, 255, 255],
    },
    didParseCell: (data) => {
      if (data.section === 'body' && data.column.index === 1) {
        const rendered = renderedWarrantyItemCells[data.row.index];
        if (rendered) {
          data.cell.styles.minCellHeight = Math.max(data.cell.styles.minCellHeight || 0, rendered.heightMm + 3.5);
        }
      }
    },
    didDrawCell: (data) => {
      if (data.section === 'body' && data.column.index === 1) {
        const rendered = renderedWarrantyItemCells[data.row.index];
        if (rendered && rendered.dataUrl) {
          const maxW = Math.max(10, data.cell.width - 4);
          const drawW = Math.min(maxW, rendered.widthMm);
          const drawH = rendered.heightMm * (drawW / rendered.widthMm);
          const drawX = data.cell.x + 2;
          const drawY = data.cell.y + Math.max(1.5, (data.cell.height - drawH) / 2);
          doc.addImage(rendered.dataUrl, 'PNG', drawX, drawY, drawW, drawH);
        }
      }
    },
  });

  const autoTableDoc = doc as unknown as { lastAutoTable: { finalY: number } };
  currentY = autoTableDoc.lastAutoTable.finalY + 6;

  // 6. Warranty Terms & Conditions Box
  doc.setFillColor(249, 250, 251);
  doc.roundedRect(margin, currentY, contentWidth, 58, 1.5, 1.5, 'F');
  doc.setDrawColor(209, 213, 219);
  doc.setLineWidth(0.3);
  doc.roundedRect(margin, currentY, contentWidth, 58, 1.5, 1.5, 'S');

  doc.setTextColor(17, 24, 39);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.text('CONDITIONS GÉNÉRALES DE GARANTIE COMMERCIALE :', margin + 6, currentY + 6);

  doc.setFont('helvetica', 'normal');
  doc.setTextColor(55, 65, 81);
  doc.setFontSize(7.3);

  let condY = currentY + 12;
  doc.text(
    `1. Portée de la garantie : Cette garantie couvre la réparation gratuite (pièces détachées et main-d'œuvre) en cas de défaillance`,
    margin + 6,
    condY
  );
  condY += 4.5;
  doc.text(
    `   ou panne matérielle des composants internes résultant d'une utilisation normale et conforme de l'appareil.`,
    margin + 6,
    condY
  );
  condY += 5.5;

  doc.setFont('helvetica', 'bold');
  doc.setTextColor(220, 38, 38);
  doc.text(`2. Exclusions formelles et irrévocables : Ne sont JAMAIS couverts par cette garantie :`, margin + 6, condY);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(55, 65, 81);
  condY += 4.5;
  doc.text(
    `   • Chute, écrasement, pression anormale, écran brisé, tactile fissuré, dos en verre cassé ou châssis déformé.`,
    margin + 6,
    condY
  );
  condY += 4;
  doc.text(
    `   • Toute trace d'oxydation, infiltration de liquide, d'eau, de café ou d'humidité excessive constatée par nos techniciens.`,
    margin + 6,
    condY
  );
  condY += 4;
  doc.text(
    `   • Blocage par compte utilisateur (iCloud, compte Google FRP, mot de passe) ou altération logicielle non officielle (root, jailbreak).`,
    margin + 6,
    condY
  );
  condY += 4;
  doc.text(
    `   • Toute ouverture, démontage ou tentative de réparation effectuée hors des ateliers agréés par notre magasin.`,
    margin + 6,
    condY
  );
  condY += 5.5;

  doc.setFont('helvetica', 'bold');
  doc.setTextColor(17, 24, 39);
  doc.text(`3. Modalités d'application du SAV :`, margin + 6, condY);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(55, 65, 81);
  condY += 4.5;
  doc.text(
    `   • La présentation conjointe de ce certificat original et du bon d'achat correspondant (${sale.bonNumber}) est OBLIGATOIRE.`,
    margin + 6,
    condY
  );
  condY += 4;
  doc.text(
    `   • Le magasin s'engage à effectuer le diagnostic et la réparation dans les meilleurs délais techniques possibles.`,
    margin + 6,
    condY
  );

  // 7. Signature & Cachet Box
  currentY += 64;
  const sigBoxWidth = (contentWidth - 10) / 2;

  // Signature Client
  doc.setDrawColor(209, 213, 219);
  doc.setLineWidth(0.3);
  doc.rect(margin, currentY, sigBoxWidth, 24);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.setTextColor(75, 85, 99);
  doc.text('Signature du Client (Mention "Lu et approuvé")', margin + 4, currentY + 5);

  // Cachet & Signature Magasin
  doc.rect(margin + sigBoxWidth + 10, currentY, sigBoxWidth, 24);
  doc.text('Cachet Officiel & Signature du Magasin', margin + sigBoxWidth + 14, currentY + 5);

  // 7b. Automatic Instagram QR Code (centered at bottom if configured)
  await drawInstagramQrFooterBlock(doc, settings, pageWidth, pageHeight, margin, currentY + 24);

  // 8. Footer Band
  doc.setFillColor(243, 244, 246);
  doc.rect(margin, pageHeight - margin - 8, contentWidth, 8, 'F');
  const rawBrand = settings.storeName?.trim() || 'GOLDEN SHOP';
  const cleanBrand = rawBrand.replace(/[\u0600-\u06FF]/g, '').trim() || 'GOLDEN SHOP';
  doc.setTextColor(31, 41, 55);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.text(
    `CERTIFICAT DE GARANTIE  •  ${cleanBrand.toUpperCase()}`,
    margin + 6,
    pageHeight - margin - 2.8
  );

  const arabicWarranty = renderArabicTextToDataUrl('وثيقة الضمان الرسمي', 20, '#111827', true);
  if (arabicWarranty.dataUrl) {
    const imgW = arabicWarranty.widthMm * 0.45;
    const imgH = arabicWarranty.heightMm * 0.45;
    doc.addImage(
      arabicWarranty.dataUrl,
      'PNG',
      pageWidth - margin - imgW - 6,
      pageHeight - margin - 6.5,
      imgW,
      imgH
    );
  }

  // Output
  if (action === 'print') {
    doc.autoPrint();
    const blobUrl = String(doc.output('bloburl'));
    const printFrame = document.createElement('iframe');
    printFrame.style.position = 'fixed';
    printFrame.style.right = '0';
    printFrame.style.bottom = '0';
    printFrame.style.width = '0';
    printFrame.style.height = '0';
    printFrame.style.border = '0';
    printFrame.src = blobUrl;
    document.body.appendChild(printFrame);
    setTimeout(() => {
      try {
        printFrame.contentWindow?.focus();
        printFrame.contentWindow?.print();
      } catch {
        doc.save(`Garantie_${sale.bonNumber}_${sale.date}.pdf`);
      }
    }, 600);
  } else {
    doc.save(`Garantie_${sale.bonNumber}_${sale.date}.pdf`);
  }
}

/**
 * Helper to draw a clean grey Emblem with the store's initial letter if no custom logo is uploaded (Ink Saver)
 */
function drawEmblem(doc: jsPDF, x: number, y: number, letter: string = 'M'): void {
  doc.setDrawColor(156, 163, 175); // #9CA3AF
  doc.setLineWidth(0.4);
  doc.circle(x + 16, y + 16, 14);
  doc.setLineWidth(0.2);
  doc.circle(x + 16, y + 16, 12);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.setTextColor(31, 41, 55);
  doc.text(letter, x + 13.5, y + 21);
}

/**
 * Generate Customer Statement (Relevé de Compte Client) PDF (Ink Saver / Pure White)
 */
export async function generateCustomerStatementPDF(
  customer: Customer,
  sales: Sale[],
  payments: CustomerPayment[],
  settings: StoreSettings,
  action: 'save' | 'print' = 'save'
): Promise<void> {
  const { jsPDF, autoTable } = await loadPdfLibs();
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
  });

  const pageWidth = 210;
  const pageHeight = 297;
  const margin = 12;
  const contentWidth = pageWidth - margin * 2;

  // 1. Thin Grey Outer Border
  doc.setDrawColor(229, 231, 235);
  doc.setLineWidth(0.4);
  doc.rect(margin, margin, contentWidth, pageHeight - margin * 2);

  // 2. Header Top Bar
  doc.setFillColor(249, 250, 251);
  doc.roundedRect(margin, margin, contentWidth, 38, 2, 2, 'F');
  doc.setDrawColor(229, 231, 235);
  doc.setLineWidth(0.4);
  doc.roundedRect(margin, margin, contentWidth, 38, 2, 2, 'S');

  // Separator
  doc.setDrawColor(209, 213, 219);
  doc.setLineWidth(0.3);
  doc.line(margin, margin + 38, margin + contentWidth, margin + 38);

  // Store Brand / Name
  const fallbackStoreName = settings.language === 'ar' ? 'متجري' : 'Mon Magasin';
  const storeName = settings.storeName?.trim() || fallbackStoreName;
  if (containsArabic(storeName)) {
    const rendered = renderArabicTextToDataUrl(storeName, 30, '#111827', true);
    doc.addImage(rendered.dataUrl, 'PNG', margin + 6, margin + 4, rendered.widthMm * 0.72, rendered.heightMm * 0.72);
  } else {
    doc.setTextColor(17, 24, 39);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(18);
    doc.text(storeName.toUpperCase(), margin + 6, margin + 12);
  }

  // Store Subtitle & Details
  doc.setTextColor(75, 85, 99);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  const contactParts: string[] = [];
  if (settings.address?.trim()) contactParts.push(settings.address.trim());
  if (settings.phone?.trim()) contactParts.push(`Tél: ${settings.phone.trim()}`);
  const contactText = contactParts.join('  |  ');
  if (contactText) {
    if (containsArabic(contactText)) {
      const renderedContact = renderArabicTextToDataUrl(contactText, 16, '#4B5563', false);
      doc.addImage(renderedContact.dataUrl, 'PNG', margin + 6, margin + 20, renderedContact.widthMm * 0.4, renderedContact.heightMm * 0.4);
    } else {
      doc.text(contactText, margin + 6, margin + 24);
    }
  }

  if (settings.ice || settings.rc) {
    const legalText = `ICE: ${settings.ice || 'N/A'}  -  RC: ${settings.rc || 'N/A'}`;
    doc.text(legalText, margin + 6, margin + 30);
  }

  // Logo / Emblem (strictly contained inside header frame)
  await drawHeaderLogo(doc, settings, storeName, pageWidth, margin, 38, true);

  // 3. Document Title Banner
  let currentY = margin + 44;
  doc.setFillColor(249, 250, 251);
  doc.roundedRect(margin, currentY, contentWidth, 18, 1.5, 1.5, 'F');
  doc.setDrawColor(229, 231, 235);
  doc.setLineWidth(0.4);
  doc.roundedRect(margin, currentY, contentWidth, 18, 1.5, 1.5, 'S');

  doc.setTextColor(17, 24, 39);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.text('RELEVÉ DE COMPTE CLIENT & ÉCHÉANCES', margin + 6, currentY + 8);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(107, 114, 128);
  doc.text('HISTORIQUE DES ACHATS, RÈGLEMENTS ET SITUATION DU SOLDE', margin + 6, currentY + 14);

  // Date
  const todayStr = getMoroccoDateString();
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(17, 24, 39);
  doc.text(`Date d'édition : ${todayStr}`, pageWidth - margin - 6, currentY + 8, { align: 'right' });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(75, 85, 99);
  doc.text('Document officiel certifié', pageWidth - margin - 6, currentY + 14, { align: 'right' });

  // 4. Customer Information & Account Status Box
  currentY += 22;
  doc.setFillColor(249, 250, 251);
  doc.roundedRect(margin, currentY, contentWidth, 24, 1.5, 1.5, 'F');
  doc.setDrawColor(229, 231, 235);
  doc.setLineWidth(0.3);
  doc.roundedRect(margin, currentY, contentWidth, 24, 1.5, 1.5, 'S');

  doc.setFont('helvetica', 'bold');
  doc.setTextColor(17, 24, 39);
  doc.setFontSize(9);
  doc.text('IDENTIFICATION DU CLIENT :', margin + 6, currentY + 6);

  const customerName = customer.name || 'Client Comptoir';
  if (containsArabic(customerName)) {
    const rendered = renderArabicTextToDataUrl(customerName, 20, '#111827', true);
    doc.addImage(rendered.dataUrl, 'PNG', margin + 6, currentY + 8, rendered.widthMm * 0.45, rendered.heightMm * 0.45);
  } else {
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(17, 24, 39);
    doc.text(customerName.toUpperCase(), margin + 6, currentY + 12);
  }

  doc.setFont('helvetica', 'normal');
  doc.setTextColor(75, 85, 99);
  doc.setFontSize(8);
  const typeLabel = customer.customerType === 'wholesale' ? 'Client Grossiste' : 'Client Détaillant';
  doc.text(`Type : ${typeLabel}   |   Tél : ${customer.phone || 'N/A'}${customer.CIN ? `   |   CIN : ${customer.CIN}` : ''}`, margin + 6, currentY + 19);

  // Credit Balance & Ceiling
  const colRightX = pageWidth - margin - 80;
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(17, 24, 39);
  doc.setFontSize(9);
  doc.text('SOLDE DU COMPTE :', colRightX, currentY + 6);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  const hasDebt = (customer.totalCredit || 0) > 0;
  doc.setTextColor(hasDebt ? 220 : 22, hasDebt ? 38 : 101, hasDebt ? 38 : 52);
  doc.text(`Reste dû : ${(customer.totalCredit || 0).toLocaleString('fr-FR')} DH`, colRightX, currentY + 12);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(75, 85, 99);
  const ceilingText = customer.creditLimit ? `Plafond : ${customer.creditLimit.toLocaleString('fr-FR')} DH` : 'Plafond : Non limité';
  doc.text(ceilingText, colRightX, currentY + 19);

  // 5. Build Chronological Ledger Entries
  interface LedgerEvent {
    date: string;
    ref: string;
    description: string;
    dueDate: string;
    debit: number;
    credit: number;
  }

  const events: LedgerEvent[] = [];

  for (const s of sales) {
    if (s.status === 'returned') continue;
    events.push({
      date: s.date,
      ref: s.bonNumber,
      description: `Facture de vente (${s.items.filter((i) => !i.isReturned).length} art.)`,
      dueDate: s.dueDate || (s.remainingAmount > 0 ? 'À convenir' : 'Soldé'),
      debit: getNetTotal(s),
      credit: 0,
    });
  }

  for (const p of payments) {
    if (p.status === 'cancelled') continue;
    events.push({
      date: p.date,
      ref: `RÈGLEMENT`,
      description: p.note || `Versement (${p.paymentMethod || 'Espèces'})`,
      dueDate: '-',
      debit: 0,
      credit: p.amount,
    });
  }

  events.sort((a, b) => a.date.localeCompare(b.date));

  let runningBalance = 0;
  const tableRows = events.map((ev) => {
    runningBalance += ev.debit - ev.credit;
    return [
      ev.date,
      ev.ref,
      ev.description,
      ev.dueDate,
      ev.debit > 0 ? `${ev.debit.toLocaleString('fr-FR')} DH` : '-',
      ev.credit > 0 ? `${ev.credit.toLocaleString('fr-FR')} DH` : '-',
      `${runningBalance.toLocaleString('fr-FR')} DH`,
    ];
  });

  currentY += 28;

  autoTable(doc, {
    startY: currentY,
    margin: { left: margin, right: margin },
    head: [['Date', 'Réf', 'Opération', 'Échéance', 'Débit (+)', 'Crédit (-)', 'Solde Dû']],
    body: tableRows.length > 0 ? tableRows : [['-', 'Aucune opération', 'Aucun mouvement enregistré', '-', '-', '-', '0 DH']],
    theme: 'grid',
    headStyles: {
      fillColor: [243, 244, 246],
      textColor: [17, 24, 39],
      fontStyle: 'bold',
      fontSize: 8,
      halign: 'left',
    },
    columnStyles: {
      0: { cellWidth: 20, halign: 'center' },
      1: { cellWidth: 25, font: 'courier', fontStyle: 'bold' },
      2: { cellWidth: 50 },
      3: { cellWidth: 22, halign: 'center' },
      4: { cellWidth: 23, halign: 'right', textColor: [220, 38, 38] },
      5: { cellWidth: 23, halign: 'right', textColor: [22, 101, 52] },
      6: { cellWidth: 23, halign: 'right', fontStyle: 'bold' },
    },
    styles: {
      fontSize: 7.5,
      cellPadding: 2.2,
      textColor: [31, 41, 55],
      lineColor: [229, 231, 235],
      lineWidth: 0.2,
    },
    alternateRowStyles: {
      fillColor: [255, 255, 255],
    },
  });

  const autoTableDoc = doc as unknown as { lastAutoTable: { finalY: number } };
  currentY = autoTableDoc.lastAutoTable.finalY + 6;

  // 6. Totals Summary Box
  const totalDebit = events.reduce((s, e) => s + e.debit, 0);
  const totalCredit = events.reduce((s, e) => s + e.credit, 0);
  const netDue = customer.totalCredit;

  const totalsBoxWidth = 85;
  const totalsBoxX = pageWidth - margin - totalsBoxWidth;

  doc.setFillColor(249, 250, 251);
  doc.roundedRect(totalsBoxX, currentY, totalsBoxWidth, 26, 1.5, 1.5, 'F');
  doc.setDrawColor(229, 231, 235);
  doc.setLineWidth(0.3);
  doc.roundedRect(totalsBoxX, currentY, totalsBoxWidth, 26, 1.5, 1.5, 'S');

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(75, 85, 99);
  doc.text('Total Facturé (Débit) :', totalsBoxX + 4, currentY + 6);
  doc.setFont('helvetica', 'bold');
  doc.text(`${totalDebit.toLocaleString('fr-FR')} DH`, totalsBoxX + totalsBoxWidth - 4, currentY + 6, { align: 'right' });

  doc.setFont('helvetica', 'normal');
  doc.text('Total Encaissé (Crédit) :', totalsBoxX + 4, currentY + 12);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(22, 101, 52);
  doc.text(`${totalCredit.toLocaleString('fr-FR')} DH`, totalsBoxX + totalsBoxWidth - 4, currentY + 12, { align: 'right' });

  doc.setDrawColor(209, 213, 219);
  doc.line(totalsBoxX + 4, currentY + 15, totalsBoxX + totalsBoxWidth - 4, currentY + 15);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(netDue > 0 ? 220 : 22, netDue > 0 ? 38 : 101, netDue > 0 ? 38 : 52);
  doc.text('NET RESTANT DÛ :', totalsBoxX + 4, currentY + 22);
  doc.text(`${netDue.toLocaleString('fr-FR')} DH`, totalsBoxX + totalsBoxWidth - 4, currentY + 22, { align: 'right' });

  // 7. Signatures Area
  currentY += 32;
  const sigBoxWidth = (contentWidth - 10) / 2;

  doc.setDrawColor(209, 213, 219);
  doc.setLineWidth(0.3);
  doc.rect(margin, currentY, sigBoxWidth, 22);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.setTextColor(75, 85, 99);
  doc.text('Signature du Client (Accusé de réception)', margin + 4, currentY + 5);

  doc.rect(margin + sigBoxWidth + 10, currentY, sigBoxWidth, 22);
  doc.text('Cachet & Signature du Magasin', margin + sigBoxWidth + 14, currentY + 5);

  // 8. Footer Band
  doc.setFillColor(243, 244, 246);
  doc.rect(margin, pageHeight - margin - 8, contentWidth, 8, 'F');
  const rawBrand = settings.storeName?.trim() || 'GOLDEN SHOP';
  const cleanBrand = rawBrand.replace(/[\u0600-\u06FF]/g, '').trim() || 'GOLDEN SHOP';
  doc.setTextColor(31, 41, 55);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.text(
    `RELEVÉ DE COMPTE OFFICIEL  •  ${cleanBrand.toUpperCase()}`,
    margin + 6,
    pageHeight - margin - 2.8
  );

  const arabicStatement = renderArabicTextToDataUrl('كشف الحساب المالي للزبون', 20, '#111827', true);
  if (arabicStatement.dataUrl) {
    const imgW = arabicStatement.widthMm * 0.45;
    const imgH = arabicStatement.heightMm * 0.45;
    doc.addImage(
      arabicStatement.dataUrl,
      'PNG',
      pageWidth - margin - imgW - 6,
      pageHeight - margin - 6.5,
      imgW,
      imgH
    );
  }

  // Output
  if (action === 'print') {
    doc.autoPrint();
    const blobUrl = String(doc.output('bloburl'));
    const printFrame = document.createElement('iframe');
    printFrame.style.position = 'fixed';
    printFrame.style.right = '0';
    printFrame.style.bottom = '0';
    printFrame.style.width = '0';
    printFrame.style.height = '0';
    printFrame.style.border = '0';
    printFrame.src = blobUrl;
    document.body.appendChild(printFrame);
    setTimeout(() => {
      try {
        printFrame.contentWindow?.focus();
        printFrame.contentWindow?.print();
      } catch {
        doc.save(`Releve_${customer.name}_${todayStr}.pdf`);
      }
    }, 600);
  } else {
    doc.save(`Releve_${customer.name}_${todayStr}.pdf`);
  }
}

/**
 * Generate printed Bon de Dépôt (Repair Intake Receipt) - Ink Saver / Pure White
 */
export async function generateRepairDepositPDF(
  repair: RepairOrder,
  settings: StoreSettings,
  action: 'save' | 'print' = 'save'
): Promise<void> {
  const { jsPDF, autoTable } = await loadPdfLibs();
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
  });

  const pageWidth = 210;
  const pageHeight = 297;
  const margin = 12;
  const contentWidth = pageWidth - margin * 2;

  // 1. Thin Grey Outer Border
  doc.setDrawColor(229, 231, 235);
  doc.setLineWidth(0.4);
  doc.rect(margin, margin, contentWidth, pageHeight - margin * 2);

  // 2. Header Top Bar
  doc.setFillColor(249, 250, 251);
  doc.roundedRect(margin, margin, contentWidth, 38, 2, 2, 'F');
  doc.setDrawColor(229, 231, 235);
  doc.setLineWidth(0.4);
  doc.roundedRect(margin, margin, contentWidth, 38, 2, 2, 'S');

  // Brand Name
  const fallbackStoreName = settings.language === 'ar' ? 'متجري' : 'Mon Magasin';
  const storeName = settings.storeName?.trim() || fallbackStoreName;
  if (containsArabic(storeName)) {
    const rendered = renderArabicTextToDataUrl(storeName, 30, '#111827', true);
    doc.addImage(rendered.dataUrl, 'PNG', margin + 6, margin + 4, rendered.widthMm * 0.72, rendered.heightMm * 0.72);
  } else {
    doc.setTextColor(17, 24, 39);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(18);
    doc.text(storeName.toUpperCase(), margin + 6, margin + 12);
  }

  // Subtitle / Phone / ICE / RC
  doc.setTextColor(75, 85, 99);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  const sub = settings.storeSubtitle?.trim() || 'Atelier de Réparation Smartphone & Électronique';
  doc.text(sub, margin + 6, margin + 19);

  const contactParts: string[] = [];
  if (settings.address?.trim()) contactParts.push(settings.address.trim());
  if (settings.phone?.trim()) contactParts.push(`Tél: ${settings.phone.trim()}`);
  if (settings.ice?.trim()) contactParts.push(`ICE: ${settings.ice.trim()}`);
  if (settings.rc?.trim()) contactParts.push(`RC: ${settings.rc.trim()}`);
  doc.text(contactParts.join('  |  '), margin + 6, margin + 26);

  // Store Logo (strictly contained inside header frame)
  await drawHeaderLogo(doc, settings, storeName, pageWidth, margin, 38, false);

  // 3. Receipt Title Banner
  const titleY = margin + 44;
  doc.setFillColor(249, 250, 251);
  doc.roundedRect(margin, titleY, contentWidth, 12, 1.5, 1.5, 'F');
  doc.setDrawColor(229, 231, 235);
  doc.setLineWidth(0.4);
  doc.roundedRect(margin, titleY, contentWidth, 12, 1.5, 1.5, 'S');

  doc.setTextColor(17, 24, 39);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.text("BON DE DÉPÔT DE RÉPARATION (ATELIER)", margin + contentWidth / 2, titleY + 7.5, { align: 'center' });

  // 4. Reference, Client & Dates Box
  const infoY = titleY + 16;
  autoTable(doc, {
    startY: infoY,
    margin: { left: margin, right: margin },
    theme: 'plain',
    styles: { font: 'helvetica', fontSize: 9.5, cellPadding: 2.5, textColor: [31, 41, 55] },
    body: [
      [
        {
          content: `Dossier N° :  ${repair.repairNumber}${repair.repairNumber?.startsWith('R-L-') ? ' (N° PROVISOIRE)' : ''}`,
          styles: { fontStyle: 'bold', fontSize: 11, textColor: [17, 24, 39] },
        },
        { content: `Date de Dépôt :  ${repair.intakeDate}`, styles: { fontStyle: 'normal' } },
      ],
      [
        { content: `Client :  ${repair.customerName}`, styles: { fontStyle: 'bold' } },
        { content: `Livraison prévue :  ${repair.expectedDeliveryDate || 'À convenir'}`, styles: { fontStyle: 'bold', textColor: [22, 101, 52] } },
      ],
      [
        { content: `Téléphone :  ${repair.customerPhone}`, styles: { fontStyle: 'normal' } },
        { content: `État initial :  ${repair.conditionNotes || 'Appareil standard'}`, styles: { fontStyle: 'italic', textColor: [107, 114, 128] } },
      ],
    ],
  });

  // 5. Device & Diagnostic Breakdown Table
  const tableStartY = ((doc as any).lastAutoTable?.finalY || infoY + 30) + 4;

  autoTable(doc, {
    startY: tableStartY,
    margin: { left: margin, right: margin },
    head: [['APPAREIL / MODÈLE', 'N° IMEI / SÉRIE', 'PANNE & TRAVAUX DEMANDÉS', 'STATUT ACTUEL']],
    body: [
      [
        `${repair.brand} ${repair.model}`,
        repair.imei || 'Non spécifié',
        repair.issue,
        repair.status === 'ready'
          ? 'Prêt à livrer'
          : repair.status === 'in_progress'
          ? 'En cours d\'atelier'
          : repair.status === 'waiting_parts'
          ? 'Attente pièces'
          : 'En attente diagnostic',
      ],
    ],
    theme: 'grid',
    headStyles: {
      fillColor: [243, 244, 246],
      textColor: [17, 24, 39],
      fontStyle: 'bold',
      fontSize: 8.5,
      halign: 'center',
    },
    bodyStyles: {
      fontSize: 9,
      textColor: [31, 41, 55],
      cellPadding: 4,
    },
    columnStyles: {
      0: { fontStyle: 'bold', cellWidth: 45 },
      1: { halign: 'center', cellWidth: 40 },
      2: { cellWidth: 65 },
      3: { halign: 'center', fontStyle: 'bold', cellWidth: 36 },
    },
  });

  // 6. Financial Summary Box + QR Code
  const financialY = ((doc as any).lastAutoTable?.finalY || tableStartY + 30) + 6;

  let qrDataUrl = '';
  try {
    const qrText = buildRepairTrackingUrl(repair, settings.storeName, settings.phone);
    qrDataUrl = await QRCode.toDataURL(qrText, { width: 220, margin: 1 });
  } catch {}

  const qrBoxSize = 34;
  if (qrDataUrl) {
    doc.setDrawColor(209, 213, 219);
    doc.setLineWidth(0.4);
    doc.rect(margin + 4, financialY, qrBoxSize, qrBoxSize, 'S');
    doc.addImage(qrDataUrl, 'PNG', margin + 5, financialY + 1, qrBoxSize - 2, qrBoxSize - 2);
    doc.setFontSize(7.5);
    doc.setTextColor(107, 114, 128);
    doc.text("Scanner pour suivi", margin + 4 + qrBoxSize / 2, financialY + qrBoxSize + 4, { align: 'center' });
  }

  // Financial Table on the right
  const finTableX = margin + qrBoxSize + 16;
  const finTableWidth = contentWidth - qrBoxSize - 16;

  autoTable(doc, {
    startY: financialY,
    margin: { left: finTableX, right: margin },
    tableWidth: finTableWidth,
    theme: 'plain',
    styles: { font: 'helvetica', fontSize: 9.5, cellPadding: 2.5 },
    body: [
      [
        { content: 'Prix Total Convenu :' },
        { content: `${repair.agreedPrice.toLocaleString('fr-FR')} MAD`, styles: { halign: 'right', fontStyle: 'bold', fontSize: 10.5 } },
      ],
      [
        { content: 'Acompte Versé (Avance) :' },
        { content: `${repair.depositAmount.toLocaleString('fr-FR')} MAD`, styles: { halign: 'right', fontStyle: 'bold', textColor: [22, 101, 52] } },
      ],
      [
        { content: 'Reste à Payer (À la livraison) :', styles: { fontStyle: 'bold' } },
        { content: `${repair.remainingAmount.toLocaleString('fr-FR')} MAD`, styles: { halign: 'right', fontStyle: 'bold', fontSize: 12, textColor: [220, 38, 38] } },
      ],
    ],
  });

  // 7. Terms & Conditions Box
  const termsY = financialY + qrBoxSize + 12;
  doc.setFillColor(249, 250, 251);
  doc.roundedRect(margin, termsY, contentWidth, 30, 1.5, 1.5, 'F');
  doc.setDrawColor(229, 231, 235);
  doc.setLineWidth(0.3);
  doc.roundedRect(margin, termsY, contentWidth, 30, 1.5, 1.5, 'S');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.setTextColor(17, 24, 39);
  doc.text("CONDITIONS GENERALES DE DEPOT & REPARATION / شروط المحل", margin + 4, termsY + 5.5);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(75, 85, 99);
  doc.text("1. Sauvegarde des données : Le magasin décline toute responsabilité en cas de perte de données (photos, contacts, etc.).", margin + 4, termsY + 11);
  doc.text("2. Retrait de l'appareil : La présentation de ce bon de dépôt original est obligatoire pour récupérer le matériel.", margin + 4, termsY + 16);
  doc.text("3. Délai de garde : Tout appareil non réclamé dans un délai de 30 jours fera l'objet de frais de gardiennage.", margin + 4, termsY + 21);
  doc.text("4. Après 90 jours sans nouvelles du client, le magasin se réserve le droit de recycler l'appareil pour couvrir les frais engagés.", margin + 4, termsY + 26);

  // 8. Signatures Zone
  const sigY = termsY + 36;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(31, 41, 55);

  doc.text("Signature du Client", margin + 20, sigY);
  doc.text("Cachet & Signature de l'Atelier", pageWidth - margin - 50, sigY);

  doc.setDrawColor(209, 213, 219);
  doc.setLineWidth(0.3);
  doc.line(margin + 10, sigY + 18, margin + 60, sigY + 18);
  doc.line(pageWidth - margin - 65, sigY + 18, pageWidth - margin - 15, sigY + 18);

  // Footer bar
  doc.setFontSize(7.5);
  doc.setTextColor(107, 114, 128);
  doc.text(
    `Imprimé le ${new Date().toLocaleDateString('fr-FR')} à ${new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`,
    pageWidth / 2,
    pageHeight - margin - 3,
    { align: 'center' }
  );

  // Output
  if (action === 'print') {
    doc.autoPrint();
    const blobUrl = String(doc.output('bloburl'));
    const printFrame = document.createElement('iframe');
    printFrame.style.position = 'fixed';
    printFrame.style.right = '0';
    printFrame.style.bottom = '0';
    printFrame.style.width = '0';
    printFrame.style.height = '0';
    printFrame.style.border = '0';
    printFrame.src = blobUrl;
    document.body.appendChild(printFrame);
    setTimeout(() => {
      try {
        printFrame.contentWindow?.focus();
        printFrame.contentWindow?.print();
      } catch {
        doc.save(`Bon_Depot_${repair.repairNumber}.pdf`);
      }
    }, 600);
  } else {
    doc.save(`Bon_Depot_${repair.repairNumber}.pdf`);
  }
}

/**
 * Generate printed Bon de Livraison & Règlement (Delivery Receipt) - Ink Saver / Pure White
 */
export async function generateRepairDeliveryPDF(
  repair: RepairOrder,
  settings: StoreSettings,
  action: 'save' | 'print' = 'save'
): Promise<void> {
  const { jsPDF, autoTable } = await loadPdfLibs();
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
  });

  const pageWidth = 210;
  const pageHeight = 297;
  const margin = 12;
  const contentWidth = pageWidth - margin * 2;

  // Thin Grey Border
  doc.setDrawColor(229, 231, 235);
  doc.setLineWidth(0.4);
  doc.rect(margin, margin, contentWidth, pageHeight - margin * 2);

  // Header Top Bar
  doc.setFillColor(249, 250, 251);
  doc.roundedRect(margin, margin, contentWidth, 38, 2, 2, 'F');
  doc.setDrawColor(229, 231, 235);
  doc.setLineWidth(0.4);
  doc.roundedRect(margin, margin, contentWidth, 38, 2, 2, 'S');

  // Brand Name
  const fallbackStoreName = settings.language === 'ar' ? 'متجري' : 'Mon Magasin';
  const storeName = settings.storeName?.trim() || fallbackStoreName;
  doc.setTextColor(17, 24, 39);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(18);
  doc.text(storeName.toUpperCase(), margin + 6, margin + 12);

  doc.setTextColor(75, 85, 99);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.text(settings.storeSubtitle?.trim() || 'Atelier de Réparation Smartphone', margin + 6, margin + 19);

  const contactParts: string[] = [];
  if (settings.address?.trim()) contactParts.push(settings.address.trim());
  if (settings.phone?.trim()) contactParts.push(`Tél: ${settings.phone.trim()}`);
  if (settings.ice?.trim()) contactParts.push(`ICE: ${settings.ice.trim()}`);
  doc.text(contactParts.join('  |  '), margin + 6, margin + 26);

  // Logo (strictly contained inside header frame)
  await drawHeaderLogo(doc, settings, storeName, pageWidth, margin, 38, false);

  // Title Banner
  const titleY = margin + 44;
  doc.setFillColor(249, 250, 251);
  doc.roundedRect(margin, titleY, contentWidth, 12, 1.5, 1.5, 'F');
  doc.setDrawColor(229, 231, 235);
  doc.setLineWidth(0.4);
  doc.roundedRect(margin, titleY, contentWidth, 12, 1.5, 1.5, 'S');

  doc.setTextColor(17, 24, 39);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.text("BON DE LIVRAISON ET DE RÈGLEMENT (ATELIER)", margin + contentWidth / 2, titleY + 7.5, { align: 'center' });

  // Details
  const infoY = titleY + 16;
  const deliveryDate = repair.actualDeliveryDate || getMoroccoDateString();

  autoTable(doc, {
    startY: infoY,
    margin: { left: margin, right: margin },
    theme: 'plain',
    styles: { font: 'helvetica', fontSize: 9.5, cellPadding: 2.5, textColor: [31, 41, 55] },
    body: [
      [
        {
          content: `Dossier N° :  ${repair.repairNumber}${repair.repairNumber?.startsWith('R-L-') ? ' (N° PROVISOIRE)' : ''}`,
          styles: { fontStyle: 'bold', fontSize: 11, textColor: [17, 24, 39] },
        },
        { content: `Date de Dépôt :  ${repair.intakeDate}`, styles: { fontStyle: 'normal' } },
      ],
      [
        { content: `Client :  ${repair.customerName}`, styles: { fontStyle: 'bold' } },
        { content: `Date de Livraison :  ${deliveryDate}`, styles: { fontStyle: 'bold', textColor: [22, 101, 52] } },
      ],
      [
        { content: `Téléphone :  ${repair.customerPhone}`, styles: { fontStyle: 'normal' } },
        { content: `Statut :  Appareil Réparé et Livré`, styles: { fontStyle: 'bold', textColor: [22, 101, 52] } },
      ],
    ],
  });

  // Table
  const tableStartY = ((doc as any).lastAutoTable?.finalY || infoY + 30) + 4;
  autoTable(doc, {
    startY: tableStartY,
    margin: { left: margin, right: margin },
    head: [['APPAREIL / MODÈLE', 'N° IMEI / SERIE', 'INTERVENTION EFFECTUEE', 'STATUT FINANCIER']],
    body: [
      [
        `${repair.brand} ${repair.model}`,
        repair.imei || 'Non spécifié',
        repair.issue,
        'SOLDE TOTAL REGLÉ (0 DH)',
      ],
    ],
    theme: 'grid',
    headStyles: {
      fillColor: [243, 244, 246],
      textColor: [17, 24, 39],
      fontStyle: 'bold',
      fontSize: 8.5,
      halign: 'center',
    },
    bodyStyles: {
      fontSize: 9,
      textColor: [31, 41, 55],
      cellPadding: 4,
    },
    columnStyles: {
      0: { fontStyle: 'bold', cellWidth: 45 },
      1: { halign: 'center', cellWidth: 40 },
      2: { cellWidth: 65 },
      3: { halign: 'center', fontStyle: 'bold', textColor: [22, 101, 52], cellWidth: 36 },
    },
  });

  // Financial
  const financialY = ((doc as any).lastAutoTable?.finalY || tableStartY + 30) + 8;
  autoTable(doc, {
    startY: financialY,
    margin: { left: margin + 70, right: margin },
    theme: 'plain',
    styles: { font: 'helvetica', fontSize: 10, cellPadding: 2.5 },
    body: [
      [
        { content: 'Coût Total de l\'Intervention :' },
        { content: `${repair.agreedPrice.toLocaleString('fr-FR')} MAD`, styles: { halign: 'right', fontStyle: 'bold' } },
      ],
      [
        { content: 'Acompte Payé Initialement :' },
        { content: `${repair.depositAmount.toLocaleString('fr-FR')} MAD`, styles: { halign: 'right', fontStyle: 'bold' } },
      ],
      [
        { content: 'Solde Encaissé à la Livraison :' },
        { content: `${repair.remainingAmount.toLocaleString('fr-FR')} MAD`, styles: { halign: 'right', fontStyle: 'bold' } },
      ],
      [
        { content: 'Reste à Payer (Solde Clôturé) :', styles: { fontStyle: 'bold' } },
        { content: '0,00 MAD (Soldé)', styles: { halign: 'right', fontStyle: 'bold', fontSize: 12, textColor: [22, 101, 52] } },
      ],
    ],
  });

  // Discharge statement
  const dischargeY = ((doc as any).lastAutoTable?.finalY || financialY + 30) + 12;
  doc.setFillColor(249, 250, 251);
  doc.roundedRect(margin, dischargeY, contentWidth, 18, 1.5, 1.5, 'F');
  doc.setDrawColor(229, 231, 235);
  doc.setLineWidth(0.3);
  doc.roundedRect(margin, dischargeY, contentWidth, 18, 1.5, 1.5, 'S');

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(55, 65, 81);
  doc.text(
    "Le client reconnaît avoir reçu son appareil en parfait état de fonctionnement suite aux travaux convenus.",
    margin + 6,
    dischargeY + 7
  );
  doc.text(
    "Ce reçu atteste du règlement intégral du montant et décharge l'atelier de toute obligation supplémentaire.",
    margin + 6,
    dischargeY + 13
  );

  // Signatures
  const sigY = dischargeY + 28;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(31, 41, 55);

  doc.text("Signature du Client", margin + 20, sigY);
  doc.text("Cachet & Signature de l'Atelier", pageWidth - margin - 50, sigY);

  doc.setDrawColor(209, 213, 219);
  doc.setLineWidth(0.3);
  doc.line(margin + 10, sigY + 18, margin + 60, sigY + 18);
  doc.line(pageWidth - margin - 65, sigY + 18, pageWidth - margin - 15, sigY + 18);

  // Output
  if (action === 'print') {
    doc.autoPrint();
    const blobUrl = String(doc.output('bloburl'));
    const printFrame = document.createElement('iframe');
    printFrame.style.position = 'fixed';
    printFrame.style.right = '0';
    printFrame.style.bottom = '0';
    printFrame.style.width = '0';
    printFrame.style.height = '0';
    printFrame.style.border = '0';
    printFrame.src = blobUrl;
    document.body.appendChild(printFrame);
    setTimeout(() => {
      try {
        printFrame.contentWindow?.focus();
        printFrame.contentWindow?.print();
      } catch {
        doc.save(`Bon_Livraison_${repair.repairNumber}.pdf`);
      }
    }, 600);
  } else {
    doc.save(`Bon_Livraison_${repair.repairNumber}.pdf`);
  }
}

/**
 * Generate A4 Contrat d'Achat / Reprise de Téléphone d'Occasion (Ink Saver / Pure White)
 */
export async function generateTradeInContractPDF(
  product: Product,
  settings: StoreSettings,
  action: 'save' | 'print' = 'save'
): Promise<void> {
  const { jsPDF, autoTable } = await loadPdfLibs();
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
  });

  const pageWidth = 210;
  const pageHeight = 297;
  const margin = 12;
  const contentWidth = pageWidth - margin * 2;

  // 1. Thin Grey Outer Border
  doc.setDrawColor(229, 231, 235);
  doc.setLineWidth(0.4);
  doc.rect(margin, margin, contentWidth, pageHeight - margin * 2);

  // 2. Header Top Bar
  doc.setFillColor(249, 250, 251);
  doc.roundedRect(margin, margin, contentWidth, 36, 2, 2, 'F');
  doc.setDrawColor(229, 231, 235);
  doc.setLineWidth(0.4);
  doc.roundedRect(margin, margin, contentWidth, 36, 2, 2, 'S');

  const fallbackStoreName = settings.language === 'ar' ? 'متجري' : 'Mon Magasin';
  const storeName = settings.storeName?.trim() || fallbackStoreName;
  if (containsArabic(storeName)) {
    const rendered = renderArabicTextToDataUrl(storeName, 28, '#111827', true);
    doc.addImage(rendered.dataUrl, 'PNG', margin + 6, margin + 4, rendered.widthMm * 0.7, rendered.heightMm * 0.7);
  } else {
    doc.setTextColor(17, 24, 39);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(17);
    doc.text(storeName.toUpperCase(), margin + 6, margin + 12);
  }

  doc.setTextColor(75, 85, 99);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  const contactParts: string[] = [];
  if (settings.address?.trim()) contactParts.push(settings.address.trim());
  if (settings.phone?.trim()) contactParts.push(`Tél: ${settings.phone.trim()}`);
  if (settings.ice?.trim()) contactParts.push(`ICE: ${settings.ice.trim()}`);
  if (settings.rc?.trim()) contactParts.push(`RC: ${settings.rc.trim()}`);
  doc.text(contactParts.join('  |  '), margin + 6, margin + 24);

  // 3. Title Banner
  let currentY = margin + 42;
  doc.setFillColor(249, 250, 251);
  doc.roundedRect(margin, currentY, contentWidth, 18, 1.5, 1.5, 'F');
  doc.setDrawColor(229, 231, 235);
  doc.setLineWidth(0.4);
  doc.roundedRect(margin, currentY, contentWidth, 18, 1.5, 1.5, 'S');

  doc.setTextColor(17, 24, 39);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11.5);
  doc.text("CONTRAT D'ACHAT / REPRISE DE TÉLÉPHONE D'OCCASION", margin + 5, currentY + 7);
  const arTitle = renderArabicTextToDataUrl('عقد التزام وبيع هاتف مستعمل (Reprise)', 22, '#111827', true);
  doc.addImage(arTitle.dataUrl, 'PNG', pageWidth - margin - arTitle.widthMm * 0.55 - 5, currentY + 2, arTitle.widthMm * 0.55, arTitle.heightMm * 0.55);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(107, 114, 128);
  const dateStr = product.createdAt || getMoroccoDateString();
  doc.text(`Date de transaction : ${dateStr}   |   Réf : ${product.barcode || `REP-${product.id || ''}`}`, margin + 5, currentY + 14);

  // 4. Seller Identification Table
  currentY += 22;
  const sellerName = product.tradeInCustomerName || 'Non renseigné';
  const sellerCin = product.tradeInCustomerCIN || 'Non renseigné';
  const sellerPhone = product.tradeInCustomerPhone || 'Non renseigné';

  autoTable(doc, {
    startY: currentY,
    margin: { left: margin, right: margin },
    head: [['IDENTITÉ DU VENDEUR (معلومات البائع صاحب الهاتف)', 'DÉTAILS']],
    body: [
      ['Nom & Prénom du Vendeur (الاسم الكامل)', sellerName],
      ['Numéro de Carte Nationale CIN (رقم البطاقة الوطنية)', sellerCin],
      ['Numéro de Téléphone (رقم الهاتف)', sellerPhone],
    ],
    theme: 'grid',
    headStyles: {
      fillColor: [243, 244, 246],
      textColor: [17, 24, 39],
      fontStyle: 'bold',
      fontSize: 8.5,
    },
    bodyStyles: {
      fontSize: 9,
      textColor: [31, 41, 55],
      cellPadding: 3,
    },
    columnStyles: {
      0: { fontStyle: 'bold', cellWidth: 85, fillColor: [249, 250, 251] },
      1: { fontStyle: 'bold', cellWidth: contentWidth - 85 },
    },
  });

  // 5. Device Identification & Price Table
  currentY = ((doc as any).lastAutoTable?.finalY || currentY + 30) + 5;
  const imeiStr = product.imeiList?.[0]?.imei || product.barcode || 'Non spécifié';
  const conditionLabels: Record<string, string> = {
    new: 'Neuf (جديد)',
    used_excellent: 'Occasion - Excellent état (ممتاز كالجديد)',
    used_good: 'Occasion - Bon état (جيد جداً)',
    used_fair: 'Occasion - État correct (مقبول / مستعمل)',
  };
  const condStr = conditionLabels[product.condition || 'used_good'] || 'Occasion';

  autoTable(doc, {
    startY: currentY,
    margin: { left: margin, right: margin },
    head: [['DÉSIGNATION DE L\'APPAREIL ACHETÉ (مواصفات الهاتف المشترى)', 'VALEUR']],
    body: [
      ['Marque & Modèle (الماركة والموديل)', product.name],
      ['Numéro IMEI / Série Officiel (رقم التسلسل IMEI)', imeiStr],
      ['État de l\'appareil (حالة الجهاز)', condStr],
      ['Prix de Reprise / Achat Convenu (ثمن الشراء المتفق عليه)', `${(product.purchasePrice || 0).toLocaleString('fr-FR')} DH (Dirhams)`],
      ['Observations / Accessoires fournis (ملاحظات)', product.notes || 'Appareil testé sur place'],
    ],
    theme: 'grid',
    headStyles: {
      fillColor: [243, 244, 246],
      textColor: [17, 24, 39],
      fontStyle: 'bold',
      fontSize: 8.5,
    },
    bodyStyles: {
      fontSize: 9,
      textColor: [31, 41, 55],
      cellPadding: 3,
    },
    columnStyles: {
      0: { fontStyle: 'bold', cellWidth: 85, fillColor: [249, 250, 251] },
      1: { fontStyle: 'bold', cellWidth: contentWidth - 85 },
    },
  });

  currentY = ((doc as any).lastAutoTable?.finalY || currentY + 45) + 6;

  // 6. Optional CIN Photo Attachment Box
  if (product.tradeInCinImage) {
    try {
      doc.setFillColor(249, 250, 251);
      doc.roundedRect(margin, currentY, contentWidth, 44, 1.5, 1.5, 'F');
      doc.setDrawColor(229, 231, 235);
      doc.setLineWidth(0.4);
      doc.roundedRect(margin, currentY, contentWidth, 44, 1.5, 1.5, 'S');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.5);
      doc.setTextColor(17, 24, 39);
      doc.text('COPIE / PHOTO DE LA CARTE NATIONALE (CIN) DU VENDEUR :', margin + 5, currentY + 7);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.5);
      doc.setTextColor(107, 114, 128);
      doc.text(`Vendeur : ${sellerName}   |   CIN N° : ${sellerCin}`, margin + 5, currentY + 13);
      doc.text('Document joint au dossier pour conformité légale et traçabilité.', margin + 5, currentY + 19);

      doc.addImage(product.tradeInCinImage, 'JPEG', pageWidth - margin - 66, currentY + 3, 60, 38);
      currentY += 49;
    } catch {
      // ignore image error if malformed
    }
  }

  // 7. Legal Declaration (French + Arabic)
  doc.setFillColor(249, 250, 251);
  doc.roundedRect(margin, currentY, contentWidth, 34, 1.5, 1.5, 'F');
  doc.setDrawColor(229, 231, 235);
  doc.setLineWidth(0.4);
  doc.roundedRect(margin, currentY, contentWidth, 34, 1.5, 1.5, 'S');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(17, 24, 39);
  doc.text('DÉCLARATION SUR L\'HONNEUR & ENGAGEMENT DE PROPRIÉTÉ (تصريح بالشرف والتزام قانوني) :', margin + 4, currentY + 6);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.6);
  doc.setTextColor(55, 65, 81);
  doc.text(
    `Je soussigné(e) ${sellerName}, titulaire de la CIN N° ${sellerCin}, atteste sur l'honneur être le propriétaire légitime`,
    margin + 4,
    currentY + 11.5
  );
  doc.text(
    `et légal de l'appareil désigné ci-dessus (IMEI : ${imeiStr}), qu'il n'est ni volé, ni trouvé, ni gagé, et que j'assume`,
    margin + 4,
    currentY + 16
  );
  doc.text(
    `l'entière responsabilité civile et pénale quant à son origine antérieure à la date de cette cession au magasin.`,
    margin + 4,
    currentY + 20.5
  );

  const arDecl = renderArabicTextToDataUrl(
    'أشهد أنا الموقع أسفله بصفتي البائع أن هذا الهاتف ملكي الشرعي وغير مسروق وأتحمل كامل المسؤولية القانونية عن مصدره قبل تاريخ هذا البيع.',
    16,
    '#111827',
    true
  );
  doc.addImage(
    arDecl.dataUrl,
    'PNG',
    pageWidth - margin - Math.min(contentWidth - 8, arDecl.widthMm * 0.42) - 4,
    currentY + 23,
    Math.min(contentWidth - 8, arDecl.widthMm * 0.42),
    arDecl.heightMm * 0.42
  );

  // 8. Signatures Area
  currentY += 40;
  const sigBoxWidth = (contentWidth - 10) / 2;

  doc.setDrawColor(209, 213, 219);
  doc.setLineWidth(0.3);
  doc.rect(margin, currentY, sigBoxWidth, 24);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.setTextColor(75, 85, 99);
  doc.text('Signature & Empreinte du Vendeur ("Lu et approuvé")', margin + 4, currentY + 5);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.text(`CIN : ${sellerCin}`, margin + 4, currentY + 10);

  doc.rect(margin + sigBoxWidth + 10, currentY, sigBoxWidth, 24);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.text('Cachet & Signature du Magasin Acheteur', margin + sigBoxWidth + 14, currentY + 5);

  // 9. Footer Band
  doc.setFillColor(243, 244, 246);
  doc.rect(margin, pageHeight - margin - 8, contentWidth, 8, 'F');
  doc.setTextColor(31, 41, 55);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  const footerBrand = (settings.storeName?.trim() || 'GOLDEN PHONE').toUpperCase();
  doc.text(
    `CONTRAT D'ACHAT OCCASION OFFICIEL  •  ${footerBrand}  •  وثيقة رسمية لحماية المحل`,
    pageWidth / 2,
    pageHeight - margin - 3,
    { align: 'center' }
  );

  const safeImei = imeiStr.replace(/[^a-zA-Z0-9_-]/g, '');
  if (action === 'print') {
    doc.autoPrint();
    const blobUrl = String(doc.output('bloburl'));
    const printFrame = document.createElement('iframe');
    printFrame.style.position = 'fixed';
    printFrame.style.right = '0';
    printFrame.style.bottom = '0';
    printFrame.style.width = '0';
    printFrame.style.height = '0';
    printFrame.style.border = '0';
    printFrame.src = blobUrl;
    document.body.appendChild(printFrame);
    setTimeout(() => {
      try {
        printFrame.contentWindow?.focus();
        printFrame.contentWindow?.print();
      } catch {
        doc.save(`Contrat_Reprise_${safeImei}_${dateStr}.pdf`);
      }
    }, 600);
  } else {
    doc.save(`Contrat_Reprise_${safeImei}_${dateStr}.pdf`);
  }
}




