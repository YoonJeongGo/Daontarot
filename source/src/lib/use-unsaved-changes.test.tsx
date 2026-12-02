import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  options: null as null | {
    shouldBlockFn: () => boolean;
    enableBeforeUnload: () => boolean;
    disabled: boolean;
  },
}));
vi.mock("@tanstack/react-router", () => ({
  useBlocker: (options: NonNullable<typeof mocks.options>) => {
    mocks.options = options;
  },
}));
import { useUnsavedChanges, UNSAVED_CHANGES_MESSAGE } from "./use-unsaved-changes";
beforeEach(() => {
  vi.restoreAllMocks();
  mocks.options = null;
  vi.spyOn(window, "confirm").mockReturnValue(false);
});
describe("unsaved input navigation guard", () => {
  it("does not interrupt a blank or unchanged form", () => {
    renderHook(() => useUnsavedChanges(""));
    expect(mocks.options!.shouldBlockFn()).toBe(false);
    expect(mocks.options!.enableBeforeUnload()).toBe(false);
    expect(window.confirm).not.toHaveBeenCalled();
  });
  it("blocks router movement and enables native reload/close protection until explicit discard", () => {
    const view = renderHook(({ snapshot }) => useUnsavedChanges(snapshot), {
      initialProps: { snapshot: "" },
    });
    view.rerender({ snapshot: "keep this draft" });
    expect(mocks.options!.enableBeforeUnload()).toBe(true);
    expect(mocks.options!.shouldBlockFn()).toBe(true);
    expect(window.confirm).toHaveBeenCalledWith(UNSAVED_CHANGES_MESSAGE);
    expect(mocks.options!.enableBeforeUnload()).toBe(true);
    vi.mocked(window.confirm).mockReturnValue(true);
    expect(mocks.options!.shouldBlockFn()).toBe(false);
    expect(mocks.options!.enableBeforeUnload()).toBe(false);
  });
  it("clears synchronously before a successful save's navigation, then protects later changes", () => {
    const view = renderHook(({ snapshot }) => useUnsavedChanges(snapshot), {
      initialProps: { snapshot: "" },
    });
    view.rerender({ snapshot: "draft" });
    const alreadyRegistered = mocks.options!;
    act(() => view.result.current.clear("stored"));
    expect(alreadyRegistered.shouldBlockFn()).toBe(false);
    expect(alreadyRegistered.enableBeforeUnload()).toBe(false);
    view.rerender({ snapshot: "stored" });
    expect(mocks.options!.shouldBlockFn()).toBe(false);
    view.rerender({ snapshot: "stored plus edit" });
    expect(mocks.options!.shouldBlockFn()).toBe(true);
  });
  it("treats an explicitly loaded stored draft as clean and returning to it as unchanged", () => {
    const view = renderHook(({ snapshot }) => useUnsavedChanges(snapshot), {
      initialProps: { snapshot: "" },
    });
    act(() => view.result.current.clear("existing private content"));
    view.rerender({ snapshot: "existing private content" });
    expect(mocks.options!.enableBeforeUnload()).toBe(false);
    view.rerender({ snapshot: "edit" });
    expect(mocks.options!.enableBeforeUnload()).toBe(true);
    view.rerender({ snapshot: "existing private content" });
    expect(mocks.options!.enableBeforeUnload()).toBe(false);
  });
  it("keeps snapshots out of browser storage and drops the prior component baseline on remount", () => {
    const spy = vi.spyOn(Storage.prototype, "setItem");
    const view = renderHook(({ snapshot }) => useUnsavedChanges(snapshot), {
      initialProps: { snapshot: "" },
    });
    view.rerender({ snapshot: "private account a draft" });
    view.unmount();
    renderHook(() => useUnsavedChanges(""));
    expect(mocks.options!.shouldBlockFn()).toBe(false);
    expect(spy).not.toHaveBeenCalled();
  });
  it("uses the page's combined meaningful edits rather than query metadata or one editor's save", () => {
    const view = renderHook(
      ({ profile, faq, metadata }) =>
        useUnsavedChanges(metadata, { dirty: profile || faq, clearOnDiscard: false }),
      { initialProps: { profile: false, faq: false, metadata: "read 1" } },
    );
    view.rerender({ profile: false, faq: false, metadata: "read 2" });
    expect(mocks.options!.shouldBlockFn()).toBe(false);
    expect(window.confirm).not.toHaveBeenCalled();
    view.rerender({ profile: true, faq: true, metadata: "read 2" });
    expect(mocks.options!.shouldBlockFn()).toBe(true);
    view.rerender({ profile: false, faq: true, metadata: "saved profile" });
    act(() => view.result.current.clear());
    expect(mocks.options!.enableBeforeUnload()).toBe(true);
    expect(mocks.options!.shouldBlockFn()).toBe(true);
    view.rerender({ profile: false, faq: false, metadata: "saved both" });
    expect(mocks.options!.shouldBlockFn()).toBe(false);
  });
  it("does not mark a draft saved when a proposed discard is followed by a cancelled transition", () => {
    const view = renderHook(
      ({ snapshot }) => useUnsavedChanges(snapshot, { clearOnDiscard: false }),
      {
        initialProps: { snapshot: "stored" },
      },
    );
    view.rerender({ snapshot: "unsaved" });
    vi.mocked(window.confirm).mockReturnValueOnce(true).mockReturnValueOnce(false);
    expect(mocks.options!.shouldBlockFn()).toBe(false);
    // Another navigation condition may cancel before the component unmounts.
    expect(mocks.options!.enableBeforeUnload()).toBe(true);
    expect(mocks.options!.shouldBlockFn()).toBe(true);
    expect(window.confirm).toHaveBeenCalledTimes(2);
    expect(mocks.options!.enableBeforeUnload()).toBe(true);
  });
  it("blocks movement during a save without offering discard, then releases the pending lock", () => {
    const view = renderHook(
      ({ pending, dirty }) => useUnsavedChanges("scope", { pending, dirty, clearOnDiscard: false }),
      { initialProps: { pending: true, dirty: false } },
    );
    const registered = mocks.options!;
    expect(registered.shouldBlockFn()).toBe(true);
    expect(registered.enableBeforeUnload()).toBe(true);
    expect(window.confirm).not.toHaveBeenCalled();
    view.rerender({ pending: false, dirty: true });
    expect(registered.shouldBlockFn()).toBe(true);
    expect(window.confirm).toHaveBeenCalledTimes(1);
    view.rerender({ pending: false, dirty: false });
    expect(registered.shouldBlockFn()).toBe(false);
    expect(registered.enableBeforeUnload()).toBe(false);
  });
  it("allows logout or denied scopes to leave even when a private draft or request was pending", () => {
    const view = renderHook(
      ({ enabled }) => useUnsavedChanges("private", { dirty: true, pending: true, enabled }),
      { initialProps: { enabled: true } },
    );
    const registered = mocks.options!;
    expect(registered.shouldBlockFn()).toBe(true);
    view.rerender({ enabled: false });
    expect(mocks.options!.disabled).toBe(true);
    expect(registered.shouldBlockFn()).toBe(false);
    expect(registered.enableBeforeUnload()).toBe(false);
    expect(window.confirm).not.toHaveBeenCalled();
  });
  it("restores focus once only for a blocked router transition, not a local confirmation", () => {
    const onBlocked = vi.fn();
    const view = renderHook(() => useUnsavedChanges("draft", { dirty: true, onBlocked }));
    expect(view.result.current.confirmDiscard()).toBe(false);
    expect(onBlocked).not.toHaveBeenCalled();
    expect(mocks.options!.shouldBlockFn()).toBe(true);
    expect(onBlocked).toHaveBeenCalledOnce();
    expect(window.confirm).toHaveBeenCalledTimes(2);
  });
  it("never invokes blocked focus recovery for clean, accepted or revoked navigation", () => {
    const onBlocked = vi.fn();
    const view = renderHook(
      ({ dirty, enabled }) => useUnsavedChanges("scope", { dirty, enabled, onBlocked }),
      {
        initialProps: { dirty: false, enabled: true },
      },
    );
    expect(mocks.options!.shouldBlockFn()).toBe(false);
    view.rerender({ dirty: true, enabled: true });
    vi.mocked(window.confirm).mockReturnValue(true);
    expect(mocks.options!.shouldBlockFn()).toBe(false);
    view.rerender({ dirty: true, enabled: false });
    expect(mocks.options!.shouldBlockFn()).toBe(false);
    expect(onBlocked).not.toHaveBeenCalled();
  });
  it("uses the latest recovery callback without prompting while a save blocks navigation", () => {
    const first = vi.fn();
    const latest = vi.fn();
    const view = renderHook(
      ({ onBlocked }) => useUnsavedChanges("scope", { pending: true, onBlocked }),
      {
        initialProps: { onBlocked: first },
      },
    );
    const registered = mocks.options!;
    view.rerender({ onBlocked: latest });
    expect(registered.shouldBlockFn()).toBe(true);
    expect(first).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledOnce();
    expect(window.confirm).not.toHaveBeenCalled();
  });
});
