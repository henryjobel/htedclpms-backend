"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const auth_1 = require("../middleware/auth");
const prisma_1 = require("../lib/prisma");
const voucher_number_1 = require("../lib/voucher-number");
const router = (0, express_1.Router)();
function validateAsset(body, existing) {
    // Reject booleans/objects/arrays that Number() would silently coerce (true->1, []->0)
    for (const key of ["purchaseValue", "currentValue"]) {
        const v = body[key];
        if (v !== undefined && v !== null && v !== "" && typeof v !== "number" && typeof v !== "string")
            return `${key} must be a non-negative number`;
        if (typeof v === "string" && v.trim() !== "" && Number.isNaN(Number(v)))
            return `${key} must be a non-negative number`;
    }
    const purchaseValue = body.purchaseValue === undefined || body.purchaseValue === "" ? (existing?.purchaseValue ?? 0) : Number(body.purchaseValue);
    const currentValue = body.currentValue === undefined || body.currentValue === "" ? (existing?.currentValue ?? 0) : Number(body.currentValue);
    if (existing) {
        if (body.name === undefined)
            body.name = existing.name;
        if (body.category === undefined)
            body.category = existing.category;
    }
    if (!body.name || String(body.name).trim() === "")
        return "name is required";
    if (!body.category || String(body.category).trim() === "")
        return "category is required";
    if (![purchaseValue, currentValue].every((value) => Number.isFinite(value) && value >= 0))
        return "asset values must be non-negative numbers";
    if (currentValue > purchaseValue)
        return "currentValue cannot exceed purchaseValue";
    if (body.purchaseDate && Number.isNaN(new Date(String(body.purchaseDate)).getTime()))
        return "purchaseDate must be valid";
    return null;
}
function validateMaintenance(body) {
    const cost = Number(body.cost ?? 0);
    if (!body.assetId || !body.description || String(body.description).trim() === "")
        return "assetId and description are required";
    if (!Number.isFinite(cost) || cost < 0)
        return "cost must be a non-negative number";
    if (body.maintenanceDate && Number.isNaN(new Date(String(body.maintenanceDate)).getTime()))
        return "maintenanceDate must be valid";
    if (body.nextDueDate && Number.isNaN(new Date(String(body.nextDueDate)).getTime()))
        return "nextDueDate must be valid";
    return null;
}
function validateApprovalLayer(body) {
    const level = Number(body.level ?? 1);
    const minAmount = body.minAmount === undefined || body.minAmount === "" ? undefined : Number(body.minAmount);
    const maxAmount = body.maxAmount === undefined || body.maxAmount === "" ? undefined : Number(body.maxAmount);
    if (!body.module || !body.roleName || String(body.roleName).trim() === "")
        return "module and roleName are required";
    if (!Number.isInteger(level) || level < 1)
        return "level must be a positive whole number";
    if (minAmount !== undefined && (!Number.isFinite(minAmount) || minAmount < 0))
        return "minAmount must be non-negative";
    if (maxAmount !== undefined && (!Number.isFinite(maxAmount) || maxAmount < 0))
        return "maxAmount must be non-negative";
    if (minAmount !== undefined && maxAmount !== undefined && maxAmount < minAmount)
        return "maxAmount cannot be less than minAmount";
    return null;
}
async function ensureAccount(code, name, type) {
    const existing = await prisma_1.prisma.account.findUnique({ where: { code } });
    if (existing)
        return existing;
    return prisma_1.prisma.account.create({ data: { code, name, type } });
}
async function getEligibleApprovalRoles(module, amount) {
    const layers = await prisma_1.prisma.approvalLayer.findMany({
        where: { module, isActive: true },
        orderBy: { level: "asc" },
    });
    return layers
        .filter((layer) => {
        const minOk = layer.minAmount == null || amount >= layer.minAmount;
        const maxOk = layer.maxAmount == null || amount <= layer.maxAmount;
        return minOk && maxOk;
    })
        .map((layer) => layer.roleName);
}
async function logApprovalAction(params) {
    await prisma_1.prisma.approvalLog.create({ data: params });
}
const BILLING_TYPES = ["CONTRACTOR", "LABOR", "ADJUSTMENT", "PERCENTAGE"];
const BILLING_STATUSES = ["DRAFT", "SUBMITTED", "APPROVED", "PARTIAL", "PAID", "CANCELLED"];
// Once approved, the billed amount is posted as a journal voucher, so the
// record itself can no longer be edited or deleted (would desync the ledger).
const BILLING_LOCKED_STATUSES = ["APPROVED", "PARTIAL", "PAID"];
function billingError(message, status = 400) {
    return Object.assign(new Error(message), { status });
}
function billingNumber(body, key, fallback) {
    const value = body[key];
    if (value === undefined)
        return fallback;
    if (value === null || value === "" || typeof value === "boolean" || typeof value === "object") {
        throw billingError(`${key} must be a number`);
    }
    const num = Number(value);
    if (!Number.isFinite(num))
        throw billingError(`${key} must be a number`);
    return num;
}
// Whitelist + validate a billing payload (period/PERCENTAGE included).
// Status, billingNo and creator are never taken from the body: status moves
// only through PATCH /billing/:id/status (or /approve) so approval always
// runs the role check and posts the journal voucher.
async function buildBillingData(body, existing) {
    if (body.status !== undefined && String(body.status) !== (existing?.status ?? "DRAFT")
        && !(existing === undefined && String(body.status) === "SUBMITTED")) {
        throw billingError("Use PATCH /api/operations/billing/:id/status to change billing status");
    }
    const title = body.title !== undefined ? String(body.title ?? "").trim() : existing?.title;
    if (!title)
        throw billingError("title is required");
    const billingType = body.billingType !== undefined ? String(body.billingType) : existing?.billingType;
    if (!billingType || !BILLING_TYPES.includes(billingType)) {
        throw billingError(`billingType must be one of ${BILLING_TYPES.join(", ")}`);
    }
    const quantity = billingNumber(body, "quantity", existing?.quantity ?? 0);
    const unitRate = billingNumber(body, "unitRate", existing?.unitRate ?? 0);
    const previousAmount = billingNumber(body, "previousAmount", existing?.previousAmount ?? 0);
    const adjustmentAmount = billingNumber(body, "adjustmentAmount", existing?.adjustmentAmount ?? 0);
    const retentionAmount = billingNumber(body, "retentionAmount", existing?.retentionAmount ?? 0);
    const paidAmount = billingNumber(body, "paidAmount", existing?.paidAmount ?? 0);
    let percentage;
    if (body.percentage === undefined)
        percentage = existing?.percentage ?? null;
    else if (body.percentage === null || body.percentage === "")
        percentage = null;
    else
        percentage = billingNumber(body, "percentage", 0);
    for (const [key, value] of Object.entries({ quantity, unitRate, previousAmount, retentionAmount, paidAmount })) {
        if (value < 0)
            throw billingError(`${key} must be a non-negative number`);
    }
    if (percentage !== null && (percentage < 0 || percentage > 100)) {
        throw billingError("percentage must be between 0 and 100");
    }
    const computedAmount = quantity * unitRate + adjustmentAmount - retentionAmount;
    let billedAmount;
    if (body.billedAmount !== undefined) {
        billedAmount = billingNumber(body, "billedAmount", 0);
    }
    else if (!existing) {
        billedAmount = computedAmount;
    }
    else if (["quantity", "unitRate", "adjustmentAmount", "retentionAmount"].some((k) => body[k] !== undefined) && computedAmount > 0) {
        // Rate/quantity edited without an explicit billed amount: recompute
        // instead of keeping the stale total. (computed 0 keeps the old total,
        // so echoing back a period bill's zero quantity cannot wipe it.)
        billedAmount = computedAmount;
    }
    else {
        billedAmount = existing.billedAmount;
    }
    if (billedAmount < 0)
        throw billingError("billedAmount must be a non-negative number");
    if (paidAmount > billedAmount)
        throw billingError("Paid amount cannot exceed billed amount");
    const billingDate = body.billingDate !== undefined
        ? (body.billingDate ? new Date(String(body.billingDate)) : existing?.billingDate ?? new Date())
        : existing?.billingDate ?? new Date();
    if (Number.isNaN(billingDate.getTime()))
        throw billingError("billingDate must be valid");
    const dueDate = body.dueDate !== undefined
        ? (body.dueDate ? new Date(String(body.dueDate)) : null)
        : existing?.dueDate ?? null;
    if (dueDate && Number.isNaN(dueDate.getTime()))
        throw billingError("dueDate must be valid");
    if (dueDate && dueDate < billingDate)
        throw billingError("dueDate cannot be before billingDate");
    const data = {
        title,
        billingType,
        quantity,
        unitRate,
        percentage,
        previousAmount,
        adjustmentAmount,
        retentionAmount,
        billedAmount,
        paidAmount,
        dueAmount: billedAmount - paidAmount,
        billingDate,
        dueDate,
    };
    for (const key of ["vendorName", "customerName", "unitReference", "remarks"]) {
        if (body[key] !== undefined)
            data[key] = body[key] ? String(body[key]) : null;
    }
    // Foreign keys: empty string clears the link; a supplied id must exist.
    const fkChecks = [
        ["projectId", () => prisma_1.prisma.project.findUnique({ where: { id: String(body.projectId) }, select: { id: true } }), "Project"],
        ["contractorId", () => prisma_1.prisma.contractor.findUnique({ where: { id: String(body.contractorId) }, select: { id: true } }), "Contractor"],
        ["workerId", () => prisma_1.prisma.worker.findUnique({ where: { id: String(body.workerId) }, select: { id: true } }), "Worker"],
        ["workOrderId", () => prisma_1.prisma.workOrder.findUnique({ where: { id: String(body.workOrderId) }, select: { id: true } }), "Work order"],
    ];
    for (const [key, lookup, label] of fkChecks) {
        if (body[key] === undefined)
            continue;
        if (!body[key]) {
            data[key] = null;
            continue;
        }
        if (!(await lookup()))
            throw billingError(`${label} not found`);
        data[key] = String(body[key]);
    }
    return data;
}
// GET /api/operations/billing
router.get("/billing", auth_1.authenticate, async (_req, res) => {
    try {
        const rows = await prisma_1.prisma.billingRecord.findMany({
            include: {
                project: { select: { name: true } },
                contractor: { select: { name: true } },
                worker: { select: { name: true } },
                workOrder: { select: { workOrderNo: true, title: true } },
                createdBy: { select: { name: true } },
            },
            orderBy: { billingDate: "desc" },
        });
        res.json({ success: true, data: rows });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
// POST /api/operations/billing
router.post("/billing", auth_1.authenticate, async (req, res) => {
    try {
        const data = await buildBillingData(req.body);
        const billing = await prisma_1.prisma.billingRecord.create({
            data: {
                ...data,
                billingNo: `BR-${Date.now()}`,
                status: req.body.status === "SUBMITTED" ? "SUBMITTED" : "DRAFT",
                createdById: req.user?.id,
            },
            include: { project: { select: { name: true } } },
        });
        res.status(201).json({ success: true, data: billing });
    }
    catch (err) {
        res.status(err.status ?? 400).json({ error: err.message });
    }
});
// PUT|PATCH /api/operations/billing/:id — edit a draft/submitted bill
// (period billing included). Approved/partial/paid bills are locked.
async function updateBilling(req, res) {
    try {
        const existing = await prisma_1.prisma.billingRecord.findUnique({ where: { id: req.params.id } });
        if (!existing)
            return res.status(404).json({ error: "Billing record not found" });
        if (BILLING_LOCKED_STATUSES.includes(existing.status)) {
            return res.status(409).json({ error: `${existing.status} billing record cannot be edited` });
        }
        const data = await buildBillingData(req.body, existing);
        const billing = await prisma_1.prisma.billingRecord.update({
            where: { id: existing.id },
            data: data,
            include: {
                project: { select: { name: true } },
                contractor: { select: { name: true } },
                worker: { select: { name: true } },
                workOrder: { select: { workOrderNo: true, title: true } },
            },
        });
        res.json({ success: true, data: billing });
    }
    catch (err) {
        res.status(err.status ?? 400).json({ error: err.message });
    }
}
router.put("/billing/:id", auth_1.authenticate, updateBilling);
router.patch("/billing/:id", auth_1.authenticate, updateBilling);
// PATCH /api/operations/billing/:id/status and
// POST|PATCH /api/operations/billing/:id/approve (approve alias).
async function updateBillingStatus(req, res) {
    try {
        const item = await prisma_1.prisma.billingRecord.findUnique({ where: { id: req.params.id } });
        if (!item)
            return res.status(404).json({ error: "Billing record not found" });
        const billedAmount = item.billedAmount;
        let paidAmount = req.body.paidAmount !== undefined
            ? billingNumber(req.body, "paidAmount", item.paidAmount)
            : item.paidAmount;
        if (paidAmount < 0)
            throw billingError("paidAmount must be a non-negative number");
        if (paidAmount > billedAmount)
            throw billingError("Paid amount cannot exceed billed amount");
        let status = req.body.status !== undefined && req.body.status !== ""
            ? String(req.body.status).toUpperCase()
            : (paidAmount >= billedAmount && billedAmount > 0 ? "PAID" : paidAmount > 0 ? "PARTIAL" : item.status);
        if (!BILLING_STATUSES.includes(status)) {
            throw billingError(`status must be one of ${BILLING_STATUSES.join(", ")}`);
        }
        if (status === "PAID") {
            if (req.body.paidAmount === undefined)
                paidAmount = billedAmount;
            else if (paidAmount < billedAmount)
                throw billingError("Paid amount must equal billed amount to mark PAID (use PARTIAL for part payment)");
        }
        if (status === "PARTIAL" && !(paidAmount > 0 && paidAmount < billedAmount)) {
            throw billingError("PARTIAL requires a paid amount greater than zero and less than the billed amount");
        }
        if (status === "APPROVED" && !["DRAFT", "SUBMITTED", "APPROVED"].includes(item.status)) {
            throw billingError(`Cannot approve a ${item.status} billing record`, 409);
        }
        if (["DRAFT", "SUBMITTED"].includes(status) && !["DRAFT", "SUBMITTED"].includes(item.status)) {
            throw billingError(`Cannot move a ${item.status} billing record back to ${status}`, 409);
        }
        if (status === "CANCELLED" && BILLING_LOCKED_STATUSES.includes(item.status)) {
            throw billingError(`${item.status} billing record cannot be cancelled`, 409);
        }
        if (["PARTIAL", "PAID"].includes(status) && item.status === "CANCELLED") {
            throw billingError("Cancelled billing record cannot be paid", 409);
        }
        if (status === "APPROVED" && item.status !== "APPROVED") {
            const eligibleRoles = await getEligibleApprovalRoles("BILLING", billedAmount);
            if (eligibleRoles.length > 0 && !eligibleRoles.includes(req.user.role)) {
                return res.status(403).json({ error: "Your role is not allowed to approve this billing record" });
            }
        }
        // Prepare approval voucher pieces before the transaction.
        let approvalVoucher = null;
        if (status === "APPROVED") {
            const existingVoucher = await prisma_1.prisma.voucher.findFirst({
                where: { description: `Billing approval ${item.billingNo}` },
                select: { id: true },
            });
            if (!existingVoucher) {
                const expenseAccount = await ensureAccount("5000", "Project Billing Expense", "EXPENSE");
                const payableAccount = await ensureAccount("2100", "Billing Payable", "LIABILITY");
                approvalVoucher = {
                    voucherNo: await (0, voucher_number_1.generateVoucherNo)("JOURNAL"),
                    expenseAccountId: expenseAccount.id,
                    payableAccountId: payableAccount.id,
                };
            }
        }
        const updated = await prisma_1.prisma.$transaction(async (tx) => {
            const row = await tx.billingRecord.update({
                where: { id: item.id },
                data: { status: status, paidAmount, dueAmount: billedAmount - paidAmount },
                include: { project: { select: { name: true } } },
            });
            if (approvalVoucher) {
                await tx.voucher.create({
                    data: {
                        voucherNo: approvalVoucher.voucherNo,
                        type: "JOURNAL",
                        projectId: row.projectId,
                        amount: row.billedAmount,
                        description: `Billing approval ${row.billingNo}`,
                        status: "approved",
                        userId: req.user.id,
                        ledgerEntries: {
                            create: [
                                {
                                    accountId: approvalVoucher.expenseAccountId,
                                    projectId: row.projectId,
                                    debit: row.billedAmount,
                                    credit: 0,
                                    description: `Expense for ${row.billingNo}`,
                                },
                                {
                                    accountId: approvalVoucher.payableAccountId,
                                    projectId: row.projectId,
                                    debit: 0,
                                    credit: row.billedAmount,
                                    description: `Payable for ${row.billingNo}`,
                                },
                            ],
                        },
                    },
                });
            }
            await tx.approvalLog.create({
                data: {
                    module: "BILLING",
                    entityType: "BillingRecord",
                    entityId: row.id,
                    action: status === "APPROVED" ? "APPROVE" : "STATUS_CHANGE",
                    status,
                    actedById: req.user.id,
                    amount: row.billedAmount,
                    remarks: req.body.remarks,
                },
            });
            return row;
        });
        res.json({ success: true, data: updated });
    }
    catch (err) {
        res.status(err.status ?? 400).json({ error: err.message });
    }
}
router.patch("/billing/:id/status", auth_1.authenticate, updateBillingStatus);
router.post("/billing/:id/approve", auth_1.authenticate, (req, res) => {
    req.body = { ...(req.body ?? {}), status: "APPROVED" };
    return updateBillingStatus(req, res);
});
router.patch("/billing/:id/approve", auth_1.authenticate, (req, res) => {
    req.body = { ...(req.body ?? {}), status: "APPROVED" };
    return updateBillingStatus(req, res);
});
// DELETE /api/operations/billing/:id — draft/submitted/cancelled only;
// an approved bill has a posted journal voucher and must not vanish.
router.delete("/billing/:id", auth_1.authenticate, async (req, res) => {
    try {
        const existing = await prisma_1.prisma.billingRecord.findUnique({ where: { id: req.params.id } });
        if (!existing)
            return res.status(404).json({ error: "Billing record not found" });
        if (BILLING_LOCKED_STATUSES.includes(existing.status)) {
            return res.status(409).json({ error: `${existing.status} billing record cannot be deleted` });
        }
        await prisma_1.prisma.billingRecord.delete({ where: { id: existing.id } });
        res.json({ success: true, message: "Billing record deleted" });
    }
    catch (err) {
        res.status(err.status ?? 400).json({ error: err.message });
    }
});
// GET /api/operations/assets
router.get("/assets", auth_1.authenticate, async (_req, res) => {
    try {
        const rows = await prisma_1.prisma.assetItem.findMany({
            include: { project: { select: { name: true } } },
            orderBy: { createdAt: "desc" },
        });
        res.json({ success: true, data: rows });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
// POST /api/operations/assets
router.post("/assets", auth_1.authenticate, async (req, res) => {
    try {
        const validationError = validateAsset(req.body);
        if (validationError)
            return res.status(400).json({ error: validationError });
        const { name, category, status, location, projectId, serialNo, remarks } = req.body;
        const asset = await prisma_1.prisma.assetItem.create({
            data: {
                name, category, status, location, projectId: projectId || undefined, serialNo, remarks,
                assetCode: `AST-${Date.now()}`,
                purchaseDate: req.body.purchaseDate ? new Date(req.body.purchaseDate) : undefined,
                purchaseValue: Number(req.body.purchaseValue || 0),
                currentValue: Number(req.body.currentValue || 0),
            },
        });
        res.status(201).json({ success: true, data: asset });
    }
    catch (err) {
        res.status(400).json({ error: err.message });
    }
});
// PUT /api/operations/assets/:id
router.put("/assets/:id", auth_1.authenticate, async (req, res) => {
    try {
        const existing = await prisma_1.prisma.assetItem.findUnique({ where: { id: req.params.id }, select: { purchaseValue: true, currentValue: true, name: true, category: true } });
        if (!existing)
            return res.status(404).json({ error: "Asset not found" });
        const validationError = validateAsset(req.body, existing);
        if (validationError)
            return res.status(400).json({ error: validationError });
        const { name, category, status, location, projectId, serialNo, remarks } = req.body;
        const asset = await prisma_1.prisma.assetItem.update({
            where: { id: req.params.id },
            data: {
                name, category, status, location, projectId: projectId || undefined, serialNo, remarks,
                purchaseDate: req.body.purchaseDate ? new Date(req.body.purchaseDate) : undefined,
                purchaseValue: req.body.purchaseValue === undefined || req.body.purchaseValue === "" ? existing.purchaseValue : Number(req.body.purchaseValue),
                currentValue: req.body.currentValue === undefined || req.body.currentValue === "" ? existing.currentValue : Number(req.body.currentValue),
            },
        });
        res.json({ success: true, data: asset });
    }
    catch (err) {
        res.status(400).json({ error: err.message });
    }
});
// DELETE /api/operations/assets/:id
router.delete("/assets/:id", auth_1.authenticate, async (req, res) => {
    try {
        const assetId = req.params.id;
        await prisma_1.prisma.$transaction([
            prisma_1.prisma.assetMaintenanceLog.deleteMany({ where: { assetId } }),
            prisma_1.prisma.assetItem.delete({ where: { id: assetId } }),
        ]);
        res.json({ success: true, message: "Asset deleted" });
    }
    catch (err) {
        res.status(400).json({ error: err.message });
    }
});
// GET /api/operations/asset-maintenance
router.get("/asset-maintenance", auth_1.authenticate, async (_req, res) => {
    try {
        const rows = await prisma_1.prisma.assetMaintenanceLog.findMany({
            include: {
                asset: {
                    select: { id: true, assetCode: true, name: true, category: true },
                },
            },
            orderBy: { maintenanceDate: "desc" },
        });
        res.json({ success: true, data: rows });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
// POST /api/operations/asset-maintenance
router.post("/asset-maintenance", auth_1.authenticate, async (req, res) => {
    try {
        const validationError = validateMaintenance(req.body);
        if (validationError)
            return res.status(400).json({ error: validationError });
        const row = await prisma_1.prisma.assetMaintenanceLog.create({
            data: {
                ...req.body,
                maintenanceDate: req.body.maintenanceDate ? new Date(req.body.maintenanceDate) : new Date(),
                nextDueDate: req.body.nextDueDate ? new Date(req.body.nextDueDate) : undefined,
                cost: Number(req.body.cost || 0),
            },
        });
        res.status(201).json({ success: true, data: row });
    }
    catch (err) {
        res.status(400).json({ error: err.message });
    }
});
// PUT /api/operations/asset-maintenance/:id
router.put("/asset-maintenance/:id", auth_1.authenticate, async (req, res) => {
    try {
        const validationError = validateMaintenance(req.body);
        if (validationError)
            return res.status(400).json({ error: validationError });
        const row = await prisma_1.prisma.assetMaintenanceLog.update({
            where: { id: req.params.id },
            data: {
                ...req.body,
                maintenanceDate: req.body.maintenanceDate ? new Date(req.body.maintenanceDate) : undefined,
                nextDueDate: req.body.nextDueDate ? new Date(req.body.nextDueDate) : undefined,
                cost: Number(req.body.cost || 0),
            },
        });
        res.json({ success: true, data: row });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
// DELETE /api/operations/asset-maintenance/:id
router.delete("/asset-maintenance/:id", auth_1.authenticate, async (req, res) => {
    try {
        await prisma_1.prisma.assetMaintenanceLog.delete({ where: { id: req.params.id } });
        res.json({ success: true, message: "Maintenance log deleted" });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
// GET /api/operations/assets/depreciation-summary
router.get("/assets/depreciation-summary", auth_1.authenticate, async (_req, res) => {
    try {
        const assets = await prisma_1.prisma.assetItem.findMany();
        const totalPurchaseValue = assets.reduce((sum, item) => sum + item.purchaseValue, 0);
        const totalCurrentValue = assets.reduce((sum, item) => sum + item.currentValue, 0);
        const rows = assets.map((asset) => ({
            id: asset.id,
            assetCode: asset.assetCode,
            name: asset.name,
            purchaseValue: asset.purchaseValue,
            currentValue: asset.currentValue,
            depreciation: asset.purchaseValue - asset.currentValue,
            depreciationRate: asset.purchaseValue > 0 ? ((asset.purchaseValue - asset.currentValue) / asset.purchaseValue) * 100 : 0,
        }));
        res.json({
            success: true,
            data: {
                totalPurchaseValue,
                totalCurrentValue,
                totalDepreciation: totalPurchaseValue - totalCurrentValue,
                rows,
            },
        });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
// GET /api/operations/approval-layers
router.get("/approval-layers", auth_1.authenticate, async (_req, res) => {
    try {
        const rows = await prisma_1.prisma.approvalLayer.findMany({
            orderBy: [{ module: "asc" }, { level: "asc" }],
        });
        res.json({ success: true, data: rows });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
// POST /api/operations/approval-layers
router.post("/approval-layers", auth_1.authenticate, async (req, res) => {
    try {
        const validationError = validateApprovalLayer(req.body);
        if (validationError)
            return res.status(400).json({ error: validationError });
        const row = await prisma_1.prisma.approvalLayer.create({
            data: {
                ...req.body,
                level: Number(req.body.level || 1),
                minAmount: req.body.minAmount !== undefined ? Number(req.body.minAmount) : undefined,
                maxAmount: req.body.maxAmount !== undefined ? Number(req.body.maxAmount) : undefined,
            },
        });
        res.status(201).json({ success: true, data: row });
    }
    catch (err) {
        res.status(400).json({ error: err.message });
    }
});
// PUT /api/operations/approval-layers/:id
router.put("/approval-layers/:id", auth_1.authenticate, async (req, res) => {
    try {
        const validationError = validateApprovalLayer(req.body);
        if (validationError)
            return res.status(400).json({ error: validationError });
        const row = await prisma_1.prisma.approvalLayer.update({
            where: { id: req.params.id },
            data: {
                ...req.body,
                level: Number(req.body.level || 1),
                minAmount: req.body.minAmount !== undefined ? Number(req.body.minAmount) : undefined,
                maxAmount: req.body.maxAmount !== undefined ? Number(req.body.maxAmount) : undefined,
            },
        });
        res.json({ success: true, data: row });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
// DELETE /api/operations/approval-layers/:id
router.delete("/approval-layers/:id", auth_1.authenticate, async (req, res) => {
    try {
        await prisma_1.prisma.approvalLayer.delete({ where: { id: req.params.id } });
        res.json({ success: true, message: "Approval layer deleted" });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
exports.default = router;
//# sourceMappingURL=operations.routes.js.map