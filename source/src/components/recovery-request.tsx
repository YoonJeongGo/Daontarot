import { useEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { supabase } from "@/integrations/supabase/client";
import {
  recoveryRequestMessage,
  recoveryRequestSchema,
  type RecoveryRequestStatus,
  type RecoveryStatus,
} from "@/lib/recovery-request";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

const endpoint = "/api/public/auth/recovery";
function HelpLinks() {
  return (
    <p className="flex flex-wrap gap-3 text-sm underline">
      <Link to="/login">회원 로그인</Link>
      <Link to="/help">로그인 도움</Link>
      <Link to="/support">고객센터</Link>
      <Link to="/reset-password" search={{}}>
        복구 다시 요청
      </Link>
    </p>
  );
}
const isRequestStatus = (value: unknown): value is RecoveryRequestStatus =>
  typeof value === "string" &&
  ["accepted", "disabled", "failed", "limited", "invalid"].includes(value);

export function RecoveryRequest() {
  const [available, setAvailable] = useState<boolean | null>(null);
  const [email, setEmail] = useState("");
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  const [accepted, setAccepted] = useState(false);
  const busy = useRef(false),
    active = useRef(true),
    requestId = useRef<string | null>(null);
  const alert = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    active.current = true;
    const controller = new AbortController();
    void fetch(endpoint, {
      signal: controller.signal,
      credentials: "same-origin",
      cache: "no-store",
    })
      .then(async (response) => {
        if (!response.ok) throw Error("UNAVAILABLE");
        const data = (await response.json()) as { enabled?: unknown };
        if (!active.current) return;
        setAvailable(data.enabled === true);
        if (data.enabled !== true) setNotice(recoveryRequestMessage("disabled"));
      })
      .catch(() => {
        if (active.current) {
          setAvailable(false);
          setNotice(recoveryRequestMessage("failed"));
        }
      });
    return () => {
      active.current = false;
      controller.abort();
    };
  }, []);
  useEffect(() => {
    if (notice) alert.current?.focus();
  }, [notice]);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy.current || !available || accepted) return;
    const id = requestId.current ?? crypto.randomUUID();
    const parsed = recoveryRequestSchema.safeParse({ email, requestId: id });
    if (!parsed.success) {
      setNotice(recoveryRequestMessage("invalid"));
      return;
    }
    busy.current = true;
    requestId.current = id;
    setPending(true);
    setNotice("");
    try {
      const session = await supabase.auth.getSession();
      if (!active.current) return;
      if (session.error || session.data.session) throw Error("ACCOUNT_CHANGED");
      const response = await fetch(endpoint, {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parsed.data),
      });
      const data = (await response.json()) as { status?: unknown };
      if (!active.current) return;
      const status = isRequestStatus(data.status) ? data.status : "failed";
      setNotice(recoveryRequestMessage(status));
      setAccepted(status === "accepted");
      if (status === "disabled") setAvailable(false);
      if (status === "failed" || status === "limited" || status === "invalid")
        requestId.current = null;
    } catch {
      if (active.current) setNotice(recoveryRequestMessage("failed"));
    } finally {
      busy.current = false;
      if (active.current) setPending(false);
    }
  };
  return (
    <section className="space-y-4">
      <h2 className="text-lg font-semibold">이메일로 계정 복구</h2>
      <form
        aria-label="이메일 복구 요청"
        className="space-y-3"
        onSubmit={submit}
        aria-busy={pending}
      >
        <label className="block space-y-2">
          <span>이메일</span>
          <Input
            type="email"
            inputMode="email"
            autoComplete="email"
            autoCapitalize="none"
            maxLength={254}
            required
            value={email}
            disabled={pending}
            onChange={(event) => {
              setEmail(event.target.value);
              requestId.current = null;
              setAccepted(false);
              if (available) setNotice("");
            }}
          />
        </label>
        <Button type="submit" className="w-full" disabled={!available || pending || accepted}>
          {pending ? "접수 중" : "복구 안내 요청"}
        </Button>
      </form>
      {accepted && (
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            requestId.current = null;
            setAccepted(false);
            setNotice("");
          }}
        >
          다시 요청
        </Button>
      )}
      {available === null && <p role="status">이메일 복구 연결을 확인하고 있어요.</p>}
      {notice && (
        <p ref={alert} role="status" tabIndex={-1} className="text-sm break-words">
          {notice}
        </p>
      )}
      <HelpLinks />
    </section>
  );
}

export function RecoveryCompletion({
  requestId,
  accountPresent,
}: {
  requestId: string;
  accountPresent: boolean;
}) {
  return (
    <Completion
      key={`${requestId}:${accountPresent}`}
      requestId={requestId}
      accountPresent={accountPresent}
    />
  );
}
function Completion({ requestId, accountPresent }: { requestId: string; accountPresent: boolean }) {
  const [state, setState] = useState<RecoveryStatus | "checking" | "changed">("checking");
  const [password, setPassword] = useState(""),
    [confirm, setConfirm] = useState("");
  const [pending, setPending] = useState(false),
    [notice, setNotice] = useState("");
  const active = useRef(true),
    busy = useRef(false);
  useEffect(() => {
    active.current = true;
    const controller = new AbortController();
    if (!accountPresent)
      void fetch(`${endpoint}?requestId=${encodeURIComponent(requestId)}`, {
        signal: controller.signal,
        credentials: "same-origin",
        cache: "no-store",
      })
        .then(async (response) => {
          const data = (await response.json()) as { status?: string };
          if (active.current)
            setState(
              response.ok &&
                ["ready", "expired", "used", "retry", "uncertain"].includes(data.status ?? "")
                ? (data.status as RecoveryStatus)
                : "invalid",
            );
        })
        .catch(() => {
          if (active.current) setState("invalid");
        });
    return () => {
      active.current = false;
      controller.abort();
    };
  }, [requestId, accountPresent]);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy.current || accountPresent || state !== "ready") return;
    if (password.length < 6 || password.length > 256 || password !== confirm) {
      setNotice("6자 이상의 비밀번호를 동일하게 입력해 주세요.");
      return;
    }
    busy.current = true;
    setPending(true);
    setNotice("");
    let changeRequested = false;
    try {
      const current = await supabase.auth.getSession();
      if (!active.current) return;
      if (current.error || current.data.session) {
        setState("invalid");
        return;
      }
      changeRequested = true;
      const response = await fetch(endpoint, {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requestId, password }),
      });
      const data = (await response.json()) as { status?: string };
      if (!active.current) return;
      setState(
        response.ok &&
          ["changed", "expired", "used", "retry", "uncertain", "invalid"].includes(
            data.status ?? "",
          )
          ? (data.status as "changed" | "expired" | "used" | "retry" | "uncertain" | "invalid")
          : "uncertain",
      );
    } catch {
      if (active.current) {
        setState(changeRequested ? "uncertain" : "invalid");
        if (!changeRequested) setNotice("로그인 상태를 확인하지 못했어요. 다시 확인해 주세요.");
      }
    } finally {
      busy.current = false;
      if (active.current) {
        setPassword("");
        setConfirm("");
        setPending(false);
      }
    }
  };
  return (
    <section className="space-y-4">
      <h2 className="text-lg font-semibold">계정 복구</h2>
      {accountPresent ? (
        <p role="alert">
          로그아웃한 뒤 이 복구 안내를 다시 열어 주세요. 현재 로그인한 계정은 변경하지 않았어요.
        </p>
      ) : state === "checking" ? (
        <p role="status">복구 요청을 확인하고 있어요.</p>
      ) : state === "ready" ? (
        <form
          aria-label="복구 비밀번호 변경"
          className="space-y-3"
          onSubmit={submit}
          aria-busy={pending}
        >
          <label className="block space-y-2">
            <span>새 비밀번호 (6자 이상)</span>
            <Input
              type="password"
              autoComplete="new-password"
              required
              minLength={6}
              maxLength={256}
              value={password}
              disabled={pending}
              onChange={(event) => setPassword(event.target.value)}
            />
          </label>
          <label className="block space-y-2">
            <span>새 비밀번호 확인</span>
            <Input
              type="password"
              autoComplete="new-password"
              required
              minLength={6}
              maxLength={256}
              value={confirm}
              disabled={pending}
              onChange={(event) => setConfirm(event.target.value)}
            />
          </label>
          <Button type="submit" className="w-full" disabled={pending}>
            {pending ? "변경 중" : "비밀번호 변경"}
          </Button>
        </form>
      ) : (
        <p role="status">
          {state === "changed"
            ? "비밀번호를 변경했어요. 새 비밀번호로 로그인해 주세요."
            : state === "expired"
              ? "복구 요청이 만료되었어요. 다시 요청해 주세요."
              : state === "uncertain"
                ? "변경 결과를 확인하지 못했어요. 로그인으로 새 비밀번호를 확인해 주세요."
                : state === "retry"
                  ? "복구 요청을 이어갈 수 없어요. 다시 요청해 주세요."
                  : state === "used"
                    ? "이미 처리된 복구 요청이에요. 로그인 상태를 확인해 주세요."
                    : "복구 요청을 확인할 수 없어요. 처음 요청한 브라우저에서 다시 시작해 주세요."}
        </p>
      )}
      {notice && <p role="alert">{notice}</p>}
      <HelpLinks />
    </section>
  );
}
