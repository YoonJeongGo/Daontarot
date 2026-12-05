import { useEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useAuth } from "@/lib/auth";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Label } from "./ui/label";

export function EmailLoginForm({
  onCancel,
  onPendingChange,
  onAuthenticated,
}: {
  onCancel: () => void;
  onPendingChange?: (pending: boolean) => void;
  onAuthenticated?: (userId: string) => void;
}) {
  const { signIn, loading, user, error: authError } = useAuth();
  const [step, setStep] = useState<"email" | "password">("email");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const active = useRef(true);
  const locked = useRef(false);
  const attempt = useRef<AbortController | null>(null);
  const visibleActor = useRef(user?.id);
  visibleActor.current = user?.id;
  const emailInput = useRef<HTMLInputElement>(null);
  const passwordInput = useRef<HTMLInputElement>(null);
  const alert = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      attempt.current?.abort();
    };
  }, []);
  useEffect(() => {
    attempt.current?.abort();
    setPassword("");
    setError(null);
    setStep("email");
  }, [user?.id]);
  useEffect(() => {
    (step === "email" ? emailInput : passwordInput).current?.focus();
  }, [step]);
  useEffect(() => {
    if (error) alert.current?.focus();
  }, [error]);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (locked.current || loading || authError) return;
    const address = email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address) || address.length > 254) {
      setError("이메일을 확인해 주세요.");
      return;
    }
    if (step === "email") {
      setEmail(address);
      setPassword("");
      setError(null);
      setStep("password");
      return;
    }
    if (!password) {
      setError("비밀번호를 입력해 주세요.");
      return;
    }
    const controller = new AbortController();
    attempt.current = controller;
    locked.current = true;
    setPending(true);
    onPendingChange?.(true);
    setError(null);
    try {
      const result = await signIn(address, password, controller.signal);
      // A successful sign-in can publish its new user before the SDK promise settles.
      // An explicit cancel clears this attempt even if its network reply arrives later.
      if (
        active.current &&
        attempt.current === controller &&
        !result.error &&
        result.userId &&
        (!controller.signal.aborted || visibleActor.current === result.userId)
      )
        onAuthenticated?.(result.userId);
      if (active.current && !controller.signal.aborted && result.error) {
        setPassword("");
        setError("로그인하지 못했어요. 이메일과 비밀번호를 확인해 주세요.");
      }
    } catch {
      if (active.current && !controller.signal.aborted) {
        setPassword("");
        setError("로그인에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.");
      }
    } finally {
      if (attempt.current === controller) attempt.current = null;
      locked.current = false;
      if (active.current) {
        setPending(false);
        onPendingChange?.(false);
      }
    }
  };
  const reset = (cancel: boolean) => {
    attempt.current?.abort();
    attempt.current = null;
    setPassword("");
    setError(null);
    if (cancel) {
      onPendingChange?.(false);
      onCancel();
    } else setStep("email");
  };
  return (
    <form
      className="mt-5 space-y-4 border-t border-border pt-5"
      onSubmit={submit}
      aria-label="이메일 로그인"
      aria-busy={pending}
      noValidate
    >
      <p className="text-sm text-muted-foreground">
        {step === "email" ? "이미 가입한 이메일을 입력하세요." : "비밀번호를 입력하세요."}
      </p>
      <div className="space-y-2">
        <Label htmlFor="customer-email">이메일</Label>
        <Input
          id="customer-email"
          ref={emailInput}
          type="email"
          autoComplete="username"
          inputMode="email"
          autoCapitalize="none"
          maxLength={254}
          required
          autoFocus
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          disabled={pending}
          readOnly={step === "password"}
        />
      </div>
      {step === "password" && (
        <div className="space-y-2">
          <Label htmlFor="customer-password">비밀번호</Label>
          <Input
            id="customer-password"
            ref={passwordInput}
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            disabled={pending}
          />
        </div>
      )}
      {error && (
        <p ref={alert} role="alert" tabIndex={-1} className="text-sm text-destructive">
          {error}
        </p>
      )}
      <Button type="submit" className="w-full" disabled={pending || loading || Boolean(authError)}>
        {pending ? "로그인 중" : step === "email" ? "다음" : "이메일 로그인"}
      </Button>
      <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
        {step === "password" && (
          <button type="button" className="min-h-11 underline" onClick={() => reset(false)}>
            이전 · 이메일 수정
          </button>
        )}
        <button type="button" className="min-h-11 underline" onClick={() => reset(true)}>
          취소
        </button>
        <Link to="/reset-password" className="min-h-11 py-3 underline">
          비밀번호 재설정
        </Link>
        <Link to="/support" className="min-h-11 py-3 underline">
          로그인 도움말
        </Link>
      </div>
    </form>
  );
}
