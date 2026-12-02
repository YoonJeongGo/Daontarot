import { describe, it, expect } from "vitest";
import { quoteCreateSchema, couponNotice } from "./counselor-coupons";
import { normalizeCatalogSearch, catalogFilterChange } from "./catalog-ui-state";
describe("target coupon inputs", () => {
  it("does not accept price, coupon stacking, wrong product or quantity from clients", () => {
    const v = {
      couponId: "10000000-0000-4000-8000-000000000001",
      counselorId: "10000000-0000-4000-8000-000000000002",
      requestId: "10000000-0000-4000-8000-000000000003",
      productCode: "booking_30",
      quantity: 1,
    };
    expect(quoteCreateSchema.safeParse(v).success).toBe(true);
    for (const patch of [
      { quantity: 2 },
      { productCode: "phone" },
      { price: 1 },
      { couponIds: [v.couponId] },
    ])
      expect(quoteCreateSchema.safeParse({ ...v, ...patch }).success).toBe(false);
  });
  it("preserves the real coupon filter with other search conditions and resets page", () => {
    const initial = normalizeCatalogSearch({ coupons: "true", region: "서울", page: 3 });
    expect(initial.coupons).toBe(true);
    expect(catalogFilterChange(initial, { query: "진로" })).toMatchObject({
      coupons: true,
      region: "서울",
      query: "진로",
      page: 1,
    });
  });
  it("renders safe actions without pretending that a coupon is a paid booking", () => {
    expect(couponNotice("COUPON_QUOTE_REQUIRED")).toContain("시험 견적");
    expect(couponNotice("relation private.hidden missing")).not.toContain("private");
  });
});
