"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.dhakaMidnight = dhakaMidnight;
exports.overdueDays = overdueDays;
exports.paymentDate = paymentDate;
exports.receiptsFor = receiptsFor;
exports.changeReceipts = changeReceipts;
exports.planCarryForward = planCarryForward;
const real_estate_validation_1 = require("./real-estate-validation");
function dhakaMidnight(date = new Date()) {
    const offset = 6 * 3600000;
    return new Date(Math.floor((date.getTime() + offset) / 86400000) * 86400000 - offset);
}
function overdueDays(due, today) {
    return Math.max(0, (today.getTime() - dhakaMidnight(due).getTime()) / 86400000);
}
function paymentDate(value) {
    if (value == null)
        return new Date();
    const date = (0, real_estate_validation_1.validDate)(value, "paidDate");
    const dhakaDay = (d) => new Date(d.getTime() + 6 * 3600000).toISOString().slice(0, 10);
    if (dhakaDay(date) > dhakaDay(new Date()))
        throw (0, real_estate_validation_1.httpError)(400, "Payment date cannot be in the future");
    return date;
}
function receiptsFor(row) {
    if (row.receipts?.length)
        return row.receipts;
    if (row.paidAmount <= 0)
        return [];
    return [{ amount: row.paidAmount, paidDate: row.paidDate, legacy: true }];
}
// Corrections undo the most recently entered amounts first, including backdated entries.
function changeReceipts(row, delta, date, method, chequeNo) {
    const receipts = receiptsFor(row).map(receipt => ({ ...receipt }));
    if (delta > 0)
        receipts.push({ amount: delta, paidDate: date, legacy: false, method, chequeNo });
    let undo = -delta;
    while (undo > 0 && receipts.length) {
        const last = receipts[receipts.length - 1];
        if (last.chequeNo)
            throw (0, real_estate_validation_1.httpError)(409, "A cleared cheque cannot be reversed through a sale edit");
        const removed = Math.min(undo, last.amount);
        undo -= removed;
        last.amount -= removed;
        if (last.amount < 0.000001)
            receipts.pop();
    }
    const paidDate = receipts.reduce((latest, entry) => entry.paidDate && (!latest || entry.paidDate > latest) ? entry.paidDate : latest, null);
    return { receipts: { set: receipts }, paidDate };
}
function planCarryForward(rows, sourceId, payment, request) {
    const source = rows.find(row => row.id === sourceId);
    const target = source && rows.find(row => row.dueDate > source.dueDate && row.amount > row.paidAmount);
    const cents = (amount) => Math.round(amount * 100);
    if (!source || !target || target.id !== request.targetId || source.carriedOut ||
        cents(target.amount - target.paidAmount) !== cents(request.targetRemaining)) {
        throw (0, real_estate_validation_1.httpError)(409, "Schedule changed. Reopen the flat and review the next installment.");
    }
    const remaining = cents(source.amount) - cents(source.paidAmount + payment);
    if (remaining <= 0 || remaining !== cents(request.balance)) {
        throw (0, real_estate_validation_1.httpError)(409, "Review the unpaid balance before carrying it forward.");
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
//# sourceMappingURL=installment-receipts.js.map