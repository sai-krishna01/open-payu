import { initializeApp, type FirebaseApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, type Auth } from 'firebase/auth';
import { doc, getDocFromServer, getFirestore, type Firestore } from 'firebase/firestore';
import { merchantApiFetch } from './consoleApi';

interface RuntimeFirebaseConfig {
  projectId: string;
  appId: string;
  apiKey: string;
  authDomain: string;
  firestoreDatabaseId: string;
  storageBucket?: string;
  messagingSenderId?: string;
}

export interface FirebaseServices {
  app: FirebaseApp;
  db: Firestore;
  auth: Auth;
}

const CLOUD_SYNC_FLAG_KEY = 'aegispay_cloud_sync_enabled';

export const googleProvider = new GoogleAuthProvider();

let initializedServices: FirebaseServices | null = null;
let initPromise: Promise<FirebaseServices | null> | null = null;

export function hasCloudSyncOptIn(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(CLOUD_SYNC_FLAG_KEY) === '1';
  } catch {
    return false;
  }
}

export function setCloudSyncOptIn(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    if (enabled) {
      window.localStorage.setItem(CLOUD_SYNC_FLAG_KEY, '1');
    } else {
      window.localStorage.removeItem(CLOUD_SYNC_FLAG_KEY);
    }
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

export function getFirebaseAuth(): Auth | null {
  return initializedServices?.auth || null;
}

export function getFirebaseDb(): Firestore {
  if (!initializedServices) {
    throw new Error('Cloud sync is not initialized. Sign in to enable Firestore sync.');
  }
  return initializedServices.db;
}

async function testConnection(db: Firestore): Promise<void> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

/**
 * Lazily initializes optional Firebase Cloud Sync on demand without statically
 * bundling firebase-applet-config.json into the public frontend JavaScript build.
 */
export async function ensureFirebaseReady(): Promise<FirebaseServices | null> {
  if (initializedServices) return initializedServices;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    try {
      const res = await merchantApiFetch('/api/gateway/cloud-sync-config');
      if (!res.ok) return null;
      const data = (await res.json()) as {
        enabled?: boolean;
        config?: RuntimeFirebaseConfig;
      };
      if (!data.enabled || !data.config) return null;

      const app = initializeApp(data.config);
      const db = getFirestore(app, data.config.firestoreDatabaseId);
      const auth = getAuth(app);
      initializedServices = { app, db, auth };
      void testConnection(db);
      return initializedServices;
    } catch {
      return null;
    } finally {
      initPromise = null;
    }
  })();

  return initPromise;
}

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
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const currentUser = initializedServices?.auth.currentUser;
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: currentUser?.uid,
      email: currentUser?.email,
      emailVerified: currentUser?.emailVerified,
      isAnonymous: currentUser?.isAnonymous,
      tenantId: currentUser?.tenantId,
      providerInfo:
        currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}
