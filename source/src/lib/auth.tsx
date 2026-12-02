import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import type { Session, User } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import { stopCurrentTarotistPresence } from "@/lib/presence-lifecycle";
import {
  cancelPasswordLogin,
  isCancelledPasswordSession,
  runPasswordLogin,
} from "@/lib/password-login-attempt";

type AuthContextValue = {
  session: Session | null;
  user: User | null;
  loading: boolean;
  retryConnection: () => void;
  /** Authentication is unavailable; public content may still render. */
  error?: string | null;
  signUp: (
    email: string,
    password: string,
    displayName: string,
  ) => Promise<{ error: string | null }>;
  signIn: (
    email: string,
    password: string,
    signal?: AbortSignal,
  ) => Promise<{ error: string | null; userId?: string }>;
  signOut: () => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [connectionAttempt, setConnectionAttempt] = useState(0);
  const retryConnection = () => {
    if (!error || loading) return;
    setError(null);
    setLoading(true);
    setConnectionAttempt((attempt) => attempt + 1);
  };

  useEffect(() => {
    let active = true;
    let observedAuthEvent = false;
    let unsubscribe: (() => void) | undefined;
    const unavailable = () => {
      if (!active || observedAuthEvent) return;
      setSession(null);
      setUser(null);
      setError("로그인에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.");
      setLoading(false);
    };
    try {
      const {
        data: { subscription },
      } = supabase.auth.onAuthStateChange((_event, newSession) => {
        if (!active) return;
        if (isCancelledPasswordSession(newSession?.access_token)) return;
        if (_event !== "INITIAL_SESSION") cancelPasswordLogin(newSession?.access_token);
        observedAuthEvent = true;
        setSession(newSession);
        setUser(newSession?.user ?? null);
        setError(null);
        setLoading(false);
      });
      unsubscribe = () => subscription.unsubscribe();
      supabase.auth
        .getSession()
        .then(({ data: { session: existing }, error: sessionError }) => {
          if (!active || observedAuthEvent) return;
          if (sessionError) {
            unavailable();
            return;
          }
          setSession(existing);
          setUser(existing?.user ?? null);
          setError(null);
          setLoading(false);
        })
        .catch(unavailable);
    } catch {
      // A missing real backend configuration must not be replaced by fake keys
      // or crash all public content. Keep authentication explicitly unavailable.
      unavailable();
    }
    return () => {
      active = false;
      cancelPasswordLogin();
      unsubscribe?.();
    };
  }, [connectionAttempt]);

  const signUp = async (email: string, password: string, displayName: string) => {
    const redirectUrl = `${window.location.origin}/`;
    const { error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        emailRedirectTo: redirectUrl,
        data: { display_name: displayName },
      },
    });
    return { error: error?.message ?? null };
  };

  const signIn = async (email: string, password: string, signal?: AbortSignal) => {
    const { data, error } = await runPasswordLogin(signal, () =>
      supabase.auth.signInWithPassword({
        email,
        password,
      }),
    );
    return { error: error?.message ?? null, userId: !error ? data?.user?.id : undefined };
  };

  const signOut = async () => {
    cancelPasswordLogin();
    await stopCurrentTarotistPresence();
    const { error } = await supabase.auth.signOut();
    if (error) throw new Error("로그아웃을 확인하지 못했어요. 연결을 확인하고 다시 시도해 주세요.");
  };

  return (
    <AuthContext.Provider
      value={{ session, user, loading, error, retryConnection, signUp, signIn, signOut }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
