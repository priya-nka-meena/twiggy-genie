'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { login as apiLogin, logout as apiLogout, signup as apiSignup, type AuthResult, type AuthUser } from './api';

const STORAGE_KEY = 'twiggy.auth';

interface StoredAuth {
  token: string;
  user: AuthUser;
}

interface AuthContextValue {
  ready: boolean;
  token: string | null;
  user: AuthUser | null;
  login: (email: string, password: string) => Promise<void>;
  signup: (input: { email: string; password: string; full_name: string }) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function readStoredAuth(): StoredAuth | null {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as Partial<StoredAuth>;
    if (typeof parsed.token === 'string' && parsed.user && typeof parsed.user.email === 'string') {
      return { token: parsed.token, user: parsed.user };
    }
  } catch {
    window.localStorage.removeItem(STORAGE_KEY);
  }
  return null;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);

  useEffect(() => {
    const id = window.setTimeout(() => {
      const stored = readStoredAuth();
      if (stored) {
        setToken(stored.token);
        setUser(stored.user);
      }
      setReady(true);
    }, 0);
    return () => window.clearTimeout(id);
  }, []);

  const persist = useCallback((result: AuthResult) => {
    const stored: StoredAuth = { token: result.token, user: result.user };
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
    setToken(result.token);
    setUser(result.user);
  }, []);

  const login = useCallback(
    async (email: string, password: string) => {
      persist(await apiLogin({ email, password }));
    },
    [persist]
  );

  const signup = useCallback(
    async (input: { email: string; password: string; full_name: string }) => {
      persist(await apiSignup(input));
    },
    [persist]
  );

  const logout = useCallback(async () => {
    const current = token;
    setToken(null);
    setUser(null);
    window.localStorage.removeItem(STORAGE_KEY);
    if (current) {
      await apiLogout(current).catch(() => undefined);
    }
  }, [token]);

  const value = useMemo<AuthContextValue>(
    () => ({ ready, token, user, login, signup, logout }),
    [ready, token, user, login, signup, logout]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return context;
}
