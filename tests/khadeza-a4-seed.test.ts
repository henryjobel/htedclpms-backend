import { test } from "node:test";
import assert from "node:assert/strict";
import { KHADEZA_A4, khadezaA4Due, khadezaA4Schedule } from "../src/lib/khadeza-a4-seed";

test("A-4 dummy totals: 2.40cr total, 1cr down, 1.40cr due", () => {
  assert.equal(KHADEZA_A4.unitNo, "A-4");
  assert.equal(KHADEZA_A4.floor, "4");
  assert.equal(KHADEZA_A4.size, 2850);
  assert.equal(KHADEZA_A4.totalPrice, 24000000);
  assert.equal(KHADEZA_A4.downPayment, 10000000);
  assert.equal(khadezaA4Due(), 14000000);
  assert.match(KHADEZA_A4.buyerName, /Dummy/);
});

test("A-4 schedule: 50L/40L/30L/20L milestones sum to due, popup-ready", () => {
  const rows = khadezaA4Schedule(new Date("2026-12-26T00:00:00Z"));
  assert.deepEqual(rows.map((r) => r.amount), [5000000, 4000000, 3000000, 2000000]);
  assert.equal(rows.reduce((a, r) => a + r.amount, 0), khadezaA4Due());
  assert.deepEqual(rows.map((r) => r.label),
    ["1st slab (6 month)", "12 month", "18 month", "Registration"]);
  assert.deepEqual(rows.map((r) => r.dueDate.toISOString().slice(0, 7)),
    ["2027-06", "2027-12", "2028-06", "2028-12"]);
  assert.ok(rows.every((r) => r.paidAmount === 0 && r.status === "unpaid"));
});
