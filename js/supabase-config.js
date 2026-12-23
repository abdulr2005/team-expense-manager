/**
 * Supabase Storage client for TeamLedger.
 *
 * Firebase Authentication remains the identity provider. The current Firebase
 * ID token is sent to Supabase so Storage RLS can evaluate the user's UID and
 * team_role custom claim. This client does not create a Supabase Auth session.
 *
 * The project URL and publishable key are browser-safe identifiers. Access to
 * private files is enforced by Storage RLS policies, never by this key alone.
 */

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { firebaseAuthInstance } from './firebase-config.js';

const SUPABASE_URL = 'https://tmhtadslrnbkixuguelq.supabase.co';
const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_zX2BqR07FsaKCPXRwOaPVA_pYhYkw8-';

export const SUPABASE_STORAGE_BUCKET = 'teamledger-files';

export const supabaseStorageClient = createClient(
  SUPABASE_URL,
  SUPABASE_PUBLISHABLE_KEY,
  {
    accessToken: async () => {
      const firebaseUser = firebaseAuthInstance?.currentUser;
      if (!firebaseUser) return null;
      return firebaseUser.getIdToken(false);
    },
    auth: {
      autoRefreshToken: false,
      persistSession: false,
      detectSessionInUrl: false,
    },
  }
);
