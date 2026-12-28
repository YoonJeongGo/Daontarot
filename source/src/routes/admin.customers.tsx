import { safeActionError } from "@/lib/action-error";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Loader2,
  RefreshCw,
  Download,
  ChevronDown,
  ChevronUp,
  Copy,
  FileSpreadsheet,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import { useAdminAccess } from "@/hooks/use-admin-access";
import { useAccessAudit } from "@/hooks/use-access-audit";
import { AccessDeniedNotice } from "@/components/access-denied-notice";
import { toast } from "@/lib/toast-dedupe";
import { validateProfilePhone } from "@/lib/profile-validation";
import { CustomerBookingStats } from "@/components/customer-booking-stats";
import { UnpaidAgingChart } from "@/components/unpaid-aging-chart";
import {
  PAYMENT_STATUS_LABEL,
  PAYMENT_STATUS_VARIANT,
  toPaymentStatus,
} from "@/lib/payment-status";

/** 예약자 관리 화면 — 예약자 이름·연락처와 예약 내역을 한 곳에서 확인·수정한다. */

export const Route = createFileRoute("/admin/customers")({
  ssr: false,
  component: AdminCustomersPage,
  head: () => ({
    meta: [
      { title: "예약자 관리 — 이름·연락처·예약 내역 | 다온신타로" },
      {
        name: "description",
        content:
          "예약자 이름과 연락처, 예약 건수와 결제 상태를 한 화면에서 확인하고 연락처를 수정하는 관리 화면입니다.",
      },
      { name: "robots", content: "noindex" },
      { property: "og:title", content: "예약자 관리 — 이름·연락처·예약 내역" },
      {
        property: "og:description",
        content: "예약자별 연락처와 예약 내역을 확인하고 관리합니다.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
});

const STATUS_LABEL: Record<string, string> = {
  pending_payment: "입금대기",
  confirmed: "예약확정",
  completed: "상담완료",
  cancelled: "취소됨",
};

type BookingRow = {
  id: string;
  user_id: string;
  booking_date: string;
  booking_time: string;
  party_size: number;
  duration_min: number;
  price: number;
  status: string;
  payment_status: string;
  depositor_name: string | null;
  contact_phone: string | null;
  payment_due_at: string | null;
  auto_cancelled_at: string | null;
  created_at: string;
};

type ProfileRow = {
  user_id: string;
  display_name: string | null;
  nickname: string | null;
  phone: string | null;
};

type Customer = {
  userId: string;
  name: string;
  phone: string | null;
  bookings: BookingRow[];
  total: number;
  unpaid: number;
  lastDate: string | null;
};

function normTime(t: string) {
  return t.slice(0, 5);
}

// 결제 상태 필터: 미결제 / 입금 대기(예약이 입금대기 상태인 미결제) / 결제 완료
type PayFilter = "all" | "unpaid" | "pending" | "paid" | "refunded";

const PAY_FILTERS: { value: PayFilter; label: string }[] = [
  { value: "all", label: "전체" },
  { value: "unpaid", label: "미결제" },
  { value: "pending", label: "입금 대기" },
  { value: "paid", label: "결제 완료" },
  { value: "refunded", label: "환불" },
];

function matchesPayFilter(b: BookingRow, f: PayFilter) {
  const ps = toPaymentStatus(b.payment_status);
  if (f === "all") return true;
  if (f === "unpaid") return ps === "unpaid" && b.status !== "cancelled";
  if (f === "pending") return ps === "unpaid" && b.status === "pending_payment";
  if (f === "paid") return ps === "paid";
  return ps === "refunded";
}

function AdminCustomersPage() {
  const access = useAdminAccess();
  const [bookings, setBookings] = useState<BookingRow[]>([]);
  const [profiles, setProfiles] = useState<ProfileRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [payFilter, setPayFilter] = useState<PayFilter>("all");
  const [openId, setOpenId] = useState<string | null>(null);
  const [editId, setEditId] = useState<string | null>(null);
  const [editPhone, setEditPhone] = useState("");
  const [saving, setSaving] = useState(false);

  const denyReason = !access.signedIn
    ? ("signed_out" as const)
    : !access.sessionVerified
      ? ("session_expired" as const)
      : !access.isAdmin
        ? ("no_permission" as const)
        : null;

  useAccessAudit({
    ready: !access.loading,
    path: "/admin/customers",
    surface: "admin",
    allowed: !denyReason,
    reason: denyReason,
    roles: access.permissions,
  });

  const load = useCallback(async () => {
    if (!access.isAdmin) return;
    setLoading(true);
    const [bRes, pRes] = await Promise.all([
      supabase
        .from("bookings")
        .select(
          "id, user_id, booking_date, booking_time, party_size, duration_min, price, status, payment_status, depositor_name, contact_phone, payment_due_at, auto_cancelled_at, created_at",
        )
        .filter("payment_environment", "eq", "live")
        .order("booking_date", { ascending: false })
        .limit(500),
      supabase.from("profiles").select("user_id, display_name, nickname, phone").limit(500),
    ]);
    if (bRes.error || pRes.error) {
      setError(safeActionError(bRes.error ?? pRes.error, "고객 정보를 불러오지 못했습니다."));
    } else {
      setError(null);
      setBookings((bRes.data ?? []) as BookingRow[]);
      setProfiles((pRes.data ?? []) as ProfileRow[]);
    }
    setLoading(false);
  }, [access.isAdmin]);

  useEffect(() => {
    if (access.loading) return;
    void load();
  }, [access.loading, load]);

  // 자동 취소·입금 확인 등 예약 변경을 실시간으로 반영한다.
  useEffect(() => {
    if (!access.isAdmin) return;
    const channel = supabase
      .channel("admin-customers-bookings")
      .on("postgres_changes", { event: "*", schema: "public", table: "bookings" }, () => {
        void load();
      })
      .subscribe();
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [access.isAdmin, load]);

  const customers = useMemo<Customer[]>(() => {
    const byUser = new Map<string, BookingRow[]>();
    for (const b of bookings) {
      if (!matchesPayFilter(b, payFilter)) continue;
      const list = byUser.get(b.user_id) ?? [];
      list.push(b);
      byUser.set(b.user_id, list);
    }
    const profileMap = new Map(profiles.map((p) => [p.user_id, p]));
    // 결제 상태 필터가 걸린 동안에는 해당 예약이 있는 예약자만 남긴다.
    const ids =
      payFilter === "all"
        ? new Set<string>([...byUser.keys(), ...profileMap.keys()])
        : new Set<string>(byUser.keys());
    const out: Customer[] = [];
    for (const id of ids) {
      const list = (byUser.get(id) ?? []).sort((a, b) =>
        a.booking_date < b.booking_date ? 1 : -1,
      );
      const p = profileMap.get(id);
      out.push({
        userId: id,
        name: p?.display_name || p?.nickname || "이름 미등록",
        phone: list.find((b) => b.contact_phone)?.contact_phone ?? p?.phone ?? null,
        bookings: list,
        total: list.reduce((s, b) => s + b.price, 0),
        unpaid: list.filter(
          (b) => toPaymentStatus(b.payment_status) === "unpaid" && b.status !== "cancelled",
        ).length,
        lastDate: list[0]?.booking_date ?? null,
      });
    }
    return out.sort((a, b) => ((a.lastDate ?? "") < (b.lastDate ?? "") ? 1 : -1));
  }, [bookings, profiles, payFilter]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return customers;
    return customers.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        (c.phone ?? "").includes(q) ||
        c.userId.toLowerCase().includes(q),
    );
  }, [customers, search]);

  // 검색 결과에 해당하는 예약만 통계에 반영한다.
  const statsBookings = useMemo(() => filtered.flatMap((c) => c.bookings), [filtered]);

  const [confirmingId, setConfirmingId] = useState<string | null>(null);

  // 입금 확인: 관리자가 입금 대기 예약을 결제 완료로 처리한다.
  const confirmPaid = async (bookingId: string) => {
    setConfirmingId(bookingId);
    const { error: rpcErr } = await supabase.rpc("set_booking_payment_status", {
      _booking_id: bookingId,
      _status: "paid",
      _refund_amount: undefined,
      _note: "관리자 입금 확인 (예약자 관리)",
    });
    setConfirmingId(null);
    if (rpcErr) {
      toast.error(safeActionError(rpcErr, "입금 확인 결과를 저장하지 못했습니다."));
      return;
    }
    toast.success("입금을 확인해 결제 완료로 처리했어요");
    await load();
  };

  const saveContact = async (bookingId: string) => {
    const err = validateProfilePhone(editPhone);
    if (err) {
      toast.error(err);
      return;
    }
    setSaving(true);
    const { error: upErr } = await supabase
      .from("bookings")
      .update({ contact_phone: editPhone.trim() })
      .eq("id", bookingId);
    setSaving(false);
    if (upErr) {
      toast.error(safeActionError(upErr, "연락처를 저장하지 못했습니다."));
      return;
    }
    toast.success("연락처를 저장했어요");
    setEditId(null);
    await load();
  };

  const exportCsv = () => {
    const header = "예약자,연락처,사용자ID,예약건수,미결제건수,총금액,최근예약일";
    const lines = filtered.map((c) =>
      [c.name, c.phone ?? "", c.userId, c.bookings.length, c.unpaid, c.total, c.lastDate ?? ""]
        .map((v) => `"${String(v).replaceAll('"', '""')}"`)
        .join(","),
    );
    const blob = new Blob([`\uFEFF${[header, ...lines].join("\n")}`], {
      type: "text/csv;charset=utf-8;",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `customers-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // 엑셀 내보내기 — 예약자 요약 시트와 예약 내역 시트를 함께 담는다.
  const exportExcel = async () => {
    // Excel downloads only run from a browser click. Keep SheetJS out of the Worker.
    if (import.meta.env.SSR) return;
    const XLSX = await import("xlsx");
    const summary = filtered.map((c) => ({
      예약자: c.name,
      연락처: c.phone ?? "",
      사용자ID: c.userId,
      예약건수: c.bookings.length,
      입금대기건수: c.unpaid,
      총금액: c.total,
      최근예약일: c.lastDate ?? "",
    }));
    const details = filtered.flatMap((c) =>
      c.bookings.map((b) => ({
        예약자: c.name,
        연락처: b.contact_phone ?? c.phone ?? "",
        상담일: b.booking_date,
        상담시간: normTime(b.booking_time),
        인원: b.party_size,
        금액: b.price,
        예약상태: STATUS_LABEL[b.status] ?? b.status,
        결제상태: PAYMENT_STATUS_LABEL[toPaymentStatus(b.payment_status)],
        입금기한: b.payment_due_at ? b.payment_due_at.slice(0, 16).replace("T", " ") : "",
        자동취소: b.auto_cancelled_at ? "예" : "",
        입금자명: b.depositor_name ?? "",
        예약ID: b.id,
      })),
    );
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(summary), "예약자");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(details), "예약내역");
    XLSX.writeFile(wb, `bookings-${new Date().toISOString().slice(0, 10)}.xlsx`);
    toast.success("엑셀 파일을 내려받았어요");
  };

  if (access.loading) {
    return (
      <main
        className="flex min-h-[60vh] items-center justify-center"
        data-testid="customers-loading"
      >
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </main>
    );
  }

  if (denyReason) {
    return (
      <AccessDeniedNotice
        reason={denyReason}
        redirectTo="/admin/customers"
        testId="customers-denied"
      />
    );
  }

  return (
    <main className="container mx-auto max-w-5xl px-4 py-8" data-testid="admin-customers">
      <header className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">예약자 관리</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            예약자 이름과 연락처, 예약 내역을 확인하고 연락처를 수정할 수 있어요.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => void load()} disabled={loading}>
            {loading ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : (
              <RefreshCw className="mr-2 h-4 w-4" />
            )}
            새로고침
          </Button>
          <Button variant="outline" onClick={exportCsv} disabled={filtered.length === 0}>
            <Download className="mr-2 h-4 w-4" /> CSV
          </Button>
          <Button
            variant="outline"
            onClick={() => void exportExcel()}
            disabled={filtered.length === 0}
            data-testid="customers-export-excel"
          >
            <FileSpreadsheet className="mr-2 h-4 w-4" /> 엑셀
          </Button>
        </div>
      </header>

      <CustomerBookingStats bookings={statsBookings} />

      <div className="mb-6">
        <UnpaidAgingChart canEdit />
      </div>

      <Card className="mb-6">
        <CardHeader>
          <CardTitle className="text-base">예약자 검색</CardTitle>
        </CardHeader>
        <CardContent>
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="이름, 연락처, 사용자 ID"
            className="max-w-sm"
            aria-label="예약자 검색"
            data-testid="customers-search"
          />
          <div
            className="mt-4 flex flex-wrap gap-2"
            role="group"
            aria-label="결제 상태 필터"
            data-testid="customers-pay-filter"
          >
            {PAY_FILTERS.map((f) => (
              <Button
                key={f.value}
                type="button"
                size="sm"
                variant={payFilter === f.value ? "default" : "outline"}
                aria-pressed={payFilter === f.value}
                onClick={() => setPayFilter(f.value)}
                data-testid={`pay-filter-${f.value}`}
              >
                {f.label}
              </Button>
            ))}
          </div>
          {payFilter !== "all" && (
            <p className="mt-2 text-xs text-muted-foreground">
              선택한 결제 상태의 예약이 있는 예약자만 표시하고, 통계도 같은 기준으로 계산해요.
            </p>
          )}
        </CardContent>
      </Card>

      {error && (
        <p className="mb-4 text-sm text-destructive" role="alert">
          {error}
        </p>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">예약자 ({filtered.length}명)</CardTitle>
        </CardHeader>
        <CardContent>
          <ul className="space-y-2" data-testid="customers-list" data-count={filtered.length}>
            {loading && <li className="text-sm text-muted-foreground">불러오는 중…</li>}
            {!loading && filtered.length === 0 && (
              <li className="text-sm text-muted-foreground">예약자가 없어요.</li>
            )}
            {filtered.map((c) => {
              const open = openId === c.userId;
              return (
                <li key={c.userId} className="rounded-md border p-3" data-testid="customer-row">
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="font-medium">{c.name}</span>
                    <span className="text-muted-foreground" data-testid="customer-phone">
                      {c.phone ?? "연락처 미등록"}
                    </span>
                    {c.phone && (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 px-2"
                        aria-label={`${c.name} 연락처 복사`}
                        onClick={() => {
                          void navigator.clipboard
                            .writeText(c.phone as string)
                            .then(() => toast.success("연락처를 복사했어요"))
                            .catch(() => toast.error("복사하지 못했어요"));
                        }}
                      >
                        <Copy className="h-3.5 w-3.5" />
                      </Button>
                    )}
                    <Badge variant="secondary">예약 {c.bookings.length}건</Badge>
                    {c.unpaid > 0 && <Badge variant="destructive">미결제 {c.unpaid}건</Badge>}
                    <span className="tabular-nums">{c.total.toLocaleString()}원</span>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="ml-auto"
                      aria-expanded={open}
                      onClick={() => setOpenId(open ? null : c.userId)}
                    >
                      {open ? (
                        <ChevronUp className="mr-1 h-4 w-4" />
                      ) : (
                        <ChevronDown className="mr-1 h-4 w-4" />
                      )}
                      예약 내역
                    </Button>
                  </div>

                  {open && (
                    <ul className="mt-3 space-y-2" data-testid="customer-bookings">
                      {c.bookings.length === 0 && (
                        <li className="text-sm text-muted-foreground">예약 내역이 없어요.</li>
                      )}
                      {c.bookings.map((b) => {
                        const ps = toPaymentStatus(b.payment_status);
                        return (
                          <li
                            key={b.id}
                            className="flex flex-wrap items-center gap-2 rounded-md bg-muted/40 p-2 text-sm"
                          >
                            <Link
                              to="/booking/$bookingId"
                              params={{ bookingId: b.id }}
                              className="font-medium underline-offset-4 hover:underline"
                            >
                              {b.booking_date} {normTime(b.booking_time)}
                            </Link>
                            <span className="text-muted-foreground">{b.party_size}명</span>
                            <span className="text-muted-foreground">{b.duration_min}분</span>
                            <span className="tabular-nums">{b.price.toLocaleString()}원</span>
                            <Badge variant={b.status === "cancelled" ? "outline" : "secondary"}>
                              {STATUS_LABEL[b.status] ?? b.status}
                            </Badge>
                            <Badge variant={PAYMENT_STATUS_VARIANT[ps]}>
                              {PAYMENT_STATUS_LABEL[ps]}
                            </Badge>
                            {b.auto_cancelled_at && (
                              <Badge variant="outline" data-testid="auto-cancelled-badge">
                                기한 경과 자동 취소
                              </Badge>
                            )}
                            {ps === "unpaid" && b.status !== "cancelled" && (
                              <Button
                                size="sm"
                                disabled={confirmingId === b.id}
                                onClick={() => void confirmPaid(b.id)}
                                data-testid="confirm-paid-button"
                              >
                                {confirmingId === b.id && (
                                  <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                                )}
                                입금 확인
                              </Button>
                            )}
                            {editId === b.id ? (
                              <span className="ml-auto flex items-center gap-2">
                                <Input
                                  value={editPhone}
                                  onChange={(e) => setEditPhone(e.target.value)}
                                  className="h-8 w-40"
                                  aria-label="연락처 수정"
                                />
                                <Button
                                  size="sm"
                                  disabled={saving}
                                  onClick={() => void saveContact(b.id)}
                                >
                                  저장
                                </Button>
                                <Button size="sm" variant="ghost" onClick={() => setEditId(null)}>
                                  취소
                                </Button>
                              </span>
                            ) : (
                              <span className="ml-auto flex items-center gap-2">
                                <span className="text-muted-foreground">
                                  {b.contact_phone ?? "연락처 없음"}
                                </span>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() => {
                                    setEditId(b.id);
                                    setEditPhone(b.contact_phone ?? c.phone ?? "");
                                  }}
                                >
                                  연락처 수정
                                </Button>
                              </span>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        </CardContent>
      </Card>
    </main>
  );
}
