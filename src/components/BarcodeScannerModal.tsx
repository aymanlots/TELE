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

export type ScannerMode = 'any' | 'imei' | 'barcode' | 'qr';

export interface BarcodeScannerModalProps {
  isOpen: boolean;
  onClose: () => void;
  onScan: (code: string, meta?: { isIMEI?: boolean; raw?: string }) => void;
  title?: string;
  mode?: ScannerMode;
  continuous?: boolean;
  allowDuplicateScans?: boolean;
  helperText?: string;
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
}) => {
  const { t, language } = useI18n();
  const isAr = language === 'ar';
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const scannerRef = useRef<OfflineCameraScanner | null>(null);

  // Always keep latest callbacks/flags in refs to avoid stale closures during continuous scanning
  const onScanRef = useRef(onScan);
  onScanRef.current = onScan;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const continuousRef = useRef(continuous);
  continuousRef.current = continuous;
  const allowDuplicateScansRef = useRef(allowDuplicateScans);
  allowDuplicateScansRef.current = allowDuplicateScans;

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

  // IMEI Warning dialog when scanned code fails 15-digit Luhn validation
  const [pendingInvalidImei, setPendingInvalidImei] = useState<{
    code: string;
    reason: string;
  } | null>(null);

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
      setScannedHistory([]);
      scannedHistoryRef.current = [];
      setManualUsbInput('');
    }
  }, [isOpen]);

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
      }, 1400);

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
  }, [isOpen, facingMode, scanAttempt]);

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

  const displayTitle =
    title ||
    (mode === 'imei'
      ? isAr
        ? continuous
          ? 'مسح متواصل لأكواد IMEI (سكان بزاف دفعة وحدة)'
          : 'مسح كود IMEI (15 رقماً)'
        : continuous
        ? 'Scanner IMEI en continu (Lot)'
        : 'Scanner Code IMEI (15 chiffres)'
      : t.scanner.title);

  return createPortal(
    <div className="fixed inset-0 z-[90] flex items-center justify-center p-3 sm:p-4 bg-black/85 backdrop-blur-md animate-in fade-in duration-200">
      <div className="relative w-full max-w-lg bg-neutral-900 border border-amber-500/40 rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[94vh]">
        {/* Header Strip */}
        <div className="flex items-center justify-between px-4 py-3 bg-neutral-950/80 border-b border-neutral-800">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-amber-500/20 border border-amber-500/40 flex items-center justify-center text-amber-400 shrink-0">
              {mode === 'imei' ? (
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
                {mode === 'imei' && (
                  <span className="px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-amber-500/20 text-amber-300 border border-amber-500/30 shrink-0">
                    IMEI 15
                  </span>
                )}
              </h3>
              <p className="text-[11px] text-neutral-400 truncate">
                {helperText ||
                  (mode === 'imei'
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
        <div className="relative aspect-4/3 w-full bg-black overflow-hidden flex items-center justify-center shrink-0">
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
            <div className="absolute inset-0 pointer-events-none flex flex-col items-center justify-center p-6">
              {/* Wide 1D barcode reticle for IMEI vs square reticle for QR/any */}
              <div
                className={`relative ${
                  mode === 'imei'
                    ? 'w-72 h-36 sm:w-84 sm:h-40'
                    : 'w-60 h-60 sm:w-68 sm:h-68'
                }`}
              >
                <div className="absolute top-0 left-0 w-8 h-8 border-t-3 border-l-3 border-amber-400 rounded-tl-lg shadow-sm" />
                <div className="absolute top-0 right-0 w-8 h-8 border-t-3 border-r-3 border-amber-400 rounded-tr-lg shadow-sm" />
                <div className="absolute bottom-0 left-0 w-8 h-8 border-b-3 border-l-3 border-amber-400 rounded-bl-lg shadow-sm" />
                <div className="absolute bottom-0 right-0 w-8 h-8 border-b-3 border-r-3 border-amber-400 rounded-br-lg shadow-sm" />

                <div className="absolute left-2 right-2 h-0.75 bg-linear-to-r from-transparent via-amber-400 to-transparent shadow-[0_0_12px_#D4AF37] animate-scan-laser" />

                <div className="absolute inset-0 flex items-center justify-center opacity-30">
                  <div className="w-4 h-0.5 bg-amber-400" />
                  <div className="h-4 w-0.5 bg-amber-400 -ml-2" />
                </div>
              </div>

              {/* Status pill under reticle */}
              <div className="mt-4 px-3 py-1.5 rounded-full bg-neutral-950/85 border border-amber-500/35 text-amber-300 text-xs font-medium backdrop-blur-xs flex items-center gap-2">
                <span className="w-2 h-2 rounded-full bg-amber-400 animate-ping" />
                <span>
                  {mode === 'imei'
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
            <div className="absolute inset-0 bg-neutral-950/95 p-6 flex flex-col items-center justify-center text-center z-20">
              <div className="w-14 h-14 rounded-2xl bg-rose-500/20 border border-rose-500/40 flex items-center justify-center text-rose-400 mb-3.5">
                <ShieldAlert className="w-7 h-7" />
              </div>
              <h4 className="text-sm font-bold text-neutral-100 mb-1.5">
                {errorType === 'permission_denied'
                  ? isAr
                    ? 'صلاحية الكاميرا مرفوضة'
                    : 'Accès caméra refusé'
                  : isAr
                  ? 'تعذر تشغيل الكاميرا'
                  : 'Impossible de lancer la caméra'}
              </h4>
              <p className="text-xs text-neutral-400 max-w-xs leading-relaxed mb-4">
                {errorType === 'permission_denied'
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
                  className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-neutral-950 font-bold text-xs flex items-center gap-1.5 transition active:scale-95"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>{t.scanner.retry}</span>
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 rounded-xl bg-neutral-800 hover:bg-neutral-700 text-neutral-300 font-medium text-xs transition"
                >
                  {t.close}
                </button>
              </div>
            </div>
          )}

          {/* IMEI Validation Warning Overlay */}
          {pendingInvalidImei && (
            <div className="absolute inset-0 bg-neutral-950/95 p-6 flex flex-col items-center justify-center text-center z-30">
              <div className="w-14 h-14 rounded-2xl bg-amber-500/20 border border-amber-500/50 flex items-center justify-center text-amber-400 mb-3">
                <AlertTriangle className="w-7 h-7" />
              </div>

              <h4 className="text-sm font-bold text-amber-300 mb-1">
                {isAr ? 'تنبيه: تحقق من الـ IMEI' : 'Attention : IMEI potentiellement invalide'}
              </h4>

              <div className="p-3 my-3 rounded-xl bg-neutral-900 border border-neutral-800 w-full max-w-xs">
                <div className="text-[10px] text-neutral-400 uppercase tracking-wider mb-1">
                  {t.scanner.scannedCode}
                </div>
                <div className="font-mono text-base font-bold text-neutral-100 tracking-wider break-all select-all">
                  {pendingInvalidImei.code}
                </div>
                <div className="text-[11px] text-neutral-400 mt-1">
                  {pendingInvalidImei.code.length} {isAr ? 'أرقام' : 'chiffres'}
                </div>
              </div>

              <p className="text-xs text-neutral-400 max-w-xs leading-relaxed mb-5">
                {pendingInvalidImei.reason}
              </p>

              <div className="flex flex-col sm:flex-row gap-2 w-full max-w-xs">
                <button
                  type="button"
                  onClick={handleRescanInvalidImei}
                  className="flex-1 px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-neutral-950 font-bold text-xs flex items-center justify-center gap-1.5 transition active:scale-95"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>{isAr ? 'إعادة المسح' : 'Rescanner'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleAcceptInvalidImei}
                  className="flex-1 px-3 py-2.5 rounded-xl bg-neutral-800 hover:bg-neutral-700 text-neutral-300 font-semibold text-xs border border-neutral-700 transition"
                >
                  <span>{isAr ? 'استعماله رغم ذلك' : 'Utiliser quand même'}</span>
                </button>
              </div>
            </div>
          )}

          {/* Scanned Success Pill (Visible in continuous mode) */}
          {lastScannedResult && continuous && !duplicateNotice && (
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

          {/* Duplicate Scan Warning Pill (Continuous mode) */}
          {duplicateNotice && continuous && (
            <div className="absolute top-3 inset-x-3 p-2.5 rounded-xl bg-amber-500/95 text-neutral-950 text-xs font-bold flex items-center justify-between shadow-lg animate-in slide-in-from-top-2 duration-200">
              <div className="flex items-center gap-2 min-w-0">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span className="font-mono truncate">{duplicateNotice}</span>
              </div>
              <span className="text-[10px] font-black bg-neutral-950/20 px-2 py-0.5 rounded shrink-0">
                {isAr ? 'ممسوح من قبل' : 'Déjà scanné'}
              </span>
            </div>
          )}
        </div>

        {/* Continuous Scanned History Strip */}
        {continuous && scannedHistory.length > 0 && (
          <div className="px-3.5 py-2.5 bg-neutral-950/90 border-t border-neutral-800 space-y-1.5">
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
        )}

        {/* USB / Bluetooth Douchette Quick Entry Bar */}
        <form
          onSubmit={handleManualUsbSubmit}
          className="px-3 py-2 bg-neutral-950/75 border-t border-neutral-800 flex items-center gap-2"
        >
          <Keyboard className="w-4 h-4 text-amber-400 shrink-0" />
          <input
            type="text"
            value={manualUsbInput}
            onChange={(e) => setManualUsbInput(e.target.value)}
            placeholder={
              isAr
                ? 'أو امسح بسكانير USB / اكتب IMEI واضغط Enter...'
                : 'Ou scan douchette USB / saisir code + Entrée...'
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
        <div className="p-3 bg-neutral-950 border-t border-neutral-800 flex items-center justify-between gap-3 text-xs">
          <div className="text-[11px] text-neutral-400 flex items-center gap-1.5">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
            <span>100% Offline (PWA)</span>
          </div>

          {continuous ? (
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-neutral-950 font-black text-xs transition flex items-center gap-1.5 cursor-pointer"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>
                {isAr
                  ? `تأكيد وإنهاء (${scannedHistory.length})`
                  : `Valider & Fermer (${scannedHistory.length})`}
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
    </div>,
    document.body
  );
};
