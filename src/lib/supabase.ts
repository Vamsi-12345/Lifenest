
import { createClient } from '@supabase/supabase-js';
import { getIdToken } from 'firebase/auth';
import { auth } from './firebase';

const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL!;
const supabaseKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY!;

export const supabase = createClient(
  supabaseUrl,
  supabaseKey,
  {
    accessToken: async () => {
      const currentUser = auth.currentUser;

      if (!currentUser) {
        return null;
      }

      return await getIdToken(currentUser);
    },
  }
);
