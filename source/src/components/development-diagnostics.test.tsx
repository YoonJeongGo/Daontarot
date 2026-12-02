import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  access: { sessionVerified: true, isAdmin: true },
}));
vi.mock("@/hooks/use-admin-access", () => ({ useAdminAccess: () => mocks.access }));
vi.mock("@/components/bc-debug-panel", () => ({ BcDebugPanel: () => <div>합성 디버그 패널</div> }));
vi.mock("@/components/bc-test-panel", () => ({ BcTestPanel: () => <div>합성 테스트 패널</div> }));
import { DevelopmentDiagnostics } from "./development-diagnostics";

beforeEach(() => {
  mocks.access = { sessionVerified: true, isAdmin: true };
});
afterEach(() => {
  vi.unstubAllEnvs();
  window.history.replaceState({}, "", "/");
});
describe("development diagnostics exposure boundary", () => {
  it("does not render debug panels in production even with the query flag", () => {
    vi.stubEnv("DEV", false);
    window.history.replaceState({}, "", "/?diagnostics=1");
    render(<DevelopmentDiagnostics />);
    expect(screen.queryByText("합성 디버그 패널")).not.toBeInTheDocument();
    expect(screen.queryByText("합성 테스트 패널")).not.toBeInTheDocument();
  });
  it("requires the explicit diagnostic flag even in development", () => {
    vi.stubEnv("DEV", true);
    render(<DevelopmentDiagnostics />);
    expect(screen.queryByText("합성 디버그 패널")).not.toBeInTheDocument();
    expect(screen.queryByText("합성 테스트 패널")).not.toBeInTheDocument();
  });
  it("preserves the opted-in local developer panels for a verified administrator", () => {
    vi.stubEnv("DEV", true);
    window.history.replaceState({}, "", "/?diagnostics=1");
    render(<DevelopmentDiagnostics />);
    expect(screen.getByText("합성 디버그 패널")).toBeInTheDocument();
    expect(screen.getByText("합성 테스트 패널")).toBeInTheDocument();
  });
  it.each([
    ["signed-out user", { sessionVerified: false, isAdmin: false }],
    ["authenticated ordinary user", { sessionVerified: true, isAdmin: false }],
    ["unverified claimed administrator", { sessionVerified: false, isAdmin: true }],
  ])("does not expose either opted-in development panel to a %s", (_label, access) => {
    vi.stubEnv("DEV", true);
    window.history.replaceState({}, "", "/?diagnostics=1");
    mocks.access = access;
    render(<DevelopmentDiagnostics />);
    expect(screen.queryByText("합성 디버그 패널")).not.toBeInTheDocument();
    expect(screen.queryByText("합성 테스트 패널")).not.toBeInTheDocument();
  });
  it("removes both panels immediately when verified administrator access is revoked", () => {
    vi.stubEnv("DEV", true);
    window.history.replaceState({}, "", "/?diagnostics=1");
    const view = render(<DevelopmentDiagnostics />);
    expect(screen.getByText("합성 디버그 패널")).toBeInTheDocument();
    expect(screen.getByText("합성 테스트 패널")).toBeInTheDocument();
    mocks.access = { sessionVerified: true, isAdmin: false };
    view.rerender(<DevelopmentDiagnostics />);
    expect(screen.queryByText("합성 디버그 패널")).not.toBeInTheDocument();
    expect(screen.queryByText("합성 테스트 패널")).not.toBeInTheDocument();
  });
});
