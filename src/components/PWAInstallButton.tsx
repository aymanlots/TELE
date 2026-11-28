import React, { useState } from 'react';
import { Download, Share, X, CheckCircle2, Smartphone } from 'lucide-react';
import { usePWAInstall } from '../lib/usePWAInstall';
import { useI18n } from '../i18n';

export const PWAInstallButton: React.FC = () => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);
  const { t } = useI18n();

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        onClick={install}
        className="flex items-center gap-2 px-3 py-1.5 text-xs font-semibold rounded-lg bg-amber-500/10 text-amber-400 border border-amber-500/30 hover:bg-amber-500/20 transition-colors shrink-0"
        title={t.settings.installApp}
      >
        <Download className="w-3.5 h-3.5 text-amber-400" />
        <span className="hidden sm:inline">{t.settings.installApp}</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          onClick={() => setShowIOSGuide(true)}
          className="flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-lg border border-neutral-700 bg-neutral-800 text-neutral-300 hover:bg-neutral-700 transition shrink-0"
        >
          <Share className="w-3.5 h-3.5 text-amber-400" />
          <span className="hidden sm:inline">PWA iOS</span>
        </button>

        {showIOSGuide && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
            <div className="w-full max-w-sm rounded-xl bg-neutral-900 border border-neutral-800 p-6 shadow-2xl text-neutral-100">
              <h3 className="text-base font-semibold text-amber-400">
                {t.settings.installApp} (iPhone / iPad)
              </h3>
              <p className="mt-3 text-xs text-neutral-300 space-y-2 leading-relaxed">
                1. Appuyez sur le bouton <strong>Partager</strong> <Share className="w-3 h-3 inline mx-1" /> dans la barre Safari.<br />
                2. Faites défiler et sélectionnez <strong>Sur l'écran d'accueil</strong>.<br />
                3. L'application fonctionnera ensuite 100% hors-ligne.
              </p>
              <button
                onClick={() => setShowIOSGuide(false)}
                className="mt-5 w-full rounded-lg bg-neutral-800 hover:bg-neutral-700 py-2 text-xs font-semibold text-neutral-200 transition"
              >
                {t.close}
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};

/**
 * Small always-visible download emoji button for LockScreen & SettingsPage
 */
export const CompactDownloadButton: React.FC<{ className?: string }> = ({ className = '' }) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuideModal, setShowGuideModal] = useState(false);
  const { language, t } = useI18n();
  const isAr = language === 'ar';

  const handleClick = async () => {
    if (isInstallable) {
      const ok = await install();
      if (ok) return;
    }
    setShowGuideModal(true);
  };

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        title={isAr ? 'تحميل وتثبيت التطبيق على الجهاز' : "Télécharger / Installer l'application"}
        aria-label={isAr ? 'تحميل التطبيق' : "Télécharger l'application"}
        className={`inline-flex items-center justify-center w-9 h-9 rounded-xl bg-black/40 hover:bg-amber-500/20 backdrop-blur-md border border-amber-500/35 hover:border-amber-400 text-base transition cursor-pointer shadow-md active:scale-95 shrink-0 ${className}`}
      >
        <span role="img" aria-hidden="true" className="leading-none">
          📥
        </span>
      </button>

      {showGuideModal && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
          onClick={() => setShowGuideModal(false)}
        >
          <div
            dir={isAr ? 'rtl' : 'ltr'}
            className="w-full max-w-sm rounded-2xl bg-neutral-900 border border-amber-500/40 p-5 shadow-2xl text-neutral-100 space-y-3.5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-neutral-800 pb-2.5">
              <div className="flex items-center gap-2">
                <span className="text-lg">📥</span>
                <h3 className="text-sm font-black text-amber-400">
                  {isAr ? 'تحميل وتثبيت التطبيق' : "Installer l'application"}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowGuideModal(false)}
                className="p-1.5 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-neutral-300 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {isInstalled ? (
              <div className="p-3 rounded-xl bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 text-xs font-bold flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>
                  {isAr
                    ? 'التطبيق مثبت مسبقاً على جهازك ويعمل كبرنامج مستقل!'
                    : "L'application est déjà installée sur cet appareil !"}
                </span>
              </div>
            ) : isIOS ? (
              <div className="text-xs text-neutral-300 space-y-2 leading-relaxed">
                <p className="font-bold text-white flex items-center gap-1.5">
                  <Smartphone className="w-4 h-4 text-amber-400" />
                  <span>{isAr ? 'طريقة التثبيت على iPhone / iPad:' : 'Installation sur iPhone / iPad :'}</span>
                </p>
                <p>
                  1. {isAr ? 'اضغط على زر المشاركة' : 'Appuyez sur Partager'}{' '}
                  <Share className="w-3.5 h-3.5 inline mx-1 text-amber-400" />{' '}
                  {isAr ? 'في متصفح Safari.' : 'dans Safari.'}
                  <br />
                  2. {isAr ? 'اختر "إضافة إلى الشاشة الرئيسية" (Sur l\'écran d\'accueil).' : 'Sélectionnez « Sur l\'écran d\'accueil ».'}
                </p>
              </div>
            ) : (
              <div className="text-xs text-neutral-300 space-y-2 leading-relaxed">
                <p className="font-bold text-white flex items-center gap-1.5">
                  <Smartphone className="w-4 h-4 text-amber-400" />
                  <span>
                    {isAr
                      ? 'لتثبيت التطبيق على الهاتف أو الحاسوب:'
                      : 'Installer sur téléphone ou PC :'}
                  </span>
                </p>
                <p>
                  {isAr ? (
                    <>
                      • على الهاتف (Chrome): اضغط على القائمة <strong>⋮</strong> ثم اختر{' '}
                      <strong className="text-amber-300">«تثبيت التطبيق»</strong> أو{' '}
                      <strong className="text-amber-300">«إضافة إلى الشاشة الرئيسية»</strong>.<br />
                      • على الحاسوب (Chrome / Edge): اضغط على أيقونة التثبيت في شريط العنوان بالأعلى.
                    </>
                  ) : (
                    <>
                      • Sur Android (Chrome) : appuyez sur <strong>⋮</strong> puis{' '}
                      <strong className="text-amber-300">« Installer l'application »</strong>.<br />
                      • Sur PC (Chrome / Edge) : cliquez sur l'icône d'installation dans la barre d'adresse.
                    </>
                  )}
                </p>
              </div>
            )}

            <button
              type="button"
              onClick={() => setShowGuideModal(false)}
              className="w-full rounded-xl bg-amber-500 hover:bg-amber-400 text-neutral-950 py-2 text-xs font-black transition cursor-pointer"
            >
              {t.close || (isAr ? 'إغلاق' : 'Fermer')}
            </button>
          </div>
        </div>
      )}
    </>
  );
};

