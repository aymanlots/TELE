import React, { createContext, useContext, useEffect, useState, useRef, useCallback } from 'react';
import {
  REMEMBER_DEVICE_MS,
  MAX_FAILED_ATTEMPTS,
  DEFAULT_AUTO_LOCK_MINUTES,
} from '../config/access';
import { db, getStoreSettings, saveStoreSettings, setCurrentShopId } from '../db';
import { UserRole, AppTab, AdminApprovalRequest } from '../types';
import {
  setSessionPinSecret,
  generateUUID,
  hashPinPBKDF2,
  verifyPinPBKDF2,
} from './cryptoUtils';
import {
  Permission,
  hasPermission,
  isOwnerRole,
  canAccessTab,
  normalizeRole,
} from './permissions';
import {
  getActiveShopPhoneNumber,
  setActiveShopPhoneNumber,
  clearActiveShopPhoneNumber,
  normalizeShopPhoneNumber,
  firestore,
  ensureFirebaseAuth,
  safeSetDoc,
} from '../firebase';
import { doc, getDoc, deleteDoc, collection, query, where, getDocs } from 'firebase/firestore';
import {
  initFirebaseSync,
  stopRealtimeSync,
  pullShopDataFromFirestore,
  LAST_SYNC_STORAGE_KEY,
} from './firebaseSync';
import {
  createAndSendPasswordResetOtp,
  verifyOtpAndResetUserPassword,
  findUserAccountByWhatsAppPhone,
  findWorkerAccountByAdminCode,
  syncShopMembersPhoneIndex,
} from './whatsappCloudApi';
import {
  sendEmailOtp,
  verifyEmailOtp,
  resetPasswordWithEmailOtp,
  lookupAccountEmailForPasswordReset,
  normalizeEmail,
  isValidEmail,
  SendEmailOtpResult,
  AccountEmailLookupResult,
} from './emailOtpService';

export function normalizePhoneForCompare(phone: string | undefined): string {
  if (!phone) return '';
  const digits = phone.replace(/\D/g, '');
  if (digits.startsWith('00212')) return digits.slice(5);
  if (digits.startsWith('212') && digits.length >= 11) return digits.slice(3);
  if (digits.startsWith('0') && digits.length >= 9) return digits.slice(1);
  return digits;
}

interface RegisterAccountParams {
  fullName: string;
  storeName?: string;
  phone: string;
  password?: string;
  role: 'owner' | 'employee';
  adminPasswordForWorker?: string;
}

interface LoginCredentialsParams {
  name?: string;
  phone: string;
  password?: string;
  role?: 'owner' | 'employee';
}

interface AccessAuthContextType {
  isUnlocked: boolean;
  isPinConfigured: boolean;
  activePhone: string;
  isLockedOut: boolean;
  lockoutSecondsLeft: number;
  failedAttempts: number;
  maxAttempts: number;
  userRole: UserRole;
  activeRole: UserRole;
  isOwnerMode: boolean;
  can: (permission: Permission) => boolean;
  canAccess: (tab: AppTab) => boolean;
  setUserRole: (role: UserRole, customName?: string, customId?: string) => void;
  loginWithPhone: (
    phone: string,
    storeName?: string,
    pinCode?: string,
    mode?: 'login' | 'register',
    email?: string,
    emailVerified?: boolean
  ) => Promise<{ success: boolean; error?: string }>;
  loginAsWorkerWithCode: (
    workerCode: string,
    preferredShopPhone?: string
  ) => Promise<{ success: boolean; error?: string; workerName?: string; storeName?: string }>;
  logout: () => void;
  lock: () => void;
  autoLockMinutes: number;
  setAutoLockMinutesState: (mins: number) => void;
  accountSuspendedNotice: {
    suspended: boolean;
    reason?: string;
    message?: string;
  } | null;
  clearSuspensionNotice: () => void;
  isInitialPulling: boolean;
  initialPullPct: number;
  initialPullMessage: string;
  // Legacy / convenience helpers
  setupInitialPin: (newPin: string) => Promise<{ success: boolean; error?: string }>;
  verifyPin: (pin: string, role?: UserRole) => Promise<{ success: boolean; remainingAttempts: number; lockedOut: boolean }>;
  loginWithCredentials: (params: LoginCredentialsParams) => Promise<{
    success: boolean;
    error?: string;
    remainingAttempts: number;
    lockedOut: boolean;
  }>;
  registerAccount: (params: RegisterAccountParams) => Promise<{
    success: boolean;
    error?: string;
  }>;
  sendWhatsAppRecoveryCode: (phone: string) => Promise<{
    success: boolean;
    error?: string;
    maskedPhone?: string;
    targetPhone?: string;
    userName?: string;
    storeName?: string;
    accountType?: 'owner' | 'member';
    expiresAt?: number;
    retryAfterSeconds?: number;
    remainingRequestsInWindow?: number;
    deliveryMethod?: 'meta_cloud_api' | 'custom_gateway';
  }>;
  sendEmailRecoveryCode: (phoneOrEmail: string) => Promise<
    SendEmailOtpResult & { account?: AccountEmailLookupResult }
  >;
  resetAdminPasswordWithCode: (
    code: string,
    newPassword: string,
    phone?: string
  ) => Promise<{
    success: boolean;
    error?: string;
    shopPhone?: string;
    userName?: string;
    accountType?: 'owner' | 'member';
  }>;
  resetAdminPasswordWithEmailCode: (
    email: string,
    code: string,
    newPassword: string,
    shopPhone?: string
  ) => Promise<{
    success: boolean;
    error?: string;
  }>;
  verifyAdminPasswordOnly: (password: string) => Promise<boolean>;
  submitAdminApprovalRequest: (
    req: Omit<AdminApprovalRequest, 'id' | 'createdAt' | 'status' | 'requestedBy'>
  ) => Promise<void>;
  changePin: (currentPin: string, newPin: string) => Promise<{ success: boolean; error?: 'wrong_current' | 'invalid_format' }>;
}

const AccessAuthContext = createContext<AccessAuthContextType | null>(null);

const STORAGE_KEYS = {
  VERIFIED_AT: 'golden_access_verified_at',
  SESSION_UNLOCKED: 'golden_access_session_unlocked',
  FAILED_ATTEMPTS: 'golden_access_failed_attempts',
  LOCKOUT_UNTIL: 'golden_access_lockout_until',
  PIN_PBKDF2: 'golden_access_pin_pbkdf2',
  USER_ROLE: 'golden_shop_user_role',
  LAST_LOGGED_PHONE: 'golden_shop_last_logged_phone',
};

async function syncShopSessionDoc(shopPhone: string, role: UserRole): Promise<void> {
  try {
    const user = await ensureFirebaseAuth();
    if (!user?.uid || !shopPhone) return;
    await safeSetDoc(
      doc(firestore, 'shop_sessions', user.uid),
      {
        uid: user.uid,
        shopPhone: normalizeShopPhoneNumber(shopPhone),
        role: role === 'owner' ? 'owner' : 'employee',
        updatedAt: new Date().toISOString(),
      },
      { merge: true }
    );
  } catch (e) {
    console.warn('Notice syncing shop session doc:', e);
  }
}

async function clearLocalDataForPhoneSwitch(): Promise<void> {
  try {
    localStorage.removeItem(LAST_SYNC_STORAGE_KEY);
    await Promise.all([
      db.products.clear(),
      db.customers.clear(),
      db.sales.clear(),
      db.repairs.clear(),
      db.spareParts.clear(),
      db.warranties.clear(),
      db.savTickets.clear(),
      db.suppliers.clear(),
      db.supplierPayments.clear(),
      db.supplierPurchaseOrders.clear(),
      db.customerPayments.clear(),
      db.creditAuditLogs.clear(),
      db.expenses.clear(),
      db.recurringExpenses.clear(),
      db.customExpenseCategories.clear(),
      db.cashClosures.clear(),
      db.stockMovements.clear(),
      db.activityLogs.clear(),
      db.outbox.clear(),
      db.syncConflicts.clear(),
    ]);
  } catch (e) {
    console.warn('Notice clearing tables on phone switch:', e);
  }
}

export const AccessAuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [activePhone, setActivePhoneState] = useState<string>(() => getActiveShopPhoneNumber());

  const [isUnlocked, setIsUnlocked] = useState<boolean>(() => {
    try {
      const savedPhone = getActiveShopPhoneNumber();
      if (!savedPhone) return false;
      const verifiedAtStr = localStorage.getItem(STORAGE_KEYS.VERIFIED_AT);
      const sessionUnlocked = localStorage.getItem(STORAGE_KEYS.SESSION_UNLOCKED);
      if (!verifiedAtStr || sessionUnlocked !== 'true') {
        return false;
      }
      const verifiedAt = Number(verifiedAtStr);
      if (Date.now() - verifiedAt < REMEMBER_DEVICE_MS) {
        return true;
      }
      localStorage.removeItem(STORAGE_KEYS.SESSION_UNLOCKED);
      return false;
    } catch {
      return false;
    }
  });

  const [userRole, setUserRoleState] = useState<UserRole>(() => {
    try {
      const isWorkerSession = localStorage.getItem('golden_shop_worker_session') === 'true';
      if (isWorkerSession) {
        return 'employee';
      }
      const saved = localStorage.getItem(STORAGE_KEYS.USER_ROLE) as UserRole | null;
      return normalizeRole(saved || 'owner');
    } catch {
      return 'owner';
    }
  });

  const setUserRole = useCallback((role: UserRole, customName?: string, customId?: string) => {
    const isWorkerSession = localStorage.getItem('golden_shop_worker_session') === 'true';
    const effectiveRole = isWorkerSession ? 'employee' : role;
    const normalized = normalizeRole(effectiveRole);
    setUserRoleState(normalized);
    try {
      localStorage.setItem(STORAGE_KEYS.USER_ROLE, normalized);
      const roleDefaultName = normalized === 'owner' ? 'الأدمين (المدير)' : 'العامل (الموظف)';
      localStorage.setItem('golden_shop_user_name', customName || roleDefaultName);
      localStorage.setItem('golden_shop_user_id', customId || normalized);
    } catch {}
  }, []);

  const [failedAttempts, setFailedAttempts] = useState<number>(0);
  const [lockoutSecondsLeft, setLockoutSecondsLeft] = useState<number>(0);
  const [autoLockMinutes, setAutoLockMinutesState] = useState<number>(DEFAULT_AUTO_LOCK_MINUTES);
  const [accountSuspendedNotice, setAccountSuspendedNotice] = useState<{
    suspended: boolean;
    reason?: string;
    message?: string;
  } | null>(null);
  const [isInitialPulling, setIsInitialPulling] = useState<boolean>(false);
  const [initialPullPct, setInitialPullPct] = useState<number>(0);
  const [initialPullMessage, setInitialPullMessage] = useState<string>('كيتجبد البيانات من السحابة...');
  const lastActivityRef = useRef<number>(Date.now());

  const clearSuspensionNotice = useCallback(() => {
    setAccountSuspendedNotice(null);
  }, []);

  // Ensure shop_sessions/{uid} exists whenever an unlocked session resumes online
  useEffect(() => {
    if (isUnlocked && activePhone) {
      syncShopSessionDoc(activePhone, userRole).catch(() => {});
    }
  }, [isUnlocked, activePhone, userRole]);

  useEffect(() => {
    const handleSuspendedEvent = (e: any) => {
      const detail = e.detail;
      if (detail && detail.suspended) {
        setAccountSuspendedNotice({
          suspended: true,
          reason: detail.reason || 'تم إيقاف هذا الحساب من طرف إدارة المنصة.',
          message: detail.message || 'المرجو التواصل مع الدعم الفني لتجديد الاشتراك أو إعادة التفعيل.',
        });
        setIsUnlocked(false);
        try {
          localStorage.removeItem(STORAGE_KEYS.SESSION_UNLOCKED);
          stopRealtimeSync();
        } catch {}
      }
    };

    window.addEventListener('golden_shop_account_suspended', handleSuspendedEvent);
    return () => {
      window.removeEventListener('golden_shop_account_suspended', handleSuspendedEvent);
    };
  }, []);

  // Phone + Secret PIN Authentication: Strictly requires registered account on 'login'
  const loginWithPhone = useCallback(
    async (
      rawPhone: string,
      storeName?: string,
      pinCode?: string,
      mode: 'login' | 'register' = 'login',
      email?: string,
      emailVerified?: boolean
    ): Promise<{ success: boolean; error?: string }> => {
      const cleanPhone = normalizeShopPhoneNumber(rawPhone);
      if (!cleanPhone || cleanPhone.length < 9) {
        return { success: false, error: 'المرجو إدخال رقم هاتف صحيح (مثال: 0612345678)' };
      }

      const cleanPin = (pinCode || '').trim();
      if (cleanPin.length < 4) {
        return {
          success: false,
          error: 'المرجو إدخال الكود السري المكون من 4 أرقام على الأقل لحماية حسابك.',
        };
      }

      // Initialize Firebase authentication session securely
      await ensureFirebaseAuth();

      const cleanEmail = email ? normalizeEmail(email) : '';
      if (mode === 'register') {
        if (!cleanEmail || !isValidEmail(cleanEmail)) {
          return {
            success: false,
            error: 'المرجو إدخال بريد Gmail صحيح (إجباري لربط وتوثيق حساب المحل).',
          };
        }

        // STRICT GUARD: Check if this Gmail is already tied to another registered shop in Firestore!
        try {
          const emailQuery = query(
            collection(firestore, 'shops'),
            where('adminEmail', '==', cleanEmail)
          );
          const emailSnap = await getDocs(emailQuery);
          const clash = emailSnap.docs.find((d) => d.id !== cleanPhone);
          if (clash) {
            return {
              success: false,
              error:
                'بريد Gmail هذا مسجل مسبقاً مع رقم هاتف آخر! كل حساب يجب أن يرتبط برقم هاتف وبريد Gmail فريدين.',
            };
          }

          const emailQuery2 = query(
            collection(firestore, 'shops'),
            where('email', '==', cleanEmail)
          );
          const emailSnap2 = await getDocs(emailQuery2);
          const clash2 = emailSnap2.docs.find((d) => d.id !== cleanPhone);
          if (clash2) {
            return {
              success: false,
              error:
                'بريد Gmail هذا مسجل مسبقاً مع رقم هاتف آخر! كل حساب يجب أن يرتبط برقم هاتف وبريد Gmail فريدين.',
            };
          }
        } catch (e) {
          console.warn('Gmail clash check notice:', e);
        }
      }

      try {
        const currentSettings = await getStoreSettings();
        const prevShopPhone = normalizeShopPhoneNumber(
          localStorage.getItem(STORAGE_KEYS.LAST_LOGGED_PHONE) ||
            currentSettings.phone ||
            currentSettings.shopId
        );

        // Inspect shops/{cleanPhone} AND settings/store_settings in parallel BEFORE modifying local data
        let effectiveShopPhone = cleanPhone;
        let remoteStoreName = storeName?.trim() || '';
        let remotePinCode = '';
        let shopExistsInCloud = false;
        let cloudShopData: any = null;
        let remoteSettingsValue: any = null;
        let shopDocRef = doc(firestore, 'shops', effectiveShopPhone);

        try {
          const [shopSnap, directSettingsSnap] = await Promise.all([
            getDoc(shopDocRef),
            getDoc(doc(firestore, 'shops', effectiveShopPhone, 'settings', 'store_settings')).catch(
              () => null
            ),
          ]);

          if (shopSnap.exists()) {
            shopExistsInCloud = true;
            cloudShopData = shopSnap.data();
            if (cloudShopData?.storeName && !remoteStoreName) {
              remoteStoreName = cloudShopData.storeName;
            }
            if (cloudShopData?.pinCode) {
              remotePinCode = String(cloudShopData.pinCode).trim();
            }
            if (directSettingsSnap && directSettingsSnap.exists()) {
              remoteSettingsValue = directSettingsSnap.data()?.value || null;
            }
          } else if (mode === 'login') {
            // Multi-user lookup: check if cleanPhone is a registered Employee / Co-Admin WhatsApp number
            const resolvedMember = await findUserAccountByWhatsAppPhone(cleanPhone);
            if (resolvedMember && resolvedMember.shopPhone) {
              effectiveShopPhone = resolvedMember.shopPhone;
              shopDocRef = doc(firestore, 'shops', effectiveShopPhone);
              const [parentSnap, memberSettingsSnap] = await Promise.all([
                getDoc(shopDocRef),
                getDoc(doc(firestore, 'shops', effectiveShopPhone, 'settings', 'store_settings')).catch(
                  () => null
                ),
              ]);
              if (parentSnap.exists()) {
                shopExistsInCloud = true;
                cloudShopData = parentSnap.data();
                if (cloudShopData?.storeName && !remoteStoreName) {
                  remoteStoreName = cloudShopData.storeName;
                }
                if (cloudShopData?.pinCode) {
                  remotePinCode = String(cloudShopData.pinCode).trim();
                }
                if (memberSettingsSnap && memberSettingsSnap.exists()) {
                  remoteSettingsValue = memberSettingsSnap.data()?.value || null;
                }
              }
            }
          }
        } catch (e) {
          console.warn('Firestore shop check notice:', e);
        }

        // STRICT GUARD FOR SUSPENDED OR BLOCKED ACCOUNTS:
        if (mode === 'login' && cloudShopData) {
          if (
            cloudShopData.status === 'suspended' ||
            cloudShopData.status === 'blocked' ||
            cloudShopData.suspended === true
          ) {
            return {
              success: false,
              error: `تم إيقاف هذا الحساب من طرف إدارة المنصة! السبب: ${
                cloudShopData.suspendedReason ||
                'تجميد الحساب أو انتهاء صلاحية الاشتراك. يرجى التواصل مع الدعم الفني لإعادة التفعيل.'
              }`,
            };
          }
        }

        // Resolve members & PIN from already-fetched store_settings
        let remoteMembers = Array.isArray(currentSettings.shopMembers)
          ? currentSettings.shopMembers
          : [];
        if (remoteSettingsValue) {
          if (remoteSettingsValue?.pinCode && !remotePinCode) {
            remotePinCode = String(remoteSettingsValue.pinCode).trim();
          }
          if (Array.isArray(remoteSettingsValue?.shopMembers)) {
            remoteMembers = remoteSettingsValue.shopMembers;
          }
        }

        // Verify PIN when account already has a configured PIN
        const hasLocalRegisteredAccount =
          prevShopPhone === effectiveShopPhone &&
          Boolean(currentSettings.pinCode && String(currentSettings.pinCode).trim().length >= 4);

        const effectiveStoredPin =
          remotePinCode ||
          (hasLocalRegisteredAccount ? String(currentSettings.pinCode).trim() : '');

        // STRICT GUARD FOR LOGIN MODE: Reject immediately if phone number is NOT registered!
        if (mode === 'login') {
          if (!shopExistsInCloud && !hasLocalRegisteredAccount) {
            return {
              success: false,
              error:
                'هذا الرقم غير مسجل في النظام! تأكد من رقم الهاتف الصحيح أو اضغط على "إنشاء حساب جديد" لتسجيل محلك أول مرة.',
            };
          }
          if (!effectiveStoredPin && remoteMembers.length === 0) {
            return {
              success: false,
              error:
                'هذا الحساب غير مكتمل التسجيل. المرجو الضغط على "إنشاء حساب جديد" لتفعيل حسابك.',
            };
          }
        }

        // STRICT GUARD FOR REGISTER MODE: Prevent overwriting an already registered shop!
        if (mode === 'register' && shopExistsInCloud && effectiveStoredPin) {
          return {
            success: false,
            error:
              'هذا الرقم مسجل مسبقاً في النظام! المرجو اختيار "تسجيل الدخول" وإدخال الكود السري الخاص بك، أو "نسيت كلمة السر" لاسترجاعه.',
          };
        }

        let matchedRole: UserRole = 'owner';
        let matchedUserName = currentSettings.adminName || 'المدير';
        let matchedUserId = 'owner';

        if (mode === 'login') {
          // 1. Check if logged in with a registered member's phone + member's PIN
          const directPhoneMember = remoteMembers.find(
            (m) =>
              m.active !== false &&
              normalizeShopPhoneNumber(m.phone) === cleanPhone &&
              m.pin_code &&
              String(m.pin_code).trim() === cleanPin
          );

          if (directPhoneMember) {
            matchedRole = directPhoneMember.role || 'employee';
            matchedUserName = directPhoneMember.full_name || 'العامل';
            matchedUserId = directPhoneMember.id || 'employee';
          } else {
            // Verify Owner PIN: supports both PBKDF2 hash and legacy plaintext PIN
            let isOwnerPinValid = false;
            if (cleanPhone === effectiveShopPhone && effectiveStoredPin) {
              if (effectiveStoredPin.startsWith('pbkdf2:')) {
                isOwnerPinValid = await verifyPinPBKDF2(cleanPin, effectiveStoredPin);
              } else {
                isOwnerPinValid = (cleanPin === effectiveStoredPin);
              }
            }

            if (isOwnerPinValid) {
              matchedRole = 'owner';
            } else {
              return {
                success: false,
                error:
                  'الكود السري (PIN) غير صحيح لهذا الرقم! تأكد من الكود أو اضغط على "نسيت كلمة السر؟" لاسترجاعه.',
              };
            }
          }
        }

        // Now that PIN is verified, check whether this is a new device or phone switch needing initial pull
        const isSwitchingPhone = Boolean(prevShopPhone && prevShopPhone !== effectiveShopPhone);
        const hasPreviousPull = Boolean(localStorage.getItem(LAST_SYNC_STORAGE_KEY));
        const needsInitialPull =
          (!prevShopPhone || isSwitchingPhone || !hasPreviousPull) &&
          (typeof navigator === 'undefined' || navigator.onLine);

        if (isSwitchingPhone) {
          stopRealtimeSync();
          await clearLocalDataForPhoneSwitch();
        }
        localStorage.setItem(STORAGE_KEYS.LAST_LOGGED_PHONE, effectiveShopPhone);

        // Clear worker session flag if owner logs in
        if (matchedRole === 'owner') {
          localStorage.removeItem('golden_shop_worker_session');
        }

        // 1. Set active phone in local storage + write Firebase shop session doc for security rules
        setActiveShopPhoneNumber(effectiveShopPhone);
        setCurrentShopId(effectiveShopPhone);
        setActivePhoneState(effectiveShopPhone);
        await syncShopSessionDoc(effectiveShopPhone, matchedRole);

        // 2. Hash owner PIN only when needed (new registration or upgrading legacy plaintext PIN)
        const existingHashedPin =
          cloudShopData?.pinCodeHash && String(cloudShopData.pinCodeHash).startsWith('pbkdf2:')
            ? String(cloudShopData.pinCodeHash)
            : remotePinCode.startsWith('pbkdf2:')
            ? remotePinCode
            : '';

        const hashedOwnerPin = existingHashedPin || (await hashPinPBKDF2(cleanPin));
        const initialTrialDays = 30;
        const defaultExpiryDate = new Date(Date.now() + initialTrialDays * 24 * 60 * 60 * 1000).toISOString();

        const shopPayload = {
          phone: effectiveShopPhone,
          phoneNumber: effectiveShopPhone,
          storeName:
            remoteStoreName ||
            remoteSettingsValue?.storeName ||
            currentSettings.storeName ||
            'المحل الذهبي',
          pinCode: hashedOwnerPin,
          pinCodeHash: hashedOwnerPin,
          status: cloudShopData?.status || 'active',
          subscriptionStatus: cloudShopData?.subscriptionStatus || 'trial',
          subscriptionPlan: cloudShopData?.subscriptionPlan || 'trial_30d',
          subscriptionExpiresAt: cloudShopData?.subscriptionExpiresAt || defaultExpiryDate,
          subscriptionDays: cloudShopData?.subscriptionDays || initialTrialDays,
          updated_at: new Date().toISOString(),
          ...(shopExistsInCloud ? {} : { created_at: new Date().toISOString() }),
          ...(cleanEmail
            ? {
                email: cleanEmail,
                adminEmail: cleanEmail,
                emailVerified: true,
              }
            : {}),
        };

        if (mode === 'register') {
          try {
            await safeSetDoc(shopDocRef, shopPayload, { merge: true });
          } catch (e) {
            console.warn('Firestore shop save notice:', e);
          }
        } else {
          // On normal login, persist metadata updates in background without blocking mobile unlock
          safeSetDoc(shopDocRef, shopPayload, { merge: true }).catch((e) => {
            console.warn('Firestore shop background save notice:', e);
          });
        }

        // 3. Apply already-fetched remote settings immediately (no blocking 17-collection pull!)
        const cloudEndsAt =
          typeof cloudShopData?.subscriptionExpiresAt === 'string' &&
          cloudShopData.subscriptionExpiresAt.length >= 10
            ? cloudShopData.subscriptionExpiresAt.slice(0, 10)
            : undefined;

        const baseSettings = remoteSettingsValue
          ? { ...currentSettings, ...remoteSettingsValue }
          : currentSettings;

        const finalStoreName =
          remoteStoreName ||
          remoteSettingsValue?.storeName ||
          (shopExistsInCloud ? baseSettings.storeName : '') ||
          currentSettings.storeName ||
          'المحل الذهبي';

        const mergedSettings = {
          ...baseSettings,
          shopId: effectiveShopPhone,
          phone: effectiveShopPhone,
          adminPhone: baseSettings.adminPhone || effectiveShopPhone,
          adminEmail: cleanEmail || baseSettings.adminEmail,
          emailVerified: cleanEmail ? Boolean(emailVerified) : baseSettings.emailVerified,
          pinCode: cleanPin,
          pinCodeHash: hashedOwnerPin,
          storeName: finalStoreName,
          ...(cloudEndsAt
            ? {
                subscriptionEndsAt: cloudEndsAt,
                subscriptionStatus: cloudShopData?.subscriptionStatus || baseSettings.subscriptionStatus,
              }
            : {}),
        };

        await saveStoreSettings(mergedSettings);

        // Index shop members by phone in Firestore in background
        if (Array.isArray(mergedSettings.shopMembers) && mergedSettings.shopMembers.length > 0) {
          syncShopMembersPhoneIndex(
            effectiveShopPhone,
            finalStoreName,
            mergedSettings.shopMembers
          ).catch(() => {});
        }

        // 4. Bind session credentials & role BEFORE pulling so OWNER_ONLY_TABLES rules are respected
        const now = Date.now();
        localStorage.setItem(STORAGE_KEYS.VERIFIED_AT, String(now));
        localStorage.setItem(STORAGE_KEYS.SESSION_UNLOCKED, 'true');
        localStorage.setItem(STORAGE_KEYS.FAILED_ATTEMPTS, '0');
        localStorage.removeItem(STORAGE_KEYS.LOCKOUT_UNTIL);

        setSessionPinSecret(effectiveShopPhone);
        setUserRole(
          matchedRole,
          matchedRole === 'owner' ? mergedSettings.adminName || 'المدير' : matchedUserName,
          matchedUserId
        );
        setFailedAttempts(0);
        setLockoutSecondsLeft(0);
        lastActivityRef.current = now;

        // 5. On new device / phone switch, run full initial pull BEFORE showing Dashboard
        if (needsInitialPull && (mode === 'login' || shopExistsInCloud)) {
          setIsInitialPulling(true);
          setInitialPullPct(5);
          setInitialPullMessage('كيتجبد البيانات من السحابة...');
          try {
            await pullShopDataFromFirestore(
              effectiveShopPhone,
              (pct, msg) => {
                setInitialPullPct(pct);
                if (msg) setInitialPullMessage(msg);
              },
              true
            );
          } finally {
            setIsInitialPulling(false);
          }
          setIsUnlocked(true);
          initFirebaseSync(true);
        } else {
          setIsUnlocked(true);
          initFirebaseSync(false);
        }

        return { success: true };
      } catch (err: any) {
        setIsInitialPulling(false);
        return { success: false, error: err?.message || 'فشل تسجيل الدخول برقم الهاتف.' };
      }
    },
    [setUserRole]
  );

  const loginAsWorkerWithCode = useCallback(
    async (
      workerCode: string,
      preferredShopPhone?: string
    ): Promise<{ success: boolean; error?: string; workerName?: string; storeName?: string }> => {
      try {
        const cleanCode = String(workerCode || '').trim();
        if (!cleanCode || cleanCode.length < 4) {
          return {
            success: false,
            error: 'المرجو إدخال الكود السري الصحيح الذي أعطاه لك الأدمين (4 أرقام على الأقل).',
          };
        }

        await ensureFirebaseAuth();

        const preferred = preferredShopPhone || activePhone || getActiveShopPhoneNumber();
        const found = await findWorkerAccountByAdminCode(cleanCode, preferred);

        if (!found || !found.shopPhone || !found.memberId) {
          return {
            success: false,
            error:
              'كود العامل غير صحيح أو غير مسجل عند الأدمين. تأكد من الكود الذي أعطاه لك الأدمين.',
          };
        }

        const effectiveShopPhone = found.shopPhone;
        const prevShopPhone = normalizeShopPhoneNumber(
          localStorage.getItem(STORAGE_KEYS.LAST_LOGGED_PHONE) || getActiveShopPhoneNumber()
        );
        const isSwitchingPhone = Boolean(prevShopPhone && prevShopPhone !== effectiveShopPhone);
        const hasPreviousPull = Boolean(localStorage.getItem(LAST_SYNC_STORAGE_KEY));
        const needsInitialPull =
          (!prevShopPhone || isSwitchingPhone || !hasPreviousPull) &&
          (typeof navigator === 'undefined' || navigator.onLine);

        if (isSwitchingPhone) {
          stopRealtimeSync();
          await clearLocalDataForPhoneSwitch();
        }
        localStorage.setItem(STORAGE_KEYS.LAST_LOGGED_PHONE, effectiveShopPhone);

        // Bind session to the Admin's shop phone so all data belongs to the Admin's shop
        localStorage.setItem('golden_shop_worker_session', 'true');
        setActiveShopPhoneNumber(effectiveShopPhone);
        setCurrentShopId(effectiveShopPhone);
        setActivePhoneState(effectiveShopPhone);
        await syncShopSessionDoc(effectiveShopPhone, found.role || 'employee');

        const latestSettings = await getStoreSettings();
        const finalStoreName = found.storeName || latestSettings.storeName || 'المحل الذهبي';

        const now = Date.now();
        localStorage.setItem(STORAGE_KEYS.VERIFIED_AT, String(now));
        localStorage.setItem(STORAGE_KEYS.SESSION_UNLOCKED, 'true');
        localStorage.setItem(STORAGE_KEYS.FAILED_ATTEMPTS, '0');
        localStorage.removeItem(STORAGE_KEYS.LOCKOUT_UNTIL);

        setSessionPinSecret(effectiveShopPhone);
        setUserRole(found.role || 'employee', found.fullName || 'العامل', found.memberId);
        setFailedAttempts(0);
        setLockoutSecondsLeft(0);
        lastActivityRef.current = now;

        if (needsInitialPull) {
          setIsInitialPulling(true);
          setInitialPullPct(5);
          setInitialPullMessage('كيتجبد البيانات من السحابة...');
          try {
            await pullShopDataFromFirestore(
              effectiveShopPhone,
              (pct, msg) => {
                setInitialPullPct(pct);
                if (msg) setInitialPullMessage(msg);
              },
              true
            );
          } finally {
            setIsInitialPulling(false);
          }
          setIsUnlocked(true);
          initFirebaseSync(true);
        } else {
          setIsUnlocked(true);
          initFirebaseSync(false);
        }

        return {
          success: true,
          workerName: found.fullName || 'العامل',
          storeName: finalStoreName,
        };
      } catch (err: any) {
        setIsInitialPulling(false);
        return {
          success: false,
          error: err?.message || 'فشل تسجيل دخول العامل. تحقق من الاتصال بالإنترنت.',
        };
      }
    },
    [activePhone, setUserRole]
  );

  // Logout: Clear phone account and lock
  const logout = useCallback(() => {
    stopRealtimeSync();
    ensureFirebaseAuth()
      .then((user) => {
        if (user?.uid) {
          return deleteDoc(doc(firestore, 'shop_sessions', user.uid)).catch(() => {});
        }
      })
      .catch(() => {});
    clearActiveShopPhoneNumber();
    localStorage.removeItem('golden_shop_worker_session');
    localStorage.removeItem(LAST_SYNC_STORAGE_KEY);
    setActivePhoneState('');
    setIsUnlocked(false);
    try {
      localStorage.setItem(STORAGE_KEYS.SESSION_UNLOCKED, 'false');
      localStorage.removeItem(STORAGE_KEYS.VERIFIED_AT);
    } catch {}
  }, []);

  // Lock function: lock screen without clearing phone account
  const lock = useCallback(() => {
    setIsUnlocked(false);
    try {
      localStorage.setItem(STORAGE_KEYS.SESSION_UNLOCKED, 'false');
    } catch {}
  }, []);

  // Auto-lock on inactivity
  useEffect(() => {
    if (!isUnlocked || autoLockMinutes <= 0) return;

    lastActivityRef.current = Date.now();
    const handleUserInteraction = () => {
      lastActivityRef.current = Date.now();
    };

    const events = ['pointerdown', 'keydown', 'touchstart', 'scroll', 'wheel'];
    events.forEach((ev) => window.addEventListener(ev, handleUserInteraction, { passive: true }));

    const checkInterval = setInterval(() => {
      const inactiveMs = Date.now() - lastActivityRef.current;
      const thresholdMs = autoLockMinutes * 60 * 1000;
      if (inactiveMs >= thresholdMs) {
        lock();
      }
    }, 5000);

    return () => {
      events.forEach((ev) => window.removeEventListener(ev, handleUserInteraction));
      clearInterval(checkInterval);
    };
  }, [isUnlocked, autoLockMinutes, lock]);

  // Legacy compatibility helpers
  const setupInitialPin = async () => ({ success: true });
  const verifyPin = async () => ({
    success: true,
    remainingAttempts: MAX_FAILED_ATTEMPTS,
    lockedOut: false,
  });

  const loginWithCredentials = async (params: LoginCredentialsParams) => {
    if (params.phone) {
      const res = await loginWithPhone(
        params.phone,
        undefined,
        params.password,
        'login'
      );
      return {
        success: res.success,
        error: res.error,
        remainingAttempts: MAX_FAILED_ATTEMPTS,
        lockedOut: false,
      };
    }
    return {
      success: false,
      error: 'رقم الهاتف مطلوب.',
      remainingAttempts: MAX_FAILED_ATTEMPTS,
      lockedOut: false,
    };
  };

  const registerAccount = async (params: RegisterAccountParams) => {
    return await loginWithPhone(
      params.phone,
      params.storeName,
      params.password,
      'register'
    );
  };

  const sendWhatsAppRecoveryCode = useCallback(async (phone: string) => {
    return await createAndSendPasswordResetOtp(phone);
  }, []);

  const sendEmailRecoveryCode = useCallback(async (phoneOrEmail: string) => {
    const lookup = await lookupAccountEmailForPasswordReset(phoneOrEmail);
    if (!lookup.found || !lookup.email) {
      return {
        success: false,
        error: lookup.error || 'تعذر العثور على الحساب أو البريد المرتبط به.',
        account: lookup,
      };
    }
    const sendRes = await sendEmailOtp({
      email: lookup.email,
      type: 'password_reset',
      storeName: lookup.storeName || 'المحل الذهبي',
      userName: lookup.userName,
      phone: lookup.shopPhone,
    });
    return {
      ...sendRes,
      account: lookup,
    };
  }, []);

  const resetAdminPasswordWithCode = useCallback(
    async (code: string, newPassword: string, phone?: string) => {
      return await verifyOtpAndResetUserPassword({
        rawPhone: phone || activePhone,
        otpCode: code,
        newPassword,
      });
    },
    [activePhone]
  );

  const resetAdminPasswordWithEmailCode = useCallback(
    async (email: string, code: string, newPassword: string, shopPhone?: string) => {
      return await resetPasswordWithEmailOtp({
        email,
        otp: code,
        newPassword,
        shopPhone: shopPhone || activePhone,
      });
    },
    [activePhone]
  );

  const verifyAdminPasswordOnly = useCallback(
    async (password: string): Promise<boolean> => {
      const cleanPass = String(password || '').trim();
      if (!cleanPass) return false;
      try {
        const settings = await getStoreSettings();
        if (settings.pinCode && settings.pinCode.trim() === cleanPass) {
          return true;
        }
        const phone = activePhone || getActiveShopPhoneNumber();
        if (phone) {
          const snap = await getDoc(doc(firestore, 'shops', phone));
          if (snap.exists()) {
            const data = snap.data() as Record<string, any>;
            const cloudPin = String(data.pinCode || data.pin_code || '').trim();
            if (cloudPin && cloudPin === cleanPass) {
              return true;
            }
          }
        }
      } catch {}
      return false;
    },
    [activePhone]
  );

  const submitAdminApprovalRequest = useCallback(
    async (req: Omit<AdminApprovalRequest, 'id' | 'createdAt' | 'status' | 'requestedBy'>) => {
      const settings = await getStoreSettings();
      const workerName = localStorage.getItem('golden_shop_user_name') || 'العامل';
      const newReq: AdminApprovalRequest = {
        ...req,
        id: generateUUID(),
        requestedBy: workerName,
        createdAt: new Date().toISOString(),
        status: 'pending',
      };
      const existing = Array.isArray(settings.pendingApprovals) ? settings.pendingApprovals : [];
      await saveStoreSettings({
        ...settings,
        pendingApprovals: [newReq, ...existing],
      });
    },
    []
  );

  const changePin = async (
    currentPin: string,
    newPin: string
  ): Promise<{ success: boolean; error?: 'wrong_current' | 'invalid_format' }> => {
    const cleanNew = newPin.trim();
    if (cleanNew.length < 4) {
      return { success: false, error: 'invalid_format' };
    }
    const settings = await getStoreSettings();
    if (settings.pinCode && settings.pinCode.trim() !== currentPin.trim()) {
      return { success: false, error: 'wrong_current' };
    }
    await saveStoreSettings({
      ...settings,
      pinCode: cleanNew,
    });
    const phone = getActiveShopPhoneNumber();
    if (phone) {
      try {
        await safeSetDoc(
          doc(firestore, 'shops', phone),
          { pinCode: cleanNew, updated_at: new Date().toISOString() },
          { merge: true }
        );
      } catch {}
    }
    return { success: true };
  };

  const isLockedOut = lockoutSecondsLeft > 0;
  const isOwnerMode = isOwnerRole(userRole);
  const can = useCallback((permission: Permission) => hasPermission(userRole, permission), [userRole]);
  const canAccess = useCallback((tab: AppTab) => canAccessTab(userRole, tab), [userRole]);

  return (
    <AccessAuthContext.Provider
      value={{
        isUnlocked,
        isPinConfigured: Boolean(activePhone),
        activePhone,
        isLockedOut,
        lockoutSecondsLeft,
        failedAttempts,
        maxAttempts: MAX_FAILED_ATTEMPTS,
        userRole,
        activeRole: userRole,
        isOwnerMode,
        can,
        canAccess,
        setUserRole,
        loginWithPhone,
        loginAsWorkerWithCode,
        logout,
        lock,
        autoLockMinutes,
        setAutoLockMinutesState,
        accountSuspendedNotice,
        clearSuspensionNotice,
        isInitialPulling,
        initialPullPct,
        initialPullMessage,
        setupInitialPin,
        verifyPin,
        loginWithCredentials,
        registerAccount,
        sendWhatsAppRecoveryCode,
        sendEmailRecoveryCode,
        resetAdminPasswordWithCode,
        resetAdminPasswordWithEmailCode,
        verifyAdminPasswordOnly,
        submitAdminApprovalRequest,
        changePin,
      }}
    >
      {children}
    </AccessAuthContext.Provider>
  );
};

export const useAccessAuth = () => {
  const context = useContext(AccessAuthContext);
  if (!context) {
    throw new Error('useAccessAuth must be used within an AccessAuthProvider');
  }
  return context;
};
