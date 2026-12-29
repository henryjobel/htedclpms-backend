"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const prisma_1 = require("../lib/prisma");
const auth_1 = require("../middleware/auth");
const router = (0, express_1.Router)();
function validateAssignment(body) {
    const contractValue = Number(body.contractValue ?? 0);
    const paid = Number(body.paid ?? 0);
    if (!body.projectId)
        return "projectId is required";
    if (!Number.isFinite(contractValue) || contractValue < 0)
        return "contractValue must be a non-negative number";
    if (!Number.isFinite(paid) || paid < 0 || paid > contractValue)
        return "paid must be between 0 and contractValue";
    const startDate = new Date(String(body.startDate || ""));
    if (Number.isNaN(startDate.getTime()))
        return "valid startDate is required";
    if (body.endDate && Number.isNaN(new Date(String(body.endDate)).getTime()))
        return "endDate must be valid";
    if (body.endDate && new Date(String(body.endDate)) < startDate)
        return "endDate cannot be before startDate";
    return null;
}
// GET /api/contractors
router.get("/", auth_1.authenticate, async (req, res) => {
    try {
        const contractors = await prisma_1.prisma.contractor.findMany({
            where: { isActive: true },
            include: {
                assignments: {
                    include: { project: { select: { name: true } } },
                    where: { status: "active" },
                },
            },
            orderBy: { name: "asc" },
        });
        res.json({ success: true, data: contractors });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
// POST /api/contractors
router.post("/", auth_1.authenticate, async (req, res) => {
    try {
        const contractor = await prisma_1.prisma.contractor.create({ data: req.body });
        res.status(201).json({ success: true, data: contractor });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
// PUT /api/contractors/:id
router.put("/:id", auth_1.authenticate, async (req, res) => {
    try {
        const contractorId = req.params.id;
        const contractor = await prisma_1.prisma.contractor.update({ where: { id: contractorId }, data: req.body });
        res.json({ success: true, data: contractor });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
// POST /api/contractors/:id/assign
router.post("/:id/assign", auth_1.authenticate, async (req, res) => {
    try {
        const validationError = validateAssignment(req.body);
        if (validationError)
            return res.status(400).json({ error: validationError });
        const contractorId = req.params.id;
        const assignment = await prisma_1.prisma.contractorAssignment.create({
            data: { ...req.body, contractorId },
            include: { project: { select: { name: true } } },
        });
        res.status(201).json({ success: true, data: assignment });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
// POST /api/contractors/assignments/:id/pay
router.post("/assignments/:id/pay", auth_1.authenticate, async (req, res) => {
    try {
        const amount = Number(req.body.amount || 0);
        const assignmentId = req.params.id;
        if (!Number.isFinite(amount) || amount <= 0)
            return res.status(400).json({ error: "Payment amount must be greater than zero" });
        const existing = await prisma_1.prisma.contractorAssignment.findUnique({ where: { id: assignmentId } });
        if (!existing)
            return res.status(404).json({ error: "Assignment not found" });
        if (existing.paid + amount > existing.contractValue)
            return res.status(400).json({ error: "Payment exceeds contract value" });
        const assignment = await prisma_1.prisma.contractorAssignment.update({
            where: { id: assignmentId },
            data: { paid: { increment: amount } },
        });
        res.json({ success: true, data: assignment });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
// DELETE /api/contractors/:id
router.delete("/:id", auth_1.authenticate, async (req, res) => {
    try {
        const contractorId = req.params.id;
        await prisma_1.prisma.contractor.update({ where: { id: contractorId }, data: { isActive: false } });
        res.json({ success: true, message: "Contractor deleted" });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
exports.default = router;
//# sourceMappingURL=contractor.routes.js.map