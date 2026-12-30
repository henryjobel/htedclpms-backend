import { test } from "node:test";
import assert from "node:assert/strict";
import { scheduleCheques, updateInstallmentCheque } from "../src/lib/installment-cheques";

function fixture() {
  const schedule = ["old", "current"].map(id => ({
    id, dueDate: new Date("2025-01-01"), amount: 5000, paidAmount: 0, receipts: [],
  }));
  const plan = { id: "plan", unit: "A", saleId: "sale", totalAmount: 10000, paid: 0, schedule };
  const sale = { saleAmount: 10000, paidAmount: 0 };
  const entries: any[] = [];
  const model = (obj: object) => ({
    findUnique: async () => obj,
    update: async ({ data }: any) => Object.assign(obj, data),
  });
  const tx: any = {
    installment: model(plan), propertySale: model(sale),
    installmentSchedule: { update: async ({ where, data }: any) =>
      Object.assign(schedule.find(r => r.id === where.id)!, data, { receipts: data.receipts.set }) },
    chequeEntry: {
      findMany: async () => entries.filter(c => ["PENDING", "DEPOSITED"].includes(c.status)),
      createMany: async ({ data }: any) => data.forEach((c: any) => entries.push({ ...c, status: "PENDING" })),
      findUnique: async ({ where }: any) => entries.find(c => c.chequeNo === where.id),
      update: async ({ where, data }: any) => Object.assign(entries.find(c => c.chequeNo === where.id), data),
    },
  };
  const batch = (scheduleId?: string, count = 5) => scheduleCheques(tx, plan.id, {
    scheduleId, issuingBank: "Test", receivedDate: "2025-01-01",
    cheques: Array.from({ length: count }, (_, i) => ({
      chequeNo: String(entries.length + i), amount: 1000, chequeDate: "2025-01-02",
    })),
  });
  const clear = (id: string) => updateInstallmentCheque(tx, id, { status: "CLEARED", receivedAs: "CASH" });
  return { batch, clear, plan, sale, schedule };
}

test("five cheques settle only the selected installment as each clears", async () => {
  const { batch, clear, plan, sale, schedule } = fixture();
  await assert.rejects(batch("foreign"), /from this plan/);
  await batch("current");
  assert.equal(plan.paid, 0);
  await assert.rejects(batch("current", 1), /selected installment/);
  for (const [i, id] of ["2", "0", "4", "1", "3"].entries()) {
    await clear(id);
    await clear(id);
    assert.equal(schedule[0].paidAmount, 0);
    assert.equal(schedule[1].paidAmount, (i + 1) * 1000);
    assert.equal(sale.paidAmount, schedule[1].paidAmount);
  }
  assert.equal(schedule[1].receipts.length, 5);
  assert.equal(plan.paid, 5000);
});

test("whole-plan cheques use oldest available dues while preserving reservations", async () => {
  const { batch, clear, schedule } = fixture();
  await batch("old", 4);
  await batch(undefined, 2);
  await clear("4");
  await clear("5");
  assert.deepEqual(schedule.map(r => r.paidAmount), [1000, 1000]);
});
