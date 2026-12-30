"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.scheduleCheques = scheduleCheques;
exports.updateInstallmentCheque = updateInstallmentCheque;
const real_estate_validation_1 = require("./real-estate-validation");
const installment_receipts_1 = require("./installment-receipts");
const cents = (amount) => Math.round(amount * 100);
const open = ["PENDING", "DEPOSITED"];
async function loadPlan(tx, id) {
    const plan = await tx.installment.findUnique({
        where: { id }, include: { schedule: { orderBy: [{ dueDate: "asc" }, { id: "asc" }] } },
    });
    if (!plan)
        throw (0, real_estate_validation_1.httpError)(404, "Installment plan not found");
    const sale = plan.saleId
        ? await tx.propertySale.findUnique({ where: { id: plan.saleId } })
        : await tx.propertySale.findFirst({ where: { projectId: plan.projectId, customerName: plan.client,
                unit: { unitNo: plan.unit } }, orderBy: { saleDate: "desc" } });
    if ((plan.saleId && !sale) || sale?.status === "CANCELLED" || (sale && sale.projectId !== plan.projectId))
        throw (0, real_estate_validation_1.httpError)(409, "The linked sale is no longer active");
    const scheduled = plan.schedule.reduce((sum, r) => sum + Math.max(0, cents(r.amount) - cents(r.paidAmount)), 0);
    const due = Math.min(scheduled, cents(plan.totalAmount) - cents(plan.paid), sale ? cents(sale.saleAmount) - cents(sale.paidAmount) : scheduled);
    return { plan, sale, due };
}
async function scheduleCheques(tx, installmentId, input) {
    const body = (0, real_estate_validation_1.asRecord)(input);
    const issuingBank = (0, real_estate_validation_1.reqString)(body.issuingBank, "Issuing bank", 150);
    const bankAccountId = body.bankAccountId ? (0, real_estate_validation_1.reqString)(body.bankAccountId, "Bank account", 100) : null;
    if (bankAccountId) {
        const account = await tx.bankAccount.findUnique({ where: { id: bankAccountId } });
        if (!account?.isActive || account.type.toLowerCase() === "cash")
            throw (0, real_estate_validation_1.httpError)(400, "Select an active bank account");
    }
    if (!Array.isArray(body.cheques) || !body.cheques.length || body.cheques.length > 100)
        throw (0, real_estate_validation_1.httpError)(400, "Enter between 1 and 100 cheques");
    const { plan, due } = await loadPlan(tx, installmentId);
    const scheduleId = body.scheduleId == null ? null : (0, real_estate_validation_1.reqString)(body.scheduleId, "Installment", 100);
    const target = plan.schedule.find(row => row.id === scheduleId);
    if (scheduleId && !target)
        throw (0, real_estate_validation_1.httpError)(400, "Select an installment from this plan");
    const remarks = ["Installment", plan.unit, target?.label,
        target?.dueDate.toLocaleDateString("en-GB", { timeZone: "Asia/Dhaka" })].filter(Boolean).join(" / ");
    const issueDate = (0, installment_receipts_1.paymentDate)(body.receivedDate);
    const data = body.cheques.map(value => {
        const item = (0, real_estate_validation_1.asRecord)(value);
        const chequeNo = (0, real_estate_validation_1.reqString)(item.chequeNo, "Cheque number", 80);
        const chequeDate = (0, real_estate_validation_1.validDate)(item.chequeDate, "Cheque date");
        const amount = (0, real_estate_validation_1.finiteNumber)(item.amount, "Amount", { min: 0, exclusiveMin: true });
        if ((0, installment_receipts_1.dhakaMidnight)(chequeDate) < (0, installment_receipts_1.dhakaMidnight)(issueDate))
            throw (0, real_estate_validation_1.httpError)(400, "Deposit dates must be on or after receipt");
        if (!Number.isSafeInteger(cents(amount)) || cents(amount) / 100 !== amount)
            throw (0, real_estate_validation_1.httpError)(400, "Use up to two decimal places");
        return { installmentId, scheduleId, issuingBank, bankAccountId, issueDate, chequeNo, chequeDate, amount, payeeName: plan.client,
            type: "RECEIVED", remarks };
    });
    const pending = await tx.chequeEntry.findMany({ where: { installmentId, status: { in: [...open] } } });
    const reserved = pending.reduce((n, c) => n + cents(c.amount), 0);
    const total = data.reduce((n, c) => n + cents(c.amount), 0);
    if (target) {
        const held = pending.reduce((sum, c) => c.scheduleId === scheduleId ? sum + cents(c.amount) : sum, 0);
        if (total > cents(target.amount) - cents(target.paidAmount) - held)
            throw (0, real_estate_validation_1.httpError)(409, "Cheque total exceeds the selected installment after pending cheques");
    }
    if (total > due - reserved)
        throw (0, real_estate_validation_1.httpError)(409, "Cheque total exceeds the remaining installments after pending cheques");
    // Serialize competing batches and cash payments on the plan.
    await tx.installment.update({ where: { id: installmentId }, data: { updatedAt: new Date() } });
    return tx.chequeEntry.createMany({ data });
}
async function updateInstallmentCheque(tx, id, input) {
    const cheque = await tx.chequeEntry.findUnique({ where: { id } });
    if (!cheque?.installmentId)
        throw (0, real_estate_validation_1.httpError)(404, "Installment cheque not found");
    const body = (0, real_estate_validation_1.asRecord)(input);
    const status = body.status;
    if (status === cheque.status)
        return cheque;
    if (cheque.status !== "PENDING" && cheque.status !== "DEPOSITED")
        throw (0, real_estate_validation_1.httpError)(409, "Cheque already finalized");
    if (status !== "CLEARED" && status !== "DEPOSITED" && status !== "BOUNCED" && status !== "CANCELLED")
        throw (0, real_estate_validation_1.httpError)(400, "Invalid cheque status");
    // The planned deposit date is a reminder. Only actual events constrain posting.
    if (status === "BOUNCED" || status === "CANCELLED")
        return tx.chequeEntry.update({ where: { id }, data: { status } });
    const depositedDate = cheque.depositedDate ?? (body.depositedDate != null
        ? (0, real_estate_validation_1.validDate)(body.depositedDate, "Deposit date") : status === "DEPOSITED" ? new Date() : null);
    if (depositedDate && ((0, installment_receipts_1.dhakaMidnight)(depositedDate) < (0, installment_receipts_1.dhakaMidnight)(cheque.issueDate) ||
        (0, installment_receipts_1.dhakaMidnight)(depositedDate) > (0, installment_receipts_1.dhakaMidnight)()))
        throw (0, real_estate_validation_1.httpError)(400, "Deposit date must be between cheque receipt and today");
    if (status === "DEPOSITED")
        return tx.chequeEntry.update({ where: { id }, data: { status, depositedDate } });
    const receivedAs = body.receivedAs;
    if (receivedAs !== "BANK" && receivedAs !== "CASH")
        throw (0, real_estate_validation_1.httpError)(400, "Choose cash or bank account");
    const accountId = body.bankAccountId ? (0, real_estate_validation_1.reqString)(body.bankAccountId, "Account", 100) : null;
    if (receivedAs === "BANK" && !accountId)
        throw (0, real_estate_validation_1.httpError)(400, "Choose the account credited by the bank");
    if (accountId) {
        const account = await tx.bankAccount.findUnique({ where: { id: accountId } });
        if (!account?.isActive || (account.type.toLowerCase() === "cash") !== (receivedAs === "CASH"))
            throw (0, real_estate_validation_1.httpError)(400, "Choose an active account matching the receipt method");
    }
    const date = (0, installment_receipts_1.paymentDate)(body.clearedDate);
    if ((0, installment_receipts_1.dhakaMidnight)(date) < (0, installment_receipts_1.dhakaMidnight)(depositedDate ?? cheque.issueDate))
        throw (0, real_estate_validation_1.httpError)(400, "Money cannot be received before the cheque was received or deposited");
    const { plan, sale, due } = await loadPlan(tx, cheque.installmentId);
    let remaining = cents(cheque.amount);
    if (remaining > due)
        throw (0, real_estate_validation_1.httpError)(409, "Cheque exceeds the current balance. Review cash payments first.");
    // Whole-plan cheques can only use the unreserved portion of each installment.
    const held = new Map();
    if (!cheque.scheduleId) {
        const pending = await tx.chequeEntry.findMany({ where: { installmentId: plan.id, status: { in: [...open] } } });
        for (const c of pending) {
            if (c.scheduleId)
                held.set(c.scheduleId, (held.get(c.scheduleId) ?? 0) + cents(c.amount));
        }
    }
    for (const row of plan.schedule) {
        if (cheque.scheduleId && row.id !== cheque.scheduleId)
            continue;
        if (!remaining)
            break;
        const applied = Math.min(remaining, cents(row.amount) - cents(row.paidAmount) - (held.get(row.id) ?? 0));
        if (applied <= 0)
            continue;
        const paidAmount = (cents(row.paidAmount) + applied) / 100;
        await tx.installmentSchedule.update({ where: { id: row.id }, data: {
                paidAmount, status: paidAmount >= row.amount ? "paid" : "partial",
                ...(0, installment_receipts_1.changeReceipts)(row, applied / 100, date, receivedAs === "CASH" ? "CASH" : "CHEQUE", cheque.chequeNo),
            } });
        remaining -= applied;
    }
    if (remaining)
        throw (0, real_estate_validation_1.httpError)(409, "Insufficient installment balance. Review payments and pending cheques.");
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
//# sourceMappingURL=installment-cheques.js.map