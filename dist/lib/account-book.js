"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.accountBookRecords = accountBookRecords;
const prisma_1 = require("./prisma");
const installment_receipts_1 = require("./installment-receipts");
async function accountBookRecords(projectId) {
    const where = projectId ? { projectId } : {};
    const [projects, bookings, sales, plans, expenses, vouchers, bills, billing, investments, purchases, orders, quotations, shares, materials, agreements, budgets, assets, cheques, ledger, bank, units, design, contractors, wages, parties, quotes] = await Promise.all([
        prisma_1.prisma.project.findMany({ where: projectId ? { id: projectId } : {}, select: { id: true, name: true, budget: true, createdAt: true }, orderBy: { name: "asc" } }),
        prisma_1.prisma.propertyBooking.findMany({ where, include: { unit: { select: { unitNo: true } } } }),
        prisma_1.prisma.propertySale.findMany({ where, include: { unit: { select: { unitNo: true } } } }),
        prisma_1.prisma.installment.findMany({ where, include: { schedule: true } }),
        prisma_1.prisma.projectExpense.findMany({ where }),
        prisma_1.prisma.voucher.findMany({ where }),
        prisma_1.prisma.bill.findMany({ where }),
        prisma_1.prisma.billingRecord.findMany({ where }),
        prisma_1.prisma.projectInvestment.findMany({ where, include: { investor: { select: { name: true } } } }),
        prisma_1.prisma.purchaseOrder.findMany({ where }),
        prisma_1.prisma.workOrder.findMany({ where }),
        prisma_1.prisma.quotation.findMany({ where }),
        prisma_1.prisma.shareAssignment.findMany({ where, include: { investor: { select: { name: true } } } }),
        prisma_1.prisma.materialChoice.findMany({ where }),
        prisma_1.prisma.developerAgreement.findMany({ where }),
        prisma_1.prisma.bOQItem.findMany({ where }),
        prisma_1.prisma.assetItem.findMany({ where, include: { maintenanceLogs: true } }),
        projectId ? [] : prisma_1.prisma.chequeEntry.findMany(),
        prisma_1.prisma.ledgerEntry.findMany({ where, include: { account: { select: { name: true } } } }),
        prisma_1.prisma.bankTransaction.findMany({ where, include: { bankAccount: { select: { name: true } } } }),
        prisma_1.prisma.propertyUnit.findMany({ where, select: { id: true, projectId: true, unitNo: true, price: true, createdAt: true, status: true } }),
        prisma_1.prisma.projectDesignRecord.findMany({ where }),
        prisma_1.prisma.contractorAssignment.findMany({ where, include: { contractor: { select: { name: true } } } }),
        prisma_1.prisma.workerAssignment.findMany({ where, include: { worker: { select: { name: true } } } }),
        prisma_1.prisma.projectParty.findMany({ where }),
        prisma_1.prisma.rFQ.findMany({ where, include: { supplier: { select: { name: true } } } }),
    ]);
    const rows = [];
    function add(category, source, date, description, amount, details) {
        rows.push({ id: category + "/" + source.id, category, projectId: source.projectId ?? null,
            status: source.status, date, description, amount, ...details });
    }
    for (const r of projects)
        if (r.budget)
            add("Project budget", { id: r.id, projectId: r.id }, r.createdAt, r.name, r.budget);
    for (const r of units)
        add("Unit list price", r, r.createdAt, r.unitNo, r.price, { unitId: r.id });
    for (const r of design)
        add("Design fee", r, r.createdAt, r.title, r.feeAmount, { paid: r.paidAmount, due: r.feeAmount - r.paidAmount });
    for (const r of contractors)
        add("Contractor assignment", r, r.startDate, r.contractor.name, r.contractValue, { paid: r.paid, due: r.contractValue - r.paid });
    for (const r of wages)
        add("Worker wages", r, r.month, r.worker.name, r.totalWage, { paid: r.paid, due: r.totalWage - r.paid });
    for (const r of parties)
        add("Party contract", r, r.startDate ?? r.createdAt, r.name, r.contractValue, { paid: r.paidAmount, due: r.contractValue - r.paidAmount });
    for (const r of quotes)
        if (r.quotedAmount != null)
            add("Supplier quote", r, r.sentDate, r.supplier.name, r.quotedAmount);
    const converted = new Set(sales.filter(s => s.status !== "CANCELLED").map(s => s.bookingId));
    for (const b of bookings) {
        add("Booking", b, b.bookingDate, [b.unit.unitNo, b.customerName, b.bookingNo].join(" · "), b.bookingAmount, {
            unitId: b.unitId, flatReceived: b.status === "ACTIVE" && !converted.has(b.id) ? b.bookingAmount : 0,
        });
    }
    const latestPlans = [...plans].sort((a, b) => +a.createdAt - +b.createdAt);
    const linked = new Map(latestPlans.filter(p => p.saleId).map(p => [p.saleId, p]));
    const legacy = new Map(latestPlans.filter(p => !p.saleId && p.unitId).map(p => [p.unitId, p]));
    for (const s of sales) {
        const description = [s.unit.unitNo, s.customerName, s.saleNo].join(" · ");
        add("Flat sale", s, s.saleDate, description, s.saleAmount, { unitId: s.unitId, paid: s.paidAmount, due: s.dueAmount,
            flatReceived: s.status === "CANCELLED" ? 0 : s.paidAmount, flatDue: s.status === "CANCELLED" ? 0 : s.dueAmount });
        const plan = linked.get(s.id) ?? (s.status !== "CANCELLED" ? legacy.get(s.unitId) : undefined);
        const scheduledPaid = plan?.schedule.reduce((sum, row) => sum + row.paidAmount, 0) ?? 0;
        const otherPaid = Math.round((s.paidAmount - s.downPayment - scheduledPaid) * 100) / 100;
        if (otherPaid > 0)
            add("Unscheduled collections", s, null, description, otherPaid, { unitId: s.unitId });
        if (s.downPayment)
            add("Down payment", s, s.saleDate, description, s.downPayment, { unitId: s.unitId });
    }
    for (const p of plans) {
        const description = [p.unit, p.client].join(" · ");
        add("Installment plan", p, p.createdAt, description, p.totalAmount, {
            unitId: p.unitId ?? undefined, paid: p.paid, due: Math.max(0, p.totalAmount - p.paid),
        });
        for (const r of p.schedule) {
            const label = [description, r.label || "Installment"].join(" · ");
            const source = { ...r, projectId: p.projectId };
            add("Installment due", source, r.dueDate, label, r.amount, { unitId: p.unitId ?? undefined, paid: r.paidAmount, due: Math.max(0, r.amount - r.paidAmount) });
            (0, installment_receipts_1.receiptsFor)(r).forEach((receipt, index) => add("Installment receipt", { id: r.id + "/" + index, projectId: p.projectId }, receipt.paidDate, label, receipt.amount, { unitId: p.unitId ?? undefined }));
        }
    }
    for (const r of expenses)
        add("Project expense", r, r.expenseDate, r.description || r.category, r.amount);
    for (const r of vouchers)
        add("Voucher", r, r.voucherDate, [r.voucherNo, r.type, r.description].filter(Boolean).join(" · "), r.amount);
    for (const r of bills)
        add("Bill", r, r.billDate, r.billNumber + " · " + r.type, r.amount);
    for (const r of billing)
        add("Billing", r, r.billingDate, r.billingNo + " · " + r.title, r.billedAmount, { paid: r.paidAmount, due: r.dueAmount });
    for (const r of investments)
        add("Investment", r, r.investDate, r.investor.name, r.amount);
    for (const r of purchases)
        add("Purchase order", r, r.createdAt, r.poNumber, r.totalAmount);
    for (const r of orders)
        add("Work order", r, r.createdAt, r.workOrderNo + " · " + r.title, r.amount);
    for (const r of quotations)
        add("Quotation", r, r.createdAt, r.quotationNo, r.amount);
    for (const r of shares)
        add("Share assignment", r, r.assignDate, r.investor.name, r.shareCount * r.shareValue);
    for (const r of materials)
        add("Material estimate", r, r.createdAt, r.itemName, r.estimatedCost || r.extraCost, { unitId: r.unitId ?? undefined });
    for (const r of agreements)
        add("Developer agreement", r, r.createdAt, r.projectName, r.totalPrice);
    for (const r of budgets)
        add("BOQ estimate", r, r.createdAt, r.description, r.totalCost);
    for (const r of assets) {
        add("Asset purchase value", r, r.purchaseDate, r.name, r.purchaseValue);
        for (const log of r.maintenanceLogs)
            add("Asset maintenance", { ...log, projectId: r.projectId }, log.maintenanceDate, log.description, log.cost);
    }
    for (const r of cheques)
        add("Cheque", r, r.chequeDate, [r.chequeNo, r.type, r.payeeName].filter(Boolean).join(" · "), r.amount);
    for (const r of bank)
        add(r.type === "credit" ? "Cash/bank receipt" : "Cash/bank payment", r, r.transDate, [r.bankAccount.name, r.description].filter(Boolean).join(" ? "), r.amount);
    for (const r of ledger) {
        const description = [r.account.name, r.description].filter(Boolean).join(" ? ");
        if (r.debit)
            add("Ledger debit", r, r.entryDate, description, r.debit);
        if (r.credit)
            add("Ledger credit", r, r.entryDate, description, r.credit);
    }
    rows.sort((a, b) => Number(b.date) - Number(a.date) || a.id.localeCompare(b.id));
    return { projects, rows };
}
//# sourceMappingURL=account-book.js.map