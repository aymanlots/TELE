import React, { useState, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import {
  Download,
  Share,
  PlusSquare,
  CheckCircle2,
  X,
  Smartphone,
  MoreVertical,
  MonitorDown,
} from 'lucide-react';
import { usePWAInstall } from '../lib/usePWAInstall';
import { useI18n } from '../i18n';

interface InstallGuideModalProps {
  isOpen: boolean;
  onClose: () => void;
  isIOS: boolean;
  isAndroid: boolean;
  isInstalled: boolean;
  isInstallable: boolean;
  onTriggerInstall: () => void;
}

export const InstallGuideModal: React.FC<InstallGuideModalProps> = ({
  isOpen,
  onClose,
  isIOS,
  isAndroid,
  isInstalled,
  isInstallable,
  onTriggerInstall,
}) => {
  const { language } = useI18n();
  const isAr = language === 'ar';

  if (!isOpen) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center bg-black/75 backdrop-blur-sm p-3 sm:p-4"
      onClick={onClose}
    >
      <div
        dir={isAr ? 'rtl' : 'ltr'}
        className="w-full max-w-md rounded-2xl bg-neutral-900 border border-amber-500/40 p-4 sm:p-5 shadow-2xl text-neutral-100 space-y-4 max-h-[92dvh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-neutral-800 pb-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-amber-500/15 border border-amber-500/35 flex items-center justify-center text-amber-400">
              {isIOS ? <Share className="w-4 h-4" /> : <Download className="w-4 h-4" />}
            </div>
            <div>
              <h3 className="text-sm font-black text-amber-400">
                {isIOS
                  ? isAr
                    ? 'تثبيت التطبيق على iPhone / iPad'
                    : "Installer sur iPhone / iPad"
                  : isAr
                  ? 'تحميل وتثبيت التطبيق'
                  : "Télécharger et installer l'application"}
              </h3>
              <p className="text-[11px] text-neutral-400">
                {isIOS ? 'Safari (iOS)' : isAndroid ? 'Android Chrome' : 'Chrome / Edge'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label={isAr ? 'إغلاق' : 'Fermer'}
            className="p-1.5 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-neutral-300 cursor-pointer transition"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {isInstalled ? (
          <div className="p-3.5 rounded-xl bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 text-xs font-bold flex items-center gap-2.5">
            <CheckCircle2 className="w-5 h-5 shrink-0" />
            <span>
              {isAr
                ? 'التطبيق مثبت مسبقاً على جهازك ويعمل كتطبيق مستقل!'
                : "L'application est déjà installée sur cet appareil !"}
            </span>
          </div>
        ) : isIOS ? (
          <div className="space-y-3 text-xs">
            <p className="text-neutral-300 leading-relaxed">
              {isAr
                ? 'متصفح Safari فـ iPhone كيدعم التثبيت اليدوي السريع عبر 3 خطوات بسيطة:'
                : "Safari sur iPhone installe l'application en 3 étapes simples :"}
            </p>

            {/* Step 1: Partager */}
            <div className="flex items-center gap-3 p-3 rounded-xl bg-neutral-950 border border-neutral-800">
              <div className="w-10 h-10 rounded-xl bg-sky-500/15 border border-sky-500/35 text-sky-400 flex items-center justify-center shrink-0">
                <Share className="w-5 h-5" />
              </div>
              <div className="flex-1">
                <div className="font-black text-white">
                  1. {isAr ? 'اضغط على زر المشاركة (Partager)' : 'Appuyez sur Partager'}
                </div>
                <div className="text-[11px] text-neutral-400 mt-0.5">
                  {isAr
                    ? 'الأيقونة اللي فيها مربع وسهم طالع الفوق في شريط Safari بالأسفل'
                    : "L'icône carré avec une flèche vers le haut dans Safari"}
                </div>
              </div>
            </div>

            {/* Step 2: Sur l'écran d'accueil / Ajouter à l'écran d'accueil */}
            <div className="flex items-center gap-3 p-3 rounded-xl bg-neutral-950 border border-neutral-800">
              <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/35 text-amber-400 flex items-center justify-center shrink-0">
                <PlusSquare className="w-5 h-5" />
              </div>
              <div className="flex-1">
                <div className="font-black text-white">
                  2.{' '}
                  {isAr
                    ? 'اختر « Ajouter à l’écran d’accueil »'
                    : "Sélectionnez « Sur l'écran d'accueil »"}
                </div>
                <div className="text-[11px] text-neutral-400 mt-0.5">
                  {isAr
                    ? 'أو « إضافة إلى الشاشة الرئيسية » من القائمة'
                    : 'Faites défiler la liste puis appuyez dessus'}
                </div>
              </div>
            </div>

            {/* Step 3: Ajouter */}
            <div className="flex items-center gap-3 p-3 rounded-xl bg-neutral-950 border border-neutral-800">
              <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/35 text-emerald-400 flex items-center justify-center shrink-0 font-black text-xs">
                OK
              </div>
              <div className="flex-1">
                <div className="font-black text-white">
                  3. {isAr ? 'اضغط على « Ajouter » (إضافة)' : 'Appuyez sur « Ajouter »'}
                </div>
                <div className="text-[11px] text-neutral-400 mt-0.5">
                  {isAr
                    ? 'غادي يبان التطبيق مباشرة في شاشة الأيفون بحال أي تطبيق رسمي'
                    : "L'icône apparaîtra sur votre écran d'accueil"}
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-3 text-xs text-neutral-300 leading-relaxed">
            {isInstallable && (
              <button
                type="button"
                onClick={onTriggerInstall}
                className="w-full py-3 px-4 rounded-xl bg-amber-500 hover:bg-amber-400 text-neutral-950 font-black text-xs transition cursor-pointer flex items-center justify-center gap-2 shadow-lg shadow-amber-500/20"
              >
                <Download className="w-4 h-4" />
                <span>{isAr ? 'تثبيت التطبيق الآن' : "Installer l'application maintenant"}</span>
              </button>
            )}

            <div className="p-3.5 rounded-xl bg-neutral-950 border border-neutral-800 space-y-2.5">
              <div className="font-bold text-white flex items-center gap-2">
                {isAndroid ? (
                  <Smartphone className="w-4 h-4 text-amber-400 shrink-0" />
                ) : (
                  <MonitorDown className="w-4 h-4 text-amber-400 shrink-0" />
                )}
                <span>
                  {isAr
                    ? 'إلا ما طلعش ليك نافذة التثبيت التلقائية:'
                    : "Si la fenêtre d'installation ne s'ouvre pas automatiquement :"}
                </span>
              </div>

              <div className="space-y-2 text-[11px] text-neutral-300">
                <div className="flex items-start gap-2">
                  <MoreVertical className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <span>
                    {isAr ? (
                      <>
                        <strong>الهاتف (Android Chrome):</strong> ضغط على النقط الثلاث <strong>⋮</strong> الفوق واختر{' '}
                        <strong className="text-amber-300">«تثبيت التطبيق»</strong> أو{' '}
                        <strong className="text-amber-300">«إضافة إلى الشاشة الرئيسية»</strong>.
                      </>
                    ) : (
                      <>
                        <strong>Android (Chrome) :</strong> appuyez sur <strong>⋮</strong> puis{' '}
                        <strong className="text-amber-300">« Installer l'application »</strong>.
                      </>
                    )}
                  </span>
                </div>

                <div className="flex items-start gap-2">
                  <MonitorDown className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <span>
                    {isAr ? (
                      <>
                        <strong>الحاسوب (Chrome / Edge):</strong> ضغط على أيقونة التثبيت في يمين شريط العنوان (URL).
                      </>
                    ) : (
                      <>
                        <strong>PC (Chrome / Edge) :</strong> cliquez sur l'icône d'installation dans la barre d'adresse.
                      </>
                    )}
                  </span>
                </div>
              </div>
            </div>
          </div>
        )}

        <button
          type="button"
          onClick={onClose}
          className="w-full rounded-xl bg-amber-500 hover:bg-amber-400 text-neutral-950 py-2.5 text-xs font-black transition cursor-pointer"
        >
          {isIOS
            ? isAr
              ? 'فهمت'
              : 'Compris'
            : isAr
            ? 'إغلاق'
            : 'Fermer'}
        </button>
      </div>
    </div>,
    document.body
  );
};

/**
 * Header Install Button:
 * - On PC (Chrome/Edge) and Android (Chrome): ONLY visible when `deferredPrompt` is available (`isInstallable`),
 *   and clicking it directly triggers `deferredPrompt.prompt()`.
 * - On iOS Safari: opens the illustrated iOS Safari install guide modal.
 * - Automatically hides when installed (`appinstalled` or standalone mode).
 */
export const PWAInstallButton: React.FC = () => {
  const { isInstallable, isInstalled, isIOS, isAndroid, handleInstallClick } = usePWAInstall();
  const [showGuideModal, setShowGuideModal] = useState(false);
  const { language, t } = useI18n();
  const isAr = language === 'ar';

  useEffect(() => {
    if (isInstalled) {
      setShowGuideModal(false);
    }
  }, [isInstalled]);

  const onInstallButtonClick = useCallback(() => {
    void handleInstallClick({
      onIOS: () => setShowGuideModal(true),
      onUnavailable: () => setShowGuideModal(true),
      onAccepted: () => setShowGuideModal(false),
    });
  }, [handleInstallClick]);

  if (isInstalled) {
    return null;
  }

  // On PC / Android: show ONLY when deferredPrompt is ready so click opens browser install dialog directly
  if (!isInstallable && !isIOS) {
    return null;
  }

  return (
    <>
      <button
        type="button"
        onClick={onInstallButtonClick}
        className="px-3 py-2 sm:py-2.5 rounded-2xl bg-amber-500 hover:bg-amber-400 text-neutral-950 border border-amber-300 flex items-center gap-2 text-xs font-black transition cursor-pointer shadow-md active:scale-95 shrink-0"
        title={isAr ? 'تثبيت التطبيق' : t.settings.installApp}
      >
        {isIOS ? <Share className="w-4 h-4 shrink-0" /> : <Download className="w-4 h-4 shrink-0" />}
        <span className="hidden sm:inline">
          {isAr ? 'تثبيت التطبيق' : t.settings.installApp}
        </span>
      </button>

      <InstallGuideModal
        isOpen={showGuideModal}
        onClose={() => setShowGuideModal(false)}
        isIOS={isIOS}
        isAndroid={isAndroid}
        isInstalled={isInstalled}
        isInstallable={isInstallable}
        onTriggerInstall={onInstallButtonClick}
      />
    </>
  );
};

/**
 * Compact download button (LockScreen & SettingsPage header):
 * Uses the exact same `handleInstallClick()` function:
 * - Android / PC with deferredPrompt -> triggers browser install popup directly!
 * - iPhone (iOS Safari) -> opens illustrated Safari instructions modal.
 * - Auto-closes modal on `appinstalled`.
 */
export const CompactDownloadButton: React.FC<{ className?: string }> = ({ className = '' }) => {
  const { isInstallable, isInstalled, isIOS, isAndroid, handleInstallClick } = usePWAInstall();
  const [showGuideModal, setShowGuideModal] = useState(false);
  const { language } = useI18n();
  const isAr = language === 'ar';

  useEffect(() => {
    if (isInstalled) {
      setShowGuideModal(false);
    }
  }, [isInstalled]);

  const onButtonClick = useCallback(() => {
    void handleInstallClick({
      onIOS: () => setShowGuideModal(true),
      onUnavailable: () => setShowGuideModal(true),
      onAccepted: () => setShowGuideModal(false),
    });
  }, [handleInstallClick]);

  if (isInstalled) {
    return null;
  }

  return (
    <>
      <button
        type="button"
        onClick={onButtonClick}
        title={isAr ? 'تحميل وتثبيت التطبيق على الجهاز' : "Télécharger / Installer l'application"}
        aria-label={isAr ? 'تحميل التطبيق' : "Télécharger l'application"}
        className={`inline-flex items-center justify-center w-9 h-9 rounded-xl bg-black/40 hover:bg-amber-500/20 backdrop-blur-md border border-amber-500/35 hover:border-amber-400 text-amber-400 transition cursor-pointer shadow-md active:scale-95 shrink-0 ${className}`}
      >
        <Download className="w-4 h-4" />
      </button>

      <InstallGuideModal
        isOpen={showGuideModal}
        onClose={() => setShowGuideModal(false)}
        isIOS={isIOS}
        isAndroid={isAndroid}
        isInstalled={isInstalled}
        isInstallable={isInstallable}
        onTriggerInstall={onButtonClick}
      />
    </>
  );
};
