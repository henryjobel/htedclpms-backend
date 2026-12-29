"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const auth_1 = require("../middleware/auth");
const prisma_1 = require("../lib/prisma");
const router = (0, express_1.Router)();
function toCsv(headers, rows) {
    const escape = (value) => `"${String(value ?? "").replace(/"/g, '""')}"`;
    return [headers.map(escape).join(","), ...rows.map((row) => row.map(escape).join(","))].join("\n");
}
// Budget utilization per project. "Spent" follows the same definition as
// the dashboard/project totals: recorded project expenses plus APPROVED
// expense vouchers (PAYMENT/JOURNAL/ADJUSTMENT — billing approvals post an
// approved JOURNAL voucher, so approved period bills count here too).
// Pending vouchers do not count until approved.
async function computeBudgetUtilization(projectId) {
    const projects = await prisma_1.prisma.project.findMany({
        where: projectId ? { id: projectId } : undefined,
        select: {
            id: true,
            name: true,
            status: true,
            budget: true,
            projectExpenses: { select: { amount: true } },
            vouchers: {
                where: { type: { in: ["PAYMENT", "JOURNAL", "ADJUSTMENT"] } },
                select: { amount: true, status: true },
            },
        },
        orderBy: { createdAt: "desc" },
    });
    const round2 = (value) => Math.round(value * 100) / 100;
    const rows = projects.map((project) => {
        const projectExpenses = project.projectExpenses.reduce((sum, row) => sum + row.amount, 0);
        const voucherExpenses = project.vouchers
            .filter((row) => String(row.status).toLowerCase() === "approved")
            .reduce((sum, row) => sum + row.amount, 0);
        const spent = projectExpenses + voucherExpenses;
        const utilizationPercent = project.budget > 0 ? round2((spent / project.budget) * 100) : 0;
        return {
            projectId: project.id,
            projectName: project.name,
            name: project.name,
            status: project.status,
            budget: round2(project.budget),
            spent: round2(spent),
            projectExpenses: round2(projectExpenses),
            voucherExpenses: round2(voucherExpenses),
            remaining: round2(project.budget - spent),
            utilizationPercent,
            utilization: utilizationPercent,
            overBudget: spent > project.budget,
        };
    });
    const totalBudget = rows.reduce((sum, row) => sum + row.budget, 0);
    const totalSpent = rows.reduce((sum, row) => sum + row.spent, 0);
    return {
        rows,
        totals: {
            budget: round2(totalBudget),
            spent: round2(totalSpent),
            remaining: round2(totalBudget - totalSpent),
            utilizationPercent: totalBudget > 0 ? round2((totalSpent / totalBudget) * 100) : 0,
        },
    };
}
// GET /api/reports/budget-utilization[?projectId=]
router.get("/budget-utilization", auth_1.authenticate, async (req, res) => {
    try {
        const projectId = req.query.projectId ? String(req.query.projectId) : undefined;
        const data = await computeBudgetUtilization(projectId);
        if (projectId && data.rows.length === 0) {
            return res.status(404).json({ error: "Project not found" });
        }
        res.json({ success: true, data });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
router.get("/export/:type", auth_1.authenticate, async (req, res) => {
    try {
        const { type } = req.params;
        let filename = `${type}.csv`;
        let csv = "";
        if (type === "projects") {
            const rows = await prisma_1.prisma.project.findMany({ orderBy: { createdAt: "desc" } });
            csv = toCsv(["Name", "Location", "Type", "Status", "Budget", "Start Date", "End Date", "Manager"], rows.map((row) => [row.name, row.location, row.type, row.status, row.budget, row.startDate.toISOString(), row.endDate.toISOString(), row.manager]));
        }
        else if (type === "financial") {
            const rows = await prisma_1.prisma.voucher.findMany({
                include: { project: { select: { name: true } }, createdBy: { select: { name: true } } },
                orderBy: { voucherDate: "desc" },
            });
            csv = toCsv(["Voucher No", "Type", "Project", "Amount", "Status", "Date", "Created By", "Description"], rows.map((row) => [row.voucherNo, row.type, row.project?.name ?? "General", row.amount, row.status, row.voucherDate.toISOString(), row.createdBy.name, row.description ?? ""]));
        }
        else if (type === "inventory") {
            const rows = await prisma_1.prisma.product.findMany({
                where: { isActive: true },
                include: { supplier: { select: { name: true } } },
                orderBy: { name: "asc" },
            });
            csv = toCsv(["Name", "Category", "Unit", "Stock", "Min Stock", "Purchase Price", "Supplier"], rows.map((row) => [row.name, row.category, row.unit, row.stock, row.minStock, row.purchasePrice, row.supplier?.name ?? ""]));
        }
        else if (type === "installments") {
            const rows = await prisma_1.prisma.installment.findMany({
                include: { project: { select: { name: true } } },
                orderBy: { createdAt: "desc" },
            });
            csv = toCsv(["Client", "Project", "Unit", "Total Amount", "Paid", "Status"], rows.map((row) => [row.client, row.project.name, row.unit, row.totalAmount, row.paid, row.status]));
        }
        else if (type === "grn") {
            const rows = await prisma_1.prisma.gRN.findMany({
                include: { po: { include: { supplier: { select: { name: true } } } } },
                orderBy: { createdAt: "desc" },
            });
            csv = toCsv(["GRN Number", "PO Number", "Supplier", "Received By", "Received Date", "Status"], rows.map((row) => [row.grnNumber, row.po.poNumber, row.po.supplier.name, row.receivedBy, row.receivedDate.toISOString(), row.status]));
        }
        else if (type === "profit-loss") {
            const projects = await prisma_1.prisma.project.findMany({
                include: { installments: true, projectExpenses: true, workerAssigns: true, contractorAssigns: true },
            });
            csv = toCsv(["Project", "Income", "Material Expense", "Labor Cost", "Contractor Cost", "Profit"], projects.map((project) => {
                const income = project.installments.reduce((a, i) => a + i.paid, 0);
                const materialExpense = project.projectExpenses.reduce((a, e) => a + e.amount, 0);
                const laborCost = project.workerAssigns.reduce((a, w) => a + w.totalWage, 0);
                const contractorCost = project.contractorAssigns.reduce((a, c) => a + c.paid, 0);
                const totalExpense = materialExpense + laborCost + contractorCost;
                return [project.name, income, materialExpense, laborCost, contractorCost, income - totalExpense];
            }));
            filename = "profit-loss.csv";
        }
        else if (type === "budget-utilization") {
            const { rows } = await computeBudgetUtilization();
            csv = toCsv(["Project", "Status", "Budget", "Spent", "Project Expenses", "Voucher Expenses", "Remaining", "Utilization %"], rows.map((row) => [row.projectName, row.status, row.budget, row.spent, row.projectExpenses, row.voucherExpenses, row.remaining, row.utilizationPercent]));
            filename = "budget-utilization.csv";
        }
        else {
            return res.status(404).json({ error: "Unknown export type" });
        }
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
        res.send(csv);
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
router.get("/operational", auth_1.authenticate, async (_req, res) => {
    try {
        const [installments, vouchers, bills, grns, workOrders, quotes, billingRecords, sales] = await Promise.all([
            prisma_1.prisma.installment.findMany({ include: { project: { select: { name: true } } }, orderBy: { createdAt: "desc" }, take: 50 }),
            prisma_1.prisma.voucher.findMany({ include: { project: { select: { name: true } } }, orderBy: { voucherDate: "desc" }, take: 100 }),
            prisma_1.prisma.bill.findMany({ include: { project: { select: { name: true } }, supplier: { select: { name: true } }, contractor: { select: { name: true } } }, orderBy: { billDate: "desc" }, take: 100 }),
            prisma_1.prisma.gRN.findMany({ include: { po: { select: { poNumber: true } } }, orderBy: { createdAt: "desc" }, take: 50 }),
            prisma_1.prisma.workOrder.findMany({ orderBy: { createdAt: "desc" }, take: 50 }),
            prisma_1.prisma.quotation.findMany({ orderBy: { createdAt: "desc" }, take: 50 }),
            prisma_1.prisma.billingRecord.findMany({ include: { project: { select: { name: true } } }, orderBy: { billingDate: "desc" }, take: 100 }),
            prisma_1.prisma.propertySale.findMany(),
        ]);
        const budgetUtilization = await computeBudgetUtilization();
        const receipts = vouchers.filter((row) => row.type === "RECEIPT");
        const payments = vouchers.filter((row) => row.type === "PAYMENT");
        const expenses = bills.filter((row) => row.type.toLowerCase().includes("expense") || row.status === "paid");
        const payables = bills.filter((row) => row.status === "unpaid");
        const receivables = installments.filter((row) => row.totalAmount > row.paid);
        res.json({
            success: true,
            data: {
                summary: {
                    totalReceipts: receipts.reduce((sum, row) => sum + row.amount, 0),
                    totalPayments: payments.reduce((sum, row) => sum + row.amount, 0),
                    totalExpenses: expenses.reduce((sum, row) => sum + row.amount, 0),
                    totalPayables: payables.reduce((sum, row) => sum + row.amount, 0),
                    totalReceivables: sales.reduce((sum, row) => sum + Math.max(row.dueAmount, 0), 0),
                    totalGRNs: grns.length,
                    totalQuotes: quotes.length,
                    totalWorkOrders: workOrders.length,
                    totalBudget: budgetUtilization.totals.budget,
                    totalSpent: budgetUtilization.totals.spent,
                    budgetRemaining: budgetUtilization.totals.remaining,
                    budgetUtilizationPercent: budgetUtilization.totals.utilizationPercent,
                },
                budgetUtilization,
                installments,
                receipts,
                payments,
                expenses: bills,
                payables,
                receivables: receivables.map((row) => ({
                    id: row.id,
                    client: row.client,
                    project: row.project.name,
                    unit: row.unit,
                    totalAmount: row.totalAmount,
                    paid: row.paid,
                    dueAmount: row.totalAmount - row.paid,
                    status: row.status,
                })),
                grns,
                workOrders,
                quotes,
                billingRecords,
            },
        });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
exports.default = router;
//# sourceMappingURL=reports.routes.js.map