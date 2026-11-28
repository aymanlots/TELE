import React, { useEffect, useState } from 'react';
import { Cloud, RefreshCw, WifiOff, AlertTriangle, CheckCircle2 } from 'lucide-react';
import {
  subscribeSyncStatus,
  getSyncStatusSnapshot,
  triggerCloudSync,
  SyncStatusSnapshot,
} from '../lib/firebaseSync';

interface SyncStatusBadgeProps {
  onOpenConflicts?: () => void;
  onOpenSettings?: () => void;
  showLastSync?: boolean;
  className?: string;
}

export const SyncStatusBadge: React.FC<SyncStatusBadgeProps> = ({
  onOpenConflicts,
  onOpenSettings,
  showLastSync = false,
  className = '',
}) => {
  const [snap, setSnap] = useState<SyncStatusSnapshot>(() => getSyncStatusSnapshot());

  useEffect(() => {
    return subscribeSyncStatus((next) => setSnap(next));
  }, []);

  const hasConflict = snap.conflictCount > 0;
  const isOffline = snap.status === 'offline';
  const isError = snap.status === 'error' || snap.failedCount > 0;
  const isSyncingOrPending = snap.isSyncing || snap.status === 'pending' || snap.pendingCount > 0;

  let label = 'مزامن ✓';
  let styleClass =
    'bg-emerald-500/15 border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/25';
  let Icon = CheckCircle2;

  if (hasConflict) {
    label = `كاين تعارض - شوفو (${snap.conflictCount})`;
    styleClass =
      'bg-rose-500/20 border-rose-500/55 text-rose-200 hover:bg-rose-500/30 animate-pulse';
    Icon = AlertTriangle;
  } else if (isOffline) {
    label = 'بلا كونيكسيون - غادي يتزامن من بعد';
    styleClass = 'bg-amber-500/15 border-amber-500/40 text-amber-300';
    Icon = WifiOff;
  } else if (isSyncingOrPending) {
    label = snap.pendingCount > 0 ? `كيتزامن... (${snap.pendingCount})` : 'كيتزامن...';
    styleClass = 'bg-sky-500/15 border-sky-500/40 text-sky-300';
    Icon = RefreshCw;
  } else if (isError) {
    label = `خطأ فالمزامنة (${snap.failedCount})`;
    styleClass = 'bg-rose-500/15 border-rose-500/40 text-rose-300 hover:bg-rose-500/25';
    Icon = AlertTriangle;
  } else {
    label = 'مزامن ✓';
    Icon = Cloud;
  }

  const handleClick = () => {
    if (hasConflict && onOpenConflicts) {
      onOpenConflicts();
      return;
    }
    if (isError && onOpenSettings) {
      onOpenSettings();
      return;
    }
    if (!isOffline) {
      triggerCloudSync();
    }
  };

  return (
    <div className={`inline-flex flex-wrap items-center gap-2 ${className}`}>
      <button
        type="button"
        onClick={handleClick}
        className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border text-xs font-black transition cursor-pointer shadow-sm ${styleClass}`}
        title={snap.lastError || label}
      >
        <Icon className={`w-3.5 h-3.5 shrink-0 ${isSyncingOrPending && !isOffline ? 'animate-spin' : ''}`} />
        <span>{label}</span>
      </button>

      {showLastSync && snap.lastSyncedAt && (
        <span className="text-[10px] font-mono text-neutral-300/80">
          {snap.lastSyncedAt.slice(0, 16).replace('T', ' ')}
        </span>
      )}
    </div>
  );
};
