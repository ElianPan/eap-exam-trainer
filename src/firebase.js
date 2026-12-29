import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  onAuthStateChanged,
} from 'firebase/auth';
import {
  getFirestore,
  collection,
  doc,
  query,
  where,
  onSnapshot,
  setDoc,
  addDoc,
  deleteDoc,
  serverTimestamp,
} from 'firebase/firestore';

const configModules = import.meta.glob('../firebase-applet-config.json', { eager: true });
const rawConfig = configModules['../firebase-applet-config.json']?.default || null;

function isValidFirebaseConfig(cfg) {
  if (!cfg || typeof cfg !== 'object') return false;
  const required = ['apiKey', 'projectId', 'appId', 'authDomain'];
  return required.every(
    (k) => typeof cfg[k] === 'string' && cfg[k].trim().length > 0 && !cfg[k].startsWith('YOUR_')
  );
}

export const isCloudEnabled = isValidFirebaseConfig(rawConfig);

let app = null;
export let auth = null;
export let db = null;

if (isCloudEnabled) {
  app = initializeApp(rawConfig);
  auth = getAuth(app);
  db =
    rawConfig.firestoreDatabaseId && rawConfig.firestoreDatabaseId !== '(default)'
      ? getFirestore(app, rawConfig.firestoreDatabaseId)
      : getFirestore(app);
}

export const OperationType = Object.freeze({
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
});

export function handleFirestoreError(error, operationType, path) {
  const u = auth?.currentUser;
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    authInfo: {
      userId: u?.uid ?? null,
      email: u?.email ?? null,
      emailVerified: u?.emailVerified ?? null,
      isAnonymous: u?.isAnonymous ?? null,
      tenantId: u?.tenantId ?? null,
      providerInfo:
        u?.providerData?.map((p) => ({
          providerId: p.providerId,
          email: p.email,
        })) || [],
    },
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export function getStandaloneUrl() {
  const url = new URL(window.location.href);
  if (url.hostname === '127.0.0.1') {
    url.hostname = 'localhost';
  }
  return url.toString();
}

export function isEmbeddedPreview() {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

export async function signInWithGoogle() {
  if (!isCloudEnabled || !auth) {
    return {
      redirected: false,
      user: null,
      needsStandalone: false,
      errorCode: 'cloud/disabled',
      message: 'Firebase config not found. Running in local browser storage mode.',
    };
  }

  const standaloneUrl = new URL(window.location.href);
  if (standaloneUrl.hostname === '127.0.0.1') {
    standaloneUrl.hostname = 'localhost';
    window.location.replace(standaloneUrl.toString());
    return { redirected: true, user: null, needsStandalone: false, errorCode: null };
  }

  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  try {
    const cred = await signInWithPopup(auth, provider);
    return { redirected: false, user: cred.user, needsStandalone: false, errorCode: null };
  } catch (err) {
    const code = err?.code || 'auth/unknown';
    const popupFallbackCodes = new Set([
      'auth/popup-blocked',
      'auth/popup-closed-by-user',
      'auth/cancelled-popup-request',
      'auth/unauthorized-domain',
    ]);
    return {
      redirected: false,
      user: null,
      needsStandalone: isEmbeddedPreview() || popupFallbackCodes.has(code),
      errorCode: code,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function signOutUser() {
  if (!auth) return;
  await signOut(auth);
}

export {
  onAuthStateChanged,
  collection,
  doc,
  query,
  where,
  onSnapshot,
  setDoc,
  addDoc,
  deleteDoc,
  serverTimestamp,
};
