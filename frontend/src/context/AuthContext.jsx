import React, { createContext, useContext, useState, useEffect, useRef } from 'react';
import axios from 'axios';
import { supabase } from '../config/supabase';
import { API_URL } from '../config/api';

const AuthContext = createContext();

// Helper to safely access sessionStorage, falling back to a mock in-memory storage if blocked
const getSafeSessionStorage = () => {
  try {
    const storage = window.sessionStorage;
    storage.setItem('__test__', '1');
    storage.removeItem('__test__');
    return storage;
  } catch (e) {
    console.warn("sessionStorage is blocked or unavailable in this environment. Falling back to in-memory storage.");
    const store = {};
    return {
      getItem: (key) => store[key] || null,
      setItem: (key, val) => { store[key] = String(val); },
      removeItem: (key) => { delete store[key]; },
      clear: () => { for (const k in store) delete store[k]; }
    };
  }
};
const safeSessionStorage = getSafeSessionStorage();

// Helper to timeout async operations preventing UI lockup
const withTimeout = (promise, ms = 2500) => {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('Auth request timed out')), ms))
  ]);
};

export function AuthProvider({ children }) {
  // OPTIMISTIC HYDRATION: Synchronously check for a stored user across sessionStorage & localStorage
  const getInitialUser = () => {
    try {
      const stored = safeSessionStorage.getItem('ikshatests_user') || localStorage.getItem('ikshatests_user');
      return stored ? JSON.parse(stored) : null;
    } catch {
      return null;
    }
  };

  const [user, setUser] = useState(getInitialUser());
  const [loading, setLoading] = useState(!getInitialUser()); // Only "load" if we have no cached state
  const manualLogoutRef = useRef(false);

  // Sync actor identity headers on all outgoing axios requests so backend audit logs attribute both admins and students
  useEffect(() => {
    const interceptorId = axios.interceptors.request.use((config) => {
      if (user) {
        config.headers = config.headers || {};
        if (user.id) config.headers['x-actor-id'] = String(user.id);
        if (user.email) config.headers['x-actor-email'] = String(user.email);
        if (user.role) config.headers['x-actor-role'] = String(user.role);
        const displayName = user.full_name || user.name || user.user_metadata?.full_name || '';
        if (displayName) config.headers['x-actor-name'] = String(displayName);
      }
      return config;
    });
    return () => {
      axios.interceptors.request.eject(interceptorId);
    };
  }, [user]);

  const emitAuditEvent = (action, actorObj = user, extra = {}) => {
    try {
      const payload = {
        action,
        actorId: actorObj?.id || null,
        actorEmail: actorObj?.email || null,
        actorName: actorObj?.full_name || actorObj?.name || actorObj?.user_metadata?.full_name || null,
        actorRole: actorObj?.role || 'student',
        path: typeof window !== 'undefined' ? window.location.pathname : null,
        details: extra
      };
      axios.post(`${API_URL}/api/audit/event`, payload).catch(() => {});
    } catch {}
  };

  useEffect(() => {
    // Fail-safe timer to guarantee loading is never indefinitely stuck
    const safetyTimer = setTimeout(() => {
      setLoading(false);
    }, 2500);

    // 1. Background verification of the session without destructive dropouts
    const checkUser = async () => {
      try {
        const initial = getInitialUser();
        if (initial && initial.id === 'mock-admin-id') {
          setLoading(false);
          return;
        }

        const { data, error } = await supabase.auth.getSession();
        const session = data?.session;

        if (session) {
          await fetchProfile(session.user);
        } else if (!error && !initial) {
          // Only clear user if no session exists AND no initial cached user was present
          setUser(null);
          safeSessionStorage.removeItem('ikshatests_user');
          try { localStorage.removeItem('ikshatests_user'); } catch {}
        }
      } catch (err) {
        console.warn("Auth initialization check non-fatal error:", err.message);
      } finally {
        setLoading(false);
      }
    };

    checkUser();

    // 2. Continuous Auth Listener
    const { data: { subscription } } = supabase.auth.onAuthStateChange(async (event, session) => {
      try {
        const initial = getInitialUser();
        if (initial && initial.id === 'mock-admin-id') {
          setLoading(false);
          return;
        }

        if (session) {
          manualLogoutRef.current = false;
          await fetchProfile(session.user);
        } else if (event === 'SIGNED_OUT' && manualLogoutRef.current) {
          // Only wipe user when the user explicitly signed out (never kick idle users on transient token hiccups)
          setUser(null);
          safeSessionStorage.removeItem('ikshatests_user');
          try { localStorage.removeItem('ikshatests_user'); } catch {}
        }
      } catch (err) {
        console.error("Auth state change verification failed:", err);
      } finally {
        setLoading(false);
      }
    });

    // 3. Proactive session keep-alive & wake-up refresh (prevents idle/background tab auto-logout)
    const keepSessionAlive = async () => {
      if (manualLogoutRef.current) return;
      try {
        supabase.auth.startAutoRefresh?.();
        const { data } = await supabase.auth.getSession();
        if (data?.session) {
          const expiresAt = (data.session.expires_at || 0) * 1000;
          // Refresh proactively if within 15 minutes of expiry or already expired
          if (!expiresAt || expiresAt - Date.now() < 15 * 60 * 1000) {
            await supabase.auth.refreshSession();
          }
        }
      } catch (e) {
        // Ignore transient network errors while offline/waking
      }
    };

    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible' || document.hasFocus?.()) {
        keepSessionAlive();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    window.addEventListener('focus', handleVisibilityOrFocus);
    const keepAliveTimer = setInterval(keepSessionAlive, 10 * 60 * 1000);

    return () => {
      clearTimeout(safetyTimer);
      clearInterval(keepAliveTimer);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.removeEventListener('focus', handleVisibilityOrFocus);
      subscription.unsubscribe();
    };
  }, []);

  const fetchProfile = async (supabaseUser) => {
    if (!supabaseUser) return null;
    const isMetaAdmin = supabaseUser.user_metadata?.role === 'admin';
    const emailLower = supabaseUser.email?.toLowerCase().trim();
    const isAdminEmail = emailLower === 'karthiksaianala@gmail.com' || 
                         emailLower === 'ikshatests@zohomail.in' ||
                         supabaseUser.user_metadata?.user_id?.toUpperCase() === 'DBA' ||
                         supabaseUser.user_metadata?.user_id?.toUpperCase() === 'DBA2';

    let profileData = null;
    let isAdmin = isMetaAdmin || isAdminEmail;

    // 1. Check dedicated admin_profiles table first
    try {
      const adminRes = await withTimeout(
        supabase
          .from('admin_profiles')
          .select('full_name, designation, department, phone_number, user_id, permissions, is_super_admin')
          .eq('id', supabaseUser.id)
          .maybeSingle(),
        1500
      );
      if (adminRes?.data && !adminRes?.error) {
        profileData = { ...adminRes.data, role: 'admin' };
        isAdmin = true;
      }
    } catch (e) {
      // quiet fallback
    }

    // 1b. If metadata or email indicates admin but client query was blocked by RLS, query via backend staff endpoint
    if (isAdmin && !profileData) {
      try {
        const staffRes = await axios.get(`${API_URL}/api/admin/staff`);
        const found = (staffRes.data?.staff || []).find(s => 
          s.id === supabaseUser.id || 
          s.email?.toLowerCase() === emailLower ||
          (s.user_id && s.user_id?.toUpperCase() === supabaseUser.user_metadata?.user_id?.toUpperCase())
        );
        if (found) {
          profileData = { ...found, role: 'admin' };
        }
      } catch (e) {
        // quiet fallback
      }
    }

    // 2. If not found in admin_profiles, check student profiles table
    if (!isAdmin) {
      try {
        const res = await withTimeout(
          supabase
            .from('profiles')
            .select('role, full_name, user_id, roll_number, class_cohort, target_exam')
            .eq('id', supabaseUser.id)
            .maybeSingle(),
          2000
        );
        if (res?.data && !res?.error) {
          profileData = res.data;
          if (profileData.role === 'admin') isAdmin = true;
        }
      } catch (err) {
        console.warn("Profile fetch skipped/timed out:", err.message);
      }
    }

    const resolvedRole = (isAdmin || isMetaAdmin || profileData?.role === 'admin') ? 'admin' : (profileData?.role || 'student');

    const fullUser = { 
      ...supabaseUser, 
      ...(profileData || {}),
      user_id: profileData?.user_id || profileData?.roll_number || supabaseUser.user_metadata?.user_id || supabaseUser.email?.split('@')[0],
      role: resolvedRole
    };

    setUser(fullUser);
    safeSessionStorage.setItem('ikshatests_user', JSON.stringify(fullUser));
    try { localStorage.setItem('ikshatests_user', JSON.stringify(fullUser)); } catch {}
    return fullUser;
  };

  const login = async (identifier, password) => {
    manualLogoutRef.current = false;
    if (!identifier || !password) {
      return { success: false, error: 'Please enter both User ID / Email and password.' };
    }

    const cleanId = String(identifier).trim();
    let authEmail = cleanId;
    let resolvedTenantSubdomain = null;
    let resolvedTenantInstitution = null;

    // 1. If identifier is a User ID (does not have '@'), resolve it to the student's auth email
    if (!cleanId.includes('@')) {
      try {
        const resolveRes = await axios.post(`${API_URL}/api/auth/resolve-identifier`, { identifier: cleanId });
        if (resolveRes.data?.email) {
          authEmail = resolveRes.data.email;
          resolvedTenantSubdomain = resolveRes.data?.subdomain || null;
          resolvedTenantInstitution = resolveRes.data?.institution || null;
        } else {
          return { success: false, error: `No registered account found for User ID "${cleanId}".` };
        }
      } catch (err) {
        return { 
          success: false, 
          error: err.response?.data?.error || `Unable to locate User ID "${cleanId}". Please check and try again.` 
        };
      }
    }

    // 2. Authenticate with Supabase Auth
    const { data, error } = await supabase.auth.signInWithPassword({ email: authEmail, password });
    if (error) {
      // If direct email failed and cleanId has '@', check if cleanId is a custom User ID in database
      if (cleanId.includes('@')) {
        try {
          const resolveRes = await axios.post(`${API_URL}/api/auth/resolve-identifier`, { identifier: cleanId });
          if (resolveRes.data?.email && resolveRes.data.email !== cleanId) {
            resolvedTenantSubdomain = resolveRes.data?.subdomain || null;
            resolvedTenantInstitution = resolveRes.data?.institution || null;
            const retry = await supabase.auth.signInWithPassword({ email: resolveRes.data.email, password });
            if (!retry.error && retry.data?.user) {
              const userProfile = await fetchProfile(retry.data.user);
              emitAuditEvent('LOGIN', userProfile || retry.data.user, { method: 'password', identifier: cleanId });
              return { 
                success: true, 
                user: userProfile || retry.data.user,
                subdomain: resolvedTenantSubdomain,
                institution: resolvedTenantInstitution
              };
            }
          }
        } catch {}
      }
      return { success: false, error: error.message || 'Invalid credentials.' };
    }

    let userProfile = null;
    if (data?.user) {
      userProfile = await fetchProfile(data.user);
      emitAuditEvent('LOGIN', userProfile || data.user, { method: 'password', identifier: cleanId });
    }
    return { 
      success: true, 
      user: userProfile || data.user,
      subdomain: resolvedTenantSubdomain,
      institution: resolvedTenantInstitution
    };
  };

  const register = async (email, password, fullName) => {
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        data: {
          full_name: fullName
        }
      }
    });
    if (error) return { success: false, error: error.message };
    return { success: true, user: data.user, session: data.session };
  };

  const loginWithGoogle = async () => {
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: `${window.location.origin}/admin`,
      },
    });
    if (error) return { success: false, error: error.message };
    return { success: true };
  };

  const logout = async () => {
    manualLogoutRef.current = true;
    const exitingUser = user;
    if (exitingUser) {
      emitAuditEvent('LOGOUT', exitingUser, { trigger: 'manual' });
    }
    // Optimistically clear local React auth state & sessionStorage/localStorage first 
    // to prevent network/CORS sign-out latency from blocking the UI.
    setUser(null);
    safeSessionStorage.removeItem('ikshatests_user');
    try { localStorage.removeItem('ikshatests_user'); } catch {}

    try {
      // Fire-and-forget Supabase sign-out in the background
      supabase.auth.signOut().catch(err => {
        console.warn("Background Supabase sign-out failed/prevented:", err.message);
      });
    } catch (e) {
      console.error("Sign-out trigger error:", e);
    }
  };

  return (
    <AuthContext.Provider value={{ user, login, register, loginWithGoogle, logout, loading }}>
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => useContext(AuthContext);
