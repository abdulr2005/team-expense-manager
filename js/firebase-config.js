/**
 * Firebase configuration for TeamLedger.
 *
 * 1. Create a Firebase web app in the Firebase Console.
 * 2. Copy the web app's config object into `firebaseConfig` below.
 * 3. The application requires a complete Firebase configuration to run.
 *    There is no local demo fallback in production.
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
  apiKey: "AIzaSyAm0HtAg3lQ-A6cFGfzuPzX47iWp2hYWzI",
  authDomain: "teamledger-e8300.firebaseapp.com",
  projectId: "teamledger-e8300",
  storageBucket: "teamledger-e8300.firebasestorage.app",
  messagingSenderId: "196480857716",
  appId: "1:196480857716:web:b723fe2004c7f1e4bc0321"
});

/**
 * Application settings.
 *
 * useEmulators - Connect to local Firebase Emulator Suite (development/testing only).
 */
export const appConfig = Object.freeze({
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

export const resolvedFirebaseConfig = Object.freeze({
  ...firebaseConfig,
  ...(override.firebaseConfig || {}),
});

export const resolvedAppConfig = Object.freeze({
  ...appConfig,
  ...(override.appConfig || {}),
});

export function isFirebaseConfigComplete(config = resolvedFirebaseConfig) {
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

let firebaseApp = null;
let firebaseAuth = null;
let firebaseDb = null;
let firebaseStorage = null;

const configComplete = isFirebaseConfigComplete();

if (!configComplete && !resolvedAppConfig.useEmulators) {
  // Configuration error will be handled by the UI layer
  console.warn('Firebase configuration incomplete. Update js/firebase-config.js with your project credentials.');
} else {
  firebaseApp = initializeApp(resolvedFirebaseConfig);
  firebaseAuth = getAuth(firebaseApp);
  firebaseDb = getFirestore(firebaseApp);
  firebaseStorage = getStorage(firebaseApp);

  if (resolvedAppConfig.useEmulators) {
    const host = resolvedAppConfig.emulatorHost || '127.0.0.1';
    connectAuthEmulator(firebaseAuth, `http://${host}:${resolvedAppConfig.authEmulatorPort || 9099}`, {
      disableWarnings: true,
    });
    connectFirestoreEmulator(firebaseDb, host, resolvedAppConfig.firestoreEmulatorPort || 8080);
    connectStorageEmulator(firebaseStorage, host, resolvedAppConfig.storageEmulatorPort || 9199);
  }
}

export const firebaseAppInstance = firebaseApp;
export const firebaseAuthInstance = firebaseAuth;
export const firebaseDbInstance = firebaseDb;
export const firebaseStorageInstance = firebaseStorage;

export const isConfigComplete = configComplete;
export const isEmulatorMode = resolvedAppConfig.useEmulators;