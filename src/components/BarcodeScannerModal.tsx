import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  X,
  Zap,
  ZapOff,
  SwitchCamera,
  AlertTriangle,
  RotateCcw,
  CheckCircle2,
  ShieldAlert,
  Barcode,
  QrCode,
  Smartphone,
  Keyboard,
  Plus,
  Minus,
  Trash2,
  ShoppingCart,
  Zap as ZapIcon,
} from 'lucide-react';
import {
  OfflineCameraScanner,
  validateIMEILuhn,
  extractIMEIFromRaw,
  playScanSuccessSound,
  playScanErrorSound,
  triggerScanVibration,
} from '../lib/scanner';
import { useI18n } from '../i18n';
import { formatMAD } from '../lib/currency';

export type ScannerMode = 'any' | 'imei' | 'barcode' | 'qr';

export interface BatchCartItemView {
  name: string;
  quantity: number;
  price: number;
  imei?: string;
  category?: string;
}

export interface BatchScanFeedback {
  id: number;
  ok: boolean;
  title: string;
  subtitle?: string;
}

export interface BarcodeScannerModalProps {
  isOpen: boolean;
  onClose: () => void;
  onScan: (code: string, meta?: { isIMEI?: boolean; raw?: string }) => void;
  title?: string;
  mode?: ScannerMode;
  continuous?: boolean;
  allowDuplicateScans?: boolean;
  helperText?: string;
  // Batch POS Checkout HUD props
  batchMode?: boolean;
  batchCartItems?: BatchCartItemView[];
  batchTotalAmount?: number;
  batchTotalQty?: number;
  lastScanFeedback?: BatchScanFeedback | null;
  onBatchIncrement?: (index: number) => void;
  onBatchDecrement?: (index: number) => void;
  onBatchRemove?: (index: number) => void;
  onBatchCheckout?: () => void;
}

export const BarcodeScannerModal: React.FC<BarcodeScannerModalProps> = ({
  isOpen,
  onClose,
  onScan,
  title,
  mode = 'any',
  continuous = false,
  allowDuplicateScans = false,
  helperText,
  batchMode = false,
  batchCartItems = [],
  batchTotalAmount = 0,
  batchTotalQty = 0,
  lastScanFeedback = null,
  onBatchIncrement,
  onBatchDecrement,
  onBatchRemove,
  onBatchCheckout,
}) => {
  const { t, language } = useI18n();
  const isAr = language === 'ar';
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const scannerRef = useRef<OfflineCameraScanner | null>(null);
  const usbInputRef = useRef<HTMLInputElement | null>(null);

  // Always keep latest callbacks/flags in refs to avoid stale closures during continuous scanning
  const onScanRef = useRef(onScan);
  onScanRef.current = onScan;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const continuousRef = useRef(continuous || batchMode);
  continuousRef.current = continuous || batchMode;
  const allowDuplicateScansRef = useRef(allowDuplicateScans || batchMode);
  allowDuplicateScansRef.current = allowDuplicateScans || batchMode;

  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [scanAttempt, setScanAttempt] = useState(0);
  const [hasTorch, setHasTorch] = useState(false);
  const [isTorchOn, setIsTorchOn] = useState(false);
  const [errorType, setErrorType] = useState<string | null>(null);
  const [lastScannedResult, setLastScannedResult] = useState<string | null>(null);
  const [duplicateNotice, setDuplicateNotice] = useState<string | null>(null);
  const [scannedHistory, setScannedHistory] = useState<string[]>([]);
  const scannedHistoryRef = useRef<string[]>([]);
  const [manualUsbInput, setManualUsbInput] = useState('');
  const [visibleFeedback, setVisibleFeedback] = useState<BatchScanFeedback | null>(null);

  // IMEI Warning dialog when scanned code fails 15-digit Luhn validation
  const [pendingInvalidImei, setPendingInvalidImei] = useState<{
    code: string;
    reason: string;
  } | null>(null);

  // Auto-hide batch feedback banner after 2.4s
  useEffect(() => {
    if (!lastScanFeedback) return;
    setVisibleFeedback(lastScanFeedback);
    const timer = setTimeout(() => {
      setVisibleFeedback((curr) => (curr?.id === lastScanFeedback.id ? null : curr));
    }, 2400);
    return () => clearTimeout(timer);
  }, [lastScanFeedback]);

  // Reset state whenever modal opens or closes
  useEffect(() => {
    if (!isOpen) {
      if (scannerRef.current) {
        scannerRef.current.stop();
        scannerRef.current = null;
      }
      setIsTorchOn(false);
      setHasTorch(false);
      setErrorType(null);
      setPendingInvalidImei(null);
      setLastScannedResult(null);
      setDuplicateNotice(null);
      setVisibleFeedback(null);
      setScannedHistory([]);
      scannedHistoryRef.current = [];
      setManualUsbInput('');
    } else if (batchMode) {
      // Focus USB douchette input cleanly in batch mode for instant hardware gun scanning
      setTimeout(() => {
        usbInputRef.current?.focus();
      }, 150);
    }
  }, [isOpen, batchMode]);

  // Start scanner when modal opens, camera flips, or user clicks Retry
  useEffect(() => {
    if (!isOpen) return;

    let isCancelled = false;

    const initScanner = async () => {
      setErrorType(null);

      // Short delay to ensure DOM video element is attached
      await new Promise((r) => setTimeout(r, 60));
      if (isCancelled || !videoRef.current) return;

      const scanner = new OfflineCameraScanner((rawText) => {
        handleCodeDetected(rawText);
      }, batchMode ? 1100 : 1400);

      scannerRef.current = scanner;

      const result = await scanner.start(videoRef.current, facingMode);

      if (isCancelled) {
        scanner.stop();
        return;
      }

      if (!result.success) {
        setErrorType(result.error || 'camera_error');
        setHasTorch(false);
      } else {
        setHasTorch(result.hasTorch);
      }
    };

    initScanner();

    return () => {
      isCancelled = true;
      if (scannerRef.current) {
        scannerRef.current.stop();
        scannerRef.current = null;
      }
    };
  }, [isOpen, facingMode, scanAttempt, batchMode]);

  const recordAcceptedScan = (code: string, meta: { isIMEI?: boolean; raw?: string }) => {
    if (continuousRef.current) {
      const enforceUnique = !allowDuplicateScansRef.current || Boolean(meta.isIMEI);
      if (enforceUnique && scannedHistoryRef.current.includes(code)) {
        playScanErrorSound();
        setDuplicateNotice(code);
        setTimeout(() => setDuplicateNotice((curr) => (curr === code ? null : curr)), 2200);
        return;
      }
      const next = [...scannedHistoryRef.current, code];
      scannedHistoryRef.current = next;
      setScannedHistory(next);
    }

    setDuplicateNotice(null);
    setLastScannedResult(code);
    onScanRef.current(code, meta);

    if (!continuousRef.current) {
      onCloseRef.current();
    }
  };

  // Handle scanned code (supports both Camera and USB/Manual input)
  const handleCodeDetected = (rawText: string) => {
    const trimmed = rawText.trim();
    if (!trimmed) return;

    const activeMode = modeRef.current;

    // If expected mode is IMEI specifically:
    if (activeMode === 'imei') {
      const cleanImei = extractIMEIFromRaw(trimmed);
      const validation = validateIMEILuhn(cleanImei);

      if (!validation.isValid) {
        playScanErrorSound();
        setPendingInvalidImei({
          code: cleanImei || trimmed,
          reason:
            validation.reason ||
            (isAr
              ? 'الـ IMEI يجب أن يحتوي على 15 رقماً مطابقاً لخوارزمية التحقق.'
              : "L'IMEI doit comporter exactement 15 chiffres conformes à l'algorithme Luhn."),
        });
        return;
      }

      recordAcceptedScan(cleanImei, { isIMEI: true, raw: trimmed });
      return;
    }

    // Generic mode (barcode, QR, or IMEI detected anywhere — including prefixed IMEI labels)
    const extracted = extractIMEIFromRaw(trimmed);
    const candidateImei = /^\d{15}$/.test(trimmed)
      ? trimmed
      : /^\d{15}$/.test(extracted)
      ? extracted
      : '';

    let finalCode = trimmed;
    let isIMEI = false;

    if (candidateImei) {
      const imeiCheck = validateIMEILuhn(candidateImei);
      if (imeiCheck.isValid) {
        finalCode = candidateImei;
        isIMEI = true;
      }
    }

    recordAcceptedScan(finalCode, { isIMEI, raw: trimmed });
  };

  const handleManualUsbSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const val = manualUsbInput.trim();
    if (!val) return;
    playScanSuccessSound();
    triggerScanVibration();
    setManualUsbInput('');
    handleCodeDetected(val);
    if (batchMode) {
      usbInputRef.current?.focus();
    }
  };

  // Toggle Torch
  const handleToggleTorch = async () => {
    if (!scannerRef.current || !hasTorch) return;
    const nextState = !isTorchOn;
    const ok = await scannerRef.current.toggleTorch(nextState);
    if (ok) {
      setIsTorchOn(nextState);
    }
  };

  // Flip Camera
  const handleFlipCamera = () => {
    setFacingMode((prev) => (prev === 'environment' ? 'user' : 'environment'));
    setIsTorchOn(false);
  };

  // User confirmed to use invalid IMEI anyway
  const handleAcceptInvalidImei = () => {
    if (!pendingInvalidImei) return;
    const code = pendingInvalidImei.code;
    setPendingInvalidImei(null);
    recordAcceptedScan(code, { isIMEI: true, raw: code });
  };

  // User chose to rescan invalid IMEI
  const handleRescanInvalidImei = () => {
    setPendingInvalidImei(null);
  };

  if (!isOpen) return null;

  const isContinuousEffective = continuous || batchMode;

  const displayTitle =
    title ||
    (batchMode
      ? isAr
        ? 'وضع البيع السريع المتعدد (Batch)'
        : 'Mode Rafale — Scan Rapide Multi-Articles'
      : mode === 'imei'
      ? isAr
        ? continuous
          ? 'مسح متواصل لأكواد IMEI (سكان بزاف دفعة وحدة)'
          : 'مسح كود IMEI (15 رقماً)'
        : continuous
        ? 'Scanner IMEI en continu (Lot)'
        : 'Scanner Code IMEI (15 chiffres)'
      : t.scanner.title);

  return createPortal(
    <div className="fixed inset-0 z-[90] flex items-center justify-center p-2.5 sm:p-4 bg-black/85 backdrop-blur-md animate-in fade-in duration-200">
      <div className="relative w-full max-w-lg bg-neutral-900 border border-amber-500/40 rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[94vh]">
        {/* Header Strip */}
        <div className="flex items-center justify-between px-4 py-3 bg-neutral-950/80 border-b border-neutral-800 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-amber-500/20 border border-amber-500/40 flex items-center justify-center text-amber-400 shrink-0">
              {batchMode ? (
                <ZapIcon className="w-4 h-4" />
              ) : mode === 'imei' ? (
                <Smartphone className="w-4 h-4" />
              ) : mode === 'qr' ? (
                <QrCode className="w-4 h-4" />
              ) : (
                <Barcode className="w-4 h-4" />
              )}
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-neutral-100 flex items-center gap-2 truncate">
                <span className="truncate">{displayTitle}</span>
                {batchMode ? (
                  <span className="px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 shrink-0">
                    RAFALE
                  </span>
                ) : mode === 'imei' ? (
                  <span className="px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-amber-500/20 text-amber-300 border border-amber-500/30 shrink-0">
                    IMEI 15
                  </span>
                ) : null}
              </h3>
              <p className="text-[11px] text-neutral-400 truncate">
                {helperText ||
                  (batchMode
                    ? isAr
                      ? 'امسح المنتجات الواحد تلو الآخر بالكاميرا أو بسكانير USB — كتزاد مباشرة للسلة'
                      : 'Scannez les articles en rafale (caméra ou douchette USB) sans fermer'
                    : mode === 'imei'
                    ? isAr
                      ? 'وجّه الكاميرا نحو باركود IMEI على علبة الهاتف'
                      : 'Pointez vers le code-barres IMEI sur la boîte'
                    : t.scanner.scanning)}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {hasTorch && (
              <button
                type="button"
                onClick={handleToggleTorch}
                title={isTorchOn ? t.scanner.flashOff : t.scanner.flashOn}
                className={`p-2 rounded-xl border transition ${
                  isTorchOn
                    ? 'bg-amber-500 text-neutral-950 border-amber-400 shadow-lg shadow-amber-500/30'
                    : 'bg-neutral-800 hover:bg-neutral-700 text-neutral-300 border-neutral-700'
                }`}
              >
                {isTorchOn ? <Zap className="w-4 h-4" /> : <ZapOff className="w-4 h-4" />}
              </button>
            )}

            <button
              type="button"
              onClick={handleFlipCamera}
              title={t.scanner.switchCamera}
              className="p-2 rounded-xl bg-neutral-800 hover:bg-neutral-700 text-neutral-300 border border-neutral-700 transition"
            >
              <SwitchCamera className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-xl bg-neutral-800 hover:bg-rose-500/20 hover:text-rose-300 text-neutral-400 border border-neutral-700 transition"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Camera Viewport Area */}
        <div
          className={`relative w-full bg-black overflow-hidden flex items-center justify-center shrink-0 ${
            batchMode ? 'aspect-[16/9] max-h-56 sm:max-h-64' : 'aspect-4/3'
          }`}
        >
          <video
            ref={videoRef}
            playsInline
            muted
            className={`w-full h-full object-cover ${
              facingMode === 'user' ? 'scale-x-[-1]' : ''
            }`}
          />

          {/* Overlay Grid & Targeting Reticle */}
          {!errorType && !pendingInvalidImei && (
            <div className="absolute inset-0 pointer-events-none flex flex-col items-center justify-center p-4">
              {/* Wide 1D barcode reticle for IMEI/batch vs square reticle for QR/any */}
              <div
                className={`relative ${
                  batchMode
                    ? 'w-72 h-32 sm:w-80 sm:h-36'
                    : mode === 'imei'
                    ? 'w-72 h-36 sm:w-84 sm:h-40'
                    : 'w-60 h-60 sm:w-68 sm:h-68'
                }`}
              >
                <div className="absolute top-0 left-0 w-7 h-7 border-t-3 border-l-3 border-amber-400 rounded-tl-lg shadow-sm" />
                <div className="absolute top-0 right-0 w-7 h-7 border-t-3 border-r-3 border-amber-400 rounded-tr-lg shadow-sm" />
                <div className="absolute bottom-0 left-0 w-7 h-7 border-b-3 border-l-3 border-amber-400 rounded-bl-lg shadow-sm" />
                <div className="absolute bottom-0 right-0 w-7 h-7 border-b-3 border-r-3 border-amber-400 rounded-br-lg shadow-sm" />

                <div className="absolute left-2 right-2 h-0.75 bg-linear-to-r from-transparent via-amber-400 to-transparent shadow-[0_0_12px_#D4AF37] animate-scan-laser" />

                <div className="absolute inset-0 flex items-center justify-center opacity-30">
                  <div className="w-4 h-0.5 bg-amber-400" />
                  <div className="h-4 w-0.5 bg-amber-400 -ml-2" />
                </div>
              </div>

              {/* Status pill under reticle */}
              <div className="mt-2.5 px-3 py-1 rounded-full bg-neutral-950/85 border border-amber-500/35 text-amber-300 text-[11px] font-medium backdrop-blur-xs flex items-center gap-2">
                <span className="w-2 h-2 rounded-full bg-amber-400 animate-ping" />
                <span>
                  {batchMode
                    ? isAr
                      ? 'جاهز للمسح المتواصل...'
                      : 'Prêt pour le scan en rafale...'
                    : mode === 'imei'
                    ? continuous
                      ? isAr
                        ? 'امسح الهواتف واحد مور واحد تلقائياً...'
                        : 'Scannez les IMEI un par un automatiquement...'
                      : isAr
                      ? 'بحث عن كود IMEI (15 رقم)...'
                      : 'Recherche code IMEI (15 chiffres)...'
                    : t.scanner.scanning}
                </span>
              </div>
            </div>
          )}

          {/* Permission or Camera Error View */}
          {errorType && (
            <div className="absolute inset-0 bg-neutral-950/95 p-4 flex flex-col items-center justify-center text-center z-20">
              <div className="w-11 h-11 rounded-2xl bg-rose-500/20 border border-rose-500/40 flex items-center justify-center text-rose-400 mb-2.5">
                <ShieldAlert className="w-6 h-6" />
              </div>
              <h4 className="text-xs sm:text-sm font-bold text-neutral-100 mb-1">
                {errorType === 'permission_denied'
                  ? isAr
                    ? 'صلاحية الكاميرا مرفوضة'
                    : 'Accès caméra refusé'
                  : isAr
                  ? 'تعذر تشغيل الكاميرا'
                  : 'Impossible de lancer la caméra'}
              </h4>
              <p className="text-[11px] text-neutral-400 max-w-xs leading-relaxed mb-3">
                {batchMode
                  ? isAr
                    ? 'يمكنك إكمال المسح باستعمال سكانير USB/Bluetooth بالأسفل أو إعادة المحاولة.'
                    : 'Vous pouvez scanner via douchette USB/Bluetooth ci-dessous ou réessayer.'
                  : errorType === 'permission_denied'
                  ? t.scanner.cameraPermissionDenied
                  : t.scanner.cameraNotAvailable}
              </p>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setErrorType(null);
                    setScanAttempt((n) => n + 1);
                  }}
                  className="px-3.5 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-neutral-950 font-bold text-xs flex items-center gap-1.5 transition active:scale-95"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>{t.scanner.retry}</span>
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="px-3.5 py-1.5 rounded-xl bg-neutral-800 hover:bg-neutral-700 text-neutral-300 font-medium text-xs transition"
                >
                  {t.close}
                </button>
              </div>
            </div>
          )}

          {/* IMEI Validation Warning Overlay */}
          {pendingInvalidImei && (
            <div className="absolute inset-0 bg-neutral-950/95 p-5 flex flex-col items-center justify-center text-center z-30">
              <div className="w-12 h-12 rounded-2xl bg-amber-500/20 border border-amber-500/50 flex items-center justify-center text-amber-400 mb-2.5">
                <AlertTriangle className="w-6 h-6" />
              </div>

              <h4 className="text-sm font-bold text-amber-300 mb-1">
                {isAr ? 'تنبيه: تحقق من الـ IMEI' : 'Attention : IMEI potentiellement invalide'}
              </h4>

              <div className="p-2.5 my-2 rounded-xl bg-neutral-900 border border-neutral-800 w-full max-w-xs">
                <div className="font-mono text-sm font-bold text-neutral-100 tracking-wider break-all select-all">
                  {pendingInvalidImei.code}
                </div>
              </div>

              <p className="text-[11px] text-neutral-400 max-w-xs leading-relaxed mb-4">
                {pendingInvalidImei.reason}
              </p>

              <div className="flex flex-col sm:flex-row gap-2 w-full max-w-xs">
                <button
                  type="button"
                  onClick={handleRescanInvalidImei}
                  className="flex-1 px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-neutral-950 font-bold text-xs flex items-center justify-center gap-1.5 transition active:scale-95"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>{isAr ? 'إعادة المسح' : 'Rescanner'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleAcceptInvalidImei}
                  className="flex-1 px-3 py-2 rounded-xl bg-neutral-800 hover:bg-neutral-700 text-neutral-300 font-semibold text-xs border border-neutral-700 transition"
                >
                  <span>{isAr ? 'استعماله رغم ذلك' : 'Utiliser quand même'}</span>
                </button>
              </div>
            </div>
          )}

          {/* Batch Mode Live Scan Feedback Banner (Product Added / Error) */}
          {batchMode && visibleFeedback && !duplicateNotice && (
            <div
              className={`absolute top-2.5 inset-x-2.5 p-2.5 rounded-xl text-xs font-bold flex items-center justify-between gap-2 shadow-lg z-25 animate-in slide-in-from-top-2 duration-200 ${
                visibleFeedback.ok
                  ? 'bg-emerald-500/95 text-neutral-950'
                  : 'bg-rose-500/95 text-white'
              }`}
            >
              <div className="flex items-center gap-2 min-w-0">
                {visibleFeedback.ok ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                ) : (
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                )}
                <span className="truncate">{visibleFeedback.title}</span>
              </div>
              {visibleFeedback.subtitle && (
                <span
                  className={`text-[10px] font-black px-2 py-0.5 rounded shrink-0 ${
                    visibleFeedback.ok ? 'bg-neutral-950/20' : 'bg-black/25'
                  }`}
                >
                  {visibleFeedback.subtitle}
                </span>
              )}
            </div>
          )}

          {/* Generic Scanned Success Pill (Continuous non-batch mode) */}
          {!batchMode && lastScannedResult && isContinuousEffective && !duplicateNotice && (
            <div className="absolute top-3 inset-x-3 p-2.5 rounded-xl bg-emerald-500/95 text-neutral-950 text-xs font-bold flex items-center justify-between shadow-lg animate-in slide-in-from-top-2 duration-200">
              <div className="flex items-center gap-2 min-w-0">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span className="font-mono truncate">{lastScannedResult}</span>
              </div>
              <span className="text-[10px] font-black bg-neutral-950/20 px-2 py-0.5 rounded shrink-0">
                {isAr ? `تمت الإضافة (${scannedHistory.length})` : `Ajouté (${scannedHistory.length})`}
              </span>
            </div>
          )}

          {/* Duplicate Scan Warning Pill */}
          {duplicateNotice && isContinuousEffective && (
            <div className="absolute top-3 inset-x-3 p-2.5 rounded-xl bg-amber-500/95 text-neutral-950 text-xs font-bold flex items-center justify-between shadow-lg animate-in slide-in-from-top-2 duration-200 z-30">
              <div className="flex items-center gap-2 min-w-0">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span className="font-mono truncate">{duplicateNotice}</span>
              </div>
              <span className="text-[10px] font-black bg-neutral-950/20 px-2 py-0.5 rounded shrink-0">
                {isAr ? 'IMEI ممسوح من قبل' : 'Déjà scanné'}
              </span>
            </div>
          )}
        </div>

        {/* Batch Mode Live Cart Drawer (Replaces plain barcode list with actual POS Cart!) */}
        {batchMode ? (
          <div className="px-3.5 py-2.5 bg-neutral-950/95 border-t border-neutral-800 flex-1 min-h-0 flex flex-col gap-2">
            <div className="flex items-center justify-between text-xs shrink-0">
              <div className="flex items-center gap-2 font-black text-amber-400">
                <ShoppingCart className="w-4 h-4" />
                <span>
                  {isAr ? 'سلة البيع السريع' : 'Panier Rapide'} ({batchTotalQty})
                </span>
              </div>
              <div className="font-mono font-black text-sm text-[#FFD700]" dir="ltr">
                {formatMAD(batchTotalAmount, language)}
              </div>
            </div>

            {batchCartItems.length === 0 ? (
              <div className="py-4 text-center text-[11px] text-neutral-500 border border-dashed border-neutral-800 rounded-xl">
                {isAr
                  ? 'السلة فارغة — وجّه الكاميرا أو السكانير لأول منتج للبدء'
                  : 'Panier vide — scannez le premier article pour commencer'}
              </div>
            ) : (
              <div className="space-y-1.5 max-h-40 overflow-y-auto pe-1">
                {batchCartItems.map((item, idx) => (
                  <div
                    key={`${item.name}-${item.imei || idx}`}
                    className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl bg-neutral-900 border border-neutral-800 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="font-bold text-neutral-100 truncate">{item.name}</div>
                      <div className="text-[10px] text-neutral-400 flex items-center gap-2 font-mono">
                        <span>{formatMAD(item.price, language)}</span>
                        {item.imei && (
                          <span className="text-amber-400/90 truncate">IMEI: {item.imei}</span>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {item.category === 'phone' ? (
                        <span className="px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 font-mono text-[10px] font-bold">
                          x1
                        </span>
                      ) : (
                        <div className="flex items-center bg-neutral-950 rounded-lg border border-neutral-700">
                          {onBatchDecrement && (
                            <button
                              type="button"
                              onClick={() => onBatchDecrement(idx)}
                              className="p-1 text-neutral-300 hover:text-white"
                              aria-label="Decrease"
                            >
                              <Minus className="w-3 h-3" />
                            </button>
                          )}
                          <span className="px-1.5 font-mono font-bold text-white text-[11px]">
                            {item.quantity}
                          </span>
                          {onBatchIncrement && (
                            <button
                              type="button"
                              onClick={() => onBatchIncrement(idx)}
                              className="p-1 text-neutral-300 hover:text-white"
                              aria-label="Increase"
                            >
                              <Plus className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      )}

                      <span className="font-mono font-black text-[#FFD700] text-[11px] min-w-[54px] text-end" dir="ltr">
                        {formatMAD(item.price * item.quantity, language)}
                      </span>

                      {onBatchRemove && (
                        <button
                          type="button"
                          onClick={() => onBatchRemove(idx)}
                          className="p-1 text-neutral-500 hover:text-rose-400 transition"
                          aria-label="Remove"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : (
          /* Continuous Scanned History Strip (IMEI Lot Mode) */
          continuous &&
          scannedHistory.length > 0 && (
            <div className="px-3.5 py-2.5 bg-neutral-950/90 border-t border-neutral-800 space-y-1.5 shrink-0">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-bold text-emerald-400">
                  {isAr
                    ? `تم مسح ${scannedHistory.length} أكواد فهاد الجلسة:`
                    : `${scannedHistory.length} code(s) scanné(s) :`}
                </span>
                <span className="text-neutral-500 text-[10px]">
                  {isAr ? 'كمّل المسح أو اضغط تأكيد' : 'Continuez ou validez'}
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5 max-h-20 overflow-y-auto">
                {scannedHistory.map((code, idx) => (
                  <span
                    key={`${code}-${idx}`}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 font-mono text-[11px]"
                  >
                    <CheckCircle2 className="w-3 h-3 shrink-0" />
                    <span>{code}</span>
                  </span>
                ))}
              </div>
            </div>
          )
        )}

        {/* USB / Bluetooth Douchette Quick Entry Bar */}
        <form
          onSubmit={handleManualUsbSubmit}
          className="px-3 py-2 bg-neutral-950/75 border-t border-neutral-800 flex items-center gap-2 shrink-0"
        >
          <Keyboard className="w-4 h-4 text-amber-400 shrink-0" />
          <input
            ref={usbInputRef}
            type="text"
            value={manualUsbInput}
            onChange={(e) => setManualUsbInput(e.target.value)}
            placeholder={
              isAr
                ? 'امسح بسكانير USB / Bluetooth أو اكتب الكود واضغط Enter...'
                : 'Scan douchette USB / Bluetooth ou saisir code + Entrée...'
            }
            className="flex-1 bg-neutral-900 border border-neutral-800 rounded-lg px-2.5 py-1.5 text-xs font-mono text-neutral-100 placeholder-neutral-500 focus:outline-hidden focus:border-amber-500/60"
          />
          <button
            type="submit"
            disabled={!manualUsbInput.trim()}
            className="px-3 py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 disabled:opacity-40 text-amber-300 border border-amber-500/40 text-xs font-bold transition"
          >
            {isAr ? 'إدخال' : 'OK'}
          </button>
        </form>

        {/* Footer controls */}
        <div className="p-3 bg-neutral-950 border-t border-neutral-800 flex items-center justify-between gap-2 text-xs shrink-0">
          <div className="text-[11px] text-neutral-400 flex items-center gap-1.5">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
            <span className="hidden sm:inline">100% Offline (PWA)</span>
          </div>

          <div className="flex items-center gap-2 ms-auto">
            {batchMode && onBatchCheckout && batchTotalQty > 0 ? (
              <>
                <button
                  type="button"
                  onClick={onClose}
                  className="px-3 py-2 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-neutral-200 font-semibold text-xs transition"
                >
                  {t.close}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onBatchCheckout();
                  }}
                  className="px-4 py-2 rounded-lg bg-gradient-to-r from-yellow-500 to-amber-300 hover:from-yellow-400 hover:to-amber-200 text-neutral-950 font-black text-xs transition flex items-center gap-1.5 shadow-lg shadow-amber-500/25 cursor-pointer"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>
                    {isAr
                      ? `إتمام البيع (${formatMAD(batchTotalAmount, language)})`
                      : `Encaisser (${formatMAD(batchTotalAmount, language)})`}
                  </span>
                </button>
              </>
            ) : isContinuousEffective ? (
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-neutral-950 font-black text-xs transition flex items-center gap-1.5 cursor-pointer"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>
                  {isAr
                    ? `تأكيد وإنهاء (${batchMode ? batchTotalQty : scannedHistory.length})`
                    : `Valider & Fermer (${batchMode ? batchTotalQty : scannedHistory.length})`}
                </span>
              </button>
            ) : (
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-1.5 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-neutral-200 font-medium text-xs transition"
              >
                {t.close}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};
