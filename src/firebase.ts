import { initializeApp, getApps, getApp, FirebaseApp } from 'firebase/app';
import {
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  getFirestore,
  Firestore,
  doc,
  collection,
  setDoc,
  updateDoc,
  addDoc,
  SetOptions,
  DocumentReference,
  CollectionReference,
} from 'firebase/firestore';
import {
  getAuth,
  Auth,
  signInAnonymously,
  onAuthStateChanged,
  User,
  RecaptchaVerifier,
  signInWithPhoneNumber,
  ConfirmationResult,
  GoogleAuthProvider,
  signInWithPopup,
} from 'firebase/auth';
import rawConfig from '../firebase-applet-config.json';

// Guaranteed fallback config for tele-projet in case Netlify build doesn't receive env variables
const FALLBACK_CONFIG = {
  projectId: 'tele-projet',
  appId: '1:587504357080:web:835c7fc26da7398022d1ad',
  apiKey: 'AIzaSyCpURd1UKza5i7tNOV1ulCX4-j7ZlCEh_0',
  authDomain: 'tele-projet.firebaseapp.com',
  storageBucket: 'tele-projet.firebasestorage.app',
  messagingSenderId: '587504357080',
};

// Priority: 1. Vite environment variables -> 2. config file -> 3. Fallback defaults
export const resolvedFirebaseConfig = {
  apiKey:
    import.meta.env.VITE_FIREBASE_API_KEY ||
    (rawConfig as any)?.apiKey ||
    FALLBACK_CONFIG.apiKey,
  authDomain:
    import.meta.env.VITE_FIREBASE_AUTH_DOMAIN ||
    (rawConfig as any)?.authDomain ||
    FALLBACK_CONFIG.authDomain,
  projectId:
    import.meta.env.VITE_FIREBASE_PROJECT_ID ||
    (rawConfig as any)?.projectId ||
    FALLBACK_CONFIG.projectId,
  storageBucket:
    import.meta.env.VITE_FIREBASE_STORAGE_BUCKET ||
    (rawConfig as any)?.storageBucket ||
    FALLBACK_CONFIG.storageBucket,
  messagingSenderId:
    import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID ||
    (rawConfig as any)?.messagingSenderId ||
    FALLBACK_CONFIG.messagingSenderId,
  appId:
    import.meta.env.VITE_FIREBASE_APP_ID ||
    (rawConfig as any)?.appId ||
    FALLBACK_CONFIG.appId,
};

// Initialize Firebase App
export const app: FirebaseApp = !getApps().length
  ? initializeApp(resolvedFirebaseConfig)
  : getApp();

// Initialize Firestore with Offline IndexedDB Persistence enabled
let firestoreInstance: Firestore;
try {
  firestoreInstance = initializeFirestore(app, {
    localCache: persistentLocalCache({
      tabManager: persistentMultipleTabManager(),
    }),
  });
} catch {
  firestoreInstance = getFirestore(app);
}

export const firestore: Firestore = firestoreInstance;

// Initialize Firebase Auth
export const auth: Auth = getAuth(app);

// Key storage for active authenticated shop account
export const ACTIVE_PHONE_STORAGE_KEY = 'golden_shop_phone_account';

/**
 * Normalizes phone numbers to standard Moroccan Document ID format: "06xxxxxxxx" or "07xxxxxxxx"
 */
export function normalizeShopPhoneNumber(rawPhone: string | null | undefined): string {
  if (!rawPhone) return '';
  const clean = rawPhone.trim().replace(/[^\d+]/g, '');
  if (!clean) return '';

  let digits = clean.replace(/\D/g, '');
  if (digits.startsWith('00212')) {
    digits = digits.slice(5);
  } else if (digits.startsWith('212') && digits.length >= 11) {
    digits = digits.slice(3);
  }

  // Prepend 0 if 9 digits starting with 6, 7, or 5 (standard Moroccan format)
  if (
    digits.length === 9 &&
    (digits.startsWith('6') || digits.startsWith('7') || digits.startsWith('5'))
  ) {
    digits = `0${digits}`;
  }

  return digits;
}

/**
 * Formats a phone number to international E.164 format (+2126xxxxxxxx) required by Firebase Auth
 */
export function formatPhoneForE164(rawPhone: string): string {
  const normalized = normalizeShopPhoneNumber(rawPhone);
  if (
    normalized.startsWith('0') &&
    (normalized.startsWith('06') || normalized.startsWith('07') || normalized.startsWith('05'))
  ) {
    return `+212${normalized.slice(1)}`;
  }
  if (rawPhone.trim().startsWith('+')) {
    return rawPhone.trim().replace(/[^\d+]/g, '');
  }
  return `+212${normalized}`;
}

export function getActiveShopPhoneNumber(): string {
  try {
    const saved = localStorage.getItem(ACTIVE_PHONE_STORAGE_KEY);
    return normalizeShopPhoneNumber(saved);
  } catch {
    return '';
  }
}

export function setActiveShopPhoneNumber(phone: string): void {
  const normalized = normalizeShopPhoneNumber(phone);
  if (normalized) {
    try {
      localStorage.setItem(ACTIVE_PHONE_STORAGE_KEY, normalized);
    } catch {}
  }
}

export function clearActiveShopPhoneNumber(): void {
  try {
    localStorage.removeItem(ACTIVE_PHONE_STORAGE_KEY);
  } catch {}
}

/**
 * Get the Firestore document reference for a shop by phone number: "shops/{phoneNumber}"
 */
export function getShopDocRef(phoneNumber?: string): DocumentReference | null {
  const phone = phoneNumber ? normalizeShopPhoneNumber(phoneNumber) : getActiveShopPhoneNumber();
  if (!phone) return null;
  return doc(firestore, 'shops', phone);
}

/**
 * Get a Firestore subcollection reference under the shop: "shops/{phoneNumber}/{subcollectionName}"
 */
export function getShopCollectionRef(
  subcollectionName: string,
  phoneNumber?: string
): CollectionReference | null {
  const phone = phoneNumber ? normalizeShopPhoneNumber(phoneNumber) : getActiveShopPhoneNumber();
  if (!phone) return null;
  return collection(firestore, 'shops', phone, subcollectionName);
}

/**
 * Set up reCAPTCHA verifier for Phone Auth.
 * Creates a fresh child DOM element every time to prevent
 * "reCAPTCHA has already been rendered in this element" errors.
 */
export function setupRecaptchaVerifier(containerOrButtonId: string): RecaptchaVerifier {
  if ((window as any).recaptchaVerifier) {
    try {
      (window as any).recaptchaVerifier.clear();
    } catch {}
    (window as any).recaptchaVerifier = null;
  }

  if (typeof document !== 'undefined') {
    let parent = document.getElementById(containerOrButtonId);
    if (!parent) {
      parent = document.createElement('div');
      parent.id = containerOrButtonId;
      parent.style.display = 'none';
      document.body.appendChild(parent);
    }
    parent.innerHTML = '';
    const freshChild = document.createElement('div');
    freshChild.id = `${containerOrButtonId}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    parent.appendChild(freshChild);

    const verifier = new RecaptchaVerifier(auth, freshChild, {
      size: 'invisible',
      callback: () => {
        // reCAPTCHA solved
      },
      'expired-callback': () => {
        console.warn('reCAPTCHA expired');
      },
    });
    (window as any).recaptchaVerifier = verifier;
    return verifier;
  }

  const verifier = new RecaptchaVerifier(auth, containerOrButtonId, {
    size: 'invisible',
  });
  (window as any).recaptchaVerifier = verifier;
  return verifier;
}

/**
 * Send Phone Auth OTP code via Firebase Auth
 */
export async function sendPhoneOtp(
  phoneNumber: string,
  verifier: RecaptchaVerifier
): Promise<ConfirmationResult> {
  const e164 = formatPhoneForE164(phoneNumber);
  return await signInWithPhoneNumber(auth, e164, verifier);
}

/**
 * Confirm OTP code and complete Firebase login
 */
export async function verifyPhoneOtp(
  confirmationResult: ConfirmationResult,
  code: string
): Promise<User> {
  const res = await confirmationResult.confirm(code);
  return res.user;
}

/**
 * 100% Free & Cryptographically Verified Gmail Authentication via Official Google Popup
 * Requires no domain purchase and no paid API.
 */
export async function verifyGmailWithGooglePopup(loginHintEmail?: string): Promise<{
  success: boolean;
  email?: string;
  displayName?: string;
  uid?: string;
  error?: string;
}> {
  try {
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({
      prompt: 'select_account',
      ...(loginHintEmail && loginHintEmail.includes('@') ? { login_hint: loginHintEmail.trim() } : {}),
    });
    const result = await signInWithPopup(auth, provider);
    const email = result.user?.email?.trim().toLowerCase();
    if (!email) {
      return {
        success: false,
        error: 'لم يتم العثور على بريد إلكتروني صالح في حساب Google المختار.',
      };
    }
    return {
      success: true,
      email,
      displayName: result.user.displayName || undefined,
      uid: result.user.uid,
    };
  } catch (err: any) {
    const code = err?.code || '';
    if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
      return {
        success: false,
        error: 'تم إغلاق نافذة تسجيل الدخول بـ Google قبل إتمام التأكيد.',
      };
    }
    if (code === 'auth/popup-blocked') {
      return {
        success: false,
        error: 'قام المتصفح بحظر النافذة المنبثقة (Popup). المرجو السماح بالنوافذ المنبثقة وإعادة المحاولة.',
      };
    }
    return {
      success: false,
      error: err?.message || 'تعذر التحقق عبر Google حالياً.',
    };
  }
}

// Operation types for Firestore security error diagnosis
export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId: string | null;
    email: string | null;
    phoneNumber: string | null;
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): FirestoreErrorInfo {
  const currentUser = auth.currentUser;
  const errMessage = error instanceof Error ? error.message : String(error);

  const errorInfo: FirestoreErrorInfo = {
    error: errMessage,
    operationType,
    path,
    authInfo: {
      userId: currentUser?.uid || null,
      email: currentUser?.email || null,
      phoneNumber: currentUser?.phoneNumber || null,
    },
  };

  console.warn('Firestore Operation Notice:', JSON.stringify(errorInfo, null, 2));
  return errorInfo;
}

/**
 * Ensures an authenticated session exists
 */
let authInitPromise: Promise<User | null> | null = null;

export async function ensureFirebaseAuth(): Promise<User | null> {
  if (auth.currentUser) {
    return auth.currentUser;
  }
  if (!authInitPromise) {
    authInitPromise = new Promise((resolve) => {
      const unsubscribe = onAuthStateChanged(auth, async (user) => {
        unsubscribe();
        if (user) {
          resolve(user);
        } else {
          try {
            const cred = await signInAnonymously(auth);
            resolve(cred.user);
          } catch {
            resolve(null);
          }
        }
      });
    });
  }
  return authInitPromise;
}

/**
 * Recursively finds all field paths whose value is `undefined` (for diagnostics & guard logging)
 */
export function findUndefinedPaths(data: unknown, currentPath: string = ''): string[] {
  const paths: string[] = [];
  if (data === undefined) {
    paths.push(currentPath || '<root>');
    return paths;
  }
  if (data === null || typeof data !== 'object') {
    return paths;
  }
  if (Array.isArray(data)) {
    data.forEach((item, idx) => {
      const nextPath = `${currentPath}[${idx}]`;
      if (item === undefined) {
        paths.push(nextPath);
      } else {
        paths.push(...findUndefinedPaths(item, nextPath));
      }
    });
    return paths;
  }
  const proto = Object.getPrototypeOf(data);
  if (proto !== null && proto !== Object.prototype) {
    return paths;
  }
  for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
    const nextPath = currentPath ? `${currentPath}.${key}` : key;
    if (value === undefined) {
      paths.push(nextPath);
    } else {
      paths.push(...findUndefinedPaths(value, nextPath));
    }
  }
  return paths;
}

/**
 * Universal recursive sanitizer for Firestore writes across ALL shops and collections:
 * - Recursively walks all objects, nested objects, and arrays
 * - Removes every object key where value === undefined
 * - Converts `undefined` entries inside arrays to `null` (Firestore allows null in arrays)
 * - Never allows `undefined` to reach Firestore
 */
export function cleanForFirestore<T>(data: T): T {
  if (data === undefined) {
    return null as unknown as T;
  }
  if (data === null || typeof data !== 'object') {
    if (typeof data === 'number' && Number.isNaN(data)) {
      return null as unknown as T;
    }
    return data;
  }
  if (Array.isArray(data)) {
    return data.map((item) => (item === undefined ? null : cleanForFirestore(item))) as unknown as T;
  }
  const proto = Object.getPrototypeOf(data);
  if (proto !== null && proto !== Object.prototype) {
    // Preserve Date or Firestore sentinel instances (FieldValue / Timestamp)
    return data;
  }
  const cleaned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
    if (value === undefined) {
      continue;
    }
    cleaned[key] = cleanForFirestore(value);
  }
  return cleaned as T;
}

function stripFieldByName(data: unknown, fieldName: string): unknown {
  if (data === null || typeof data !== 'object') return data;
  if (Array.isArray(data)) {
    return data.map((item) => stripFieldByName(item, fieldName));
  }
  const proto = Object.getPrototypeOf(data);
  if (proto !== null && proto !== Object.prototype) return data;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data as Record<string, unknown>)) {
    if (k === fieldName && v === undefined) continue;
    if (k === fieldName) continue;
    if (v !== undefined) {
      out[k] = stripFieldByName(v, fieldName);
    }
  }
  return out;
}

function isUndefinedFieldError(err: unknown): string | null {
  const msg = err instanceof Error ? err.message : String(err || '');
  if (!/Unsupported field value:\s*undefined/i.test(msg)) return null;
  const match = msg.match(/found in field\s+([^\s)]+)/i);
  return match?.[1] || '<unknown>';
}

/**
 * Global guarded setDoc wrapper: always cleans nested undefined values and guards against undefined field crashes
 */
export async function safeSetDoc<T extends Record<string, any>>(
  ref: DocumentReference,
  data: T,
  options?: SetOptions
): Promise<void> {
  const cleaned = cleanForFirestore(data);
  try {
    if (options) {
      await setDoc(ref, cleaned, options);
    } else {
      await setDoc(ref, cleaned);
    }
  } catch (err) {
    const badField = isUndefinedFieldError(err);
    if (badField) {
      console.error('[Firestore Undefined Guard][setDoc] Skipping offending field:', {
        path: ref.path,
        fieldPath: badField,
        undefinedPaths: findUndefinedPaths(data),
        payload: data,
      });
      const fallbackCleaned = cleanForFirestore(stripFieldByName(cleaned, badField.split('.').pop() || badField)) as Record<string, any>;
      if (options) {
        await setDoc(ref, fallbackCleaned, options);
      } else {
        await setDoc(ref, fallbackCleaned);
      }
      return;
    }
    throw err;
  }
}

/**
 * Global guarded updateDoc wrapper: always cleans nested undefined values and guards against undefined field crashes
 */
export async function safeUpdateDoc<T extends Record<string, any>>(
  ref: DocumentReference,
  data: T
): Promise<void> {
  const cleaned = cleanForFirestore(data);
  try {
    await updateDoc(ref, cleaned as any);
  } catch (err) {
    const badField = isUndefinedFieldError(err);
    if (badField) {
      console.error('[Firestore Undefined Guard][updateDoc] Skipping offending field:', {
        path: ref.path,
        fieldPath: badField,
        undefinedPaths: findUndefinedPaths(data),
        payload: data,
      });
      const fallbackCleaned = cleanForFirestore(stripFieldByName(cleaned, badField.split('.').pop() || badField)) as Record<string, any>;
      await updateDoc(ref, fallbackCleaned as any);
      return;
    }
    throw err;
  }
}

/**
 * Global guarded addDoc wrapper: always cleans nested undefined values and guards against undefined field crashes
 */
export async function safeAddDoc<T extends Record<string, any>>(
  colRef: CollectionReference,
  data: T
): Promise<DocumentReference> {
  const cleaned = cleanForFirestore(data);
  try {
    return await addDoc(colRef, cleaned);
  } catch (err) {
    const badField = isUndefinedFieldError(err);
    if (badField) {
      console.error('[Firestore Undefined Guard][addDoc] Skipping offending field:', {
        path: colRef.path,
        fieldPath: badField,
        undefinedPaths: findUndefinedPaths(data),
        payload: data,
      });
      const fallbackCleaned = cleanForFirestore(stripFieldByName(cleaned, badField.split('.').pop() || badField)) as Record<string, any>;
      return await addDoc(colRef, fallbackCleaned);
    }
    throw err;
  }
}

export default firestore;
