import { type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { useAuth } from "@/lib/auth";
import { SiteHeader } from "./site-header";
import { SiteFooter } from "./site-footer";
import { AuthConnectionRetry, supportInput } from "./support-ui";

export function ForumFrame({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <SiteHeader />
      <main className="container mx-auto max-w-4xl space-y-6 px-4 py-6 pb-24">
        <h1 className="text-2xl font-bold">{title}</h1>
        {children}
      </main>
      <SiteFooter />
    </>
  );
}
export function ForumSignIn({ redirectTo }: { redirectTo: string }) {
  const { error } = useAuth();
  if (error) return <AuthConnectionRetry message={error} />;
  return (
    <p className="py-3">
      <Link className="underline" to="/login" search={{ redirectTo }}>
        로그인
      </Link>{" "}
      후 참여할 수 있어요.
    </p>
  );
}
export function ForumChoices({
  label,
  value,
  options,
  onChange,
  disabled = false,
}: {
  label: string;
  value: string;
  options: Record<string, string>;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <label className="min-w-0 space-y-1 text-sm">
      <span>{label}</span>
      <select
        className={supportInput}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      >
        {Object.entries(options).map(([key, text]) => (
          <option key={key} value={key}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
}
