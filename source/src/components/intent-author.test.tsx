import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ profile: vi.fn() }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/catalog.functions", () => ({ getCounselorProfileFn: mocks.profile }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({
    params,
    children,
    ...props
  }: {
    params: { tarotistId: string };
    children: ReactNode;
  }) => (
    <a {...props} href={`/counselors/${params.tarotistId}`}>
      {children}
    </a>
  ),
}));
import { IntentAuthor } from "./intent-author";
beforeEach(() => {
  vi.clearAllMocks();
  mocks.profile.mockResolvedValue({
    id: "public-author",
    name: "공개 상담사",
    photoUrl: "https://example.invalid/public.jpg",
  });
});
describe("public prediction author", () => {
  it("links the actual public name and photo with one keyboard focus target", async () => {
    const user = userEvent.setup();
    render(<IntentAuthor counselorId="public-author" alias="작성자 별칭" />);
    const link = await screen.findByRole("link", { name: "공개 상담사 상담사 프로필" });
    expect(mocks.profile).toHaveBeenCalledWith({ data: { counselorId: "public-author" } });
    expect(link).toHaveAttribute("href", "/counselors/public-author");
    expect(link.querySelector("img")).toHaveAttribute("src", "https://example.invalid/public.jpg");
    expect(link.querySelector("img")).toHaveAttribute("alt", "");
    await user.tab();
    expect(link).toHaveFocus();
    expect(screen.queryByText("작성자 별칭")).not.toBeInTheDocument();
  });
  it("does not fetch a member alias and rejects unsafe photo URLs without inventing a photo", async () => {
    const view = render(<IntentAuthor counselorId={null} alias="회원 별칭" />);
    expect(mocks.profile).not.toHaveBeenCalled();
    expect(screen.getByText("회원 별칭")).toBeVisible();
    mocks.profile.mockResolvedValue({
      id: "public-author",
      name: "사진 없는 상담사",
      photoUrl: "javascript:alert(1)",
    });
    view.rerender(<IntentAuthor counselorId="public-author" alias="작성자" />);
    const link = await screen.findByRole("link", { name: "사진 없는 상담사 상담사 프로필" });
    expect(link.querySelector("img")).toBeNull();
  });
  it("keeps the profile link when a photo fails and displays a changed public photo", async () => {
    render(<IntentAuthor counselorId="public-author" alias="작성자" />);
    const profile = await screen.findByRole("link", { name: "공개 상담사 상담사 프로필" });
    fireEvent.error(profile.querySelector("img")!);
    expect(profile).toHaveAttribute("href", "/counselors/public-author");
    expect(profile.querySelector("img")).toBeNull();
    mocks.profile.mockResolvedValue({
      id: "public-author",
      name: "공개 상담사",
      photoUrl: "https://example.invalid/updated.jpg",
    });
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() =>
      expect(screen.getByRole("link").querySelector("img")).toHaveAttribute(
        "src",
        "https://example.invalid/updated.jpg",
      ),
    );
  });
  it("removes a previously public photo and link if the public guard rejects the refreshed profile", async () => {
    render(<IntentAuthor counselorId="public-author" alias="작성자 별칭" />);
    await screen.findByRole("link");
    mocks.profile.mockRejectedValue(new Error("Counselor unavailable"));
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => expect(mocks.profile).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.queryByText("공개 상담사")).not.toBeInTheDocument();
    expect(screen.getByText("작성자 별칭")).toBeVisible();
    expect(document.querySelector("img")).toBeNull();
  });
  it("discards the previous author's late response after the selected author changes", async () => {
    let resolveOld!: (value: unknown) => void;
    mocks.profile.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOld = resolve;
        }),
    );
    const view = render(<IntentAuthor counselorId="old" alias="첫 작성자" />);
    await waitFor(() => expect(mocks.profile).toHaveBeenCalledTimes(1));
    mocks.profile.mockResolvedValue({ id: "new", name: "새 작성자", photoUrl: null });
    view.rerender(<IntentAuthor counselorId="new" alias="둘째 작성자" />);
    await screen.findByRole("link", { name: "새 작성자 상담사 프로필" });
    await act(async () =>
      resolveOld({ id: "old", name: "이전 작성자", photoUrl: "https://example.invalid/old.jpg" }),
    );
    expect(screen.queryByText("이전 작성자")).not.toBeInTheDocument();
    expect(screen.getByRole("link")).toHaveAttribute("href", "/counselors/new");
  });
  it("keeps a long public name intact and supplies wrapping without a fixed author width", async () => {
    const name = "긴이름".repeat(40);
    mocks.profile.mockResolvedValue({ id: "public-author", name, photoUrl: null });
    render(<IntentAuthor counselorId="public-author" alias="작성자" />);
    const link = await screen.findByRole("link", { name: `${name} 상담사 프로필` });
    expect(link).toHaveClass("min-w-0", "max-w-full", "min-h-11");
    expect(screen.getByText(name)).toHaveClass("break-words", "min-w-0");
  });
});
