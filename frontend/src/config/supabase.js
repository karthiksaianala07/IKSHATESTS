import { createClient } from '@supabase/supabase-js';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

if (!supabaseUrl || !supabaseAnonKey) {
  console.error("Supabase environment variables are missing! Check your .env file.");
}

// Helper to safely get localStorage (persists across idle/sleeping tabs), falling back to sessionStorage or memory
const getSafeStorage = () => {
  try {
    const storage = window.localStorage;
    storage.setItem('__test__', '1');
    storage.removeItem('__test__');
    return storage;
  } catch (e) {
    try {
      const s = window.sessionStorage;
      s.setItem('__test__', '1');
      s.removeItem('__test__');
      return s;
    } catch {
      console.warn("Storage is blocked or unavailable in this environment. Falling back to in-memory storage.");
      const store = {};
      return {
        getItem: (key) => store[key] || null,
        setItem: (key, val) => { store[key] = String(val); },
        removeItem: (key) => { delete store[key]; },
        clear: () => { for (const k in store) delete store[k]; }
      };
    }
  }
};

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    storage: getSafeStorage(),
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: true
  }
});
