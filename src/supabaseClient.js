import { createClient } from '@supabase/supabase-js';

const supabaseUrl = (import.meta.env.VITE_SUPABASE_URL || '').trim();
const supabaseAnonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY || '').trim();

let client = null;
let configured = false;

try {
  if (supabaseUrl && supabaseAnonKey && supabaseUrl.startsWith('http')) {
    client = createClient(supabaseUrl, supabaseAnonKey, {
      realtime: {
        params: {
          eventsPerSecond: 10
        }
      }
    });
    configured = true;
  }
} catch (err) {
  console.warn('Supabase client init warning, falling back to local mode:', err);
  client = null;
  configured = false;
}

export const supabase = client;
export const isSupabaseConfigured = configured;
