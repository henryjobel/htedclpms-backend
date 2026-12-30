import { httpError, validDate } from "./real-estate-validation";

interface Receipt {
  method?: string | null;
  chequeNo?: string | null;
  paidDate: Date | null;
  amount: number;
  legacy: boolean;
}

interface ScheduleBalance {
  paidAmount: number;
  paidDate: Date | null;
  receipts?: Receipt[];
}

export function dhakaMidnight(date = new Date()) {
  const offset = 6 * 3600000;
  return new Date(Math.floor((date.getTime() + offset) / 86400000) * 86400000 - offset);
}

export function overdueDays(due: Date, today: Date) {
  return Math.max(0, (today.getTime() - dhakaMidnight(due).getTime()) / 86400000);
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
export function changeReceipts(row: ScheduleBalance, delta: number, date: Date, method?: string, chequeNo?: string) {
  const receipts = receiptsFor(row).map(receipt => ({ ...receipt }));
  if (delta > 0) receipts.push({ amount: delta, paidDate: date, legacy: false, method, chequeNo });
  let undo = -delta;
  while (undo > 0 && receipts.length) {
    const last = receipts[receipts.length - 1];
    if (last.chequeNo) throw httpError(409, "A cleared cheque cannot be reversed through a sale edit");
    const removed = Math.min(undo, last.amount);
    undo -= removed;
    last.amount -= removed;
    if (last.amount < 0.000001) receipts.pop();
  }
  const paidDate = receipts.reduce<Date | null>((latest, entry) =>
    entry.paidDate && (!latest || entry.paidDate > latest) ? entry.paidDate : latest, null);
  return { receipts: { set: receipts }, paidDate };
}

export interface CarryRequest {
  targetId: string;
  balance: number;
  targetRemaining: number;
}

interface ScheduledAmount {
  id: string;
  dueDate: Date;
  amount: number;
  paidAmount: number;
  carriedIn?: number;
  carriedOut?: number;
}

export function planCarryForward(rows: ScheduledAmount[], sourceId: string, payment: number, request: CarryRequest) {
  const source = rows.find(row => row.id === sourceId);
  const target = source && rows.find(row =>
    row.dueDate > source.dueDate && row.amount > row.paidAmount);
  const cents = (amount: number) => Math.round(amount * 100);
  if (!source || !target || target.id !== request.targetId || source.carriedOut ||
      cents(target.amount - target.paidAmount) !== cents(request.targetRemaining)) {
    throw httpError(409, "Schedule changed. Reopen the flat and review the next installment.");
  }
  const remaining = cents(source.amount) - cents(source.paidAmount + payment);
  if (remaining <= 0 || remaining !== cents(request.balance)) {
    throw httpError(409, "Review the unpaid balance before carrying it forward.");
  }
  return {
    source: { amount: source.paidAmount + payment, carriedOut: remaining / 100, carriedToDate: target.dueDate },
    targetId: target.id,
    target: {
      amount: (cents(target.amount) + remaining) / 100,
      carriedIn: (cents(target.carriedIn ?? 0) + remaining) / 100,
    },
  };
}
