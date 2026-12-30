"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.accountBookMovements = accountBookMovements;
const prisma_1 = require("./prisma");
const installment_receipts_1 = require("./installment-receipts");
const cents = (amount) => Math.round(amount * 100);
async function accountBookMovements(projectId) {
    const where = projectId ? { projectId } : {};
    const [projects, bookings, sales, plans, expenses, bank, vouchers, bills, billing, investments, design, contracts, wages, parties, maintenance, cheques] = await Promise.all([
        prisma_1.prisma.project.findMany({ where: projectId ? { id: projectId } : {}, select: { id: true, name: true }, orderBy: { name: "asc" } }),
        prisma_1.prisma.propertyBooking.findMany({ where, include: { unit: { select: { unitNo: true } } } }),
        prisma_1.prisma.propertySale.findMany({ where, include: { unit: { select: { unitNo: true } } } }),
        prisma_1.prisma.installment.findMany({ where, include: { schedule: { orderBy: { dueDate: "asc" } } }, orderBy: { createdAt: "asc" } }),
        prisma_1.prisma.projectExpense.findMany({ where }),
        prisma_1.prisma.bankTransaction.findMany({ include: { bankAccount: { select: { name: true, type: true, bankName: true } } } }),
        prisma_1.prisma.voucher.findMany({ include: { ledgerEntries: { include: { account: { select: { type: true, name: true, code: true } } } } } }),
        prisma_1.prisma.bill.findMany({ where }),
        prisma_1.prisma.billingRecord.findMany({ where }),
        prisma_1.prisma.projectInvestment.findMany({ where, include: { investor: { select: { name: true } } } }),
        prisma_1.prisma.projectDesignRecord.findMany({ where }),
        prisma_1.prisma.contractorAssignment.findMany({ where, include: { contractor: { select: { name: true } } } }),
        prisma_1.prisma.workerAssignment.findMany({ where, include: { worker: { select: { name: true } } } }),
        prisma_1.prisma.projectParty.findMany({ where }),
        prisma_1.prisma.assetMaintenanceLog.findMany({ where: projectId ? { asset: { projectId } } : {}, include: { asset: { select: { projectId: true, name: true } } } }),
        projectId ? [] : prisma_1.prisma.chequeEntry.findMany({ where: { status: "CLEARED" } }),
    ]);
    const rows = [];
    function add(source, direction, category, amount, date, description, unitId, posting) {
        if (cents(amount) <= 0 || (projectId && projectId !== source.projectId))
            return;
        rows.push({ id: category + "/" + source.id, projectId: source.projectId ?? null, direction, category,
            amount: cents(amount) / 100, date, description, unitId: unitId ?? undefined, ...posting });
    }
    const bySale = new Map(plans.filter(p => p.saleId).map(p => [p.saleId, p]));
    const byUnit = new Map(plans.filter(p => !p.saleId && p.unitId).map(p => [p.unitId, p]));
    const bookingById = new Map(bookings.map(b => [b.id, b]));
    const saleBookings = new Set(sales.filter(s => s.status !== "CANCELLED").map(s => s.bookingId));
    const saleUnits = new Set(sales.map(s => s.unitId));
    for (const b of bookings) {
        if (b.status === "ACTIVE" && !saleBookings.has(b.id))
            add(b, "in", "Booking", b.bookingAmount, b.bookingDate, b.unit.unitNo + " · " + b.customerName, b.unitId);
    }
    function installments(plan, available, unitId) {
        for (const row of plan.schedule) {
            for (const [index, receipt] of (0, installment_receipts_1.receiptsFor)(row).entries()) {
                const applied = Math.min(available, cents(receipt.amount));
                add({ id: row.id + "/" + index, projectId: plan.projectId }, "in", "Installment", applied / 100, receipt.paidDate, [plan.unit, plan.client, row.label, receipt.chequeNo ? "Cheque " + receipt.chequeNo : receipt.method].filter(Boolean).join(" / "), unitId, receipt.method === "CHEQUE" ? { bankIn: applied / 100 } : receipt.method === "CASH" ? { cashIn: applied / 100 } : undefined);
                available -= applied;
            }
        }
        return available;
    }
    for (const s of sales) {
        if (s.status === "CANCELLED")
            continue;
        const label = [s.unit.unitNo, s.customerName, s.saleNo].join(" · ");
        const down = Math.min(cents(s.downPayment), cents(s.paidAmount));
        const booking = s.bookingId ? bookingById.get(s.bookingId) : undefined;
        const booked = Math.min(down, cents(booking?.bookingAmount ?? 0));
        if (booking)
            add(booking, "in", "Booking", booked / 100, booking.bookingDate, label, s.unitId);
        add(s, "in", "Down payment", (down - booked) / 100, s.saleDate, label, s.unitId);
        const plan = bySale.get(s.id) ?? byUnit.get(s.unitId);
        const remaining = cents(s.paidAmount) - down;
        const other = plan ? installments(plan, remaining, s.unitId) : remaining;
        add(s, "in", "Other flat collection", other / 100, null, label, s.unitId);
    }
    for (const p of plans) {
        if (p.saleId || (p.unitId && saleUnits.has(p.unitId)))
            continue;
        add(p, "in", "Down payment", p.downPayment, null, p.unit + " · " + p.client, p.unitId);
        const other = installments(p, cents(p.paid), p.unitId);
        add(p, "in", "Other flat collection", other / 100, null, p.unit + " · " + p.client, p.unitId);
    }
    const bankIds = new Set(bank.map(t => t.id));
    const transfers = new Set(vouchers.filter(v => v.type === "CONTRA" && v.id.startsWith("book-") &&
        bankIds.has(v.id + "-credit") && bankIds.has(v.id + "-debit")).map(v => v.id));
    // Older manual entries wrote the voucher and bank row together without a foreign key.
    // Only consolidate a unique pair in both directions. Leave ambiguous records visible.
    const movementKey = (type, amount, description) => JSON.stringify([type, cents(amount), description]);
    const legacyBankRows = new Map();
    for (const t of bank) {
        if (t.id.startsWith("book-") || !t.description)
            continue;
        const key = movementKey(t.type, t.amount, t.description);
        const group = legacyBankRows.get(key) ?? [];
        group.push(t);
        legacyBankRows.set(key, group);
    }
    const pairs = new Map();
    for (const v of vouchers) {
        if (!v.description || v.id.startsWith("book-") || !["PAYMENT", "RECEIPT"].includes(v.type))
            continue;
        const key = movementKey(v.type === "PAYMENT" ? "debit" : "credit", v.amount, v.description);
        const matches = (legacyBankRows.get(key) ?? []).filter(t => (!t.projectId || !v.projectId || t.projectId === v.projectId) &&
            Math.abs(+t.createdAt - +v.createdAt) <= 1000);
        if (matches.length === 1) {
            const group = pairs.get(matches[0].id) ?? [];
            group.push(v);
            pairs.set(matches[0].id, group);
        }
    }
    function posting(v, posted) {
        const entries = v.ledgerEntries;
        const sides = (type, side) => posted ? entries.filter(e => e.account.type === type).reduce((sum, e) => sum + cents(e[side]), 0) / 100 : 0;
        const names = (side) => entries.filter(e => e[side] > 0).map(e => e.account.code + " - " + e.account.name).join(", ");
        return { voucherId: v.id, voucherNo: v.voucherNo, voucherType: v.type, status: v.status,
            debitAccounts: names("debit"), creditAccounts: names("credit"),
            debitAmount: entries.reduce((n, e) => n + cents(e.debit), 0) / 100, creditAmount: entries.reduce((n, e) => n + cents(e.credit), 0) / 100,
            cashIn: sides("CASH", "debit"), cashOut: sides("CASH", "credit"),
            bankIn: sides("BANK", "debit"), bankOut: sides("BANK", "credit") };
    }
    const vouchersById = new Map(vouchers.map(v => [v.id, v]));
    const pairedVouchers = new Set();
    for (const t of bank) {
        if (t.id.startsWith("installment-cheque-"))
            continue;
        const match = /^(book-[a-f0-9-]+)-(credit|debit)$/i.exec(t.id);
        if (match && transfers.has(match[1]))
            continue;
        const pair = pairs.get(t.id);
        const voucher = match ? vouchersById.get(match[1]) : pair?.length === 1 ? pair[0] : undefined;
        if (voucher)
            pairedVouchers.add(voucher.id);
        const cash = [t.bankAccount.type, t.bankAccount.bankName, t.bankAccount.name].join(" ").toLowerCase().includes("cash");
        const credit = t.type === "credit";
        add({ id: t.id, projectId: t.projectId ?? voucher?.projectId }, t.type === "credit" ? "in" : "out", "Cash / bank", t.amount, t.transDate, [t.bankAccount.name, t.description].filter(Boolean).join(" ? "), undefined, {
            ...(voucher && posting(voucher, false)), cashIn: cash && credit ? t.amount : 0, cashOut: cash && !credit ? t.amount : 0,
            bankIn: !cash && credit ? t.amount : 0, bankOut: !cash && !credit ? t.amount : 0,
            ...(voucher ? {} : credit ? { debitAccounts: t.bankAccount.name } : { creditAccounts: t.bankAccount.name })
        });
    }
    for (const v of vouchers) {
        if (v.id.startsWith("book-")) {
            if (transfers.has(v.id))
                add(v, "transfer", "Transfer", v.amount, v.voucherDate, v.description || v.voucherNo, undefined, posting(v, true));
            continue;
        }
        if (pairedVouchers.has(v.id))
            continue;
        if (v.status.toLowerCase() !== "approved") {
            add(v, "record", "Voucher", v.amount, v.voucherDate, v.description || v.voucherNo, undefined, posting(v, false));
            continue;
        }
        const description = [v.voucherNo, v.description].filter(Boolean).join(" · ");
        if (v.type === "CONTRA") {
            add(v, "transfer", "Transfer", v.amount, v.voucherDate, description, undefined, posting(v, true));
            continue;
        }
        const cashEntries = v.ledgerEntries.filter(e => ["CASH", "BANK"].includes(e.account.type));
        const net = cashEntries.reduce((sum, e) => sum + cents(e.debit) - cents(e.credit), 0);
        if (net)
            add(v, net > 0 ? "in" : "out", "Voucher", Math.abs(net) / 100, v.voucherDate, description, undefined, posting(v, true));
        else if (!v.ledgerEntries.length && (v.type === "RECEIPT" || v.type === "PAYMENT"))
            add(v, v.type === "RECEIPT" ? "in" : "out", "Voucher", v.amount, v.voucherDate, description, undefined, posting(v, true));
        else
            add(v, "record", "Voucher", v.amount, v.voucherDate, description, undefined, posting(v, true));
    }
    for (const r of expenses)
        add(r, "out", "Project expense", r.amount, r.expenseDate, r.description || r.category);
    for (const r of bills)
        if (r.status.toLowerCase() === "paid")
            add(r, "out", "Paid bill", r.amount, null, r.billNumber + " · " + r.type);
    for (const r of billing)
        if (r.status !== "CANCELLED")
            add(r, "out", "Billing payment", r.paidAmount, null, r.billingNo + " · " + r.title);
    for (const r of investments)
        if (r.status.toLowerCase() === "active")
            add(r, "in", "Investment", r.amount, r.investDate, r.investor.name);
    for (const r of design)
        add(r, "out", "Design fee paid", r.paidAmount, null, r.title);
    for (const r of contracts)
        add(r, "out", "Contractor paid", r.paid, null, r.contractor.name);
    for (const r of wages)
        add(r, "out", "Wages paid", r.paid, null, r.worker.name);
    for (const r of parties)
        add(r, "out", "Party payment", r.paidAmount, null, r.name);
    for (const r of maintenance)
        if (r.status.toLowerCase() === "completed")
            add({ id: r.id, projectId: r.asset.projectId }, "out", "Maintenance", r.cost, r.maintenanceDate, r.asset.name + " · " + r.description);
    for (const r of cheques)
        if (!r.installmentId)
            add(r, r.type === "RECEIVED" ? "in" : "out", "Cleared cheque", r.amount, r.clearedDate, r.chequeNo + " · " + r.payeeName);
    rows.sort((a, b) => Number(b.date) - Number(a.date) || a.id.localeCompare(b.id));
    return { projects, rows };
}
//# sourceMappingURL=account-book-movements.js.map