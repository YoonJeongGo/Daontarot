import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
const state = vi.hoisted(() => ({ sessionVerified: true, isAdmin: false, operations: false }));
vi.mock("@/hooks/use-admin-access", () => ({
  useAdminAccess: () => ({
    ...state,
    can: (permission: string) => permission === "ops.view" && state.operations,
  }),
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}));
import { OperationsWorkspaceLinks } from "./operations-workspace-links";
afterEach(() => {
  cleanup();
  state.sessionVerified = true;
  state.isAdmin = false;
  state.operations = false;
});
describe("operations navigation respects verified role boundaries", () => {
  it("connects a verified administrator to playground and publication management", () => {
    state.isAdmin = true;
    render(<OperationsWorkspaceLinks />);
    expect(screen.getByRole("link", { name: "놀이터 관리" })).toHaveAttribute(
      "href",
      "/admin/content",
    );
    expect(screen.getByRole("link", { name: "상담사 공개" })).toHaveAttribute(
      "href",
      "/admin/publication",
    );
    expect(screen.getByRole("link", { name: "혜택 관리" })).toHaveAttribute(
      "href",
      "/admin/benefits",
    );
    expect(screen.getByRole("link", { name: "명세 검토" })).toHaveAttribute(
      "href",
      "/admin/settlements",
    );
    expect(screen.getByRole("link", { name: "질문 의뢰 관리" })).toHaveAttribute(
      "href",
      "/admin/question-requests",
    );
    expect(screen.getByRole("link", { name: "휴가·알림 관리" })).toHaveAttribute(
      "href",
      "/counselor-alerts",
    );
    expect(screen.getByRole("link", { name: "링크 신고 관리" })).toHaveAttribute(
      "href",
      "/admin/link-reports",
    );
  });
  it("keeps an operations viewer limited to operations navigation", () => {
    state.operations = true;
    render(<OperationsWorkspaceLinks />);
    expect(screen.getByRole("link", { name: "운영 현황" })).toHaveAttribute(
      "href",
      "/ops/dashboard",
    );
    expect(screen.getByRole("link", { name: "링크 신고 관리" })).toHaveAttribute(
      "href",
      "/admin/link-reports",
    );
    expect(screen.queryByRole("link", { name: "놀이터 관리" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "상담사 공개" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "혜택 관리" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "명세 검토" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "질문 의뢰 관리" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "휴가·알림 관리" })).not.toBeInTheDocument();
  });
  it.each(["ordinary user", "unverified administrator"])(
    "does not expose admin navigation to %s",
    (kind) => {
      state.isAdmin = kind === "unverified administrator";
      state.sessionVerified = kind !== "unverified administrator";
      render(<OperationsWorkspaceLinks />);
      expect(screen.queryByRole("region", { name: "운영 업무" })).not.toBeInTheDocument();
    },
  );
});
