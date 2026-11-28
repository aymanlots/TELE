import {
  collection,
  doc,
  onSnapshot,
  Unsubscribe,
  getDoc,
  getDocs,
  writeBatch,
} from 'firebase/firestore';
import {
  firestore,
  ensureFirebaseAuth,
  handleFirestoreError,
  OperationType,
  getActiveShopPhoneNumber,
  normalizeShopPhoneNumber,
  cleanForFirestore,
  findUndefinedPaths,
  safeSetDoc,
} from '../firebase';
import { db, getDeviceId, getCurrentUserContext, setImmutableTrialEndDate } from '../db';

export { cleanForFirestore, findUndefinedPaths };

export type SyncStatusState = 'synced' | 'pending' | 'offline' | 'error' | 'unconfigured';

export interface SyncStatusSnapshot {
  status: SyncStatusState;
  pendingCount: number;
  failedCount: number;
  conflictCount: number;
  lastSyncedAt: string | null;
  lastError: string | null;
  isSyncing: boolean;
  isInitialPulling: boolean;
  pullProgressPct: number;
  pullMessage: string;
  cloudProvider: 'firebase';
  phoneNumber: string;
}

export const LAST_SYNC_STORAGE_KEY = 'golden_shop_firebase_last_sync_at';
export const MAX_OUTBOX_ATTEMPTS = 5;

// Owner-only collections that employees must NOT sync (neither push nor pull)
export const OWNER_ONLY_TABLES = new Set<string>([
  'expenses',
  'recurring_expenses',
  'customExpenseCategories',
  'suppliers',
  'supplier_payments',
  'supplier_purchase_orders',
]);

// Append-only immutable audit/movement logs that never mutate once created
const INSERT_ONLY_TABLES = new Set<string>([
  'stock_movements',
  'credit_audit_logs',
  'activity_logs',
]);

// Local-only settings keys that must NEVER be synced to cloud
export function isLocalOnlySettingKey(key?: string): boolean {
  if (!key) return false;
  return (
    key === 'access_security_state' ||
    key.startsWith('seq_') ||
    key.startsWith('lastBackup')
  );
}

// Only shared store settings documents sync to Firestore
const SYNCABLE_SETTINGS_KEYS = new Set<string>(['store_settings', 'pos_bundles']);

type SyncListener = (snapshot: SyncStatusSnapshot) => void;
const listeners = new Set<SyncListener>();

let currentSnapshot: SyncStatusSnapshot = {
  status: typeof navigator !== 'undefined' && navigator.onLine ? 'synced' : 'offline',
  pendingCount: 0,
  failedCount: 0,
  conflictCount: 0,
  lastSyncedAt: localStorage.getItem(LAST_SYNC_STORAGE_KEY),
  lastError: null,
  isSyncing: false,
  isInitialPulling: false,
  pullProgressPct: 0,
  pullMessage: '',
  cloudProvider: 'firebase',
  phoneNumber: getActiveShopPhoneNumber(),
};

function notifyListeners() {
  for (const l of listeners) {
    l({ ...currentSnapshot });
  }
}

export function getSyncStatusSnapshot(): SyncStatusSnapshot {
  return { ...currentSnapshot };
}

export function subscribeSyncStatus(listener: SyncListener): () => void {
  listeners.add(listener);
  refreshSyncCounts().then(() => listener({ ...currentSnapshot }));
  return () => {
    listeners.delete(listener);
  };
}

export async function refreshSyncCounts(): Promise<void> {
  try {
    const { role } = getCurrentUserContext();
    const allOutbox = await db.outbox.toArray();
    const visibleOutbox =
      role === 'employee'
        ? allOutbox.filter(
            (item) => !OWNER_ONLY_TABLES.has(item.table) && item.table !== 'settings'
          )
        : allOutbox;

    const failedItems = visibleOutbox.filter(
      (item) => (item.attempts || 0) >= MAX_OUTBOX_ATTEMPTS
    );
    const pendingItems = visibleOutbox.filter(
      (item) => (item.attempts || 0) < MAX_OUTBOX_ATTEMPTS
    );

    const pendingCount = pendingItems.length;
    const failedCount = failedItems.length;
    const conflictCount = await db.syncConflicts.filter((c) => !c.resolved).count();
    const online = typeof navigator !== 'undefined' ? navigator.onLine : true;
    const activePhone = getActiveShopPhoneNumber();

    const latestFailedError =
      failedItems.length > 0
        ? failedItems[failedItems.length - 1].lastError || 'تعذر إرسال بعض التغييرات'
        : currentSnapshot.lastError;

    let nextStatus: SyncStatusState = currentSnapshot.status;
    if (!online) {
      nextStatus = 'offline';
    } else if (!activePhone) {
      nextStatus = 'unconfigured';
    } else if (failedCount > 0 || Boolean(latestFailedError && pendingCount > 0)) {
      nextStatus = 'error';
    } else if (pendingCount > 0 || currentSnapshot.isSyncing) {
      nextStatus = 'pending';
    } else {
      nextStatus = 'synced';
    }

    currentSnapshot = {
      ...currentSnapshot,
      status: nextStatus,
      pendingCount,
      failedCount,
      conflictCount,
      lastError: failedCount > 0 ? latestFailedError || null : currentSnapshot.lastError,
      phoneNumber: activePhone,
    };
    notifyListeners();
  } catch {}
}

/**
 * Mapping between local Dexie tables (21 total: 19 synced + 2 local-only [outbox, syncConflicts])
 * and Firestore subcollection names under shops/{phoneNumber}/{collectionName}
 */
export const TABLE_MAP: Record<string, { dexieTable: string; collectionName: string }> = {
  settings: { dexieTable: 'settings', collectionName: 'settings' },
  products: { dexieTable: 'products', collectionName: 'products' },
  customers: { dexieTable: 'customers', collectionName: 'customers' },
  sales: { dexieTable: 'sales', collectionName: 'sales' },
  warranties: { dexieTable: 'warranties', collectionName: 'warranties' },
  sav_tickets: { dexieTable: 'savTickets', collectionName: 'sav_tickets' },
  repairs: { dexieTable: 'repairs', collectionName: 'repairs' },
  spare_parts: { dexieTable: 'spareParts', collectionName: 'spare_parts' },
  suppliers: { dexieTable: 'suppliers', collectionName: 'suppliers' },
  supplier_payments: { dexieTable: 'supplierPayments', collectionName: 'supplier_payments' },
  supplier_purchase_orders: {
    dexieTable: 'supplierPurchaseOrders',
    collectionName: 'supplier_purchase_orders',
  },
  customer_payments: { dexieTable: 'customerPayments', collectionName: 'customer_payments' },
  credit_audit_logs: { dexieTable: 'creditAuditLogs', collectionName: 'credit_audit_logs' },
  expenses: { dexieTable: 'expenses', collectionName: 'expenses' },
  recurring_expenses: { dexieTable: 'recurringExpenses', collectionName: 'recurring_expenses' },
  customExpenseCategories: {
    dexieTable: 'customExpenseCategories',
    collectionName: 'customExpenseCategories',
  },
  stock_movements: { dexieTable: 'stockMovements', collectionName: 'stock_movements' },
  cash_closures: { dexieTable: 'cashClosures', collectionName: 'cash_closures' },
  activity_logs: { dexieTable: 'activityLogs', collectionName: 'activity_logs' },
};

export const SYNCABLE_COLLECTIONS: string[] = [
  'products',
  'customers',
  'sales',
  'repairs',
  'spare_parts',
  'warranties',
  'sav_tickets',
  'cash_closures',
  'customer_payments',
  'credit_audit_logs',
  'stock_movements',
  'expenses',
  'recurring_expenses',
  'customExpenseCategories',
  'suppliers',
  'supplier_payments',
  'supplier_purchase_orders',
  'activity_logs',
  'settings',
];

function sanitizeForFirestore(payload: Record<string, any>, docId: string, phone: string): Record<string, any> {
  const rawCopy: Record<string, any> = { ...(payload || {}) };
  if (typeof rawCopy.id === 'number') {
    delete rawCopy.id;
  }
  rawCopy.uuid = payload?.uuid || docId;
  rawCopy.phone = phone;
  rawCopy.shop_id = payload?.shop_id || phone;
  rawCopy.device_id = payload?.device_id || getDeviceId();
  rawCopy.updated_at = payload?.updated_at || new Date().toISOString();
  return cleanForFirestore(rawCopy);
}

/**
 * Push an item to Firestore under shops/{phoneNumber}/{collectionName}/{docId}
 * On delete, ALWAYS sends a soft delete (deleted_at) via safeSetDoc(..., { merge: true }). Never hard-deletes.
 */
async function pushItemToFirestore(
  tableKey: string,
  operation: 'insert' | 'update' | 'delete',
  payload: any
): Promise<void> {
  const mapEntry = TABLE_MAP[tableKey];
  if (!mapEntry) return;

  const phone = getActiveShopPhoneNumber();
  if (!phone) return;

  if (tableKey === 'settings') {
    const key = payload?.key ? String(payload.key) : '';
    if (!key || isLocalOnlySettingKey(key) || !SYNCABLE_SETTINGS_KEYS.has(key)) {
      return;
    }
  }

  const docId =
    tableKey === 'settings' && payload?.key
      ? String(payload.key)
      : tableKey === 'customExpenseCategories' && (payload?.key || payload?.uuid)
      ? String(payload.key || payload.uuid)
      : payload?.uuid || (payload?.key ? String(payload.key) : null);

  if (!docId) return;

  const docRef = doc(firestore, 'shops', phone, mapEntry.collectionName, String(docId));
  const cleanData = sanitizeForFirestore(payload || {}, String(docId), phone);

  if (operation === 'delete') {
    const nowIso = new Date().toISOString();
    await safeSetDoc(
      docRef,
      cleanForFirestore({
        ...cleanData,
        deleted_at: payload?.deleted_at || nowIso,
        updated_at: nowIso,
      }),
      { merge: true }
    );
    return;
  }

  await safeSetDoc(docRef, cleanData, { merge: true });
}

/**
 * Process Local Outbox Queue to Firestore with Exponential Backoff & Max 5 Attempts
 */
let isPushingOutbox = false;
let outboxNeedsAnotherPass = false;
let outboxFlushTimer: ReturnType<typeof setTimeout> | null = null;

function computeBackoffMs(attemptsAfterFailure: number): number {
  return Math.min(5 * 60 * 1000, 2000 * Math.pow(2, Math.max(0, attemptsAfterFailure - 1)));
}

export function scheduleOutboxFlush(delayMs: number = 80): void {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return;
  if (outboxFlushTimer) {
    clearTimeout(outboxFlushTimer);
  }
  outboxFlushTimer = setTimeout(() => {
    outboxFlushTimer = null;
    processOutbox().catch(() => {});
  }, delayMs);
}

export async function processOutbox(
  forceRetry: boolean = false
): Promise<{ success: boolean; processed: number; errors: number }> {
  if (isPushingOutbox) {
    outboxNeedsAnotherPass = true;
    return { success: true, processed: 0, errors: 0 };
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    currentSnapshot.status = 'offline';
    notifyListeners();
    return { success: false, processed: 0, errors: 0 };
  }

  const phone = getActiveShopPhoneNumber();
  if (!phone) {
    return { success: false, processed: 0, errors: 0 };
  }

  isPushingOutbox = true;
  outboxNeedsAnotherPass = false;
  let processed = 0;
  let errors = 0;

  try {
    await ensureFirebaseAuth();
    const { role } = getCurrentUserContext();
    const retryableOutboxItems = await db.outbox
      .filter((item) => (item.attempts || 0) < MAX_OUTBOX_ATTEMPTS)
      .toArray();
    const outboxItems = retryableOutboxItems
      .sort((a, b) => (a.id || 0) - (b.id || 0))
      .slice(0, 100);
    if (outboxItems.length === 0) {
      return { success: true, processed: 0, errors: 0 };
    }

    const nowMs = Date.now();
    const pushable: typeof outboxItems = [];
    const autoRemoveIds: number[] = [];

    for (const item of outboxItems) {
      if (role === 'employee' && (OWNER_ONLY_TABLES.has(item.table) || item.table === 'settings')) {
        continue;
      }
      if (
        item.table === 'settings' &&
        (isLocalOnlySettingKey(item.payload?.key) ||
          (item.payload?.key && !SYNCABLE_SETTINGS_KEYS.has(String(item.payload.key))))
      ) {
        if (item.id) autoRemoveIds.push(item.id);
        continue;
      }
      if (!forceRetry && item.nextRetryAt) {
        const retryAtMs = Date.parse(item.nextRetryAt);
        if (!Number.isNaN(retryAtMs) && retryAtMs > nowMs) {
          continue;
        }
      }
      pushable.push(item);
    }

    if (autoRemoveIds.length > 0) {
      await db.outbox.bulkDelete(autoRemoveIds);
    }

    const CHUNK_SIZE = 10;
    for (let i = 0; i < pushable.length; i += CHUNK_SIZE) {
      const chunk = pushable.slice(i, i + CHUNK_SIZE);
      const results = await Promise.allSettled(
        chunk.map((item) => pushItemToFirestore(item.table, item.operation, item.payload))
      );

      const succeededIds: number[] = [];
      let nextEarliestRetryDelayMs: number | null = null;

      for (let j = 0; j < results.length; j++) {
        const res = results[j];
        const item = chunk[j];
        if (res.status === 'fulfilled') {
          if (item.id) succeededIds.push(item.id);
          processed++;
        } else {
          errors++;
          const info = handleFirestoreError(res.reason, OperationType.WRITE, `shops/${phone}/${item.table}`);
          const isUndefinedErr = /Unsupported field value:\s*undefined/i.test(info.error);
          if (isUndefinedErr) {
            console.error('[Outbox Undefined Guard] Full item + field paths:', {
              table: item.table,
              uuid: item.uuid,
              undefinedPaths: findUndefinedPaths(item.payload),
              payload: item.payload,
              error: info.error,
            });
          }

          const nextAttempts = (item.attempts || 0) + 1;
          const backoffMs = computeBackoffMs(nextAttempts);
          const nextRetryAt = new Date(Date.now() + backoffMs).toISOString();
          currentSnapshot.lastError = info.error;

          if (nextAttempts < MAX_OUTBOX_ATTEMPTS) {
            if (nextEarliestRetryDelayMs === null || backoffMs < nextEarliestRetryDelayMs) {
              nextEarliestRetryDelayMs = backoffMs;
            }
          }

          if (item.id) {
            await db.outbox.update(item.id, {
              attempts: nextAttempts,
              lastError: info.error,
              nextRetryAt,
              ...(isUndefinedErr ? { payload: cleanForFirestore(item.payload) } : {}),
            });
          }
        }
      }

      if (succeededIds.length > 0) {
        await db.outbox.bulkDelete(succeededIds);
      }

      if (nextEarliestRetryDelayMs !== null && typeof navigator !== 'undefined' && navigator.onLine) {
        scheduleOutboxFlush(nextEarliestRetryDelayMs);
      }
    }

    const nowIso = new Date().toISOString();
    if (processed > 0) {
      localStorage.setItem(LAST_SYNC_STORAGE_KEY, nowIso);
      currentSnapshot.lastSyncedAt = nowIso;
      if (errors === 0) {
        currentSnapshot.lastError = null;
      }
    }

    return { success: errors === 0, processed, errors };
  } finally {
    isPushingOutbox = false;
    await refreshSyncCounts();
    if (outboxNeedsAnotherPass) {
      outboxNeedsAnotherPass = false;
      scheduleOutboxFlush(50);
    }
  }
}

/**
 * Reset attempts & backoff on failed/errored outbox items and retry immediately
 */
export async function retryFailedOutboxItems(): Promise<{ success: boolean; processed: number; errors: number }> {
  const all = await db.outbox.toArray();
  for (const item of all) {
    if (item.id && ((item.attempts || 0) > 0 || item.nextRetryAt || item.lastError)) {
      await db.outbox.update(item.id, {
        attempts: 0,
        nextRetryAt: undefined,
      });
    }
  }
  currentSnapshot.lastError = null;
  await refreshSyncCounts();
  return await processOutbox(true);
}

/**
 * Clear permanently failed outbox items (>= MAX_OUTBOX_ATTEMPTS) if user chooses to discard them
 */
export async function clearFailedOutboxItems(): Promise<number> {
  const all = await db.outbox.toArray();
  const failedIds = all
    .filter((item) => (item.attempts || 0) >= MAX_OUTBOX_ATTEMPTS && item.id)
    .map((item) => item.id as number);
  if (failedIds.length > 0) {
    await db.outbox.bulkDelete(failedIds);
  }
  currentSnapshot.lastError = null;
  await refreshSyncCounts();
  return failedIds.length;
}

/**
 * Trigger Cloud Sync (Manual force or re-sync)
 */
export async function triggerCloudSync(): Promise<{ success: boolean }> {
  if (currentSnapshot.isSyncing) return { success: true };
  currentSnapshot.isSyncing = true;
  notifyListeners();

  try {
    const phone = getActiveShopPhoneNumber();
    if (phone) {
      await pullShopDataFromFirestore(phone);
    }
    await autoReconcileLocalDataToFirestore();
    const res = await processOutbox(true);
    if (res.errors > 0 && !currentSnapshot.lastError) {
      currentSnapshot.lastError = 'تعذر إرسال بعض العناصر للسحابة';
    }
    return { success: res.success };
  } catch (err: any) {
    currentSnapshot.lastError = err?.message || 'Erreur de connexion';
    return { success: false };
  } finally {
    currentSnapshot.isSyncing = false;
    await refreshSyncCounts();
  }
}

/**
 * Resolve collections permitted for the active user role
 */
function getAllowedCollectionsForRole(role: string): string[] {
  if (role === 'employee') {
    return SYNCABLE_COLLECTIONS.filter((c) => !OWNER_ONLY_TABLES.has(c));
  }
  return SYNCABLE_COLLECTIONS;
}

/**
 * Pull all existing documents from shops/{phoneNumber} and its subcollections into local Dexie
 */
export async function pullShopDataFromFirestore(
  customPhone?: string,
  onProgress?: (pct: number, message: string, colName?: string) => void,
  isInitial: boolean = false
): Promise<void> {
  const phone = customPhone ? normalizeShopPhoneNumber(customPhone) : getActiveShopPhoneNumber();
  if (!phone) return;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return;

  const emitProgress = (pct: number, message: string, colName?: string) => {
    if (isInitial) {
      currentSnapshot = {
        ...currentSnapshot,
        isInitialPulling: true,
        pullProgressPct: pct,
        pullMessage: message,
      };
      notifyListeners();
    }
    if (onProgress) {
      onProgress(pct, message, colName);
    }
  };

  try {
    if (isInitial) {
      emitProgress(5, 'كيتجبد البيانات من السحابة...');
    }
    await ensureFirebaseAuth();
    const { role } = getCurrentUserContext();
    const allowedCollections = getAllowedCollectionsForRole(role);
    const totalSteps = allowedCollections.length + 1;
    let completedSteps = 0;

    const shopDocRef = doc(firestore, 'shops', phone);
    const shopPromise = getDoc(shopDocRef)
      .catch(() => null)
      .finally(() => {
        completedSteps++;
        if (isInitial) {
          emitProgress(
            Math.min(85, Math.round((completedSteps / totalSteps) * 85)),
            'كيتجبد البيانات من السحابة...'
          );
        }
      });

    const subPromises = allowedCollections.map((colName) =>
      getDocs(collection(firestore, 'shops', phone, colName))
        .then((snap) => ({ colName, docs: snap.docs.map((d) => d.data()) }))
        .catch((colErr) => {
          console.warn(`Notice pulling subcollection shops/${phone}/${colName}:`, colErr);
          return { colName, docs: [] as any[] };
        })
        .finally(() => {
          completedSteps++;
          if (isInitial) {
            emitProgress(
              Math.min(88, Math.round((completedSteps / totalSteps) * 88)),
              'كيتجبد البيانات من السحابة...',
              colName
            );
          }
        })
    );

    const [shopSnapResult, ...subCollectionSnaps] = await Promise.all([
      shopPromise,
      ...subPromises,
    ]);

    if (shopSnapResult && shopSnapResult.exists()) {
      const shopData = shopSnapResult.data();
      const cloudEndsAt =
        typeof shopData.subscriptionExpiresAt === 'string' && shopData.subscriptionExpiresAt.length >= 10
          ? shopData.subscriptionExpiresAt.slice(0, 10)
          : undefined;
      if (shopData.storeName || shopData.ownerName || cloudEndsAt) {
        const current = await db.settings.get('store_settings');
        const currentEndsAt = current?.value?.subscriptionEndsAt;
        const shouldAdoptCloudEnd = Boolean(
          cloudEndsAt && (!currentEndsAt || cloudEndsAt > currentEndsAt)
        );
        const merged = {
          ...(current?.value || {}),
          storeName: shopData.storeName || current?.value?.storeName,
          adminName: shopData.ownerName || shopData.adminName || current?.value?.adminName,
          adminPhone: shopData.adminPhone || phone,
          phone,
          shopId: phone,
          ...(Array.isArray(shopData.shopMembers) && !current?.value?.shopMembers?.length
            ? { shopMembers: shopData.shopMembers }
            : {}),
          ...(shouldAdoptCloudEnd
            ? {
                subscriptionEndsAt: cloudEndsAt,
                subscriptionStatus: shopData.subscriptionStatus || 'active',
                ...(shopData.subscriptionStatus === 'active'
                  ? {
                      subscriptionType:
                        current?.value?.subscriptionType === 'lifetime' ? 'lifetime' : 'monthly',
                    }
                  : {}),
              }
            : {}),
        };
        if (shouldAdoptCloudEnd && cloudEndsAt) {
          setImmutableTrialEndDate(cloudEndsAt);
        }
        await db.settings.put({
          key: 'store_settings',
          value: merged,
          updated_at: new Date().toISOString(),
        });
        if (shouldAdoptCloudEnd && typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('golden_shop_settings_updated'));
        }
      }
    }

    if (isInitial) {
      emitProgress(92, 'كيتجبد البيانات من السحابة...');
    }

    // Apply all pulled collections in bulk per table
    await Promise.all(
      subCollectionSnaps.map(async ({ colName, docs }) => {
        if (!docs || docs.length === 0) return;
        await applyRemoteBatch(colName, docs);
      })
    );

    const nowIso = new Date().toISOString();
    localStorage.setItem(LAST_SYNC_STORAGE_KEY, nowIso);
    currentSnapshot.lastSyncedAt = nowIso;

    if (isInitial) {
      emitProgress(100, 'كيتجبد البيانات من السحابة...');
    }
  } catch (err) {
    console.warn('Error pulling shop data from Firestore:', err);
  } finally {
    if (isInitial) {
      currentSnapshot = {
        ...currentSnapshot,
        isInitialPulling: false,
        pullProgressPct: 100,
        pullMessage: '',
      };
      notifyListeners();
    }
    await refreshSyncCounts();
  }
}

/**
 * Real-time active listeners for multi-device synchronization using onSnapshot
 * Connects directly to subcollections under shops/{phoneNumber}
 */
let activeUnsubscribers: Unsubscribe[] = [];

export function startRealtimeSync(customPhone?: string): () => void {
  stopRealtimeSync();

  const phone = customPhone ? normalizeShopPhoneNumber(customPhone) : getActiveShopPhoneNumber();
  if (!phone) {
    return stopRealtimeSync;
  }

  ensureFirebaseAuth().then(() => {
    const { role } = getCurrentUserContext();
    const allowedCollections = getAllowedCollectionsForRole(role);

    // 1. Listen to parent shop document: shops/{phoneNumber}
    try {
      const shopDocRef = doc(firestore, 'shops', phone);
      const unsubParent = onSnapshot(shopDocRef, async (snap) => {
        if (!snap.exists()) {
          if (typeof window !== 'undefined') {
            window.dispatchEvent(
              new CustomEvent('golden_shop_account_suspended', {
                detail: {
                  suspended: true,
                  reason: 'تم مسح حساب هذا المحل من قاعدة بيانات المنصة Firebase.',
                  message: 'تم حذف حساب المحل من طرف إدارة المنصة. تواصل مع الدعم الفني للاستفسار.',
                },
              })
            );
          }
          return;
        }

        const shopData = snap.data();

        if (
          shopData.status === 'suspended' ||
          shopData.status === 'blocked' ||
          shopData.suspended === true
        ) {
          if (typeof window !== 'undefined') {
            window.dispatchEvent(
              new CustomEvent('golden_shop_account_suspended', {
                detail: {
                  suspended: true,
                  reason:
                    shopData.suspendedReason ||
                    'تم تجميد هذا الحساب من طرف إدارة المنصة لعدم تجديد الاشتراك.',
                  message:
                    shopData.suspendedMessage ||
                    'يرجى التواصل مع إدارة المنصة عبر واتساب لتجديد الاشتراك وتفعيل حسابك.',
                },
              })
            );
          }
          return;
        }

        if (typeof window !== 'undefined') {
          if (shopData.broadcastNotice) {
            localStorage.setItem(
              'golden_shop_broadcast_notice',
              JSON.stringify(shopData.broadcastNotice)
            );
            window.dispatchEvent(
              new CustomEvent('golden_broadcast_notice_update', {
                detail: shopData.broadcastNotice,
              })
            );
          } else {
            localStorage.removeItem('golden_shop_broadcast_notice');
            window.dispatchEvent(
              new CustomEvent('golden_broadcast_notice_update', {
                detail: null,
              })
            );
          }
        }

        const cloudEndsAt =
          typeof shopData.subscriptionExpiresAt === 'string' &&
          shopData.subscriptionExpiresAt.length >= 10
            ? shopData.subscriptionExpiresAt.slice(0, 10)
            : undefined;
        if (shopData.storeName || shopData.ownerName || cloudEndsAt) {
          const current = await db.settings.get('store_settings');
          const currentEndsAt = current?.value?.subscriptionEndsAt;
          const shouldAdoptCloudEnd = Boolean(
            cloudEndsAt && (!currentEndsAt || cloudEndsAt > currentEndsAt)
          );
          const merged = {
            ...(current?.value || {}),
            storeName: shopData.storeName || current?.value?.storeName,
            adminName: shopData.ownerName || current?.value?.adminName,
            adminPhone: phone,
            phone,
            shopId: phone,
            ...(shouldAdoptCloudEnd
              ? {
                  subscriptionEndsAt: cloudEndsAt,
                  subscriptionStatus: shopData.subscriptionStatus || 'active',
                  ...(shopData.subscriptionStatus === 'active'
                    ? {
                        subscriptionType:
                          current?.value?.subscriptionType === 'lifetime' ? 'lifetime' : 'monthly',
                      }
                    : {}),
                }
              : {}),
          };
          if (shouldAdoptCloudEnd && cloudEndsAt) {
            setImmutableTrialEndDate(cloudEndsAt);
          }
          await db.settings.put({
            key: 'store_settings',
            value: merged,
            updated_at: new Date().toISOString(),
          });
          if (shouldAdoptCloudEnd && typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('golden_shop_settings_updated'));
          }
        }
      });
      activeUnsubscribers.push(unsubParent);
    } catch {}

    // 2. Listen to all permitted subcollections: shops/{phoneNumber}/{subcollection}
    for (const colName of allowedCollections) {
      try {
        const subColRef = collection(firestore, 'shops', phone, colName);

        const unsub = onSnapshot(
          subColRef,
          { includeMetadataChanges: false },
          async (snapshot) => {
            if (snapshot.metadata.hasPendingWrites) {
              return;
            }
            const changedDocs: any[] = [];
            for (const change of snapshot.docChanges()) {
              if (change.type === 'added' || change.type === 'modified') {
                changedDocs.push(change.doc.data());
              } else if (change.type === 'removed') {
                changedDocs.push({
                  ...change.doc.data(),
                  deleted_at: new Date().toISOString(),
                  updated_at: new Date().toISOString(),
                });
              }
            }
            if (changedDocs.length > 0) {
              await applyRemoteBatch(colName, changedDocs);
            }
            const nowIso = new Date().toISOString();
            localStorage.setItem(LAST_SYNC_STORAGE_KEY, nowIso);
            currentSnapshot.lastSyncedAt = nowIso;
            await refreshSyncCounts();
          },
          (err) => {
            handleFirestoreError(err, OperationType.LIST, `shops/${phone}/${colName}`);
          }
        );

        activeUnsubscribers.push(unsub);
      } catch (err) {
        console.warn(`Could not start listener for shops/${phone}/${colName}:`, err);
      }
    }
  });

  return stopRealtimeSync;
}

export function stopRealtimeSync(): void {
  for (const unsub of activeUnsubscribers) {
    try {
      unsub();
    } catch {}
  }
  activeUnsubscribers = [];
}

/**
 * Clear all business data subcollections in Firestore for the active shop ("Start from 0"),
 * preserving the parent shop document (shops/{phone}) and settings.
 */
export async function clearShopCloudData(customPhone?: string): Promise<void> {
  stopRealtimeSync();
  const phone = customPhone ? normalizeShopPhoneNumber(customPhone) : getActiveShopPhoneNumber();
  if (!phone || phone === '0600000000') return;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return;

  try {
    await ensureFirebaseAuth();
    const collectionsToWipe = Array.from(
      new Set(SYNCABLE_COLLECTIONS.filter((c) => c !== 'settings'))
    );

    for (const colName of collectionsToWipe) {
      const path = `shops/${phone}/${colName}`;
      try {
        const subColRef = collection(firestore, 'shops', phone, colName);
        const snap = await getDocs(subColRef);
        if (snap.empty) continue;

        const docs = snap.docs;
        for (let i = 0; i < docs.length; i += 400) {
          const chunk = docs.slice(i, i + 400);
          const batch = writeBatch(firestore);
          for (const d of chunk) {
            batch.delete(d.ref);
          }
          await batch.commit();
        }
      } catch (colErr) {
        handleFirestoreError(colErr, OperationType.DELETE, path);
      }
    }

    currentSnapshot = {
      ...currentSnapshot,
      pendingCount: 0,
      failedCount: 0,
      conflictCount: 0,
      lastError: null,
      status: 'synced',
    };
    notifyListeners();
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `shops/${phone}`);
  }
}

/**
 * Helper to detect meaningful content differences when two devices edit the same UUID concurrently
 */
function hasSubstantiveChange(localRec: Record<string, any>, remoteRec: Record<string, any>): boolean {
  const ignoreKeys = new Set(['id', 'updated_at', 'updatedAt', 'device_id', 'phone']);
  const keys = new Set([...Object.keys(localRec || {}), ...Object.keys(remoteRec || {})]);
  for (const k of keys) {
    if (ignoreKeys.has(k)) continue;
    const lv = localRec?.[k];
    const rv = remoteRec?.[k];
    if (lv === undefined && rv === undefined) continue;
    if (JSON.stringify(lv ?? null) !== JSON.stringify(rv ?? null)) {
      return true;
    }
  }
  return false;
}

/**
 * Record or update an unresolved sync conflict in Dexie db.syncConflicts
 */
async function recordSyncConflictIfConcurrent(
  entityTable: string,
  entityUuid: string,
  localRecord: any,
  remoteRecord: any,
  pendingOutboxUuids: Set<string>
): Promise<boolean> {
  if (!pendingOutboxUuids.has(entityUuid)) return false;
  if (remoteRecord?.device_id && remoteRecord.device_id === getDeviceId()) return false;
  if (!hasSubstantiveChange(localRecord, remoteRecord)) return false;

  const existingConflict = await db.syncConflicts
    .where('entityUuid')
    .equals(entityUuid)
    .filter((c) => !c.resolved && c.entityTable === entityTable)
    .first();

  const nowIso = new Date().toISOString();
  if (existingConflict?.id) {
    await db.syncConflicts.update(existingConflict.id, {
      localRecord,
      remoteRecord,
      detectedAt: nowIso,
    });
  } else {
    await db.syncConflicts.add({
      entityTable,
      entityUuid,
      localRecord,
      remoteRecord,
      detectedAt: nowIso,
      resolved: false,
    });
  }
  return true;
}

/**
 * Manually resolve a recorded sync conflict: Keep Local or Keep Cloud
 */
export async function resolveSyncConflict(
  conflictId: number,
  choice: 'keep_local' | 'keep_cloud'
): Promise<void> {
  const conflict = await db.syncConflicts.get(conflictId);
  if (!conflict) return;

  const mapEntry = TABLE_MAP[conflict.entityTable];
  const table = mapEntry ? (db as any)[mapEntry.dexieTable] : null;
  const nowIso = new Date().toISOString();

  if (table) {
    if (choice === 'keep_local') {
      const existing = await table
        .where(conflict.entityTable === 'customExpenseCategories' ? 'key' : 'uuid')
        .equals(conflict.entityTable === 'customExpenseCategories' ? conflict.localRecord?.key || conflict.entityUuid : conflict.entityUuid)
        .first()
        .catch(() => null);

      const restored = {
        ...conflict.localRecord,
        ...(existing?.id ? { id: existing.id } : {}),
        uuid: conflict.entityUuid,
        updated_at: nowIso,
        device_id: getDeviceId(),
      };
      await table.put(restored);

      // Remove stale outbox entries for this UUID and push fresh local winner
      const stale = await db.outbox.where('uuid').equals(conflict.entityUuid).toArray();
      if (stale.length > 0) {
        await db.outbox.bulkDelete(stale.filter((s) => s.id).map((s) => s.id as number));
      }
      await db.outbox.add({
        uuid: conflict.entityUuid,
        table: conflict.entityTable,
        operation: restored.deleted_at ? 'delete' : 'update',
        payload: restored,
        created_at: nowIso,
        attempts: 0,
      });
    } else {
      const existing = await table
        .where(conflict.entityTable === 'customExpenseCategories' ? 'key' : 'uuid')
        .equals(conflict.entityTable === 'customExpenseCategories' ? conflict.remoteRecord?.key || conflict.entityUuid : conflict.entityUuid)
        .first()
        .catch(() => null);

      const { id: _remoteId, ...remotePayload } = conflict.remoteRecord || {};
      const cloudWinner = {
        ...(existing || {}),
        ...remotePayload,
        ...(existing?.id ? { id: existing.id } : {}),
        uuid: conflict.entityUuid,
      };
      await table.put(cloudWinner);

      // Discard pending local mutation for this entity since user picked Cloud
      const stale = await db.outbox.where('uuid').equals(conflict.entityUuid).toArray();
      if (stale.length > 0) {
        await db.outbox.bulkDelete(stale.filter((s) => s.id).map((s) => s.id as number));
      }
    }
  }

  await db.syncConflicts.update(conflictId, { resolved: true });
  await refreshSyncCounts();
  if (choice === 'keep_local') {
    scheduleOutboxFlush(50);
  }
}

/**
 * Apply a batch of remote records into local Dexie cleanly in one pass per collection
 */
async function applyRemoteBatch(collectionName: string, remoteDocs: any[]): Promise<void> {
  if (!remoteDocs || remoteDocs.length === 0) return;

  if (collectionName === 'settings') {
    for (const remoteData of remoteDocs) {
      await applyRemoteChange('settings', remoteData);
    }
    return;
  }

  const mapEntry = Object.values(TABLE_MAP).find((m) => m.collectionName === collectionName);
  if (!mapEntry) return;
  const tableName = mapEntry.dexieTable;
  const table = (db as any)[tableName];
  if (!table) return;

  try {
    const outboxForTable = await db.outbox.where('table').equals(collectionName).toArray();
    const pendingOutboxUuids = new Set<string>(outboxForTable.map((o) => o.uuid));

    if (collectionName === 'customExpenseCategories') {
      for (const remoteData of remoteDocs) {
        await applyRemoteChange(collectionName, remoteData, pendingOutboxUuids);
      }
      return;
    }

    const existingRows: any[] = await table.toArray();
    const byUuid = new Map<string, any>();
    const byUnique = new Map<string, any>();

    for (const row of existingRows) {
      if (row.uuid) byUuid.set(row.uuid, row);
      if ((collectionName === 'sales' || collectionName === 'supplier_purchase_orders') && row.bonNumber) {
        byUnique.set(row.bonNumber, row);
      } else if (collectionName === 'repairs' && row.repairNumber) {
        byUnique.set(row.repairNumber, row);
      } else if (collectionName === 'cash_closures' && row.date) {
        byUnique.set(row.date, row);
      }
    }

    const toAdd: any[] = [];
    const toPut: any[] = [];
    const pendingUuids = new Set<string>();

    for (const remoteData of remoteDocs) {
      if (!remoteData) continue;
      const uuid = remoteData.uuid;
      if (!uuid || pendingUuids.has(uuid)) continue;
      pendingUuids.add(uuid);

      let existing = byUuid.get(uuid);
      if (!existing) {
        if ((collectionName === 'sales' || collectionName === 'supplier_purchase_orders') && remoteData.bonNumber) {
          existing = byUnique.get(remoteData.bonNumber);
        } else if (collectionName === 'repairs' && remoteData.repairNumber) {
          existing = byUnique.get(remoteData.repairNumber);
        } else if (collectionName === 'cash_closures' && remoteData.date) {
          existing = byUnique.get(remoteData.date);
        }
      }

      const { id: _remoteId, ...recordData } = remoteData;

      if (!existing) {
        toAdd.push(recordData);
      } else {
        if (existing.updated_at && existing.updated_at === remoteData.updated_at) {
          continue;
        }
        if (INSERT_ONLY_TABLES.has(collectionName) && !remoteData.deleted_at) {
          continue;
        }

        // Check concurrent edit conflict if this record also has an unsynced local outbox change
        const recordedConflict = await recordSyncConflictIfConcurrent(
          collectionName,
          uuid,
          existing,
          recordData,
          pendingOutboxUuids
        );
        if (recordedConflict) {
          // Hold local copy until user explicitly resolves Keep Local vs Keep Cloud
          continue;
        }

        const localUpdated = existing.updated_at ? new Date(existing.updated_at).getTime() : 0;
        const remoteUpdated = remoteData.updated_at ? new Date(remoteData.updated_at).getTime() : 0;
        if (remoteUpdated >= localUpdated) {
          toPut.push({
            ...existing,
            ...recordData,
            id: existing.id,
          });
        }
      }
    }

    if (toAdd.length > 0) {
      await table.bulkAdd(toAdd).catch(async () => {
        for (const item of toAdd) {
          await applyRemoteChange(collectionName, item, pendingOutboxUuids);
        }
      });
    }
    if (toPut.length > 0) {
      await table.bulkPut(toPut).catch(async () => {
        for (const item of toPut) {
          await applyRemoteChange(collectionName, item, pendingOutboxUuids);
        }
      });
    }
  } catch (err) {
    console.warn(`Error applying remote batch in ${tableName}:`, err);
    for (const d of remoteDocs) {
      await applyRemoteChange(collectionName, d);
    }
  }
}

/**
 * Apply a single remote record into local Dexie safely
 */
async function applyRemoteChange(
  collectionName: string,
  remoteData: any,
  preloadedOutboxUuids?: Set<string>
): Promise<void> {
  if (!remoteData) return;
  const mapEntry = Object.values(TABLE_MAP).find((m) => m.collectionName === collectionName);
  if (!mapEntry) return;

  const tableName = mapEntry.dexieTable;
  const table = (db as any)[tableName];
  if (!table) return;

  // Handle settings table (only store_settings & pos_bundles; ignore local-only keys)
  if (tableName === 'settings') {
    const key = remoteData.key || '';
    if (!key || isLocalOnlySettingKey(key) || !SYNCABLE_SETTINGS_KEYS.has(key)) {
      return;
    }
    try {
      const existing = await table.get(key);
      if (existing?.updated_at && remoteData.updated_at && existing.updated_at === remoteData.updated_at) {
        return;
      }
      const localUpdated = existing?.updated_at ? new Date(existing.updated_at).getTime() : 0;
      const remoteUpdated = remoteData.updated_at ? new Date(remoteData.updated_at).getTime() : 0;
      if (existing && remoteUpdated > 0 && localUpdated > remoteUpdated) {
        return;
      }

      if (key === 'store_settings' && remoteData.value) {
        const mergedVal = {
          ...(existing?.value || {}),
          ...remoteData.value,
        };
        await table.put({
          key: 'store_settings',
          value: mergedVal,
          updated_at: remoteData.updated_at || new Date().toISOString(),
        });
        if (mergedVal.adminName) localStorage.setItem('golden_shop_admin_name', mergedVal.adminName);
        if (mergedVal.adminPhone) localStorage.setItem('golden_shop_admin_phone', mergedVal.adminPhone);
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('golden_shop_settings_updated'));
        }
      } else {
        await table.put({
          key,
          value: remoteData.value !== undefined ? remoteData.value : remoteData,
          updated_at: remoteData.updated_at || new Date().toISOString(),
        });
        if (key === 'pos_bundles' && typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('golden_shop_bundles_updated'));
        }
      }
    } catch (err) {
      console.warn('Error applying remote setting:', err);
    }
    return;
  }

  // Handle customExpenseCategories (Dexie primary key is `key`, not auto-increment `id`)
  if (tableName === 'customExpenseCategories') {
    const catKey = remoteData.key || remoteData.uuid;
    if (!catKey) return;
    try {
      const existing = await table.get(catKey);
      const { id: _remoteId, phone: _phone, ...cleanCat } = remoteData;
      if (!existing) {
        await table.put({ ...cleanCat, key: catKey });
      } else {
        const localUpdated = existing.updated_at ? new Date(existing.updated_at).getTime() : 0;
        const remoteUpdated = remoteData.updated_at ? new Date(remoteData.updated_at).getTime() : 0;
        if (remoteUpdated >= localUpdated) {
          await table.put({ ...existing, ...cleanCat, key: catKey });
        }
      }
    } catch (err) {
      console.warn('Error applying remote customExpenseCategory:', err);
    }
    return;
  }

  const uuid = remoteData.uuid;
  if (!uuid) return;

  try {
    const pendingOutboxUuids =
      preloadedOutboxUuids ||
      new Set<string>(
        (await db.outbox.where('table').equals(collectionName).toArray()).map((o) => o.uuid)
      );

    let existing = await table.where('uuid').equals(uuid).first();

    // Prevent unique index ConstraintError on &bonNumber, &repairNumber, or &date
    if (!existing) {
      if (
        (collectionName === 'sales' || collectionName === 'supplier_purchase_orders') &&
        remoteData.bonNumber
      ) {
        existing = await table.where('bonNumber').equals(remoteData.bonNumber).first();
      } else if (collectionName === 'repairs' && remoteData.repairNumber) {
        existing = await table.where('repairNumber').equals(remoteData.repairNumber).first();
      } else if (collectionName === 'cash_closures' && remoteData.date) {
        existing = await table.where('date').equals(remoteData.date).first();
      }
    }

    const { id: _remoteId, ...recordData } = remoteData;

    if (!existing) {
      await table.add(recordData);
    } else {
      if (existing.updated_at && existing.updated_at === remoteData.updated_at) {
        return;
      }

      if (INSERT_ONLY_TABLES.has(collectionName) && !remoteData.deleted_at) {
        return;
      }

      const recordedConflict = await recordSyncConflictIfConcurrent(
        collectionName,
        uuid,
        existing,
        recordData,
        pendingOutboxUuids
      );
      if (recordedConflict) {
        return;
      }

      const localUpdated = existing.updated_at ? new Date(existing.updated_at).getTime() : 0;
      const remoteUpdated = remoteData.updated_at ? new Date(remoteData.updated_at).getTime() : 0;

      if (remoteUpdated >= localUpdated) {
        await table.put({
          ...existing,
          ...recordData,
          id: existing.id,
        });
      }
    }
  } catch (err) {
    console.warn(`Error applying remote change in ${tableName}:`, err);
  }
}

/**
 * Automatic reconciliation: uploads local store data into shops/{phoneNumber} subcollections via writeBatch
 */
let isReconciling = false;

export async function autoReconcileLocalDataToFirestore(): Promise<void> {
  if (isReconciling) return;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return;

  const phone = getActiveShopPhoneNumber();
  if (!phone) return;

  isReconciling = true;
  try {
    await ensureFirebaseAuth();
    const thisDevice = getDeviceId();
    const { role } = getCurrentUserContext();

    // 1. Update parent shop metadata doc: shops/{phoneNumber}
    const storeSettingsRec = await db.settings.get('store_settings');
    const posBundlesRec = await db.settings.get('pos_bundles');
    const storeName = storeSettingsRec?.value?.storeName || 'المحل الذهبي';
    const ownerName = storeSettingsRec?.value?.adminName || 'المدير';

    const shopDocRef = doc(firestore, 'shops', phone);
    await safeSetDoc(
      shopDocRef,
      cleanForFirestore({
        phoneNumber: phone,
        storeName,
        ownerName,
        updatedAt: new Date().toISOString(),
      }),
      { merge: true }
    );

    // 2. Reconcile all local business tables (excluding OWNER_ONLY_TABLES for employees)
    const tablesToSync: Array<{ dexieTable: string; collectionName: string }> = [
      { dexieTable: 'products', collectionName: 'products' },
      { dexieTable: 'customers', collectionName: 'customers' },
      { dexieTable: 'sales', collectionName: 'sales' },
      { dexieTable: 'repairs', collectionName: 'repairs' },
      { dexieTable: 'spareParts', collectionName: 'spare_parts' },
      { dexieTable: 'warranties', collectionName: 'warranties' },
      { dexieTable: 'savTickets', collectionName: 'sav_tickets' },
      { dexieTable: 'suppliers', collectionName: 'suppliers' },
      { dexieTable: 'supplierPayments', collectionName: 'supplier_payments' },
      { dexieTable: 'supplierPurchaseOrders', collectionName: 'supplier_purchase_orders' },
      { dexieTable: 'customerPayments', collectionName: 'customer_payments' },
      { dexieTable: 'creditAuditLogs', collectionName: 'credit_audit_logs' },
      { dexieTable: 'expenses', collectionName: 'expenses' },
      { dexieTable: 'recurringExpenses', collectionName: 'recurring_expenses' },
      { dexieTable: 'customExpenseCategories', collectionName: 'customExpenseCategories' },
      { dexieTable: 'cashClosures', collectionName: 'cash_closures' },
      { dexieTable: 'stockMovements', collectionName: 'stock_movements' },
      { dexieTable: 'activityLogs', collectionName: 'activity_logs' },
    ].filter((t) => role !== 'employee' || !OWNER_ONLY_TABLES.has(t.collectionName));

    const pendingWrites: Array<{ ref: any; data: Record<string, any> }> = [];

    await Promise.all(
      tablesToSync.map(async (item) => {
        const table = (db as any)[item.dexieTable];
        if (!table) return;
        const localRecords = await table.toArray();
        if (!localRecords || localRecords.length === 0) return;

        for (const rec of localRecords) {
          const docUuid =
            item.collectionName === 'customExpenseCategories'
              ? rec.key || rec.uuid
              : rec.uuid || (rec.id ? `${item.collectionName}_${rec.id}` : null);
          if (!docUuid) continue;

          const cleanRec = sanitizeForFirestore(rec, String(docUuid), phone);
          if (!rec.device_id) cleanRec.device_id = thisDevice;

          pendingWrites.push({
            ref: doc(firestore, 'shops', phone, item.collectionName, String(docUuid)),
            data: cleanForFirestore(cleanRec),
          });
        }
      })
    );

    // Push shared settings docs (store_settings & pos_bundles only) for owner
    if (role !== 'employee') {
      if (storeSettingsRec && storeSettingsRec.value) {
        pendingWrites.push({
          ref: doc(firestore, 'shops', phone, 'settings', 'store_settings'),
          data: cleanForFirestore({
            key: 'store_settings',
            value: storeSettingsRec.value,
            phone,
            shop_id: phone,
            updated_at: storeSettingsRec.updated_at || new Date().toISOString(),
          }),
        });
      }
      if (posBundlesRec && posBundlesRec.value !== undefined) {
        pendingWrites.push({
          ref: doc(firestore, 'shops', phone, 'settings', 'pos_bundles'),
          data: cleanForFirestore({
            key: 'pos_bundles',
            value: posBundlesRec.value,
            phone,
            shop_id: phone,
            updated_at: posBundlesRec.updated_at || new Date().toISOString(),
          }),
        });
      }
    }

    const BATCH_LIMIT = 350;
    const batchPromises: Promise<void>[] = [];
    for (let i = 0; i < pendingWrites.length; i += BATCH_LIMIT) {
      const slice = pendingWrites.slice(i, i + BATCH_LIMIT);
      const batch = writeBatch(firestore);
      for (const w of slice) {
        batch.set(w.ref, cleanForFirestore(w.data), { merge: true });
      }
      batchPromises.push(
        batch.commit().catch(async (batchErr) => {
          console.warn('[FirebaseSync] Batch commit fallback to individual safeSetDoc:', batchErr);
          await Promise.allSettled(
            slice.map((w) => safeSetDoc(w.ref, w.data, { merge: true }))
          );
        })
      );
    }
    if (batchPromises.length > 0) {
      await Promise.all(batchPromises);
    }
  } catch (err) {
    console.warn('[FirebaseSync] Reconciliation notice:', err);
  } finally {
    isReconciling = false;
  }
}

/**
 * Migration helper: Push all local store records to shops/{phoneNumber} in one click
 */
export async function migrateAllLocalDataToFirestore(
  onProgress?: (progressPct: number, currentTable: string) => void
): Promise<{ success: boolean; totalMigrated: number; error?: string }> {
  try {
    await ensureFirebaseAuth();
    const phone = getActiveShopPhoneNumber();
    if (!phone) {
      return { success: false, totalMigrated: 0, error: 'المرجو تسجيل الدخول برقم الهاتف أولاً.' };
    }

    const { role } = getCurrentUserContext();
    let totalMigrated = 0;

    const tablesToMigrate: Array<{ dexieTable: string; collectionName: string; label: string }> = [
      { dexieTable: 'products', collectionName: 'products', label: 'السلع والهواتف' },
      { dexieTable: 'customers', collectionName: 'customers', label: 'الزبناء والكريديات' },
      { dexieTable: 'sales', collectionName: 'sales', label: 'المبيعات والوصولات' },
      { dexieTable: 'repairs', collectionName: 'repairs', label: 'إصلاحات الورشة' },
      { dexieTable: 'spareParts', collectionName: 'spare_parts', label: 'قطع الغيار' },
      { dexieTable: 'warranties', collectionName: 'warranties', label: 'الضمانات' },
      { dexieTable: 'savTickets', collectionName: 'sav_tickets', label: 'تذاكر SAV' },
      { dexieTable: 'suppliers', collectionName: 'suppliers', label: 'الموردون' },
      { dexieTable: 'supplierPayments', collectionName: 'supplier_payments', label: 'دفعات الموردين' },
      { dexieTable: 'supplierPurchaseOrders', collectionName: 'supplier_purchase_orders', label: 'فواتير الموردين' },
      { dexieTable: 'customerPayments', collectionName: 'customer_payments', label: 'أداءات الكريدي' },
      { dexieTable: 'creditAuditLogs', collectionName: 'credit_audit_logs', label: 'سجل الكريدي' },
      { dexieTable: 'expenses', collectionName: 'expenses', label: 'المصاريف' },
      { dexieTable: 'recurringExpenses', collectionName: 'recurring_expenses', label: 'المصاريف الدورية' },
      { dexieTable: 'customExpenseCategories', collectionName: 'customExpenseCategories', label: 'تصنيفات المصاريف' },
      { dexieTable: 'cashClosures', collectionName: 'cash_closures', label: 'إغلاق الصندوق' },
      { dexieTable: 'stockMovements', collectionName: 'stock_movements', label: 'حركات المخزون' },
      { dexieTable: 'activityLogs', collectionName: 'activity_logs', label: 'سجل الأنشطة' },
    ].filter((t) => role !== 'employee' || !OWNER_ONLY_TABLES.has(t.collectionName));

    const totalSteps = tablesToMigrate.length + (role !== 'employee' ? 1 : 0);

    for (let i = 0; i < tablesToMigrate.length; i++) {
      const item = tablesToMigrate[i];
      if (onProgress) {
        const pct = Math.round(((i + 1) / totalSteps) * 100);
        onProgress(pct, item.label);
      }

      const table = (db as any)[item.dexieTable];
      if (!table) continue;

      const records = await table.toArray();
      for (const rec of records) {
        try {
          const docUuid =
            item.collectionName === 'customExpenseCategories'
              ? rec.key || rec.uuid
              : rec.uuid || (rec.id ? `${item.collectionName}_${rec.id}` : null);
          if (!docUuid) continue;

          const docRef = doc(firestore, 'shops', phone, item.collectionName, String(docUuid));
          const cleanRec = sanitizeForFirestore(rec, String(docUuid), phone);

          await safeSetDoc(docRef, cleanRec, { merge: true });
          totalMigrated++;
        } catch (itemErr) {
          console.warn(`Error migrating record in ${item.dexieTable}:`, itemErr);
        }
      }
    }

    if (role !== 'employee') {
      if (onProgress) {
        onProgress(100, 'إعدادات المتجر');
      }
      for (const sKey of ['store_settings', 'pos_bundles']) {
        const sRec = await db.settings.get(sKey);
        if (sRec && sRec.value !== undefined) {
          await safeSetDoc(
            doc(firestore, 'shops', phone, 'settings', sKey),
            cleanForFirestore({
              key: sKey,
              value: sRec.value,
              phone,
              shop_id: phone,
              updated_at: sRec.updated_at || new Date().toISOString(),
            }),
            { merge: true }
          );
          totalMigrated++;
        }
      }
    }

    const nowIso = new Date().toISOString();
    localStorage.setItem(LAST_SYNC_STORAGE_KEY, nowIso);
    currentSnapshot.lastSyncedAt = nowIso;
    currentSnapshot.lastError = null;
    await refreshSyncCounts();

    return { success: true, totalMigrated };
  } catch (err: any) {
    const errorInfo = handleFirestoreError(err, OperationType.WRITE, 'migration');
    return { success: false, totalMigrated: 0, error: errorInfo.error };
  }
}

// Background auto-sync interval (100% automated)
let autoSyncInterval: any = null;
let isNetworkListenersAttached = false;

export function initFirebaseSync(skipInitialPull: boolean = false): void {
  const phone = getActiveShopPhoneNumber();
  if (!phone) {
    return;
  }

  // 1. Start real-time sync listeners on shops/{phoneNumber}
  startRealtimeSync(phone);

  // 2. Pull existing cloud records for shops/{phoneNumber} in parallel, then process outbox & reconcile
  if (skipInitialPull) {
    processOutbox().then(() => autoReconcileLocalDataToFirestore());
  } else {
    pullShopDataFromFirestore(phone).then(() => {
      processOutbox();
      autoReconcileLocalDataToFirestore();
    });
  }

  // 3. Automatic online / offline network listener (registered once)
  if (typeof window !== 'undefined' && !isNetworkListenersAttached) {
    isNetworkListenersAttached = true;
    window.addEventListener('online', () => {
      currentSnapshot.status = 'pending';
      notifyListeners();
      startRealtimeSync();
      pullShopDataFromFirestore().then(() => {
        autoReconcileLocalDataToFirestore();
        processOutbox(true);
      });
    });

    window.addEventListener('offline', () => {
      currentSnapshot.status = 'offline';
      notifyListeners();
    });

    if (!autoSyncInterval) {
      autoSyncInterval = setInterval(() => {
        if (navigator.onLine && getActiveShopPhoneNumber()) {
          processOutbox();
        }
      }, 10000);
    }
  }
}
