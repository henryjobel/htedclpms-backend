import { test } from "node:test";
import assert from "node:assert/strict";
import { dhakaMidnight, overdueDays, planCarryForward } from "../src/lib/installment-receipts";
import {
  buildSchedule,
  enrichMaterialChoice,
  finiteNumber,
  normalizeMaterialStatus,
  parseMaterialChoiceInput,
  scheduleRemaining,
} from "../src/lib/real-estate-validation";

test("installment becomes overdue at the next Dhaka midnight", () => {
  const due = new Date("2026-12-27");
  assert.equal(overdueDays(due, dhakaMidnight(new Date("2026-12-27T17:59:59Z"))), 0);
  assert.equal(overdueDays(due, dhakaMidnight(new Date("2026-12-27T18:00:00Z"))), 1);
});

test("carry only the unpaid balance and reject a changed next installment", () => {
  const rows = [
    { id: "a", dueDate: new Date("2027-01-01"), amount: 5000, paidAmount: 0 },
    { id: "b", dueDate: new Date("2027-02-01"), amount: 5000, paidAmount: 0 },
  ];
  const request = { targetId: "b", balance: 3000, targetRemaining: 5000 };
  const change = planCarryForward(rows, "a", 2000, request);
  assert.equal(change.source.amount, 2000);
  assert.equal(change.target.amount, 8000);
  assert.equal(change.target.carriedIn, 3000);
  rows[1].paidAmount = 500;
  assert.throws(() => planCarryForward(rows, "a", 2000, request), /Schedule changed/);
});

test("buildSchedule sums exactly to due, last row absorbs remainder", () => {
  const rows = buildSchedule(100000, 3, new Date("2026-02-01"));
  assert.equal(rows.length, 3);
  assert.equal(rows.reduce((a, r) => a + r.amount, 0), 100000);
  assert.ok(rows.every((r) => r.amount > 0 && r.status === "unpaid"));
});

test("buildSchedule rejects NaN/huge counts, bad dates, oversized per-amount", () => {
  assert.throws(() => buildSchedule(1000, Number.NaN, new Date()), /must be a number/);
  assert.throws(() => buildSchedule(1000, 100000, new Date()), /at most 360/);
  assert.throws(() => buildSchedule(1000, 2.5, new Date()), /whole number/);
  assert.throws(() => buildSchedule(-5, 2, new Date()), /greater than 0/);
  assert.throws(() => buildSchedule(1000, 2, new Date("not-a-date")), /valid date/);
  // per * (count-1) >= due would leave a zero/negative final row
  assert.throws(() => buildSchedule(1000, 3, new Date(), 600), /too large/);
  assert.throws(() => buildSchedule(1000, 3, new Date(), -10), /greater than 0/);
});

test("finiteNumber rejects booleans, empty strings, NaN and objects", () => {
  for (const bad of [true, "", "abc", Number.NaN, Infinity, null, {}, []]) {
    assert.throws(() => finiteNumber(bad, "amount"), /must be a number/);
  }
  assert.equal(finiteNumber("250.5", "amount", { min: 0 }), 250.5);
  assert.throws(() => finiteNumber(-1, "amount", { min: 0 }), /at least 0/);
});

test("material input keeps brand/color/qty/cost the hub table displays", () => {
  const input = parseMaterialChoiceInput({
    projectId: "p1", unitId: "u1", customerName: "Rahim", category: "Tiles",
    item: "Floor tiles", choice: "Marble finish 24x24", brand: "RAK Ceramics",
    color: "Ivory", specification: "24x24 glossy", quantity: 1250, unit: "sft",
    estimatedCost: 650000, status: "PENDING", notes: "Dami tiles nibe",
    // alias/unknown fields the frontend also sends must not reach Prisma
    material: "Floor tiles", selectedOption: "Marble finish 24x24",
    unitName: "sft", cost: 650000, id: "hack", createdAt: "2020-01-01",
  }, { partial: false });
  assert.equal(input.itemName, "Floor tiles");
  assert.equal(input.brand, "RAK Ceramics");
  assert.equal(input.color, "Ivory");
  assert.equal(input.quantity, 1250);
  assert.equal(input.unitName, "sft");
  assert.equal(input.estimatedCost, 650000);
  assert.equal(input.extraCost, 650000);
  assert.equal(input.note, "Dami tiles nibe");
  assert.equal((input as Record<string, unknown>).id, undefined);
  assert.equal((input as Record<string, unknown>).createdAt, undefined);
});

test("material input: estimated vs extra may differ; invalid values rejected", () => {
  const input = parseMaterialChoiceInput({
    projectId: "p1", itemName: "Standard tiles", estimatedCost: 370000, extraCost: 0,
  }, { partial: false });
  assert.equal(input.estimatedCost, 370000);
  assert.equal(input.extraCost, 0);
  assert.throws(
    () => parseMaterialChoiceInput({ projectId: "p1", itemName: "x", quantity: -2 }, { partial: false }),
    /greater than 0/,
  );
  assert.throws(
    () => parseMaterialChoiceInput({ projectId: "p1", itemName: "x", estimatedCost: "abc" }, { partial: false }),
    /must be a number/,
  );
  assert.throws(
    () => parseMaterialChoiceInput({ itemName: "x" }, { partial: false }),
    /projectId is required/,
  );
  assert.throws(
    () => parseMaterialChoiceInput({ projectId: "p1", itemName: "  " }, { partial: false }),
    /itemName is required/,
  );
  assert.throws(
    () => parseMaterialChoiceInput({ status: "whatever" }, { partial: true }),
    /status must be one of/,
  );
  assert.throws(
    () => parseMaterialChoiceInput({ unknownField: 1 }, { partial: true }),
    /No updatable/,
  );
});

test("legacy material statuses normalize to hub statuses", () => {
  assert.equal(normalizeMaterialStatus("requested"), "PENDING");
  assert.equal(normalizeMaterialStatus("approved"), "CONFIRMED");
  assert.equal(normalizeMaterialStatus("done"), "INSTALLED");
  assert.equal(normalizeMaterialStatus("ordered"), "ORDERED");
});

test("enrichMaterialChoice fills flat number and legacy cost fallback", () => {
  const row = enrichMaterialChoice(
    { id: "m1", unitId: "u1", itemName: "Premium marble tiles", extraCost: 350000, status: "approved" },
    new Map([["u1", "A1"]]),
  );
  assert.equal(row.unitNo, "A1");
  assert.equal(row.flat, "A1");
  assert.equal(row.estimatedCost, 350000);
  assert.equal(row.status, "CONFIRMED");
  // Standard choice: full estimate known, nothing extra.
  const standard = enrichMaterialChoice(
    { id: "m2", unitId: "u2", estimatedCost: 370000, extraCost: 0, status: "CONFIRMED" },
    new Map([["u2", "D1"]]),
  );
  assert.equal(standard.estimatedCost, 370000);
  assert.equal(standard.extraCost, 0);
});

test("scheduleRemaining clamps legacy over-paid rows at zero", () => {
  assert.equal(scheduleRemaining({ amount: 100, paidAmount: 150 }), 0);
  assert.equal(scheduleRemaining({ amount: 100, paidAmount: 40 }), 60);
});
