"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.KHADEZA_A4 = void 0;
exports.khadezaA4Due = khadezaA4Due;
exports.khadezaA4Schedule = khadezaA4Schedule;
// HET Khadeza Flat A-4 dummy seed (deed schedule, buyer anonymised).
// Henry supplied the deed doc 2026-12-26 and asked for dummy data input
// "oi vabe" (that way). Buyer identity is a dummy label on purpose:
// no NID, phone, or address from the document is stored here.
exports.KHADEZA_A4 = {
    unitNo: "A-4",
    floor: "4",
    size: 2850,
    sizeUnit: "SFT",
    type: "FLAT",
    totalPrice: 24000000, // 2,40,00,000
    downPayment: 10000000, // 1,00,00,000 paid
    buyerName: "Demo Buyer (Dummy)",
    description: "Dummy data (deed schedule): 4th floor, 2850 sft. Down payment paid; the balance is payable in milestone installments.",
    // Milestone installments; amounts sum to total - downPayment = 1,40,00,000.
    // Registration row has no month in the doc summary, so it is placed at
    // 24 months (after the 18-month row) and labelled as registration.
    installments: [
        { months: 6, amount: 5000000, label: "1st slab (6 month)" },
        { months: 12, amount: 4000000, label: "12 month" },
        { months: 18, amount: 3000000, label: "18 month" },
        { months: 24, amount: 2000000, label: "Registration" },
    ],
};
function khadezaA4Due() {
    return exports.KHADEZA_A4.totalPrice - exports.KHADEZA_A4.downPayment;
}
function khadezaA4Schedule(saleDate) {
    return exports.KHADEZA_A4.installments.map((row) => {
        const dueDate = new Date(saleDate);
        dueDate.setMonth(dueDate.getMonth() + row.months);
        return { dueDate, amount: row.amount, label: row.label, paidAmount: 0, status: "unpaid" };
    });
}
//# sourceMappingURL=khadeza-a4-seed.js.map