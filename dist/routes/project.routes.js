"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const prisma_1 = require("../lib/prisma");
const auth_1 = require("../middleware/auth");
const phase_subcategories_1 = require("../lib/phase-subcategories");
const router = (0, express_1.Router)();
function validateProjectPayload(body, requireCoreFields = false) {
    const requiredFields = ["name", "location", "manager", "startDate", "endDate"];
    if (requireCoreFields) {
        const missing = requiredFields.find((field) => !String(body[field] ?? "").trim());
        if (missing)
            return `${missing} is required`;
    }
    if (body.budget !== undefined) {
        const budget = Number(body.budget);
        if (!Number.isFinite(budget) || budget < 0)
            return "Budget cannot be negative";
    }
    if (body.totalUnits !== undefined) {
        const totalUnits = Number(body.totalUnits);
        if (!Number.isInteger(totalUnits) || totalUnits < 0)
            return "Total units must be a non-negative whole number";
    }
    const startDate = body.startDate !== undefined ? new Date(String(body.startDate)) : undefined;
    const endDate = body.endDate !== undefined ? new Date(String(body.endDate)) : undefined;
    if ((startDate && Number.isNaN(startDate.getTime())) || (endDate && Number.isNaN(endDate.getTime()))) {
        return "Project dates must be valid dates";
    }
    if (startDate && endDate && endDate < startDate)
        return "End date cannot be before start date";
    return null;
}
// GET /api/projects/meta/phases-subcategories
router.get("/meta/phases-subcategories", (_req, res) => {
    res.json({
        success: true,
        data: {
            phases: phase_subcategories_1.PROJECT_PHASES,
            subcategoriesMap: phase_subcategories_1.PHASE_SUBCATEGORIES_MAP,
        },
    });
});
function normalizeBOQData(body, existing) {
    const quantity = body.quantity !== undefined ? Number(body.quantity || 0) : existing?.quantity ?? 0;
    const unitRate = body.unitRate !== undefined ? Number(body.unitRate || 0) : existing?.unitRate ?? 0;
    const materialCost = body.materialCost !== undefined ? Number(body.materialCost || 0) : existing?.materialCost ?? 0;
    const laborCost = body.laborCost !== undefined ? Number(body.laborCost || 0) : existing?.laborCost ?? 0;
    const rawPhase = body.phase !== undefined ? body.phase : existing?.phase;
    const rawSubcategory = body.subcategory !== undefined ? body.subcategory : existing?.subcategory;
    const { normalizedPhase, normalizedSubcategory } = (0, phase_subcategories_1.validatePhaseSubcategory)(rawPhase, rawSubcategory);
    const totalCost = (materialCost + laborCost > 0)
        ? (materialCost + laborCost)
        : (body.totalCost !== undefined ? Number(body.totalCost || 0) : quantity * unitRate);
    return {
        ...body,
        phase: normalizedPhase || undefined,
        subcategory: normalizedSubcategory || undefined,
        quantity,
        unitRate,
        materialCost,
        laborCost,
        totalCost,
    };
}
function normalizeQuotationItems(items = []) {
    return items.map((item) => {
        const quantity = Number(item.quantity || 0);
        const unitRate = Number(item.unitRate || 0);
        return { ...item, quantity, unitRate, totalAmount: quantity * unitRate };
    });
}
function validateBOQ(body) {
    const quantity = Number(body.quantity ?? 0);
    const unitRate = Number(body.unitRate ?? 0);
    const materialCost = Number(body.materialCost ?? 0);
    const laborCost = Number(body.laborCost ?? 0);
    if (!body.description || String(body.description).trim() === "")
        return "description is required";
    if (!body.unit || String(body.unit).trim() === "")
        return "unit is required";
    if (![quantity, unitRate, materialCost, laborCost].every((value) => Number.isFinite(value) && value >= 0))
        return "BOQ amounts must be non-negative numbers";
    return null;
}
function validateProgress(body) {
    const percentage = Number(body.percentage);
    if (!body.phase || String(body.phase).trim() === "")
        return "phase is required";
    if (!Number.isFinite(percentage) || percentage < 0 || percentage > 100)
        return "percentage must be between 0 and 100";
    if (body.logDate && Number.isNaN(new Date(String(body.logDate)).getTime()))
        return "logDate must be valid";
    return null;
}
function validateTask(body) {
    const progress = Number(body.progress ?? 0);
    if (!body.title || String(body.title).trim() === "")
        return "title is required";
    if (!body.userId)
        return "userId is required";
    if (!body.dueDate || Number.isNaN(new Date(String(body.dueDate)).getTime()))
        return "valid dueDate is required";
    if (!Number.isInteger(progress) || progress < 0 || progress > 100)
        return "progress must be between 0 and 100";
    return null;
}
function validateQuotation(body) {
    const amount = Number(body.amount ?? 0);
    if (!Number.isFinite(amount) || amount < 0)
        return "amount must be a non-negative number";
    if (body.items !== undefined && (!Array.isArray(body.items) || body.items.some((item) => {
        const row = item;
        return !row.description || Number(row.quantity) <= 0 || Number(row.unitRate) < 0;
    })))
        return "quotation items must have valid description, quantity and unit rate";
    if (body.validUntil && Number.isNaN(new Date(String(body.validUntil)).getTime()))
        return "validUntil must be valid";
    return null;
}
function validateWorkOrder(body) {
    const amount = Number(body.amount ?? 0);
    if (!body.title || String(body.title).trim() === "")
        return "title is required";
    if (!body.type || String(body.type).trim() === "")
        return "type is required";
    if (!Number.isFinite(amount) || amount < 0)
        return "amount must be a non-negative number";
    const startDate = body.startDate ? new Date(String(body.startDate)) : undefined;
    const endDate = body.endDate ? new Date(String(body.endDate)) : undefined;
    if ((startDate && Number.isNaN(startDate.getTime())) || (endDate && Number.isNaN(endDate.getTime())))
        return "work order dates must be valid";
    if (startDate && endDate && endDate < startDate)
        return "endDate cannot be before startDate";
    return null;
}
// GET /api/projects
router.get("/", auth_1.authenticate, async (req, res) => {
    try {
        const { status, page = "1", limit = "20" } = req.query;
        const skip = (parseInt(page) - 1) * parseInt(limit);
        const projectStatus = typeof status === "string" ? status : undefined;
        const where = projectStatus ? { status: projectStatus } : {};
        const [projects, total] = await Promise.all([
            prisma_1.prisma.project.findMany({
                where,
                skip,
                take: parseInt(limit),
                ...(req.query.unitCount === "true" && {
                    include: { _count: { select: { propertyUnits: true } } },
                }),
                orderBy: { createdAt: "desc" },
            }),
            prisma_1.prisma.project.count({ where }),
        ]);
        res.json({ success: true, data: projects, total, page: parseInt(page) });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
// GET /api/projects/:id
router.get("/:id", auth_1.authenticate, async (req, res) => {
    try {
        const projectId = req.params.id;
        const [project, vouchers] = await Promise.all([
            prisma_1.prisma.project.findUnique({
                where: { id: projectId },
                include: {
                    boqItems: true,
                    tasks: { include: { assignedTo: { select: { name: true } } } },
                    progressLogs: { orderBy: { logDate: "desc" }, take: 10 },
                    contractorAssigns: { include: { contractor: true } },
                    workerAssigns: { include: { worker: true } },
                    installments: true,
                    projectExpenses: true,
                },
            }),
            prisma_1.prisma.voucher.findMany({
                where: { projectId },
                include: {
                    createdBy: { select: { name: true } },
                    boqItem: { select: { id: true, description: true, phase: true, subcategory: true } },
                    ledgerEntries: { include: { account: true }, orderBy: { debit: "desc" } },
                },
                orderBy: { voucherDate: "desc" },
            }),
        ]);
        if (!project)
            return res.status(404).json({ error: "Project not found" });
        const installmentIncome = project.installments.reduce((a, i) => a + i.paid, 0);
        const voucherIncome = vouchers
            .filter((v) => v.type === "RECEIPT")
            .reduce((a, v) => a + v.amount, 0);
        const totalIncome = installmentIncome + voucherIncome;
        const voucherExpense = vouchers
            .filter((v) => v.type === "PAYMENT" || v.type === "JOURNAL" || v.type === "ADJUSTMENT")
            .reduce((a, v) => a + v.amount, 0);
        const projectExpenseSum = project.projectExpenses.reduce((a, e) => a + e.amount, 0);
        const totalExpense = voucherExpense + projectExpenseSum;
        res.json({
            success: true,
            data: {
                ...project,
                vouchers,
                totalIncome,
                installmentIncome,
                voucherIncome,
                totalExpense,
                profit: totalIncome - totalExpense,
            },
        });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
// POST /api/projects
router.post("/", auth_1.authenticate, async (req, res) => {
    try {
        const validationError = validateProjectPayload(req.body, true);
        if (validationError)
            return res.status(400).json({ error: validationError });
        const project = await prisma_1.prisma.project.create({ data: req.body });
        res.status(201).json({ success: true, data: project });
    }
    catch (err) {
        res.status(400).json({ error: err.message });
    }
});
// PUT /api/projects/:id
router.put("/:id", auth_1.authenticate, async (req, res) => {
    try {
        const validationError = validateProjectPayload(req.body);
        if (validationError)
            return res.status(400).json({ error: validationError });
        const projectId = req.params.id;
        const project = await prisma_1.prisma.project.update({ where: { id: projectId }, data: req.body });
        res.json({ success: true, data: project });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
// DELETE /api/projects/:id
router.delete("/:id", auth_1.authenticate, async (req, res) => {
    try {
        const projectId = req.params.id;
        const existing = await prisma_1.prisma.project.findUnique({ where: { id: projectId }, select: { id: true } });
        if (!existing)
            return res.status(404).json({ error: "Project not found" });
        // Cascade is ~35 deleteMany calls; Prisma's default interactive-transaction
        // timeout is 5s, which this exceeded on remote MongoDB. Give it room and
        // use relation filters instead of pre-fetching ID lists (fewer round-trips).
        await prisma_1.prisma.$transaction(async (tx) => {
            await tx.ledgerEntry.deleteMany({
                where: { OR: [{ projectId }, { voucher: { projectId } }] },
            });
            await tx.voucher.deleteMany({ where: { projectId } });
            await tx.installmentSchedule.deleteMany({ where: { installment: { projectId } } });
            await tx.installment.deleteMany({ where: { projectId } });
            await tx.requisitionItem.deleteMany({ where: { requisition: { projectId } } });
            await tx.materialRequisition.deleteMany({ where: { projectId } });
            await tx.gRNItem.deleteMany({ where: { grn: { po: { projectId } } } });
            await tx.gRN.deleteMany({ where: { po: { projectId } } });
            await tx.bill.deleteMany({ where: { OR: [{ projectId }, { po: { projectId } }] } });
            await tx.purchaseOrderItem.deleteMany({ where: { po: { projectId } } });
            await tx.purchaseOrder.deleteMany({ where: { projectId } });
            await tx.rFQ.deleteMany({ where: { projectId } });
            await tx.billingRecord.deleteMany({ where: { projectId } });
            await tx.workOrder.deleteMany({ where: { projectId } });
            await tx.quotationItem.deleteMany({ where: { quotation: { projectId } } });
            await tx.quotation.deleteMany({ where: { projectId } });
            await tx.assetMaintenanceLog.deleteMany({ where: { asset: { projectId } } });
            await tx.assetItem.deleteMany({ where: { projectId } });
            await tx.propertySale.deleteMany({ where: { projectId } });
            await tx.propertyBooking.deleteMany({ where: { projectId } });
            await tx.propertyUnit.deleteMany({ where: { projectId } });
            await tx.propertyBlock.deleteMany({ where: { projectId } });
            await tx.propertyRoad.deleteMany({ where: { projectId } });
            await tx.bOQItem.deleteMany({ where: { projectId } });
            await tx.task.deleteMany({ where: { projectId } });
            await tx.progressLog.deleteMany({ where: { projectId } });
            await tx.ganttTask.deleteMany({ where: { projectId } });
            await tx.contractorAssignment.deleteMany({ where: { projectId } });
            await tx.workerAssignment.deleteMany({ where: { projectId } });
            await tx.projectExpense.deleteMany({ where: { projectId } });
            await tx.projectInvestment.deleteMany({ where: { projectId } });
            await tx.shareAssignment.deleteMany({ where: { projectId } });
            await tx.shareProjectConfig.deleteMany({ where: { projectId } });
            await tx.projectDocument.deleteMany({ where: { projectId } });
            await tx.projectSite.deleteMany({ where: { projectId } });
            await tx.projectDesignRecord.deleteMany({ where: { projectId } });
            await tx.project.delete({ where: { id: projectId } });
        }, { maxWait: 15000, timeout: 60000 });
        res.json({ success: true, message: "Project deleted" });
    }
    catch (err) {
        console.error("Project delete failed", err);
        res.status(400).json({ error: `Could not delete project: ${err.message}` });
    }
});
// GET /api/projects/:id/boq
router.get("/:id/boq", auth_1.authenticate, async (req, res) => {
    try {
        const projectId = req.params.id;
        const items = await prisma_1.prisma.bOQItem.findMany({ where: { projectId } });
        res.json({ success: true, data: items });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
// POST /api/projects/:id/boq
router.post("/:id/boq", auth_1.authenticate, async (req, res) => {
    try {
        const validationError = validateBOQ(req.body);
        if (validationError)
            return res.status(400).json({ error: validationError });
        const projectId = req.params.id;
        const item = await prisma_1.prisma.bOQItem.create({
            data: { ...normalizeBOQData(req.body), projectId },
        });
        res.status(201).json({ success: true, data: item });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
// GET /api/projects/:id/tasks
router.get("/:id/tasks", auth_1.authenticate, async (req, res) => {
    try {
        const projectId = req.params.id;
        const tasks = await prisma_1.prisma.task.findMany({
            where: { projectId },
            include: { assignedTo: { select: { id: true, name: true } } },
        });
        res.json({ success: true, data: tasks });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
// GET /api/projects/:id/progress
router.get("/:id/progress", auth_1.authenticate, async (req, res) => {
    try {
        const projectId = req.params.id;
        const logs = await prisma_1.prisma.progressLog.findMany({
            where: { projectId },
            orderBy: { logDate: "desc" },
        });
        res.json({ success: true, data: logs });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
// POST /api/projects/:id/progress
router.post("/:id/progress", auth_1.authenticate, async (req, res) => {
    try {
        const validationError = validateProgress(req.body);
        if (validationError)
            return res.status(400).json({ error: validationError });
        const projectId = req.params.id;
        const log = await prisma_1.prisma.progressLog.create({ data: { ...req.body, projectId } });
        res.status(201).json({ success: true, data: log });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
// PUT /api/projects/boq/:itemId
router.put("/boq/:itemId", auth_1.authenticate, async (req, res) => {
    try {
        const validationError = validateBOQ(req.body);
        if (validationError)
            return res.status(400).json({ error: validationError });
        const itemId = req.params.itemId;
        const existing = await prisma_1.prisma.bOQItem.findUnique({ where: { id: itemId } });
        if (!existing)
            return res.status(404).json({ error: "BOQ item not found" });
        const item = await prisma_1.prisma.bOQItem.update({ where: { id: itemId }, data: normalizeBOQData(req.body, existing) });
        res.json({ success: true, data: item });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
// DELETE /api/projects/:id/progress/:logId
router.delete("/:id/progress/:logId", auth_1.authenticate, async (req, res) => {
    try {
        const logId = req.params.logId;
        await prisma_1.prisma.progressLog.delete({ where: { id: logId } });
        res.json({ success: true });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
// DELETE /api/projects/boq/:itemId
router.delete("/boq/:itemId", auth_1.authenticate, async (req, res) => {
    try {
        const itemId = req.params.itemId;
        await prisma_1.prisma.bOQItem.delete({ where: { id: itemId } });
        res.json({ success: true, message: "BOQ item deleted" });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
// POST /api/projects/:id/tasks
router.post("/:id/tasks", auth_1.authenticate, async (req, res) => {
    try {
        const validationError = validateTask(req.body);
        if (validationError)
            return res.status(400).json({ error: validationError });
        const projectId = req.params.id;
        const task = await prisma_1.prisma.task.create({ data: { ...req.body, projectId } });
        res.status(201).json({ success: true, data: task });
    }
    catch (err) {
        res.status(400).json({ error: err.message });
    }
});
// PATCH /api/projects/:id/tasks/:taskId
router.patch("/:id/tasks/:taskId", auth_1.authenticate, async (req, res) => {
    try {
        const validationError = validateTask(req.body);
        if (validationError)
            return res.status(400).json({ error: validationError });
        const taskId = req.params.taskId;
        const task = await prisma_1.prisma.task.update({ where: { id: taskId }, data: req.body });
        res.json({ success: true, data: task });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
// DELETE /api/projects/:id/tasks/:taskId
router.delete("/:id/tasks/:taskId", auth_1.authenticate, async (req, res) => {
    try {
        const taskId = req.params.taskId;
        await prisma_1.prisma.task.delete({ where: { id: taskId } });
        res.json({ success: true, message: "Task deleted" });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
// PUT /api/projects/quotations/:id
router.put("/quotations/:id", auth_1.authenticate, async (req, res) => {
    try {
        const quotationId = req.params.id;
        const quotation = await prisma_1.prisma.quotation.update({ where: { id: quotationId }, data: req.body });
        res.json({ success: true, data: quotation });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
// DELETE /api/projects/quotations/:id
router.delete("/quotations/:id", auth_1.authenticate, async (req, res) => {
    try {
        const quotationId = req.params.id;
        await prisma_1.prisma.$transaction([
            prisma_1.prisma.quotationItem.deleteMany({ where: { quotationId } }),
            prisma_1.prisma.quotation.delete({ where: { id: quotationId } }),
        ]);
        res.json({ success: true, message: "Quotation deleted" });
    }
    catch (err) {
        res.status(400).json({ error: err.message });
    }
});
// GET /api/projects/quotations
router.get("/quotations/all", auth_1.authenticate, async (_req, res) => {
    try {
        const quotations = await prisma_1.prisma.quotation.findMany({
            include: { project: { select: { name: true } }, items: true },
            orderBy: { createdAt: "desc" },
        });
        res.json({ success: true, data: quotations });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
// POST /api/projects/quotations
router.post("/quotations", auth_1.authenticate, async (_req, res) => {
    try {
        const validationError = validateQuotation(_req.body);
        if (validationError)
            return res.status(400).json({ error: validationError });
        const quotationNo = `QT-${Date.now()}`;
        const { items, ...rest } = _req.body;
        const quotation = await prisma_1.prisma.quotation.create({
            data: { ...rest, quotationNo, items: items ? { create: normalizeQuotationItems(items) } : undefined },
            include: { items: true },
        });
        res.status(201).json({ success: true, data: quotation });
    }
    catch (err) {
        res.status(400).json({ error: err.message });
    }
});
// GET /api/projects/work-orders
router.get("/work-orders/all", auth_1.authenticate, async (_req, res) => {
    try {
        const workOrders = await prisma_1.prisma.workOrder.findMany({
            include: {
                project: { select: { name: true } },
                contractor: { select: { name: true } },
            },
            orderBy: { createdAt: "desc" },
        });
        res.json({ success: true, data: workOrders });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
// POST /api/projects/work-orders
router.post("/work-orders", auth_1.authenticate, async (req, res) => {
    try {
        const validationError = validateWorkOrder(req.body);
        if (validationError)
            return res.status(400).json({ error: validationError });
        const workOrderNo = `WO-${Date.now()}`;
        const workOrder = await prisma_1.prisma.workOrder.create({
            data: {
                ...req.body,
                workOrderNo,
                amount: Number(req.body.amount || 0),
                startDate: req.body.startDate ? new Date(req.body.startDate) : undefined,
                endDate: req.body.endDate ? new Date(req.body.endDate) : undefined,
            },
        });
        res.status(201).json({ success: true, data: workOrder });
    }
    catch (err) {
        res.status(400).json({ error: err.message });
    }
});
// PUT /api/projects/work-orders/:id
router.put("/work-orders/:id", auth_1.authenticate, async (req, res) => {
    try {
        const validationError = validateWorkOrder(req.body);
        if (validationError)
            return res.status(400).json({ error: validationError });
        const workOrder = await prisma_1.prisma.workOrder.update({
            where: { id: req.params.id },
            data: {
                ...req.body,
                amount: Number(req.body.amount || 0),
                startDate: req.body.startDate ? new Date(req.body.startDate) : undefined,
                endDate: req.body.endDate ? new Date(req.body.endDate) : undefined,
            },
        });
        res.json({ success: true, data: workOrder });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
// DELETE /api/projects/work-orders/:id
router.delete("/work-orders/:id", auth_1.authenticate, async (req, res) => {
    try {
        const workOrderId = req.params.id;
        await prisma_1.prisma.$transaction([
            prisma_1.prisma.billingRecord.updateMany({ where: { workOrderId }, data: { workOrderId: null } }),
            prisma_1.prisma.workOrder.delete({ where: { id: workOrderId } }),
        ]);
        res.json({ success: true, message: "Work order deleted" });
    }
    catch (err) {
        res.status(400).json({ error: err.message });
    }
});
exports.default = router;
//# sourceMappingURL=project.routes.js.map