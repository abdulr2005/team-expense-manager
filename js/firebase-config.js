/**
 * Firebase configuration for TeamLedger.
 *
 * 1. Create a Firebase web app in the Firebase Console.
 * 2. Copy the web app's config object into `firebaseConfig` below.
 * 3. Set `dataMode` to 'firebase' for production (the default 'auto' uses
 *    Firebase whenever every required config value is filled in, and falls
 *    back to the clearly labelled local demo mode when it is not).
 *
 * Firebase Web API keys are public identifiers, not secrets. Access control
 * is enforced by the Security Rules in /firebase and by Firebase itself.
 */

import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js';
import {
  connectAuthEmulator,
  getAuth,
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js';
import {
  connectFirestoreEmulator,
  getFirestore,
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';
import {
  connectStorageEmulator,
  getStorage,
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-storage.js';

export const defaultFirebaseConfig = Object.freeze({
  apiKey: 'YOUR_API_KEY',
  authDomain: 'YOUR_PROJECT_ID.firebaseapp.com',
  projectId: 'YOUR_PROJECT_ID',
  storageBucket: 'YOUR_PROJECT_ID.appspot.com',
  messagingSenderId: 'YOUR_MESSAGING_SENDER_ID',
  appId: 'YOUR_APP_ID',
});

/**
 * Application settings.
 *
 * dataMode:
 *   'auto'     - Firebase when firebaseConfig is complete, demo otherwise.
 *   'firebase' - Require Firebase; show a configuration error if incomplete.
 *   'demo'     - Force the local browser demo (never use in production).
 *
 * useEmulators - Connect to local Firebase Emulator Suite (development/testing).
 */
export const defaultAppConfig = Object.freeze({
  dataMode: 'auto',
  useEmulators: false,
  emulatorHost: '127.0.0.1',
  authEmulatorPort: 9099,
  firestoreEmulatorPort: 8080,
  storageEmulatorPort: 9199,
  teamSize: 10,
  currency: 'EGP',
});

// Automated tests and local emulator runs may inject this global before any
// module loads. It is never persisted and does not change server security.
const override = (typeof globalThis !== 'undefined' && globalThis.__TEAM_EXPENSE_CONFIG__) || {};

export const firebaseConfig = Object.freeze({
  ...defaultFirebaseConfig,
  ...(override.firebaseConfig || {}),
});

export const appConfig = Object.freeze({
  ...defaultAppConfig,
  ...(override.appConfig || {}),
});

export function isFirebaseConfigComplete(config = firebaseConfig) {
  const required = ['apiKey', 'authDomain', 'projectId', 'storageBucket', 'appId'];
  return required.every((key) => {
    const value = config?.[key];
    if (typeof value !== 'string') return false;
    const trimmed = value.trim();
    return (
      trimmed.length > 0 &&
      !trimmed.startsWith('YOUR_') &&
      !trimmed.includes('YOUR_PROJECT_ID')
    );
  });
}

function resolveRuntime() {
  const requested = String(appConfig.dataMode || 'auto').toLowerCase();
  const configComplete = isFirebaseConfigComplete(firebaseConfig);

  if (requested === 'demo') return { mode: 'demo', requested, configComplete, configError: null };
  if (requested === 'firebase' && !configComplete) {
    return {
      mode: 'config-error',
      requested,
      configComplete,
      configError:
        'Firebase mode is selected but firebaseConfig still contains placeholder values. Update js/firebase-config.js.',
    };
  }
  if (requested === 'auto' && !configComplete) {
    return { mode: 'demo', requested, configComplete, configError: null };
  }
  if (requested !== 'auto' && requested !== 'firebase') {
    return {
      mode: 'config-error',
      requested,
      configComplete,
      configError: `Unknown dataMode "${appConfig.dataMode}". Use 'auto', 'firebase', or 'demo'.`,
    };
  }
  return { mode: 'firebase', requested, configComplete, configError: null };
}

export const runtime = Object.freeze(resolveRuntime());
export const isDemoMode = runtime.mode === 'demo';
export const isFirebaseMode = runtime.mode === 'firebase';

let firebaseApp = null;
let firebaseAuth = null;
let firebaseDb = null;
let firebaseStorage = null;

if (isFirebaseMode) {
  firebaseApp = initializeApp(firebaseConfig);
  firebaseAuth = getAuth(firebaseApp);
  firebaseDb = getFirestore(firebaseApp);
  firebaseStorage = getStorage(firebaseApp);

  if (appConfig.useEmulators) {
    const host = appConfig.emulatorHost || '127.0.0.1';
    connectAuthEmulator(firebaseAuth, `http://${host}:${appConfig.authEmulatorPort || 9099}`, {
      disableWarnings: true,
    });
    connectFirestoreEmulator(firebaseDb, host, appConfig.firestoreEmulatorPort || 8080);
    connectStorageEmulator(firebaseStorage, host, appConfig.storageEmulatorPort || 9199);
  }
}

export const firebaseAppInstance = firebaseApp;
export const firebaseAuthInstance = firebaseAuth;
export const firebaseDbInstance = firebaseDb;
export const firebaseStorageInstance = firebaseStorage;
