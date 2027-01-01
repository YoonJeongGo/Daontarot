import { type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { intentTopics, type IntentKind } from "@/lib/intents";
import { SiteHeader } from "./site-header";
import { SiteFooter } from "./site-footer";
import { supportInput } from "./support-ui";
import { useIntentReturn } from "@/hooks/use-intent-return";

export function IntentFrame({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <SiteHeader />
      <main className="container mx-auto max-w-4xl space-y-6 px-4 py-6 pb-36">
        <h1 className="text-2xl font-bold">{title}</h1>
        {children}
      </main>
      <SiteFooter />
    </>
  );
}
export function IntentSignIn({ kind }: { kind: IntentKind }) {
  const returnPath = useIntentReturn(kind);
  return (
    <p>
      <Link className="underline" to="/login" search={{ redirectTo: returnPath }}>
        로그인
      </Link>{" "}
      후 참여할 수 있어요.
    </p>
  );
}
export function IntentTopic({
  value,
  onChange,
  all = false,
}: {
  value: string;
  onChange: (value: string) => void;
  all?: boolean;
}) {
  return (
    <label className="space-y-1">
      <span>주제</span>
      <select className={supportInput} value={value} onChange={(e) => onChange(e.target.value)}>
        {all && <option value="all">전체</option>}
        {Object.entries(intentTopics).map(([key, label]) => (
          <option key={key} value={key}>
            {label}
          </option>
        ))}
      </select>
    </label>
  );
}
