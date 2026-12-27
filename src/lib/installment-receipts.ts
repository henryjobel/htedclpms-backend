import { httpError, validDate } from "./real-estate-validation";

interface Receipt {
  paidDate: Date | null;
  amount: number;
  legacy: boolean;
}

interface ScheduleBalance {
  paidAmount: number;
  paidDate: Date | null;
  receipts?: Receipt[];
}

export function paymentDate(value: unknown) {
  if (value == null) return new Date();
  const date = validDate(value, "paidDate");
  const dhakaDay = (d: Date) => new Date(d.getTime() + 6 * 3600000).toISOString().slice(0, 10);
  if (dhakaDay(date) > dhakaDay(new Date())) throw httpError(400, "Payment date cannot be in the future");
  return date;
}

export function receiptsFor(row: ScheduleBalance): Receipt[] {
  if (row.receipts?.length) return row.receipts;
  if (row.paidAmount <= 0) return [];
  return [{ amount: row.paidAmount, paidDate: row.paidDate, legacy: true }];
}

// Corrections undo the most recently entered amounts first, including backdated entries.
export function changeReceipts(row: ScheduleBalance, delta: number, date: Date) {
  const receipts = receiptsFor(row).map(receipt => ({ ...receipt }));
  if (delta > 0) receipts.push({ amount: delta, paidDate: date, legacy: false });
  let undo = -delta;
  while (undo > 0 && receipts.length) {
    const last = receipts[receipts.length - 1];
    const removed = Math.min(undo, last.amount);
    undo -= removed;
    last.amount -= removed;
    if (last.amount < 0.000001) receipts.pop();
  }
  const paidDate = receipts.reduce<Date | null>((latest, entry) =>
    entry.paidDate && (!latest || entry.paidDate > latest) ? entry.paidDate : latest, null);
  return { receipts: { set: receipts }, paidDate };
}
