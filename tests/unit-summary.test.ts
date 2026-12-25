import { test } from "node:test";
import assert from "node:assert/strict";
import { summarizeUnit, pickLiveSale } from "../src/lib/unit-summary";

test("list vs popup mismatch: stored BOOKED + live sale 4.5M, list price 5M", () => {
  const s = summarizeUnit(
    { id: "u1", status: "BOOKED", price: 5000000 },
    [{ id: "s1", unitId: "u1", status: "PARTIAL", saleAmount: 4500000, downPayment: 900000, paidAmount: 900000, dueAmount: 3600000, customerName: "Rahim" }],
    [{ id: "b1", unitId: "u1", status: "ACTIVE", customerName: "Rahim", bookingAmount: 200000 }],
  );
  assert.equal(s.effectiveStatus, "SOLD");
  assert.equal(s.listPrice, 5000000);
  assert.equal(s.salePrice, 4500000);
  assert.equal(s.buyer?.kind, "SALE");
});

test("cancelled sale never wins over active booking; oldest sale never wins", () => {
  const s = summarizeUnit(
    { id: "u1", status: "SOLD", price: 5000000 },
    [{ id: "s-old", unitId: "u1", status: "CANCELLED", saleAmount: 5000000, createdAt: "2026-01-01" }],
    [{ id: "b1", unitId: "u1", status: "ACTIVE", customerName: "Fatema", bookingAmount: 225000 }],
  );
  assert.equal(s.effectiveStatus, "BOOKED");
  assert.equal(s.sale, null);
  assert.equal(s.buyer?.name, "Fatema");

  const live = pickLiveSale([
    { id: "old", status: "PARTIAL", saleAmount: 1, createdAt: "2026-01-01", saleDate: "2026-12-01" },
    { id: "new", status: "PARTIAL", saleAmount: 2, createdAt: "2026-06-01", saleDate: "2026-06-01" },
  ]);
  assert.equal(live?.id, "new");
});

test("handed over and hold are respected; no sale/booking is available", () => {
  assert.equal(summarizeUnit({ id: "u", status: "HANDED_OVER", price: 1 },
    [{ id: "s", unitId: "u", status: "PAID", saleAmount: 1 }], []).effectiveStatus, "HANDED_OVER");
  assert.equal(summarizeUnit({ id: "u", status: "HOLD", price: 1 }, [], []).effectiveStatus, "HOLD");
  assert.equal(summarizeUnit({ id: "u", status: "SOLD", price: 1 }, [], []).effectiveStatus, "AVAILABLE");
});
