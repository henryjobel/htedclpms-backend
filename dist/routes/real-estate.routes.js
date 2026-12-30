"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
// @ts-nocheck
const express_1 = require("express");
const prisma_1 = require("../lib/prisma");
const auth_1 = require("../middleware/auth");
const real_estate_validation_1 = require("../lib/real-estate-validation");
const installment_receipts_1 = require("../lib/installment-receipts");
const unit_summary_1 = require("../lib/unit-summary");
const khadeza_a4_seed_1 = require("../lib/khadeza-a4-seed");
const router = (0, express_1.Router)();
function getAgingBucket(daysOverdue) {
    if (daysOverdue <= 0)
        return "Current";
    if (daysOverdue <= 30)
        return "1-30 Days";
    if (daysOverdue <= 60)
        return "31-60 Days";
    if (daysOverdue <= 90)
        return "61-90 Days";
    return "90+ Days";
}
// GET /api/real-estate/summary
router.get("/summary", auth_1.authenticate, async (_req, res) => {
    try {
        const [units, bookings, sales] = await Promise.all([
            prisma_1.prisma.propertyUnit.findMany(),
            prisma_1.prisma.propertyBooking.findMany(),
            prisma_1.prisma.propertySale.findMany(),
        ]);
        const liveSales = sales.filter((x) => x.status !== "CANCELLED");
        const eff = units.map((u) => (0, unit_summary_1.summarizeUnit)(u, sales, bookings).effectiveStatus);
        const totalSales = liveSales.reduce((sum, item) => sum + item.saleAmount, 0);
        const totalCollected = liveSales.reduce((sum, item) => sum + item.paidAmount, 0);
        const totalDue = liveSales.reduce((sum, item) => sum + item.dueAmount, 0);
        res.json({
            success: true,
            data: {
                totalUnits: units.length,
                availableUnits: eff.filter((x) => x === "AVAILABLE").length,
                bookedUnits: eff.filter((x) => x === "BOOKED").length,
                soldUnits: eff.filter((x) => x === "SOLD" || x === "HANDED_OVER").length,
                totalBookings: bookings.length,
                totalSales,
                totalCollected,
                totalDue,
            },
        });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
// GET /api/real-estate/collection-report
router.get("/collection-report", auth_1.authenticate, async (_req, res) => {
    try {
        const sales = await prisma_1.prisma.propertySale.findMany({
            include: {
                project: { select: { name: true } },
                unit: { select: { unitNo: true, type: true } },
            },
            orderBy: { saleDate: "desc" },
        });
        const monthlyCollectionsMap = new Map();
        const projectSummaryMap = new Map();
        for (const sale of sales) {
            const period = new Date(sale.saleDate).toISOString().slice(0, 7);
            const monthly = monthlyCollectionsMap.get(period) ?? { period, collected: 0, sales: 0, due: 0 };
            monthly.collected += sale.paidAmount;
            monthly.sales += sale.saleAmount;
            monthly.due += sale.dueAmount;
            monthlyCollectionsMap.set(period, monthly);
            const projectSummary = projectSummaryMap.get(sale.projectId) ?? {
                projectId: sale.projectId,
                projectName: sale.project.name,
                totalSales: 0,
                collected: 0,
                due: 0,
                units: 0,
            };
            projectSummary.totalSales += sale.saleAmount;
            projectSummary.collected += sale.paidAmount;
            projectSummary.due += sale.dueAmount;
            projectSummary.units += 1;
            projectSummaryMap.set(sale.projectId, projectSummary);
        }
        res.json({
            success: true,
            data: {
                totals: {
                    totalSales: sales.reduce((sum, item) => sum + item.saleAmount, 0),
                    totalCollected: sales.reduce((sum, item) => sum + item.paidAmount, 0),
                    totalDue: sales.reduce((sum, item) => sum + item.dueAmount, 0),
                    fullyPaid: sales.filter((item) => item.status === "PAID").length,
                    partial: sales.filter((item) => item.status === "PARTIAL").length,
                    due: sales.filter((item) => item.status === "DUE").length,
                },
                monthlyCollections: Array.from(monthlyCollectionsMap.values()).sort((a, b) => a.period.localeCompare(b.period)),
                projects: Array.from(projectSummaryMap.values()).sort((a, b) => b.collected - a.collected),
                sales,
            },
        });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
// GET /api/real-estate/aging-report
router.get("/aging-report", auth_1.authenticate, async (_req, res) => {
    try {
        const now = new Date();
        const sales = await prisma_1.prisma.propertySale.findMany({
            where: { dueAmount: { gt: 0 } },
            include: {
                project: { select: { name: true } },
                unit: { select: { unitNo: true, type: true } },
            },
            orderBy: { saleDate: "asc" },
        });
        const bucketMap = new Map([
            ["Current", 0],
            ["1-30 Days", 0],
            ["31-60 Days", 0],
            ["61-90 Days", 0],
            ["90+ Days", 0],
        ]);
        const rows = sales.map((sale) => {
            const saleDate = new Date(sale.saleDate);
            const daysOverdue = Math.max(0, Math.floor((now.getTime() - saleDate.getTime()) / (1000 * 60 * 60 * 24)));
            const agingBucket = getAgingBucket(daysOverdue);
            bucketMap.set(agingBucket, (bucketMap.get(agingBucket) ?? 0) + sale.dueAmount);
            return {
                id: sale.id,
                saleNo: sale.saleNo,
                customerName: sale.customerName,
                projectName: sale.project.name,
                unitNo: sale.unit.unitNo,
                unitType: sale.unit.type,
                saleDate: sale.saleDate,
                saleAmount: sale.saleAmount,
                paidAmount: sale.paidAmount,
                dueAmount: sale.dueAmount,
                daysOverdue,
                agingBucket,
            };
        });
        res.json({
            success: true,
            data: {
                totalDue: rows.reduce((sum, item) => sum + item.dueAmount, 0),
                overdueAccounts: rows.length,
                buckets: Array.from(bucketMap.entries()).map(([bucket, amount]) => ({ bucket, amount })),
                rows,
            },
        });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
// GET /api/real-estate/blocks
router.get("/blocks", auth_1.authenticate, async (_req, res) => {
    try {
        const blocks = await prisma_1.prisma.propertyBlock.findMany({
            include: { project: { select: { name: true } } },
            orderBy: { createdAt: "desc" },
        });
        res.json({ success: true, data: blocks });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
router.post("/blocks", auth_1.authenticate, async (req, res) => {
    try {
        const block = await prisma_1.prisma.propertyBlock.create({ data: req.body });
        res.status(201).json({ success: true, data: block });
    }
    catch (err) {
        res.status(400).json({ error: err.message });
    }
});
router.put("/blocks/:id", auth_1.authenticate, async (req, res) => {
    try {
        const block = await prisma_1.prisma.propertyBlock.update({
            where: { id: req.params.id },
            data: req.body,
        });
        res.json({ success: true, data: block });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
router.delete("/blocks/:id", auth_1.authenticate, async (req, res) => {
    try {
        const blockId = req.params.id;
        await prisma_1.prisma.$transaction([
            prisma_1.prisma.propertyUnit.updateMany({ where: { blockId }, data: { blockId: null } }),
            prisma_1.prisma.propertyBlock.delete({ where: { id: blockId } }),
        ]);
        res.json({ success: true, message: "Block deleted" });
    }
    catch (err) {
        res.status(400).json({ error: err.message });
    }
});
// GET /api/real-estate/roads
router.get("/roads", auth_1.authenticate, async (_req, res) => {
    try {
        const roads = await prisma_1.prisma.propertyRoad.findMany({
            include: { project: { select: { name: true } } },
            orderBy: { createdAt: "desc" },
        });
        res.json({ success: true, data: roads });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
router.post("/roads", auth_1.authenticate, async (req, res) => {
    try {
        const road = await prisma_1.prisma.propertyRoad.create({ data: req.body });
        res.status(201).json({ success: true, data: road });
    }
    catch (err) {
        res.status(400).json({ error: err.message });
    }
});
router.put("/roads/:id", auth_1.authenticate, async (req, res) => {
    try {
        const road = await prisma_1.prisma.propertyRoad.update({
            where: { id: req.params.id },
            data: req.body,
        });
        res.json({ success: true, data: road });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
router.delete("/roads/:id", auth_1.authenticate, async (req, res) => {
    try {
        const roadId = req.params.id;
        await prisma_1.prisma.$transaction([
            prisma_1.prisma.propertyUnit.updateMany({ where: { roadId }, data: { roadId: null } }),
            prisma_1.prisma.propertyRoad.delete({ where: { id: roadId } }),
        ]);
        res.json({ success: true, message: "Road deleted" });
    }
    catch (err) {
        res.status(400).json({ error: err.message });
    }
});
const UNIT_TYPES = ["FLAT", "LAND", "SHOP", "OFFICE"];
const UNIT_STATUSES = ["AVAILABLE", "BOOKED", "SOLD", "HANDED_OVER", "HOLD"];
const UNIT_TRANSITIONS = {
    AVAILABLE: ["BOOKED", "HOLD"],
    BOOKED: ["AVAILABLE", "SOLD"],
    SOLD: ["HANDED_OVER"],
    HANDED_OVER: ["SOLD"],
    HOLD: ["AVAILABLE"],
};
// Buyer phone fallback: sale form may leave customerPhone empty while the
// booking (or a prior installment plan for same buyer/unit) has it.
async function resolveCustomerPhone(tx, opts) {
    const direct = typeof opts.customerPhone === "string" ? opts.customerPhone.trim() : "";
    if (direct)
        return direct;
    if (opts.bookingId) {
        const b = await tx.propertyBooking.findUnique({ where: { id: String(opts.bookingId) }, select: { customerPhone: true } });
        if (b?.customerPhone?.trim())
            return b.customerPhone.trim();
    }
    if (opts.unitId) {
        const b = await tx.propertyBooking.findFirst({ where: { unitId: String(opts.unitId), customerPhone: { not: null } }, orderBy: { bookingDate: "desc" }, select: { customerPhone: true } });
        if (b?.customerPhone?.trim())
            return b.customerPhone.trim();
        const plan = await tx.installment.findFirst({ where: { unitId: String(opts.unitId), clientPhone: { not: null } }, orderBy: { createdAt: "desc" }, select: { clientPhone: true } });
        if (plan?.clientPhone?.trim())
            return plan.clientPhone.trim();
    }
    if (opts.customerName) {
        const b = await tx.propertyBooking.findFirst({ where: { customerName: String(opts.customerName), customerPhone: { not: null } }, orderBy: { bookingDate: "desc" }, select: { customerPhone: true } });
        if (b?.customerPhone?.trim())
            return b.customerPhone.trim();
    }
    return null;
}
// Allocate a payment delta across a sale's installment schedule:
// positive = oldest-first (partial supported), negative = reverse newest-first.
// The sale's own plan wins; a unit-only plan (created before saleId linking)
// is only a fallback, so an old buyer's plan never absorbs a new sale's money.
async function findPlanForSale(tx, sale) {
    const include = { schedule: { orderBy: { dueDate: "asc" } } };
    return (await tx.installment.findFirst({ where: { saleId: sale.id }, include, orderBy: { createdAt: "desc" } }))
        || tx.installment.findFirst({
            where: { unitId: sale.unitId, OR: [{ saleId: null }, { saleId: { isSet: false } }] },
            include, orderBy: { createdAt: "desc" },
        });
}
async function allocateToSchedule(tx, sale, delta, received = new Date(), scheduleId, carryForward, method) {
    if (!delta)
        return;
    const plan = await findPlanForSale(tx, sale);
    if (carryForward && !scheduleId)
        throw (0, real_estate_validation_1.httpError)(400, "Select an installment to carry forward");
    if (!plan && scheduleId)
        throw (0, real_estate_validation_1.httpError)(409, "Installment plan not found");
    if (!plan)
        return;
    const transfer = carryForward && scheduleId
        ? (0, installment_receipts_1.planCarryForward)(plan.schedule, scheduleId, delta, carryForward)
        : null;
    if (scheduleId) {
        const selected = plan.schedule.find((row) => row.id === scheduleId);
        if (!selected || delta > roundMoney(selected.amount - selected.paidAmount)) {
            throw (0, real_estate_validation_1.httpError)(409, "Installment changed. Refresh and check the remaining amount.");
        }
        plan.schedule = [selected];
    }
    let left = Math.abs(delta);
    const rows = delta > 0 ? plan.schedule : [...plan.schedule].reverse();
    for (const row of rows) {
        if (left <= 0)
            break;
        if (delta > 0) {
            const remaining = roundMoney(row.amount - row.paidAmount);
            if (remaining <= 0)
                continue;
            const take = Math.min(remaining, left);
            left = roundMoney(left - take);
            const newPaid = roundMoney(row.paidAmount + take);
            await tx.installmentSchedule.update({ where: { id: row.id },
                data: { ...transfer?.source, paidAmount: newPaid, ...(0, installment_receipts_1.changeReceipts)(row, take, received, method),
                    status: transfer || newPaid >= row.amount ? "paid" : "partial" } });
            if (transfer) {
                await tx.installmentSchedule.update({ where: { id: transfer.targetId }, data: transfer.target });
            }
        }
        else {
            if (row.paidAmount <= 0)
                continue;
            const take = Math.min(row.paidAmount, left);
            left -= take;
            const newPaid = row.paidAmount - take;
            await tx.installmentSchedule.update({ where: { id: row.id },
                data: { paidAmount: newPaid, ...(0, installment_receipts_1.changeReceipts)(row, -take, received), status: newPaid >= row.amount ? "paid" : newPaid > 0 ? "partial" : "unpaid" } });
        }
    }
    const applied = Math.abs(delta) - left;
    const planPaid = Math.max(0, Math.min(plan.totalAmount, roundMoney(plan.paid + (delta > 0 ? applied : -applied))));
    await tx.installment.update({ where: { id: plan.id },
        data: { paid: planPaid, status: planPaid >= plan.totalAmount ? "COMPLETED" : "ACTIVE",
            ...(sale.customerPhone ? { clientPhone: sale.customerPhone } : {}),
            ...(sale.customerName ? { client: sale.customerName } : {}) } });
}
// Heal plans where Paid Amount was edited before allocation existed:
// when plan total == saleAmount - downPayment, schedule paid should equal
// paidAmount - downPayment. Allocate/reverse only the difference.
async function reconcileSchedule(tx, sale) {
    const plan = await findPlanForSale(tx, sale);
    if (!plan)
        return;
    if (Math.abs((sale.saleAmount - plan.totalAmount) - (sale.downPayment || 0)) > 0.01)
        return;
    const target = Math.max(0, Math.min(plan.totalAmount, sale.paidAmount - (sale.downPayment || 0)));
    const current = plan.schedule.reduce((a, r) => a + r.paidAmount, 0);
    if (Math.abs(target - current) > 0.01)
        await allocateToSchedule(tx, sale, target - current);
}
// Whitelist + validate a unit payload. `existing` is set on update so a
// projectId change can be checked against the target project (existence,
// block/road ownership, duplicate unitNo) instead of failing as a raw 500.
async function buildUnitData(body, existing) {
    const data = {};
    const projectId = body.projectId !== undefined ? String(body.projectId || "") : existing?.projectId;
    if (!projectId)
        throw Object.assign(new Error("projectId is required"), { status: 400 });
    const project = await prisma_1.prisma.project.findUnique({ where: { id: projectId }, select: { id: true } });
    if (!project)
        throw Object.assign(new Error("Project not found"), { status: 400 });
    data.projectId = projectId;
    if (body.unitNo !== undefined || !existing) {
        const unitNo = String(body.unitNo ?? "").trim();
        if (!unitNo)
            throw Object.assign(new Error("unitNo is required"), { status: 400 });
        data.unitNo = unitNo;
    }
    if (body.type !== undefined || !existing) {
        const type = String(body.type ?? "FLAT");
        if (!UNIT_TYPES.includes(type))
            throw Object.assign(new Error(`type must be one of ${UNIT_TYPES.join(", ")}`), { status: 400 });
        data.type = type;
    }
    if (body.status !== undefined) {
        const status = String(body.status);
        if (!UNIT_STATUSES.includes(status))
            throw Object.assign(new Error(`status must be one of ${UNIT_STATUSES.join(", ")}`), { status: 400 });
        data.status = status;
    }
    for (const key of ["size", "price"]) {
        if (body[key] !== undefined) {
            if (body[key] === null || body[key] === "") {
                data[key] = key === "size" ? null : 0;
            }
            else {
                const value = Number(body[key]);
                if (!Number.isFinite(value) || value < 0)
                    throw Object.assign(new Error(`${key} must be a non-negative number`), { status: 400 });
                data[key] = value;
            }
        }
    }
    for (const key of ["sizeUnit", "facing", "floor", "description"]) {
        if (body[key] !== undefined)
            data[key] = body[key] === null || body[key] === "" ? null : String(body[key]);
    }
    // Block/road must belong to the (possibly new) project. When the project
    // changes and no block/road is supplied, drop the old project's links
    // rather than leaving the unit pointing at another project's block/road.
    const projectChanged = existing !== undefined && projectId !== existing.projectId;
    for (const key of ["blockId", "roadId"]) {
        if (body[key] !== undefined) {
            const value = body[key] ? String(body[key]) : null;
            if (value) {
                const row = key === "blockId"
                    ? await prisma_1.prisma.propertyBlock.findUnique({ where: { id: value }, select: { projectId: true } })
                    : await prisma_1.prisma.propertyRoad.findUnique({ where: { id: value }, select: { projectId: true } });
                const label = key === "blockId" ? "Block" : "Road";
                if (!row)
                    throw Object.assign(new Error(`${label} not found`), { status: 400 });
                if (row.projectId !== projectId)
                    throw Object.assign(new Error(`${label} does not belong to the selected project`), { status: 400 });
            }
            data[key] = value;
        }
        else if (projectChanged) {
            data[key] = null;
        }
    }
    const unitNo = data.unitNo ?? undefined;
    if (unitNo !== undefined || projectChanged) {
        const clash = await prisma_1.prisma.propertyUnit.findFirst({
            where: {
                projectId,
                unitNo: unitNo ?? (await prisma_1.prisma.propertyUnit.findUnique({ where: { id: existing.id }, select: { unitNo: true } }))?.unitNo,
                ...(existing ? { id: { not: existing.id } } : {}),
            },
            select: { id: true },
        });
        if (clash)
            throw Object.assign(new Error("A unit with this unitNo already exists in the selected project"), { status: 409 });
    }
    return data;
}
// GET /api/real-estate/units
router.get("/units", auth_1.authenticate, async (req, res) => {
    try {
        const { projectId, type, status, search } = req.query;
        const where = {};
        if (projectId)
            where.projectId = projectId;
        if (type)
            where.type = type;
        // status filter applied on effectiveStatus below, not stored status
        if (search) {
            const q = String(search);
            where.OR = [
                { unitNo: { contains: q, mode: "insensitive" } },
                { sales: { some: { customerName: { contains: q, mode: "insensitive" } } } },
                { bookings: { some: { customerName: { contains: q, mode: "insensitive" } } } },
            ];
        }
        const units = await prisma_1.prisma.propertyUnit.findMany({
            where: where,
            include: {
                project: { select: { id: true, name: true } },
                block: { select: { id: true, name: true } },
                road: { select: { id: true, name: true } },
                sales: { orderBy: { createdAt: "desc" }, select: { id: true, unitId: true, status: true, customerName: true, customerPhone: true, saleAmount: true, downPayment: true, paidAmount: true, dueAmount: true, saleDate: true, createdAt: true } },
                bookings: { orderBy: { createdAt: "desc" }, select: { id: true, unitId: true, status: true, customerName: true, customerPhone: true, bookingAmount: true, bookingDate: true, createdAt: true } },
            },
            orderBy: { createdAt: "desc" },
        });
        // One canonical summary per unit: same status/buyer/prices as popup.
        let out = units.map((u) => {
            const sum = (0, unit_summary_1.summarizeUnit)(u, u.sales, u.bookings);
            return { ...u, status: sum.effectiveStatus, effectiveStatus: sum.effectiveStatus,
                storedStatus: sum.storedStatus, listPrice: sum.listPrice, salePrice: sum.salePrice,
                sale: sum.sale, booking: sum.booking, buyer: sum.buyer, payment: sum.payment,
                sales: sum.sale ? [sum.sale] : [], bookings: sum.booking ? [sum.booking] : [] };
        });
        if (status)
            out = out.filter((u) => u.effectiveStatus === String(status).toUpperCase());
        res.json({ success: true, data: out });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
// GET /api/real-estate/units/:id — flat detail: buyer, payment summary, schedule
router.get("/units/:id", auth_1.authenticate, async (req, res) => {
    try {
        const unit = await prisma_1.prisma.propertyUnit.findUnique({
            where: { id: req.params.id },
            include: {
                project: { select: { id: true, name: true } },
                block: { select: { id: true, name: true } },
                road: { select: { id: true, name: true } },
                bookings: { orderBy: { bookingDate: "desc" } },
                sales: { orderBy: { saleDate: "desc" } },
            },
        });
        if (!unit)
            return res.status(404).json({ error: "Unit not found" });
        const sum = (0, unit_summary_1.summarizeUnit)(unit, unit.sales, unit.bookings);
        const sale = sum.sale;
        const installment = sale ? await findPlanForSale(prisma_1.prisma, sale) : null;
        const now = (0, installment_receipts_1.dhakaMidnight)();
        const schedule = (installment?.schedule || []).map((r) => ({
            ...r,
            remaining: (0, real_estate_validation_1.scheduleRemaining)(r),
            overdue: (0, real_estate_validation_1.scheduleRemaining)(r) > 0 && r.dueDate < now,
            daysOverdue: r.status !== "paid" && r.dueDate < now ? (0, installment_receipts_1.overdueDays)(r.dueDate, now) : 0,
        }));
        const nextDue = schedule.find((r) => r.remaining > 0) || null;
        const lastPayment = [...schedule].filter((r) => r.paidDate).sort((a, b) => +new Date(b.paidDate) - +new Date(a.paidDate))[0] || null;
        res.json({ success: true, data: { ...unit, status: sum.effectiveStatus, effectiveStatus: sum.effectiveStatus,
                storedStatus: sum.storedStatus, listPrice: sum.listPrice, salePrice: sum.salePrice,
                sale, booking: sum.booking, buyer: sum.buyer,
                sales: sale ? [sale] : [], bookings: unit.bookings,
                installment: installment ? { ...installment, schedule } : null,
                paymentSummary: sale ? { total: sale.saleAmount, listPrice: sum.listPrice, salePrice: sum.salePrice, downPayment: sale.downPayment, paid: sale.paidAmount, due: sale.dueAmount,
                    nextDueDate: nextDue?.dueDate || null, nextDueAmount: nextDue?.remaining || 0, lastPaymentDate: lastPayment?.paidDate || null } : null } });
    }
    catch (err) {
        res.status(500).json({ error: err.message });
    }
});
// PATCH /api/real-estate/units/:id/status — validated status flow.
// BOOKED -> AVAILABLE cancels the active booking (flat free again).
router.patch("/units/:id/status", auth_1.authenticate, async (req, res) => {
    try {
        const status = String(req.body.status || "");
        if (!UNIT_STATUSES.includes(status))
            return res.status(400).json({ error: `status must be one of ${UNIT_STATUSES.join(", ")}` });
        const unit = await prisma_1.prisma.propertyUnit.findUnique({ where: { id: req.params.id } });
        if (!unit)
            return res.status(404).json({ error: "Unit not found" });
        if (unit.status !== status && !(UNIT_TRANSITIONS[unit.status] || []).includes(status))
            return res.status(400).json({ error: `Cannot move ${unit.status} -> ${status}` });
        const updated = await prisma_1.prisma.$transaction(async (tx) => {
            if (unit.status === "BOOKED" && status === "AVAILABLE")
                await tx.propertyBooking.updateMany({ where: { unitId: unit.id, status: "ACTIVE" }, data: { status: "CANCELLED" } });
            return tx.propertyUnit.update({ where: { id: unit.id }, data: { status: status } });
        });
        res.json({ success: true, data: updated });
    }
    catch (err) {
        res.status(400).json({ error: err.message });
    }
});
// GET /api/real-estate/overdue-installments — unpaid/partial installments past due date
router.get("/overdue-installments", auth_1.authenticate, async (_req, res) => {
    try {
        const now = (0, installment_receipts_1.dhakaMidnight)();
        // Heal any plan whose Paid Amount edit was never allocated to installments.
        const saleIds = (await prisma_1.prisma.installment.findMany({ where: { saleId: { not: null } }, select: { saleId: true } }))
            .map((x) => x.saleId).filter(Boolean);
        if (saleIds.length) {
            const sales = await prisma_1.prisma.propertySale.findMany({ where: { id: { in: saleIds } } });
            for (const sale of sales)
                await prisma_1.prisma.$transaction(async (tx) => reconcileSchedule(tx, sale));
        }
        const rows = await prisma_1.prisma.installmentSchedule.findMany({
            where: { dueDate: { lt: now }, status: { not: "paid" } },
            include: { installment: { include: { project: { select: { id: true, name: true } } } } },
            orderBy: { dueDate: "asc" },
        });
        const phoneBySale = new Map();
        if (saleIds.length) {
            const sales = await prisma_1.prisma.propertySale.findMany({ where: { id: { in: saleIds } }, select: { id: true, customerPhone: true, customerName: true, bookingId: true, unitId: true } });
            for (const sale of sales) {
                const phone = sale.customerPhone?.trim() || await resolveCustomerPhone(prisma_1.prisma, sale);
                if (phone) {
                    phoneBySale.set(sale.id, phone);
                    // Heal stored sale + plan so phone shows everywhere, not only overdue.
                    if (!sale.customerPhone?.trim())
                        await prisma_1.prisma.propertySale.update({ where: { id: sale.id }, data: { customerPhone: phone } });
                    await prisma_1.prisma.installment.updateMany({ where: { saleId: sale.id, OR: [{ clientPhone: null }, { clientPhone: "" }] }, data: { clientPhone: phone } });
                }
            }
        }
        const data = rows.filter((r) => r.amount > r.paidAmount).map((r) => ({
            scheduleId: r.id, installmentId: r.installmentId, buyer: r.installment.client,
            phone: r.installment.clientPhone || (r.installment.saleId ? phoneBySale.get(r.installment.saleId) : undefined) || null,
            project: r.installment.project?.name || null, flat: r.installment.unit, dueDate: r.dueDate,
            amount: r.amount, paidAmount: r.paidAmount, remaining: r.amount - r.paidAmount,
            daysOverdue: (0, installment_receipts_1.overdueDays)(r.dueDate, now),
        }));
        res.json({ success: true, data, totalRemaining: data.reduce((a, r) => a + r.remaining, 0) });
    }
    catch (err) {
        res.status(500).json({ error: err.message });
    }
});
router.post("/units", auth_1.authenticate, async (req, res) => {
    try {
        const data = await buildUnitData(req.body);
        const unit = await prisma_1.prisma.propertyUnit.create({
            data: data,
            include: { project: { select: { id: true, name: true } } },
        });
        res.status(201).json({ success: true, data: unit });
    }
    catch (err) {
        res.status(err.status ?? 400).json({ error: err.message });
    }
});
// PUT /api/real-estate/units/:id — supports moving the unit to another
// project via projectId; linked bookings/sales follow so their projectId
// never disagrees with the unit's.
router.put("/units/:id", auth_1.authenticate, async (req, res) => {
    try {
        const unitId = req.params.id;
        const existing = await prisma_1.prisma.propertyUnit.findUnique({
            where: { id: unitId },
            select: { id: true, projectId: true, blockId: true, roadId: true },
        });
        if (!existing)
            return res.status(404).json({ error: "Unit not found" });
        const data = await buildUnitData(req.body, existing);
        const unit = await prisma_1.prisma.$transaction(async (tx) => {
            const updated = await tx.propertyUnit.update({
                where: { id: unitId },
                data: data,
                include: {
                    project: { select: { id: true, name: true } },
                    block: { select: { id: true, name: true } },
                    road: { select: { id: true, name: true } },
                },
            });
            if (updated.projectId !== existing.projectId) {
                await tx.propertyBooking.updateMany({ where: { unitId }, data: { projectId: updated.projectId } });
                await tx.propertySale.updateMany({ where: { unitId }, data: { projectId: updated.projectId } });
            }
            return updated;
        });
        res.json({ success: true, data: unit });
    }
    catch (err) {
        res.status(err.status ?? 400).json({ error: err.message });
    }
});
router.delete("/units/:id", auth_1.authenticate, async (req, res) => {
    try {
        const unitId = req.params.id;
        await prisma_1.prisma.$transaction([
            prisma_1.prisma.propertySale.deleteMany({ where: { unitId } }),
            prisma_1.prisma.propertyBooking.deleteMany({ where: { unitId } }),
            prisma_1.prisma.propertyUnit.delete({ where: { id: unitId } }),
        ]);
        res.json({ success: true, message: "Unit deleted" });
    }
    catch (err) {
        res.status(400).json({ error: err.message });
    }
});
// GET /api/real-estate/bookings
router.get("/bookings", auth_1.authenticate, async (_req, res) => {
    try {
        const bookings = await prisma_1.prisma.propertyBooking.findMany({
            include: {
                project: { select: { name: true } },
                unit: { select: { unitNo: true, type: true } },
            },
            orderBy: { bookingDate: "desc" },
        });
        res.json({ success: true, data: bookings });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
router.post("/bookings", auth_1.authenticate, async (req, res) => {
    try {
        const bookingNo = `BK-${Date.now()}`;
        const booking = await prisma_1.prisma.propertyBooking.create({
            data: {
                ...req.body,
                bookingNo,
                bookingDate: req.body.bookingDate ? new Date(req.body.bookingDate) : undefined,
            },
        });
        const liveSale = await prisma_1.prisma.propertySale.findFirst({ where: { unitId: req.body.unitId, status: { not: "CANCELLED" } } });
        await prisma_1.prisma.propertyUnit.update({
            where: { id: req.body.unitId },
            data: { status: liveSale ? "SOLD" : "BOOKED" },
        });
        res.status(201).json({ success: true, data: booking });
    }
    catch (err) {
        res.status(400).json({ error: err.message });
    }
});
router.put("/bookings/:id", auth_1.authenticate, async (req, res) => {
    try {
        const existing = await prisma_1.prisma.propertyBooking.findUnique({
            where: { id: req.params.id },
        });
        if (!existing)
            return res.status(404).json({ error: "Booking not found" });
        const booking = await prisma_1.prisma.propertyBooking.update({
            where: { id: req.params.id },
            data: {
                ...req.body,
                bookingDate: req.body.bookingDate ? new Date(req.body.bookingDate) : undefined,
                bookingAmount: req.body.bookingAmount !== undefined ? Number(req.body.bookingAmount || 0) : undefined,
            },
        });
        if (req.body.unitId && req.body.unitId !== existing.unitId) {
            await prisma_1.prisma.propertyUnit.update({
                where: { id: existing.unitId },
                data: { status: "AVAILABLE" },
            });
            await prisma_1.prisma.propertyUnit.update({
                where: { id: req.body.unitId },
                data: { status: "BOOKED" },
            });
        }
        res.json({ success: true, data: booking });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
router.delete("/bookings/:id", auth_1.authenticate, async (req, res) => {
    try {
        const bookingId = req.params.id;
        const booking = await prisma_1.prisma.propertyBooking.findUnique({ where: { id: bookingId } });
        if (!booking)
            return res.status(404).json({ error: "Booking not found" });
        const linkedSale = await prisma_1.prisma.propertySale.findUnique({ where: { bookingId } });
        await prisma_1.prisma.$transaction(async (tx) => {
            if (linkedSale) {
                await tx.propertySale.update({ where: { id: linkedSale.id }, data: { bookingId: null } });
            }
            await tx.propertyBooking.delete({ where: { id: bookingId } });
            await tx.propertyUnit.update({
                where: { id: booking.unitId },
                data: { status: linkedSale ? "SOLD" : "AVAILABLE" },
            });
        });
        res.json({ success: true, message: "Booking deleted" });
    }
    catch (err) {
        res.status(400).json({ error: err.message });
    }
});
// POST /api/real-estate/bookings/:id/cancel
router.post("/bookings/:id/cancel", auth_1.authenticate, async (req, res) => {
    try {
        const booking = await prisma_1.prisma.propertyBooking.findUnique({ where: { id: req.params.id } });
        if (!booking)
            return res.status(404).json({ error: "Booking not found" });
        if (booking.status === "CONVERTED") {
            return res.status(400).json({ error: "Converted booking cannot be cancelled" });
        }
        const refundAmount = Number(req.body.refundAmount || 0);
        const remarks = req.body.remarks
            ? `${booking.remarks ? `${booking.remarks} | ` : ""}Cancelled: ${req.body.remarks}${refundAmount > 0 ? ` | Refund: ${refundAmount}` : ""}`
            : booking.remarks;
        const updated = await prisma_1.prisma.propertyBooking.update({
            where: { id: booking.id },
            data: {
                status: "CANCELLED",
                remarks,
            },
        });
        const liveSale = await prisma_1.prisma.propertySale.findFirst({ where: { unitId: booking.unitId, status: { not: "CANCELLED" } } });
        await prisma_1.prisma.propertyUnit.update({
            where: { id: booking.unitId },
            data: { status: liveSale ? "SOLD" : "AVAILABLE" },
        });
        res.json({ success: true, data: updated });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
// GET /api/real-estate/sales
router.get("/sales", auth_1.authenticate, async (_req, res) => {
    try {
        const sales = await prisma_1.prisma.propertySale.findMany({
            include: {
                project: { select: { name: true } },
                unit: { select: { unitNo: true, type: true } },
                booking: { select: { bookingNo: true } },
            },
            orderBy: { saleDate: "desc" },
        });
        res.json({ success: true, data: sales });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
// Whitelist + validate a sale payload. Unknown fields are dropped (they used
// to reach Prisma as raw errors or mass-assign id/createdAt/status), amounts
// must be finite and consistent, and installment terms are checked against
// the due amount before anything is written.
function parseSaleInput(body, existing) {
    const b = (0, real_estate_validation_1.asRecord)(body);
    const has = (k) => b[k] !== undefined;
    const data = {};
    if (has("customerName") || !existing)
        data.customerName = (0, real_estate_validation_1.reqString)(b.customerName, "customerName", 200);
    if (has("customerPhone"))
        data.customerPhone = (0, real_estate_validation_1.optString)(b.customerPhone, "customerPhone", 50);
    if (has("customerEmail"))
        data.customerEmail = (0, real_estate_validation_1.optString)(b.customerEmail, "customerEmail", 200);
    if (has("customerAddress"))
        data.customerAddress = (0, real_estate_validation_1.optString)(b.customerAddress, "customerAddress", 500);
    if (has("customerNid"))
        data.customerNid = (0, real_estate_validation_1.optString)(b.customerNid, "customerNid", 50);
    if (has("remarks"))
        data.remarks = (0, real_estate_validation_1.optString)(b.remarks, "remarks", 1000);
    if (has("projectId") || !existing)
        data.projectId = (0, real_estate_validation_1.reqString)(b.projectId, "projectId", 100);
    if (has("unitId") || !existing)
        data.unitId = (0, real_estate_validation_1.reqString)(b.unitId, "unitId", 100);
    if (has("bookingId"))
        data.bookingId = (0, real_estate_validation_1.optString)(b.bookingId, "bookingId", 100);
    if (has("saleDate"))
        data.saleDate = (0, real_estate_validation_1.optDate)(b.saleDate, "saleDate");
    if (has("status") && b.status !== null && b.status !== "") {
        const status = (0, real_estate_validation_1.reqString)(b.status, "status", 50).toUpperCase();
        if (!["PAID", "PARTIAL", "DUE", "CANCELLED"].includes(status))
            throw (0, real_estate_validation_1.httpError)(400, "status must be one of PAID, PARTIAL, DUE, CANCELLED");
        if (status === "CANCELLED" && existing?.status !== "CANCELLED")
            throw (0, real_estate_validation_1.httpError)(400, "A sale cannot be created or edited into CANCELLED status here");
        // PAID/PARTIAL/DUE are derived from amounts below, never taken as given.
    }
    const saleAmount = has("saleAmount")
        ? (0, real_estate_validation_1.finiteNumber)(b.saleAmount, "saleAmount", { min: 0, exclusiveMin: true })
        : existing?.saleAmount;
    if (saleAmount === undefined)
        throw (0, real_estate_validation_1.httpError)(400, "saleAmount is required");
    const downPayment = has("downPayment")
        ? (0, real_estate_validation_1.finiteNumber)(b.downPayment === "" || b.downPayment === null ? 0 : b.downPayment, "downPayment", { min: 0 })
        : existing?.downPayment ?? 0;
    const paidAmount = has("paidAmount")
        ? (0, real_estate_validation_1.finiteNumber)(b.paidAmount === "" || b.paidAmount === null ? 0 : b.paidAmount, "paidAmount", { min: 0 })
        : existing?.paidAmount ?? downPayment;
    if (downPayment > saleAmount)
        throw (0, real_estate_validation_1.httpError)(400, "Down payment cannot exceed sale amount");
    if (paidAmount > saleAmount)
        throw (0, real_estate_validation_1.httpError)(400, "Paid amount cannot exceed sale amount");
    if (downPayment > paidAmount)
        throw (0, real_estate_validation_1.httpError)(400, "Down payment cannot exceed paid amount");
    const installmentCount = has("installmentCount")
        ? (0, real_estate_validation_1.optNumber)(b.installmentCount, "installmentCount", { min: 1, max: real_estate_validation_1.MAX_INSTALLMENTS, integer: true })
        : existing?.installmentCount ?? undefined;
    const installmentAmount = has("installmentAmount")
        ? (0, real_estate_validation_1.optNumber)(b.installmentAmount, "installmentAmount", { min: 0, exclusiveMin: true })
        : existing?.installmentAmount ?? undefined;
    const installmentStartDate = has("installmentStartDate")
        ? (0, real_estate_validation_1.optDate)(b.installmentStartDate, "installmentStartDate") : undefined;
    return { data, saleAmount, downPayment, paidAmount, installmentCount, installmentAmount, installmentStartDate };
}
// Project/unit/booking must exist and belong together; a unit can have only
// one live (non-cancelled) sale.
async function checkSaleLinks(tx, links, saleId) {
    const project = await tx.project.findUnique({ where: { id: links.projectId }, select: { id: true } });
    if (!project)
        throw (0, real_estate_validation_1.httpError)(400, "Project not found");
    const unit = await tx.propertyUnit.findUnique({ where: { id: links.unitId }, select: { id: true, unitNo: true, projectId: true } });
    if (!unit)
        throw (0, real_estate_validation_1.httpError)(400, "Unit not found");
    if (unit.projectId !== links.projectId)
        throw (0, real_estate_validation_1.httpError)(400, "Unit does not belong to the selected project");
    if (links.bookingId) {
        const booking = await tx.propertyBooking.findUnique({ where: { id: links.bookingId }, select: { id: true, unitId: true, projectId: true, status: true } });
        if (!booking)
            throw (0, real_estate_validation_1.httpError)(400, "Booking not found");
        if (booking.unitId !== links.unitId || booking.projectId !== links.projectId)
            throw (0, real_estate_validation_1.httpError)(400, "Booking does not belong to the selected unit/project");
        const bookingSale = await tx.propertySale.findUnique({ where: { bookingId: links.bookingId }, select: { id: true } });
        if (bookingSale && bookingSale.id !== saleId)
            throw (0, real_estate_validation_1.httpError)(409, "This booking already has a sale");
    }
    const clash = await tx.propertySale.findFirst({
        where: { unitId: links.unitId, status: { not: "CANCELLED" }, ...(saleId ? { id: { not: saleId } } : {}) },
        select: { id: true },
    });
    if (clash)
        throw (0, real_estate_validation_1.httpError)(409, "This unit already has a sale");
    return unit;
}
function roundMoney(amount) {
    return Math.round(amount * 100) / 100;
}
function validateMoney(...amounts) {
    if (amounts.some(amount => !Number.isSafeInteger(Math.round(amount * 100)) ||
        Math.abs(roundMoney(amount) - amount) > 0.000001)) {
        throw (0, real_estate_validation_1.httpError)(400, "Enter a valid amount with up to two decimal places");
    }
}
// Custom rows represent only the editable, unpaid part of a plan.
function readInstallments(value, outstanding, soldAt) {
    if (!Array.isArray(value) || value.length > real_estate_validation_1.MAX_INSTALLMENTS) {
        throw (0, real_estate_validation_1.httpError)(400, "Invalid installment list");
    }
    const rows = value.map((item) => {
        const row = (0, real_estate_validation_1.asRecord)(item);
        const dueDate = (0, real_estate_validation_1.validDate)(row.dueDate, "Due date");
        if ((0, installment_receipts_1.dhakaMidnight)(dueDate) < (0, installment_receipts_1.dhakaMidnight)(soldAt)) {
            throw (0, real_estate_validation_1.httpError)(400, "Installments cannot start before the sale date");
        }
        const amount = (0, real_estate_validation_1.finiteNumber)(row.amount, "Installment amount", { min: 0, exclusiveMin: true });
        validateMoney(amount);
        return { dueDate, amount, label: (0, real_estate_validation_1.optString)(row.label, "Milestone", 200) || null,
            paidAmount: 0, status: "unpaid" };
    });
    const total = rows.reduce((sum, row) => sum + Math.round(row.amount * 100), 0);
    if (total !== Math.round(outstanding * 100)) {
        throw (0, real_estate_validation_1.httpError)(400, "Installments must add up to the outstanding balance");
    }
    return rows;
}
router.post("/sales", auth_1.authenticate, async (req, res) => {
    try {
        const input = parseSaleInput(req.body);
        const { data, saleAmount, downPayment, paidAmount } = input;
        const due = roundMoney(saleAmount - paidAmount);
        // Validate installment terms up front so a bad count/amount/date fails
        // the whole sale instead of silently skipping the schedule.
        let schedule = null;
        let count = input.installmentCount ?? undefined;
        if (!count && input.installmentAmount && due > 0)
            count = Math.min(Math.ceil(due / input.installmentAmount), real_estate_validation_1.MAX_INSTALLMENTS);
        if (req.body.installments !== undefined) {
            validateMoney(saleAmount, downPayment, paidAmount);
            const soldAt = data.saleDate || new Date();
            if ((0, installment_receipts_1.dhakaMidnight)(soldAt) > (0, installment_receipts_1.dhakaMidnight)())
                throw (0, real_estate_validation_1.httpError)(400, "Sale date cannot be in the future");
            const rows = readInstallments(req.body.installments, due, soldAt);
            count = rows.length || undefined;
            schedule = rows.length ? rows : null;
        }
        else if (count) {
            if (due <= 0)
                throw (0, real_estate_validation_1.httpError)(400, "Installments need a due amount; this sale is fully paid");
            const start = input.installmentStartDate || (() => {
                const d = data.saleDate || new Date();
                const s = new Date(d);
                s.setMonth(s.getMonth() + 1);
                return s;
            })();
            schedule = (0, real_estate_validation_1.buildSchedule)(due, count, start, input.installmentAmount ?? undefined);
        }
        const sale = await prisma_1.prisma.$transaction(async (tx) => {
            const unit = await checkSaleLinks(tx, {
                projectId: data.projectId, unitId: data.unitId,
                bookingId: data.bookingId ?? null,
            });
            const customerPhone = await resolveCustomerPhone(tx, data);
            const created = await tx.propertySale.create({
                data: {
                    ...data, customerPhone,
                    saleNo: `SAL-${Date.now()}`,
                    saleDate: data.saleDate || new Date(),
                    saleAmount, downPayment, paidAmount, dueAmount: due,
                    installmentCount: count ?? null,
                    installmentAmount: input.installmentAmount ?? null,
                    status: paidAmount >= saleAmount ? "PAID" : paidAmount > 0 ? "PARTIAL" : "DUE",
                },
            });
            await tx.propertyUnit.update({ where: { id: created.unitId }, data: { status: "SOLD" } });
            if (created.bookingId)
                await tx.propertyBooking.update({ where: { id: created.bookingId }, data: { status: "CONVERTED" } });
            if (schedule) {
                await tx.installment.create({
                    data: {
                        client: created.customerName, clientPhone: created.customerPhone, projectId: created.projectId,
                        unit: unit.unitNo, saleId: created.id, unitId: created.unitId, downPayment,
                        totalAmount: due, paid: 0, schedule: { create: schedule },
                    },
                });
            }
            return created;
        });
        res.status(201).json({ success: true, data: sale });
    }
    catch (err) {
        res.status((0, real_estate_validation_1.errorStatus)(err)).json({ error: err.message });
    }
});
router.put("/sales/:id", auth_1.authenticate, async (req, res) => {
    try {
        const existing = await prisma_1.prisma.propertySale.findUnique({ where: { id: req.params.id } });
        if (!existing)
            return res.status(404).json({ error: "Sale not found" });
        if (existing.status === "CANCELLED")
            return res.status(400).json({ error: "A cancelled sale cannot be edited" });
        // A buyer correction must never write an old payment balance back to the sale.
        if (req.body?.customerName !== undefined &&
            Object.keys(req.body).every(key => ["customerName", "customerPhone", "customerAddress"].includes(key))) {
            const customerName = (0, real_estate_validation_1.reqString)(req.body.customerName, "customerName", 200);
            const contact = {
                customerName,
                customerPhone: req.body.customerPhone === undefined ? undefined : (0, real_estate_validation_1.reqString)(req.body.customerPhone, "customerPhone", 50),
                customerAddress: req.body.customerAddress === undefined ? undefined : (0, real_estate_validation_1.reqString)(req.body.customerAddress, "customerAddress", 500),
            };
            const updated = await prisma_1.prisma.$transaction(async (tx) => {
                const current = await tx.propertySale.findUnique({ where: { id: existing.id } });
                if (!current || current.status === "CANCELLED" || current.updatedAt.getTime() !== existing.updatedAt.getTime()) {
                    throw (0, real_estate_validation_1.httpError)(409, "Sale changed. Reopen the flat and check the buyer.");
                }
                const sale = await tx.propertySale.update({ where: { id: current.id }, data: contact });
                const plan = await findPlanForSale(tx, sale);
                if (plan)
                    await tx.installment.update({ where: { id: plan.id }, data: { client: customerName, clientPhone: contact.customerPhone } });
                await tx.materialChoice.updateMany({ where: { saleId: sale.id }, data: { customerName } });
                if (sale.bookingId) {
                    await tx.propertyBooking.updateMany({
                        where: { id: sale.bookingId, customerName: current.customerName },
                        data: contact,
                    });
                }
                return sale;
            });
            return res.json({ success: true, data: updated });
        }
        const input = parseSaleInput(req.body, existing);
        const { data, saleAmount, downPayment, paidAmount } = input;
        const sale = await prisma_1.prisma.$transaction(async (tx) => {
            const projectId = data.projectId ?? existing.projectId;
            const unitId = data.unitId ?? existing.unitId;
            const bookingId = data.bookingId !== undefined ? data.bookingId : existing.bookingId;
            const unit = await checkSaleLinks(tx, { projectId, unitId, bookingId }, existing.id);
            const customerPhone = await resolveCustomerPhone(tx, {
                customerPhone: data.customerPhone || existing.customerPhone,
                bookingId, unitId,
                customerName: data.customerName || existing.customerName,
            });
            const upd = await tx.propertySale.update({
                where: { id: existing.id },
                data: {
                    ...data, projectId, unitId, bookingId, customerPhone,
                    saleDate: data.saleDate ?? existing.saleDate,
                    saleAmount, downPayment, paidAmount, dueAmount: saleAmount - paidAmount,
                    installmentCount: input.installmentCount ?? null,
                    installmentAmount: input.installmentAmount ?? null,
                    status: paidAmount >= saleAmount ? "PAID" : paidAmount > 0 ? "PARTIAL" : "DUE",
                },
            });
            // Paid Amount edit = collection: allocate delta to the installment schedule
            // (oldest-first, partial ok; decrease reverses newest-first), then
            // reconcile any older unallocated edit. Also sync buyer phone.
            await allocateToSchedule(tx, upd, paidAmount - existing.paidAmount);
            await reconcileSchedule(tx, upd);
            if (upd.customerPhone)
                await tx.installment.updateMany({ where: { saleId: upd.id }, data: { clientPhone: upd.customerPhone } });
            if (unitId !== existing.unitId || projectId !== existing.projectId) {
                await tx.propertyUnit.update({ where: { id: existing.unitId }, data: { status: "AVAILABLE" } });
                await tx.propertyUnit.update({ where: { id: unitId }, data: { status: "SOLD" } });
                await tx.installment.updateMany({ where: { saleId: upd.id }, data: { unitId, unit: unit.unitNo, projectId } });
                await tx.materialChoice.updateMany({ where: { saleId: upd.id }, data: { unitId, projectId } });
            }
            return upd;
        });
        res.json({ success: true, data: sale });
    }
    catch (err) {
        res.status((0, real_estate_validation_1.errorStatus)(err)).json({ error: err.message });
    }
});
router.delete("/sales/:id", auth_1.authenticate, async (req, res) => {
    try {
        const saleId = req.params.id;
        const sale = await prisma_1.prisma.propertySale.findUnique({ where: { id: saleId } });
        if (!sale)
            return res.status(404).json({ error: "Sale not found" });
        await prisma_1.prisma.$transaction(async (tx) => {
            // Remove installment plans created for this sale (no orphan plans).
            const unit = await tx.propertyUnit.findUnique({ where: { id: sale.unitId }, select: { unitNo: true } });
            const plans = await tx.installment.findMany({
                where: { projectId: sale.projectId, client: sale.customerName, ...(unit ? { unit: unit.unitNo } : {}) },
                select: { id: true },
            });
            await tx.installmentSchedule.deleteMany({ where: { installmentId: { in: plans.map((x) => x.id) } } });
            await tx.installment.deleteMany({ where: { id: { in: plans.map((x) => x.id) } } });
            await tx.propertySale.delete({ where: { id: saleId } });
            if (sale.bookingId) {
                await tx.propertyBooking.update({
                    where: { id: sale.bookingId },
                    data: { status: "ACTIVE" },
                });
            }
            await tx.propertyUnit.update({
                where: { id: sale.unitId },
                data: { status: sale.bookingId ? "BOOKED" : "AVAILABLE" },
            });
        });
        res.json({ success: true, message: "Sale deleted" });
    }
    catch (err) {
        res.status(400).json({ error: err.message });
    }
});
// GET /api/real-estate/sales/:id/installment-plan — plan + schedule for modal
router.get("/sales/:id/installment-plan", auth_1.authenticate, async (req, res) => {
    try {
        const sale = await prisma_1.prisma.propertySale.findUnique({ where: { id: req.params.id } });
        if (!sale)
            return res.status(404).json({ error: "Sale not found" });
        await prisma_1.prisma.$transaction(async (tx) => reconcileSchedule(tx, sale));
        const plan = await findPlanForSale(prisma_1.prisma, sale);
        if (!plan)
            return res.json({ success: true, data: null });
        const project = await prisma_1.prisma.project.findUnique({ where: { id: plan.projectId }, select: { name: true } });
        const now = (0, installment_receipts_1.dhakaMidnight)();
        res.json({ success: true, data: { ...plan, project,
                clientPhone: plan.clientPhone || sale.customerPhone || await resolveCustomerPhone(prisma_1.prisma, sale),
                schedule: plan.schedule.map((r) => ({ ...r, remaining: (0, real_estate_validation_1.scheduleRemaining)(r),
                    overdue: (0, real_estate_validation_1.scheduleRemaining)(r) > 0 && r.dueDate < now,
                    daysOverdue: (0, real_estate_validation_1.scheduleRemaining)(r) > 0 && r.dueDate < now ? (0, installment_receipts_1.overdueDays)(r.dueDate, now) : 0 })) } });
    }
    catch (err) {
        res.status((0, real_estate_validation_1.errorStatus)(err, 500)).json({ error: err.message });
    }
});
// Update the agreement and its unpaid schedule together. A recorded payment
// or transfer fixes that row's identity, dates, amount and receipt history.
router.put("/sales/:id/installment-plan", auth_1.authenticate, async (req, res) => {
    try {
        const body = (0, real_estate_validation_1.asRecord)(req.body);
        const saleAmount = (0, real_estate_validation_1.finiteNumber)(body.saleAmount, "Sale price", { min: 0, exclusiveMin: true });
        const downPayment = (0, real_estate_validation_1.finiteNumber)(body.downPayment, "Down payment", { min: 0 });
        const saleDate = (0, real_estate_validation_1.validDate)(body.saleDate, "Sale date");
        validateMoney(saleAmount, downPayment);
        if ((0, installment_receipts_1.dhakaMidnight)(saleDate) > (0, installment_receipts_1.dhakaMidnight)())
            throw (0, real_estate_validation_1.httpError)(400, "Sale date cannot be in the future");
        const result = await prisma_1.prisma.$transaction(async (tx) => {
            const sale = await tx.propertySale.findUnique({
                where: { id: req.params.id }, include: { unit: { select: { unitNo: true } } },
            });
            if (!sale || sale.status === "CANCELLED")
                throw (0, real_estate_validation_1.httpError)(404, "Active sale not found");
            const plan = await findPlanForSale(tx, sale);
            if (sale.updatedAt.toISOString() !== body.saleVersion ||
                (plan?.updatedAt.toISOString() ?? null) !== body.planVersion) {
                throw (0, real_estate_validation_1.httpError)(409, "The sale or payment history changed. Reopen the flat before editing.");
            }
            const paidAmount = Math.round((sale.paidAmount - sale.downPayment + downPayment) * 100) / 100;
            if (paidAmount < downPayment || saleAmount < paidAmount) {
                throw (0, real_estate_validation_1.httpError)(400, "Sale price must cover all payments already received");
            }
            const dueAmount = Math.round((saleAmount - paidAmount) * 100) / 100;
            const locked = (plan?.schedule ?? []).filter(row => row.paidAmount > 0 || row.carriedIn || row.carriedOut);
            if (locked.some(row => (0, installment_receipts_1.dhakaMidnight)(row.dueDate) < (0, installment_receipts_1.dhakaMidnight)(saleDate))) {
                throw (0, real_estate_validation_1.httpError)(400, "Sale date is after a recorded installment");
            }
            const lockedDue = locked.reduce((sum, row) => sum + (0, real_estate_validation_1.scheduleRemaining)(row), 0);
            const rows = readInstallments(body.installments, dueAmount - lockedDue, saleDate);
            const count = locked.length + rows.length;
            if (count > real_estate_validation_1.MAX_INSTALLMENTS)
                throw (0, real_estate_validation_1.httpError)(400, "Too many installments");
            const updated = await tx.propertySale.update({
                where: { id: sale.id },
                data: { saleDate, saleAmount, downPayment, paidAmount, dueAmount, installmentCount: count || null,
                    installmentAmount: null, status: !dueAmount ? "PAID" : paidAmount > 0 ? "PARTIAL" : "DUE" },
            });
            const planData = {
                downPayment, totalAmount: Math.round(((plan?.paid ?? 0) + dueAmount) * 100) / 100,
                status: dueAmount ? "ACTIVE" : "COMPLETED", saleId: sale.id,
            };
            if (plan) {
                const editableIds = plan.schedule.filter(row => !row.paidAmount && !row.carriedIn && !row.carriedOut).map(row => row.id);
                if (editableIds.length && await tx.chequeEntry.findFirst({
                    where: { installmentId: plan.id, scheduleId: { in: editableIds }, status: { in: ["PENDING", "DEPOSITED"] } },
                }))
                    throw (0, real_estate_validation_1.httpError)(409, "Clear or cancel cheques linked to unpaid installments before replacing the schedule.");
                if (editableIds.length)
                    await tx.installmentSchedule.deleteMany({ where: { installmentId: plan.id, id: { in: editableIds } } });
                await tx.installment.update({ where: { id: plan.id }, data: { ...planData, ...(rows.length ? { schedule: { create: rows } } : {}) } });
            }
            else if (rows.length) {
                await tx.installment.create({ data: { ...planData, client: sale.customerName, clientPhone: sale.customerPhone,
                        projectId: sale.projectId, unitId: sale.unitId, unit: sale.unit.unitNo, paid: 0, schedule: { create: rows } } });
            }
            return updated;
        });
        res.json({ success: true, data: result });
    }
    catch (err) {
        res.status((0, real_estate_validation_1.errorStatus)(err)).json({ error: err.message });
    }
});
// POST /api/real-estate/sales/:id/installment-plan
router.post("/sales/:id/installment-plan", auth_1.authenticate, async (req, res) => {
    try {
        const b = (0, real_estate_validation_1.asRecord)(req.body ?? {});
        const sale = await prisma_1.prisma.propertySale.findUnique({
            where: { id: req.params.id },
            include: { unit: { select: { unitNo: true } } },
        });
        if (!sale)
            return res.status(404).json({ error: "Sale not found" });
        if (sale.status === "CANCELLED")
            return res.status(400).json({ error: "A cancelled sale cannot have an installment plan" });
        const due = sale.saleAmount - sale.paidAmount;
        if (due <= 0)
            return res.status(400).json({ error: "This sale has no due amount for installments" });
        const monthsRaw = b.months ?? b.installmentCount ?? sale.installmentCount ?? 6;
        const months = (0, real_estate_validation_1.finiteNumber)(monthsRaw, "months", { min: 1, max: real_estate_validation_1.MAX_INSTALLMENTS, integer: true });
        const amountRaw = b.amount ?? b.installmentAmount ?? sale.installmentAmount ?? undefined;
        const amount = amountRaw === undefined || amountRaw === null || amountRaw === ""
            ? undefined : (0, real_estate_validation_1.finiteNumber)(amountRaw, "amount", { min: 0, exclusiveMin: true });
        const startDate = b.startDate !== undefined && b.startDate !== null && b.startDate !== ""
            ? (0, real_estate_validation_1.validDate)(b.startDate, "startDate") : new Date();
        const schedule = (0, real_estate_validation_1.buildSchedule)(due, months, startDate, amount);
        const installment = await prisma_1.prisma.$transaction(async (tx) => {
            // Re-check inside the transaction: a unit-only legacy plan counts too,
            // otherwise collect/overdue would split across two plans.
            const existingPlan = await findPlanForSale(tx, sale);
            if (existingPlan)
                throw (0, real_estate_validation_1.httpError)(409, "Installment plan already exists for this sale");
            return tx.installment.create({
                data: {
                    client: sale.customerName,
                    clientPhone: await resolveCustomerPhone(tx, sale),
                    projectId: sale.projectId,
                    unit: sale.unit.unitNo,
                    saleId: sale.id,
                    unitId: sale.unitId,
                    downPayment: sale.downPayment,
                    totalAmount: due,
                    paid: 0,
                    schedule: { create: schedule },
                },
                include: { schedule: true, project: { select: { name: true } } },
            });
        });
        res.status(201).json({ success: true, data: installment });
    }
    catch (err) {
        res.status((0, real_estate_validation_1.errorStatus)(err)).json({ error: err.message });
    }
});
// POST /api/real-estate/sales/:id/collect — record a collection against a sale;
// allocates oldest-first across unpaid/partial installments (partial supported).
router.post("/sales/:id/collect", auth_1.authenticate, async (req, res) => {
    try {
        const b = (0, real_estate_validation_1.asRecord)(req.body ?? {});
        const amount = (0, real_estate_validation_1.finiteNumber)(b.amount, "amount", { min: 0, exclusiveMin: true });
        const updated = await prisma_1.prisma.$transaction(async (tx) => {
            // Re-read inside the transaction so two simultaneous collects cannot
            // both pass the due check against the same stale balance.
            const sale = await tx.propertySale.findUnique({ where: { id: req.params.id } });
            if (!sale)
                throw (0, real_estate_validation_1.httpError)(404, "Sale not found");
            if (sale.status === "CANCELLED")
                throw (0, real_estate_validation_1.httpError)(400, "Cannot collect against a cancelled sale");
            if (b.expectedPaidAmount !== undefined && b.expectedPaidAmount !== sale.paidAmount) {
                throw (0, real_estate_validation_1.httpError)(409, "Payment balance changed. Reopen the flat to check the latest payments.");
            }
            validateMoney(amount);
            const due = roundMoney(sale.saleAmount - sale.paidAmount);
            if (amount > due)
                throw (0, real_estate_validation_1.httpError)(400, `Collection exceeds due amount (${due})`);
            const paidAmount = roundMoney(sale.paidAmount + amount);
            const upd = await tx.propertySale.update({
                where: { id: sale.id },
                data: { paidAmount, dueAmount: roundMoney(sale.saleAmount - paidAmount), status: paidAmount >= sale.saleAmount ? "PAID" : "PARTIAL" },
            });
            const scheduleId = b.scheduleId == null ? undefined : (0, real_estate_validation_1.reqString)(b.scheduleId, "scheduleId", 100);
            await allocateToSchedule(tx, upd, amount, (0, installment_receipts_1.paymentDate)(b.paidDate), scheduleId, b.carryForward, b.method === "CASH" ? "CASH" : undefined);
            return upd;
        });
        res.json({ success: true, data: updated, message: "Collection recorded" });
    }
    catch (err) {
        res.status((0, real_estate_validation_1.errorStatus)(err)).json({ error: err.message });
    }
});
// ---- Project Hub + Material Choices + Demo seed ----
const mc = () => prisma_1.prisma.materialChoice;
// Project/unit/sale links on a material choice must exist and belong
// together; customerName is derived from the sale when not given.
async function checkMaterialLinks(input) {
    const project = await prisma_1.prisma.project.findUnique({ where: { id: input.projectId }, select: { id: true } });
    if (!project)
        throw (0, real_estate_validation_1.httpError)(400, "Project not found");
    if (input.unitId) {
        const unit = await prisma_1.prisma.propertyUnit.findUnique({ where: { id: input.unitId }, select: { projectId: true } });
        if (!unit)
            throw (0, real_estate_validation_1.httpError)(400, "Unit not found");
        if (unit.projectId !== input.projectId)
            throw (0, real_estate_validation_1.httpError)(400, "Unit does not belong to the selected project");
    }
    if (input.saleId) {
        const sale = await prisma_1.prisma.propertySale.findUnique({
            where: { id: input.saleId },
            select: { projectId: true, unitId: true, customerName: true },
        });
        if (!sale)
            throw (0, real_estate_validation_1.httpError)(400, "Sale not found");
        if (sale.projectId !== input.projectId)
            throw (0, real_estate_validation_1.httpError)(400, "Sale does not belong to the selected project");
        if (input.unitId && sale.unitId !== input.unitId)
            throw (0, real_estate_validation_1.httpError)(400, "Sale does not belong to the selected unit");
        if (!input.unitId)
            input.unitId = sale.unitId;
        if (!input.customerName)
            input.customerName = sale.customerName;
    }
    return input;
}
async function enrichMaterials(rows) {
    const unitIds = [...new Set(rows.map((r) => r.unitId).filter(Boolean))];
    const units = unitIds.length
        ? await prisma_1.prisma.propertyUnit.findMany({ where: { id: { in: unitIds } }, select: { id: true, unitNo: true } })
        : [];
    const unitNoById = new Map(units.map((u) => [u.id, u.unitNo]));
    return rows.map((r) => (0, real_estate_validation_1.enrichMaterialChoice)(r, unitNoById));
}
router.get("/material-choices", auth_1.authenticate, async (req, res) => {
    try {
        const where = {};
        if (req.query.projectId)
            where.projectId = String(req.query.projectId);
        if (req.query.unitId)
            where.unitId = String(req.query.unitId);
        if (req.query.saleId)
            where.saleId = String(req.query.saleId);
        const statusFilter = req.query.status
            ? (0, real_estate_validation_1.normalizeMaterialStatus)(String(req.query.status)) : null;
        const rows = await mc().findMany({ where, orderBy: { createdAt: "desc" } });
        // Filter in memory: legacy rows hold lowercase statuses (requested/
        // approved/done) that a DB equality filter on the canonical value misses.
        const filtered = statusFilter
            ? rows.filter((r) => (0, real_estate_validation_1.enrichMaterialChoice)(r).status === statusFilter)
            : rows;
        res.json({ success: true, data: await enrichMaterials(filtered) });
    }
    catch (e) {
        res.status((0, real_estate_validation_1.errorStatus)(e, 500)).json({ error: e.message });
    }
});
router.post("/material-choices", auth_1.authenticate, async (req, res) => {
    try {
        const input = (0, real_estate_validation_1.parseMaterialChoiceInput)(req.body, { partial: false });
        await checkMaterialLinks(input);
        const created = await mc().create({ data: input });
        res.status(201).json({ success: true, data: (await enrichMaterials([created]))[0] });
    }
    catch (e) {
        res.status((0, real_estate_validation_1.errorStatus)(e)).json({ error: e.message });
    }
});
router.put("/material-choices/:id", auth_1.authenticate, async (req, res) => {
    try {
        const existing = await mc().findUnique({ where: { id: req.params.id } });
        if (!existing)
            return res.status(404).json({ error: "Material choice not found" });
        const input = (0, real_estate_validation_1.parseMaterialChoiceInput)(req.body, { partial: true });
        // Validate the merged links, so moving a choice to another project's
        // flat/sale is rejected instead of corrupting the hub grouping.
        const merged = {
            projectId: input.projectId ?? existing.projectId,
            unitId: input.unitId !== undefined ? input.unitId : existing.unitId,
            saleId: input.saleId !== undefined ? input.saleId : existing.saleId,
            customerName: input.customerName !== undefined ? input.customerName : existing.customerName,
        };
        await checkMaterialLinks(merged);
        const updated = await mc().update({ where: { id: existing.id }, data: { ...input, ...merged } });
        res.json({ success: true, data: (await enrichMaterials([updated]))[0] });
    }
    catch (e) {
        res.status((0, real_estate_validation_1.errorStatus)(e)).json({ error: e.message });
    }
});
router.patch("/material-choices/:id/status", auth_1.authenticate, async (req, res) => {
    try {
        const status = (0, real_estate_validation_1.normalizeMaterialStatus)((0, real_estate_validation_1.asRecord)(req.body ?? {}).status);
        const existing = await mc().findUnique({ where: { id: req.params.id }, select: { id: true } });
        if (!existing)
            return res.status(404).json({ error: "Material choice not found" });
        const updated = await mc().update({ where: { id: existing.id }, data: { status } });
        res.json({ success: true, data: (await enrichMaterials([updated]))[0] });
    }
    catch (e) {
        res.status((0, real_estate_validation_1.errorStatus)(e)).json({ error: e.message });
    }
});
router.delete("/material-choices/:id", auth_1.authenticate, async (req, res) => {
    try {
        const existing = await mc().findUnique({ where: { id: req.params.id }, select: { id: true } });
        if (!existing)
            return res.status(404).json({ error: "Material choice not found" });
        await mc().delete({ where: { id: existing.id } });
        res.json({ success: true, message: "Material choice deleted" });
    }
    catch (e) {
        res.status((0, real_estate_validation_1.errorStatus)(e)).json({ error: e.message });
    }
});
router.get("/project-hub/:projectId", auth_1.authenticate, async (req, res) => {
    try {
        const projectId = req.params.projectId;
        const project = await prisma_1.prisma.project.findUnique({ where: { id: projectId } });
        if (!project)
            return res.status(404).json({ error: "Project not found" });
        const [units, sales, bookings, installments, rawMaterials] = await Promise.all([
            prisma_1.prisma.propertyUnit.findMany({ where: { projectId }, orderBy: { unitNo: "asc" } }),
            prisma_1.prisma.propertySale.findMany({ where: { projectId }, orderBy: { createdAt: "desc" } }),
            prisma_1.prisma.propertyBooking.findMany({ where: { projectId }, orderBy: { createdAt: "desc" } }),
            prisma_1.prisma.installment.findMany({ where: { projectId }, include: { schedule: { orderBy: { dueDate: "asc" } } } }),
            mc().findMany({ where: { projectId }, orderBy: { createdAt: "desc" } }),
        ]);
        const unitNoById = new Map(units.map((u) => [u.id, u.unitNo]));
        const materialChoices = rawMaterials.map((m) => (0, real_estate_validation_1.enrichMaterialChoice)(m, unitNoById));
        const now = (0, installment_receipts_1.dhakaMidnight)();
        const enrich = (rows) => rows.map((r) => {
            const remaining = (0, real_estate_validation_1.scheduleRemaining)(r);
            const overdue = remaining > 0 && new Date(r.dueDate) < now;
            return { ...r, remaining, overdue, daysOverdue: overdue ? (0, installment_receipts_1.overdueDays)(r.dueDate, now) : 0 };
        });
        // A flat's installments come from its sale's plan; unit-only legacy plans are a
        // fallback. Matching both (the old OR) double-counted schedule rows.
        const schedFor = (sale, unitId) => {
            const bySale = sale ? installments.filter((i) => i.saleId === sale.id) : [];
            const plans = bySale.length ? bySale : installments.filter((i) => i.unitId === unitId && !i.saleId);
            return plans.flatMap((i) => i.schedule.map((r) => ({
                ...r, installmentId: i.id, client: i.client, clientPhone: i.clientPhone,
                unit: i.unit || unitNoById.get(unitId) || null, unitId, saleId: i.saleId,
            })));
        };
        const unitsOut = units.map((u) => {
            const sum = (0, unit_summary_1.summarizeUnit)(u, sales, bookings);
            const sale = sum.sale;
            const booking = sum.booking;
            const rows = enrich(schedFor(sale, u.id));
            const next = rows.find((r) => r.remaining > 0) || null;
            return { ...u, status: sum.effectiveStatus, effectiveStatus: sum.effectiveStatus, storedStatus: sum.storedStatus,
                listPrice: sum.listPrice, salePrice: sum.salePrice, sale, booking,
                buyer: sale ? { name: sale.customerName, phone: sale.customerPhone, address: sale.customerAddress, nid: sale.customerNid }
                    : booking ? { name: booking.customerName, phone: booking.customerPhone, address: booking.customerAddress } : null,
                payment: sale ? { total: sale.saleAmount, listPrice: sum.listPrice, salePrice: sum.salePrice, downPayment: sale.downPayment, paid: sale.paidAmount, due: sale.saleAmount - sale.paidAmount,
                    nextKisti: next, kistiBaki: rows.filter((r) => r.remaining > 0).length,
                    overdueAmount: rows.filter((r) => r.overdue).reduce((a, r) => a + r.remaining, 0) } : null,
                schedule: rows,
                materialChoices: materialChoices.filter((m) => m.unitId === u.id || (sale && m.saleId === sale.id)) };
        });
        const custMap = new Map();
        for (const u of unitsOut) {
            if (!u.buyer)
                continue;
            // Same name + different phone = different customers.
            const k = `${u.buyer.name}|${u.buyer.phone || ""}`;
            if (!custMap.has(k))
                custMap.set(k, { name: u.buyer.name, phone: u.buyer.phone, address: u.buyer.address, nid: u.buyer.nid, units: [], sales: [], paid: 0, due: 0, downPayment: 0, total: 0, overdueAmount: 0, nextKisti: null, materialChoices: [] });
            const c = custMap.get(k);
            c.units.push(u);
            if (u.sale) {
                c.sales.push(u.sale);
                c.paid += u.sale.paidAmount;
                c.due += u.sale.saleAmount - u.sale.paidAmount;
                c.downPayment += u.sale.downPayment;
                c.total += u.sale.saleAmount;
                c.overdueAmount += u.payment?.overdueAmount || 0;
                const next = u.payment?.nextKisti;
                if (next && (!c.nextKisti || new Date(next.dueDate) < new Date(c.nextKisti.dueDate)))
                    c.nextKisti = next;
            }
            for (const m of u.materialChoices)
                if (!c.materialChoices.some((x) => x.id === m.id))
                    c.materialChoices.push(m);
        }
        // Choices recorded against a customer name only (no flat/sale link yet)
        // still belong to that customer in the hub.
        for (const m of materialChoices) {
            if (m.unitId || m.saleId || !m.customerName)
                continue;
            const c = [...custMap.values()].find((x) => x.name === m.customerName);
            if (c && !c.materialChoices.some((x) => x.id === m.id))
                c.materialChoices.push(m);
        }
        const allRows = enrich(installments.flatMap((i) => i.schedule.map((r) => ({
            ...r, installmentId: i.id, client: i.client, clientPhone: i.clientPhone,
            unit: i.unit || (i.unitId ? unitNoById.get(i.unitId) : null) || null,
            unitId: i.unitId, saleId: i.saleId, projectId,
        }))));
        const liveSales = sales.filter((x) => x.status !== "CANCELLED");
        const totals = {
            totalFlats: units.length,
            sold: unitsOut.filter((u) => u.effectiveStatus === "SOLD" || u.effectiveStatus === "HANDED_OVER").length,
            booked: unitsOut.filter((u) => u.effectiveStatus === "BOOKED").length,
            available: unitsOut.filter((u) => u.effectiveStatus === "AVAILABLE").length,
            // Cancelled sales are excluded from every money total, not just sellValue.
            sellValue: liveSales.reduce((a, x) => a + x.saleAmount, 0),
            collected: liveSales.reduce((a, x) => a + x.paidAmount, 0),
            due: liveSales.reduce((a, x) => a + (x.saleAmount - x.paidAmount), 0),
            overdueAmount: allRows.filter((r) => r.overdue).reduce((a, r) => a + r.remaining, 0),
            materialExtraCost: materialChoices.reduce((a, m) => a + (m.extraCost || 0), 0),
            materialEstimatedCost: materialChoices.reduce((a, m) => a + (m.estimatedCost || 0), 0),
        };
        res.json({ success: true, data: { project, totals, units: unitsOut, customers: [...custMap.values()], installments: allRows, materialChoices, sales, bookings } });
    }
    catch (e) {
        res.status((0, real_estate_validation_1.errorStatus)(e, 500)).json({ error: e.message });
    }
});
// Demo material details: brand/color/spec/qty/cost for every seeded choice,
// so the Materials table never shows blank Brand/Qty/Est. Cost columns.
// estimatedCost = full estimate, extraCost = amount above standard.
const DEMO_MATERIALS = {
    "premium marble tiles": { category: "Tiles", choice: "Marble finish 24x24", choiceType: "premium", brand: "RAK Ceramics", color: "Ivory Marble", specification: "24x24 inch, glossy", quantity: 1250, unitName: "sft", estimatedCost: 650000, extraCost: 350000, status: "CONFIRMED" },
    "premium sanitary": { category: "Sanitary", choice: "Premium fittings set", choiceType: "premium", brand: "Grohe", color: "Chrome", specification: "Wall-hung WC + rain shower", quantity: 2, unitName: "set", estimatedCost: 220000, extraCost: 120000, status: "PENDING" },
    "no tiles": { category: "Tiles", choice: "Customer own arrangement", choiceType: "none", brand: "Own arrangement", color: "—", specification: "Tiles not supplied by developer", quantity: 1250, unitName: "sft", estimatedCost: 0, extraCost: 0, status: "CONFIRMED" },
    "premium paint": { category: "Paint", choice: "Premium emulsion", choiceType: "premium", brand: "Berger", color: "Off White", specification: "Luxury silk emulsion, 2 coat", quantity: 45, unitName: "litre", estimatedCost: 160000, extraCost: 80000, status: "PENDING" },
    "modular kitchen": { category: "Kitchen", choice: "Modular cabinet with quartz top", choiceType: "custom", brand: "Hettich", color: "Matte Grey", specification: "Soft-close fittings, quartz countertop", quantity: 1, unitName: "set", estimatedCost: 650000, extraCost: 450000, status: "CONFIRMED" },
    "solid teak": { category: "Door", choice: "Solid teak main door", choiceType: "premium", brand: "Local teak", color: "Natural Teak", specification: "Solid teak, 42 inch with frame", quantity: 1, unitName: "pcs", estimatedCost: 250000, extraCost: 150000, status: "INSTALLED" },
    "standard tiles": { category: "Tiles", choice: "Standard 16x16 tiles", choiceType: "standard", brand: "Mir Ceramics", color: "Beige", specification: "16x16 inch, matte", quantity: 1850, unitName: "sft", estimatedCost: 370000, extraCost: 0, status: "CONFIRMED" },
};
function demoMaterialDetail(itemName) {
    const key = Object.keys(DEMO_MATERIALS).find((k) => itemName.toLowerCase().includes(k));
    return key ? DEMO_MATERIALS[key] : null;
}
// Fill only the missing display fields on already-seeded demo rows (the live
// demo was seeded before brand/qty/cost columns existed). Existing values
// Henry may have edited are never overwritten.
async function backfillDemoMaterials(projectId) {
    const [rows, sales] = await Promise.all([
        mc().findMany({ where: { projectId } }),
        prisma_1.prisma.propertySale.findMany({ where: { projectId }, select: { id: true, unitId: true, customerName: true } }),
    ]);
    let updated = 0;
    for (const row of rows) {
        const detail = demoMaterialDetail(String(row.itemName || ""));
        const patch = {};
        if (detail) {
            for (const field of ["category", "choice", "choiceType", "brand", "color", "specification", "quantity", "unitName"]) {
                if (row[field] === null || row[field] === undefined || row[field] === "" ||
                    (field === "category" && ["other", String(detail.category).toLowerCase()].includes(String(row.category).toLowerCase()))) {
                    patch[field] = detail[field];
                }
            }
            if (!row.estimatedCost && detail.estimatedCost)
                patch.estimatedCost = detail.estimatedCost;
            if (!row.extraCost && detail.extraCost)
                patch.extraCost = detail.extraCost;
        }
        // Normalize legacy statuses (requested/approved/done) for hub filters.
        try {
            const status = (0, real_estate_validation_1.normalizeMaterialStatus)(row.status || "PENDING");
            if (status !== row.status)
                patch.status = status;
        }
        catch { /* unknown legacy status: leave it visible, do not guess */ }
        if (!row.unitId || !row.saleId || !row.customerName) {
            const sale = sales.find((x) => x.id === row.saleId)
                || sales.find((x) => x.unitId === row.unitId)
                || sales.find((x) => row.customerName && x.customerName === row.customerName);
            if (sale) {
                if (!row.unitId)
                    patch.unitId = sale.unitId;
                if (!row.saleId)
                    patch.saleId = sale.id;
                if (!row.customerName)
                    patch.customerName = sale.customerName;
            }
        }
        if (Object.keys(patch).length) {
            await mc().update({ where: { id: row.id }, data: patch });
            updated += 1;
        }
    }
    return updated;
}
// HET Khadeza Flat A-4 dummy (deed schedule, anonymised buyer): idempotent,
// runs on every Load Demo click so the already-seeded demo project gains A-4
// without duplicating. A real (non-dummy) A-4 sale is never overwritten.
async function ensureKhadezaA4(projectId) {
    const due = (0, khadeza_a4_seed_1.khadezaA4Due)();
    let unit = await prisma_1.prisma.propertyUnit.findFirst({ where: { projectId, unitNo: khadeza_a4_seed_1.KHADEZA_A4.unitNo } });
    if (!unit) {
        unit = await prisma_1.prisma.propertyUnit.create({ data: {
                unitNo: khadeza_a4_seed_1.KHADEZA_A4.unitNo, floor: khadeza_a4_seed_1.KHADEZA_A4.floor, size: khadeza_a4_seed_1.KHADEZA_A4.size,
                sizeUnit: khadeza_a4_seed_1.KHADEZA_A4.sizeUnit, type: khadeza_a4_seed_1.KHADEZA_A4.type, price: khadeza_a4_seed_1.KHADEZA_A4.totalPrice,
                status: "SOLD", description: khadeza_a4_seed_1.KHADEZA_A4.description, projectId
            } });
    }
    let sale = await prisma_1.prisma.propertySale.findFirst({
        where: { unitId: unit.id, status: { not: "CANCELLED" } }, orderBy: { saleDate: "desc" }
    });
    if (sale && sale.customerName !== khadeza_a4_seed_1.KHADEZA_A4.buyerName) {
        return { unitId: unit.id, skipped: "real-sale-exists" };
    }
    if (!sale) {
        sale = await prisma_1.prisma.propertySale.create({ data: {
                saleNo: `SAL-DEMO-A4-${Date.now()}`, customerName: khadeza_a4_seed_1.KHADEZA_A4.buyerName,
                customerPhone: null, customerAddress: null, customerNid: null,
                saleDate: new Date(), saleAmount: khadeza_a4_seed_1.KHADEZA_A4.totalPrice,
                downPayment: khadeza_a4_seed_1.KHADEZA_A4.downPayment, paidAmount: khadeza_a4_seed_1.KHADEZA_A4.downPayment,
                dueAmount: due, installmentCount: khadeza_a4_seed_1.KHADEZA_A4.installments.length,
                installmentAmount: null, status: "PARTIAL",
                remarks: "Dummy seed - deed schedule (buyer anonymised)",
                projectId, unitId: unit.id
            } });
    }
    await prisma_1.prisma.propertyUnit.update({ where: { id: unit.id }, data: {
            floor: khadeza_a4_seed_1.KHADEZA_A4.floor, size: khadeza_a4_seed_1.KHADEZA_A4.size, sizeUnit: khadeza_a4_seed_1.KHADEZA_A4.sizeUnit,
            price: khadeza_a4_seed_1.KHADEZA_A4.totalPrice, status: "SOLD", description: khadeza_a4_seed_1.KHADEZA_A4.description
        } });
    const rows = (0, khadeza_a4_seed_1.khadezaA4Schedule)(new Date(sale.saleDate));
    let plan = await prisma_1.prisma.installment.findFirst({
        where: { saleId: sale.id }, include: { schedule: { orderBy: { dueDate: "asc" } } }
    });
    if (!plan) {
        plan = await prisma_1.prisma.installment.create({ data: {
                client: khadeza_a4_seed_1.KHADEZA_A4.buyerName, clientPhone: null, projectId,
                unit: khadeza_a4_seed_1.KHADEZA_A4.unitNo, saleId: sale.id, unitId: unit.id,
                downPayment: khadeza_a4_seed_1.KHADEZA_A4.downPayment, totalAmount: due, paid: 0,
                schedule: { create: rows }
            },
            include: { schedule: { orderBy: { dueDate: "asc" } } } });
    }
    else {
        const exact = plan.schedule.length === rows.length && plan.schedule.every((r, i) => r.amount === rows[i].amount && r.label === rows[i].label);
        const anyPaid = plan.schedule.some((r) => r.paidAmount > 0);
        if (!exact && !anyPaid) {
            await prisma_1.prisma.installmentSchedule.deleteMany({ where: { installmentId: plan.id } });
            await prisma_1.prisma.installmentSchedule.createMany({
                data: rows.map((r) => ({ ...r, installmentId: plan.id }))
            });
        }
        await prisma_1.prisma.installment.update({ where: { id: plan.id }, data: {
                client: khadeza_a4_seed_1.KHADEZA_A4.buyerName, clientPhone: null, unit: khadeza_a4_seed_1.KHADEZA_A4.unitNo,
                unitId: unit.id, downPayment: khadeza_a4_seed_1.KHADEZA_A4.downPayment, totalAmount: due
            } });
    }
    return { unitId: unit.id, saleId: sale.id, schedule: rows.length };
}
router.post("/seed-demo", auth_1.authenticate, async (_req, res) => {
    try {
        let project = await prisma_1.prisma.project.findFirst({ where: { name: "HET Khadeza (Demo)" } });
        if (project) {
            const c = await prisma_1.prisma.propertyUnit.count({ where: { projectId: project.id } });
            if (c >= 8) {
                // Already seeded (possibly before brand/qty/cost existed): heal the
                // material rows in place instead of returning with blank columns.
                const backfilled = await backfillDemoMaterials(project.id);
                const a4 = await ensureKhadezaA4(project.id);
                return res.json({ success: true, data: { projectId: project.id, already: true, backfilled, a4 } });
            }
        }
        if (!project)
            project = await prisma_1.prisma.project.create({ data: { name: "HET Khadeza (Demo)", location: "Jolshiri Abashon, Dhaka", type: "Residential", status: "ACTIVE", budget: 120000000, startDate: new Date("2026-01-01"), endDate: new Date("2028-12-31"), manager: "Henry Joy Saha", totalUnits: 8, description: "Demo project for sir presentation - 8 flats" } });
        const flats = [["A1", "1", 1250, 8500000], ["A2", "1", 1250, 8500000], ["B1", "2", 1450, 9800000], ["B2", "2", 1450, 9800000], ["C1", "3", 1650, 11200000], ["C2", "3", 1650, 11200000], ["D1", "4", 1850, 12800000], ["D2", "4", 1850, 12800000]];
        const buyers = [
            { unit: "A1", name: "Demo Buyer Rahim Uddin", phone: "01711111111", down: 1700000, monthsAgo: 4, items: [["Premium marble tiles", "Dami tiles nibe"], ["Premium sanitary fittings", ""]] },
            { unit: "B1", name: "Demo Buyer Fatema Begum", phone: "01722222222", down: 2000000, monthsAgo: 2, items: [["No tiles - own arrangement", "Will not install tiles"], ["Premium paint", ""]] },
            { unit: "C1", name: "Demo Buyer Tanvir Ahmed", phone: "01733333333", down: 2500000, monthsAgo: 1, items: [["Modular kitchen cabinet", ""], ["Solid teak main door", ""]] },
            { unit: "D1", name: "Demo Buyer Sharmin Akter", phone: "01744444444", down: 3000000, monthsAgo: 0, items: [["Standard tiles", ""]] },
        ];
        for (const [unitNo, floor, size, price] of flats) {
            let unit = await prisma_1.prisma.propertyUnit.findFirst({ where: { projectId: project.id, unitNo } });
            if (!unit)
                unit = await prisma_1.prisma.propertyUnit.create({ data: { unitNo, floor, size, sizeUnit: "SFT", facing: "South", type: "FLAT", price, status: "AVAILABLE", projectId: project.id } });
            const b = buyers.find((x) => x.unit === unitNo);
            if (!b)
                continue;
            let sale = await prisma_1.prisma.propertySale.findFirst({ where: { unitId: unit.id } });
            if (!sale) {
                const saleDate = new Date();
                saleDate.setMonth(saleDate.getMonth() - b.monthsAgo);
                let booking = await prisma_1.prisma.propertyBooking.findFirst({ where: { unitId: unit.id, customerName: b.name } });
                if (!booking)
                    booking = await prisma_1.prisma.propertyBooking.create({ data: { bookingNo: `BK-DEMO-${unitNo}-${Date.now()}`, customerName: b.name, customerPhone: b.phone, bookingAmount: 200000, status: "CONVERTED", projectId: project.id, unitId: unit.id } });
                const due = price - b.down;
                const count = 36;
                const per = Math.round(due / count);
                sale = await prisma_1.prisma.propertySale.create({ data: { saleNo: `SAL-DEMO-${unitNo}-${Date.now()}`, customerName: b.name, customerPhone: b.phone, customerAddress: "Dhaka, Bangladesh", saleDate, saleAmount: price, downPayment: b.down, paidAmount: b.down, dueAmount: due, installmentCount: count, installmentAmount: per, status: "PARTIAL", projectId: project.id, unitId: unit.id, bookingId: booking.id } });
                await prisma_1.prisma.propertyUnit.update({ where: { id: unit.id }, data: { status: "SOLD" } });
                const start = new Date(saleDate);
                start.setMonth(start.getMonth() + 1);
                const existingPlan = await prisma_1.prisma.installment.findFirst({ where: { saleId: sale.id } });
                if (!existingPlan)
                    await prisma_1.prisma.installment.create({ data: { client: b.name, clientPhone: b.phone, projectId: project.id, unit: unitNo, saleId: sale.id, unitId: unit.id, downPayment: b.down, totalAmount: due, paid: 0, schedule: { create: (0, real_estate_validation_1.buildSchedule)(due, count, start, per) } } });
            }
            for (const [itemName, note] of b.items) {
                const detail = demoMaterialDetail(itemName) || {};
                const existingChoice = await mc().findFirst({ where: { projectId: project.id, unitId: unit.id, itemName } });
                if (!existingChoice) {
                    await mc().create({ data: { projectId: project.id, unitId: unit.id, saleId: sale.id, customerName: b.name, itemName, note: note || null, ...detail } });
                }
            }
        }
        // one booked flat
        const a2 = await prisma_1.prisma.propertyUnit.findFirst({ where: { projectId: project.id, unitNo: "A2" } });
        if (a2 && a2.status === "AVAILABLE") {
            const existingBooking = await prisma_1.prisma.propertyBooking.findFirst({ where: { unitId: a2.id, status: "ACTIVE" } });
            if (!existingBooking)
                await prisma_1.prisma.propertyBooking.create({ data: { bookingNo: `BK-DEMO-A2-${Date.now()}`, customerName: "Demo Buyer Kamal Hossain", customerPhone: "01755555555", bookingAmount: 200000, status: "ACTIVE", projectId: project.id, unitId: a2.id } });
            await prisma_1.prisma.propertyUnit.update({ where: { id: a2.id }, data: { status: "BOOKED" } });
        }
        const backfilled = await backfillDemoMaterials(project.id);
        const a4 = await ensureKhadezaA4(project.id);
        res.json({ success: true, data: { projectId: project.id, backfilled, a4 } });
    }
    catch (e) {
        res.status((0, real_estate_validation_1.errorStatus)(e, 500)).json({ error: e.message });
    }
});
exports.default = router;
//# sourceMappingURL=real-estate.routes.js.map