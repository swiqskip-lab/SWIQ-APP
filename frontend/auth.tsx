import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';

export type Role = 'customer' | 'staff' | 'admin';

export interface AppUser {
  user_id: string;
  email: string;
  name: string;
  role: Role;
  service_id?: string | null;
}

interface AuthState {
  user: AppUser | null;
  token: string | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<AppUser>;
  register: (
    email: string,
    password: string,
    name: string,
    role: Role,
    service_id?: string,
  ) => Promise<AppUser>;
  logout: () => Promise<void>;
  loginWithToken: (newToken: string, newUser: AppUser) => Promise<void>;
}

const AuthContext = createContext<AuthState | undefined>(undefined);

const rawBackendUrl =
  process.env.EXPO_PUBLIC_BACKEND_URL ||
  process.env.EXPO_BACKEND_URL ||
  (Constants.expoConfig?.extra as any)?.EXPO_PUBLIC_BACKEND_URL ||
  (Constants.expoConfig?.extra as any)?.EXPO_BACKEND_URL ||
  '';

function normalizeBackendUrl(url: string) {
  return String(url || '')
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/api$/i, '');
}

const BACKEND = normalizeBackendUrl(rawBackendUrl);
const TOKEN_KEY = 'ql_token';

function apiUrl(path: string) {
  if (!BACKEND) {
    throw new Error('Backend URL is not configured. Set EXPO_PUBLIC_BACKEND_URL and restart Expo.');
  }
  const cleanPath = path.startsWith('/api/') ? path.slice(4) : path;
  const normalizedPath = cleanPath.startsWith('/') ? cleanPath : `/${cleanPath}`;
  return `${BACKEND}/api${normalizedPath}`;
}

async function apiRequest(path: string, options: RequestInit = {}, token?: string | null) {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers as Record<string, string>),
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  
  try {
    const res = await fetch(apiUrl(path), { ...options, headers });
    if (!res.ok) {
      const text = await res.text();
      let msg: string = text;
      try {
        const j = JSON.parse(text);
        const d = j.detail;
        if (typeof d === 'string') {
          msg = d;
        } else if (Array.isArray(d)) {
          // FastAPI 422 validation → [{ type, loc: ['body','field'], msg, ... }]
          msg = d.map((err: any) => {
            const field = Array.isArray(err?.loc) ? err.loc[err.loc.length - 1] : '';
            const fieldPretty = field ? `${String(field).replace(/_/g, ' ')}: ` : '';
            return `${fieldPretty}${err?.msg || 'invalid'}`;
          }).join(' · ');
        } else if (d && typeof d === 'object') {
          msg = d.msg || d.message || JSON.stringify(d);
        } else if (j.message) {
          msg = j.message;
        }
        // Friendly common-case rewrites
        if (res.status === 401) msg = msg || 'Invalid email or password';
        if (res.status === 403 && !msg) msg = 'You are not allowed to do this.';
        if (res.status === 404) msg = msg || `API endpoint not found: ${path}`;
      } catch {
        // non-JSON response body; keep raw text
      }
      throw new Error(msg || `Request failed (${res.status})`);
    }
    return res.json();
  } catch (err: any) {
    // Handle network errors
    if (err instanceof TypeError && err.message.includes('Failed to fetch')) {
      throw new Error(`Cannot reach backend at ${BACKEND}. Check backend is running and URL is correct.`);
    }
    throw err;
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AppUser | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    (async () => {
      try {
        const stored = await AsyncStorage.getItem(TOKEN_KEY);
        if (!stored) {
          setLoading(false);
          return;
        }
        const u = await apiRequest('/auth/me', { method: 'GET' }, stored);
        setUser(u);
        setToken(stored);
      } catch {
        await AsyncStorage.removeItem(TOKEN_KEY);
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    const data = await apiRequest('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
    await AsyncStorage.setItem(TOKEN_KEY, data.access_token);
    setToken(data.access_token);
    setUser(data.user);
    return data.user;
  }, []);

  const register = useCallback(
    async (email: string, password: string, name: string, role: Role, service_id?: string) => {
      const data = await apiRequest('/auth/register', {
        method: 'POST',
        body: JSON.stringify({ email, password, name, role, service_id }),
      });
      await AsyncStorage.setItem(TOKEN_KEY, data.access_token);
      setToken(data.access_token);
      setUser(data.user);
      return data.user;
    },
    [],
  );

  const logout = useCallback(async () => {
    await AsyncStorage.removeItem(TOKEN_KEY);
    setToken(null);
    setUser(null);
  }, []);

  const loginWithToken = useCallback(async (newToken: string, newUser: AppUser) => {
    await AsyncStorage.setItem(TOKEN_KEY, newToken);
    setToken(newToken);
    setUser(newUser);
  }, []);

  return (
    <AuthContext.Provider value={{ user, token, loading, login, register, logout, loginWithToken }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}

export { apiRequest, apiUrl, BACKEND };
