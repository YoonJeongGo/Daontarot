import { render } from "@testing-library/react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { AccountQueryProvider } from "./query-client";
import { createAppQueryClient } from "./query-cache";

describe("request and account query cache isolation", () => {
  it("does not share cached data between server request clients", () => {
    const requestA = createAppQueryClient();
    const requestB = createAppQueryClient();
    requestA.setQueryData(["consultation", "booking"], "private A");
    expect(requestB.getQueryData(["consultation", "booking"])).toBeUndefined();
    expect(requestB).not.toBe(requestA);
  });
  it("clears old data on account change and logout, with a distinct client for each identity", () => {
    const requestClient = createAppQueryClient();
    let active: QueryClient;
    function Probe() {
      active = useQueryClient();
      return null;
    }
    const tree = (userId: string | null) => (
      <AccountQueryProvider requestClient={requestClient} userId={userId}>
        <Probe />
      </AccountQueryProvider>
    );
    const view = render(tree("customer-a"));
    const customerA = active!;
    customerA.setQueryData(["consultation", "booking"], "private A");
    view.rerender(tree("customer-b"));
    expect(active!).not.toBe(customerA);
    expect(active!.getQueryData(["consultation", "booking"])).toBeUndefined();
    expect(customerA.getQueryCache().getAll()).toHaveLength(0);
    const customerB = active!;
    customerB.setQueryData(["consultation", "booking"], "private B");
    view.rerender(tree(null));
    expect(customerB.getQueryCache().getAll()).toHaveLength(0);
    expect(active!.getQueryCache().getAll()).toHaveLength(0);
  });
});
