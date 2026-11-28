import React, { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { AlertTriangle, Smartphone, Cloud, Check, RefreshCw } from 'lucide-react';
import { db } from '../db';
import { resolveSyncConflict } from '../lib/firebaseSync';
import { SyncConflictItem } from '../types';
import { Modal } from './Modal';
import { useI18n } from '../i18n';

interface SyncConflictsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

const TABLE_LABELS_AR: Record<string, string> = {
  products: 'السلعة / الهواتف',
  customers: 'الزبناء والكريدي',
  sales: 'المبيعات والبونات',
  repairs: 'الإصلاحات',
  spare_parts: 'قطع الغيار',
  warranties: 'الضمانات',
  sav_tickets: 'تذاكر SAV',
  cash_closures: 'إغلاق الصندوق',
  customer_payments: 'أداءات الزبناء',
  credit_audit_logs: 'سجل الكريدي',
  stock_movements: 'حركات المخزون',
  expenses: 'المصاريف',
  recurring_expenses: 'المصاريف الدورية',
  customExpenseCategories: 'تصنيفات المصاريف',
  suppliers: 'الموردون',
  supplier_payments: 'دفعات الموردين',
  supplier_purchase_orders: 'فواتير الموردين',
  activity_logs: 'سجل الأنشطة',
  settings: 'الإعدادات',
};

function getRecordTitle(rec: any, fallbackUuid: string): string {
  if (!rec) return fallbackUuid.slice(0, 8);
  return (
    rec.bonNumber ||
    rec.repairNumber ||
    rec.name ||
    rec.customerName ||
    rec.category ||
    rec.date ||
    fallbackUuid.slice(0, 8)
  );
}

function summarizeRecord(rec: any): string[] {
  if (!rec) return [];
  const lines: string[] = [];
  if (rec.totalAmount !== undefined) lines.push(`المجموع: ${rec.totalAmount} DH`);
  if (rec.remainingAmount !== undefined) lines.push(`الباقي: ${rec.remainingAmount} DH`);
  if (rec.totalCredit !== undefined) lines.push(`الكريدي: ${rec.totalCredit} DH`);
  if (rec.quantity !== undefined) lines.push(`الكمية: ${rec.quantity}`);
  if (rec.retailPrice !== undefined) lines.push(`ثمن البيع: ${rec.retailPrice} DH`);
  if (rec.agreedPrice !== undefined) lines.push(`الثمن المتفق عليه: ${rec.agreedPrice} DH`);
  if (rec.status) lines.push(`الحالة: ${rec.status}`);
  if (rec.deleted_at) lines.push(`محذوف في: ${String(rec.deleted_at).slice(0, 16).replace('T', ' ')}`);
  if (lines.length === 0 && rec.phone) lines.push(`الهاتف: ${rec.phone}`);
  return lines;
}

export const SyncConflictsModal: React.FC<SyncConflictsModalProps> = ({ isOpen, onClose }) => {
  const { language } = useI18n();
  const isAr = language === 'ar';
  const [resolvingId, setResolvingId] = useState<number | null>(null);

  const conflicts =
    useLiveQuery(async () => {
      try {
        return await db.syncConflicts.filter((c) => !c.resolved).toArray();
      } catch {
        return [] as SyncConflictItem[];
      }
    }, []) || [];

  const handleResolve = async (conflict: SyncConflictItem, choice: 'keep_local' | 'keep_cloud') => {
    if (!conflict.id) return;
    setResolvingId(conflict.id);
    try {
      await resolveSyncConflict(conflict.id, choice);
    } finally {
      setResolvingId(null);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={
        isAr
          ? `حل تعارضات المزامنة (${conflicts.length})`
          : `Résoudre les conflits de sync (${conflicts.length})`
      }
      maxWidth="2xl"
    >
      <div dir={isAr ? 'rtl' : 'ltr'} className="space-y-4 max-h-[70vh] overflow-y-auto pe-1">
        {conflicts.length === 0 ? (
          <div className="py-10 text-center space-y-2">
            <div className="w-12 h-12 rounded-2xl bg-emerald-500/15 border border-emerald-500/40 text-emerald-400 flex items-center justify-center mx-auto">
              <Check className="w-6 h-6" />
            </div>
            <p className="text-sm font-bold text-white">
              {isAr ? 'لا يوجد أي تعارض حالياً — كلشي مزامن ✓' : 'Aucun conflit actif — tout est synchronisé ✓'}
            </p>
          </div>
        ) : (
          conflicts.map((conflict) => {
            const title = getRecordTitle(
              conflict.localRecord || conflict.remoteRecord,
              conflict.entityUuid
            );
            const tableLabel = TABLE_LABELS_AR[conflict.entityTable] || conflict.entityTable;
            const localSummary = summarizeRecord(conflict.localRecord);
            const cloudSummary = summarizeRecord(conflict.remoteRecord);
            const isBusy = resolvingId === conflict.id;

            return (
              <div
                key={conflict.id}
                className="p-4 rounded-2xl bg-neutral-950/90 border border-amber-500/40 space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-neutral-800 pb-2.5">
                  <div className="flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                    <div>
                      <div className="text-xs font-black text-white">
                        {tableLabel}: <span className="text-amber-300">{title}</span>
                      </div>
                      <div className="text-[10px] font-mono text-neutral-400">
                        UUID: {conflict.entityUuid.slice(0, 12)}...
                      </div>
                    </div>
                  </div>
                  <span className="text-[10px] font-mono text-neutral-400">
                    {conflict.detectedAt?.slice(0, 16).replace('T', ' ')}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  {/* Local Version */}
                  <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 space-y-2">
                    <div className="flex items-center justify-between text-amber-300 font-black">
                      <span className="flex items-center gap-1.5">
                        <Smartphone className="w-3.5 h-3.5" />
                        <span>{isAr ? 'النسخة المحلية (هاد الجهاز)' : 'Version Locale'}</span>
                      </span>
                      <span className="text-[10px] font-mono text-neutral-300">
                        {conflict.localRecord?.updated_at?.slice(11, 19) || ''}
                      </span>
                    </div>
                    <div className="space-y-1 text-[11px] text-neutral-200">
                      {localSummary.map((line, i) => (
                        <div key={i}>{line}</div>
                      ))}
                    </div>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleResolve(conflict, 'keep_local')}
                      className="w-full py-2 px-3 rounded-lg bg-amber-400 hover:bg-amber-300 text-neutral-950 font-black text-xs transition cursor-pointer disabled:opacity-50 flex items-center justify-center gap-1.5"
                    >
                      {isBusy ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                      <span>{isAr ? 'خليه محلي (Keep Local)' : 'Garder Local'}</span>
                    </button>
                  </div>

                  {/* Cloud Version */}
                  <div className="p-3 rounded-xl bg-sky-500/10 border border-sky-500/30 space-y-2">
                    <div className="flex items-center justify-between text-sky-300 font-black">
                      <span className="flex items-center gap-1.5">
                        <Cloud className="w-3.5 h-3.5" />
                        <span>{isAr ? 'نسخة السحابة (جهاز آخر)' : 'Version Cloud'}</span>
                      </span>
                      <span className="text-[10px] font-mono text-neutral-300">
                        {conflict.remoteRecord?.updated_at?.slice(11, 19) || ''}
                      </span>
                    </div>
                    <div className="space-y-1 text-[11px] text-neutral-200">
                      {cloudSummary.map((line, i) => (
                        <div key={i}>{line}</div>
                      ))}
                    </div>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleResolve(conflict, 'keep_cloud')}
                      className="w-full py-2 px-3 rounded-lg bg-sky-400 hover:bg-sky-300 text-neutral-950 font-black text-xs transition cursor-pointer disabled:opacity-50 flex items-center justify-center gap-1.5"
                    >
                      {isBusy ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Cloud className="w-3.5 h-3.5" />}
                      <span>{isAr ? 'خليه سحابي (Keep Cloud)' : 'Garder Cloud'}</span>
                    </button>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
    </Modal>
  );
};
