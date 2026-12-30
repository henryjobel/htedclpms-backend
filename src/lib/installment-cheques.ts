import type { Prisma } from "@prisma/client";
import { asRecord, finiteNumber, httpError, reqString, validDate } from "./real-estate-validation";
import { changeReceipts, dhakaMidnight, paymentDate } from "./installment-receipts";

type Tx = Prisma.TransactionClient;
const cents = (amount: number) => Math.round(amount * 100);
const open = ["PENDING", "DEPOSITED"] as const;

async function loadPlan(tx: Tx, id: string) {
  const plan = await tx.installment.findUnique({
    where: { id }, include: { schedule: { orderBy: [{ dueDate: "asc" }, { id: "asc" }] } },
  });
  if (!plan) throw httpError(404, "Installment plan not found");
  const sale = plan.saleId
    ? await tx.propertySale.findUnique({ where: { id: plan.saleId } })
    : await tx.propertySale.findFirst({ where: { projectId: plan.projectId, customerName: plan.client,
        unit: { unitNo: plan.unit } }, orderBy: { saleDate: "desc" } });
  if ((plan.saleId && !sale) || sale?.status === "CANCELLED" || (sale && sale.projectId !== plan.projectId))
    throw httpError(409, "The linked sale is no longer active");
  const scheduled = plan.schedule.reduce((sum, r) => sum + Math.max(0, cents(r.amount) - cents(r.paidAmount)), 0);
  const due = Math.min(scheduled, cents(plan.totalAmount) - cents(plan.paid),
    sale ? cents(sale.saleAmount) - cents(sale.paidAmount) : scheduled);
  return { plan, sale, due };
}

export async function scheduleCheques(tx: Tx, installmentId: string, input: unknown) {
  const body = asRecord(input);
  const issuingBank = reqString(body.issuingBank, "Issuing bank", 150);
  const bankAccountId = body.bankAccountId ? reqString(body.bankAccountId, "Bank account", 100) : null;
  if (bankAccountId) {
    const account = await tx.bankAccount.findUnique({ where: { id: bankAccountId } });
    if (!account?.isActive || account.type.toLowerCase() === "cash") throw httpError(400, "Select an active bank account");
  }
  if (!Array.isArray(body.cheques) || !body.cheques.length || body.cheques.length > 100)
    throw httpError(400, "Enter between 1 and 100 cheques");
  const { plan, due } = await loadPlan(tx, installmentId);
  const scheduleId = body.scheduleId == null ? null : reqString(body.scheduleId, "Installment", 100);
  const target = plan.schedule.find(row => row.id === scheduleId);
  if (scheduleId && !target) throw httpError(400, "Select an installment from this plan");
  const remarks = ["Installment", plan.unit, target?.label,
    target?.dueDate.toLocaleDateString("en-GB", { timeZone: "Asia/Dhaka" })].filter(Boolean).join(" / ");
  const issueDate = paymentDate(body.receivedDate);
  const data = body.cheques.map(value => {
    const item = asRecord(value);
    const chequeNo = reqString(item.chequeNo, "Cheque number", 80);
    const chequeDate = validDate(item.chequeDate, "Cheque date");
    const amount = finiteNumber(item.amount, "Amount", { min: 0, exclusiveMin: true });
    if (dhakaMidnight(chequeDate) < dhakaMidnight(issueDate)) throw httpError(400, "Deposit dates must be on or after receipt");
    if (!Number.isSafeInteger(cents(amount)) || cents(amount) / 100 !== amount) throw httpError(400, "Use up to two decimal places");
    return { installmentId, scheduleId, issuingBank, bankAccountId, issueDate, chequeNo, chequeDate, amount, payeeName: plan.client,
      type: "RECEIVED" as const, remarks };
  });
  const pending = await tx.chequeEntry.findMany({ where: { installmentId, status: { in: [...open] } } });
  const reserved = pending.reduce((n, c) => n + cents(c.amount), 0);
  const total = data.reduce((n, c) => n + cents(c.amount), 0);
  if (target) {
    const held = pending.reduce((sum, c) => c.scheduleId === scheduleId ? sum + cents(c.amount) : sum, 0);
    if (total > cents(target.amount) - cents(target.paidAmount) - held)
      throw httpError(409, "Cheque total exceeds the selected installment after pending cheques");
  }
  if (total > due - reserved)
    throw httpError(409, "Cheque total exceeds the remaining installments after pending cheques");
  // Serialize competing batches and cash payments on the plan.
  await tx.installment.update({ where: { id: installmentId }, data: { updatedAt: new Date() } });
  return tx.chequeEntry.createMany({ data });
}

export async function updateInstallmentCheque(tx: Tx, id: string, input: unknown) {
  const cheque = await tx.chequeEntry.findUnique({ where: { id } });
  if (!cheque?.installmentId) throw httpError(404, "Installment cheque not found");
  const body = asRecord(input);
  const status = body.status;
  if (status === cheque.status) return cheque;
  if (cheque.status !== "PENDING" && cheque.status !== "DEPOSITED") throw httpError(409, "Cheque already finalized");
  if (status !== "CLEARED" && status !== "DEPOSITED" && status !== "BOUNCED" && status !== "CANCELLED")
    throw httpError(400, "Invalid cheque status");
  // The planned deposit date is a reminder. Only actual events constrain posting.
  if (status === "BOUNCED" || status === "CANCELLED")
    return tx.chequeEntry.update({ where: { id }, data: { status } });
  const depositedDate = cheque.depositedDate ?? (body.depositedDate != null
    ? validDate(body.depositedDate, "Deposit date") : status === "DEPOSITED" ? new Date() : null);
  if (depositedDate && (dhakaMidnight(depositedDate) < dhakaMidnight(cheque.issueDate) ||
      dhakaMidnight(depositedDate) > dhakaMidnight()))
    throw httpError(400, "Deposit date must be between cheque receipt and today");
  if (status === "DEPOSITED")
    return tx.chequeEntry.update({ where: { id }, data: { status, depositedDate } });
  const receivedAs = body.receivedAs;
  if (receivedAs !== "BANK" && receivedAs !== "CASH") throw httpError(400, "Choose cash or bank account");
  const accountId = body.bankAccountId ? reqString(body.bankAccountId, "Account", 100) : null;
  if (receivedAs === "BANK" && !accountId) throw httpError(400, "Choose the account credited by the bank");
  if (accountId) {
    const account = await tx.bankAccount.findUnique({ where: { id: accountId } });
    if (!account?.isActive || (account.type.toLowerCase() === "cash") !== (receivedAs === "CASH"))
      throw httpError(400, "Choose an active account matching the receipt method");
  }
  const date = paymentDate(body.clearedDate);
  if (dhakaMidnight(date) < dhakaMidnight(depositedDate ?? cheque.issueDate))
    throw httpError(400, "Money cannot be received before the cheque was received or deposited");
  const { plan, sale, due } = await loadPlan(tx, cheque.installmentId);
  let remaining = cents(cheque.amount);
  if (remaining > due) throw httpError(409, "Cheque exceeds the current balance. Review cash payments first.");
  // Whole-plan cheques can only use the unreserved portion of each installment.
  const held = new Map<string, number>();
  if (!cheque.scheduleId) {
    const pending = await tx.chequeEntry.findMany({ where: { installmentId: plan.id, status: { in: [...open] } } });
    for (const c of pending) {
      if (c.scheduleId) held.set(c.scheduleId, (held.get(c.scheduleId) ?? 0) + cents(c.amount));
    }
  }
  for (const row of plan.schedule) {
    if (cheque.scheduleId && row.id !== cheque.scheduleId) continue;
    if (!remaining) break;
    const applied = Math.min(remaining, cents(row.amount) - cents(row.paidAmount) - (held.get(row.id) ?? 0));
    if (applied <= 0) continue;
    const paidAmount = (cents(row.paidAmount) + applied) / 100;
    await tx.installmentSchedule.update({ where: { id: row.id }, data: {
      paidAmount, status: paidAmount >= row.amount ? "paid" : "partial",
      ...changeReceipts(row, applied / 100, date, receivedAs === "CASH" ? "CASH" : "CHEQUE", cheque.chequeNo),
    } });
    remaining -= applied;
  }
  if (remaining) throw httpError(409, "Insufficient installment balance. Review payments and pending cheques.");
  const paid = (cents(plan.paid) + cents(cheque.amount)) / 100;
  await tx.installment.update({ where: { id: plan.id }, data: { paid, status: paid >= plan.totalAmount ? "COMPLETED" : "ACTIVE" } });
  if (sale) {
    const paidAmount = (cents(sale.paidAmount) + cents(cheque.amount)) / 100;
    const dueAmount = (cents(sale.saleAmount) - cents(paidAmount)) / 100;
    await tx.propertySale.update({ where: { id: sale.id }, data: { paidAmount, dueAmount, status: dueAmount ? "PARTIAL" : "PAID" } });
  }
  if (accountId) {
    const account = await tx.bankAccount.update({ where: { id: accountId, isActive: true },
      data: { balance: { increment: cheque.amount } } });
    await tx.bankTransaction.create({ data: { id: "installment-cheque-" + id, bankAccountId: account.id,
      projectId: plan.projectId, amount: cheque.amount, balance: account.balance, type: "credit", transDate: date,
      description: [plan.unit, plan.client, "Cheque " + cheque.chequeNo].join(" / ") } });
  }
  return tx.chequeEntry.update({ where: { id }, data: { status, depositedDate, clearedDate: date, receivedAs, bankAccountId: accountId } });
}
