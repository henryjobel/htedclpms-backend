"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const prisma_1 = require("../lib/prisma");
const auth_1 = require("../middleware/auth");
const router = (0, express_1.Router)();
function validateAssignment(body) {
    const shareCount = Number(body.shareCount ?? 0);
    const shareValue = Number(body.shareValue ?? 0);
    if (!body.investorId || !body.projectId)
        return "investorId and projectId are required";
    if (!Number.isInteger(shareCount) || shareCount < 0)
        return "shareCount must be a non-negative integer";
    if (!Number.isFinite(shareValue) || shareValue < 0)
        return "shareValue must be a non-negative number";
    return null;
}
function validateConfig(body) {
    const totalShares = Number(body.totalShares ?? 0);
    const shareValue = Number(body.shareValue ?? 0);
    if (!body.configName || String(body.configName).trim() === "")
        return "configName is required";
    if (!Number.isInteger(totalShares) || totalShares < 0)
        return "totalShares must be a non-negative integer";
    if (!Number.isFinite(shareValue) || shareValue < 0)
        return "shareValue must be a non-negative number";
    return null;
}
// ── Share Assignments ────────────────────────────────────────────────
router.get("/assignments", auth_1.authenticate, async (_req, res) => {
    try {
        const assignments = await prisma_1.prisma.shareAssignment.findMany({
            include: {
                investor: { select: { id: true, name: true, phone: true } },
                project: { select: { id: true, name: true } },
            },
            orderBy: { createdAt: "desc" },
        });
        res.json({ success: true, data: assignments });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
router.post("/assignments", auth_1.authenticate, async (req, res) => {
    try {
        const validationError = validateAssignment(req.body);
        if (validationError)
            return res.status(400).json({ error: validationError });
        const assignment = await prisma_1.prisma.shareAssignment.create({ data: req.body });
        res.status(201).json({ success: true, data: assignment });
    }
    catch (err) {
        res.status(400).json({ error: err.message });
    }
});
router.put("/assignments/:id", auth_1.authenticate, async (req, res) => {
    try {
        const validationError = validateAssignment(req.body);
        if (validationError)
            return res.status(400).json({ error: validationError });
        const assignment = await prisma_1.prisma.shareAssignment.update({ where: { id: req.params.id }, data: req.body });
        res.json({ success: true, data: assignment });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
router.delete("/assignments/:id", auth_1.authenticate, async (req, res) => {
    try {
        await prisma_1.prisma.shareAssignment.delete({ where: { id: req.params.id } });
        res.json({ success: true });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
// ── Share Config ──────────────────────────────────────────────────────
router.get("/configs", auth_1.authenticate, async (_req, res) => {
    try {
        const configs = await prisma_1.prisma.shareProjectConfig.findMany({
            include: { project: { select: { id: true, name: true } } },
            orderBy: { createdAt: "desc" },
        });
        res.json({ success: true, data: configs });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
router.post("/configs", auth_1.authenticate, async (req, res) => {
    try {
        const validationError = validateConfig(req.body);
        if (validationError)
            return res.status(400).json({ error: validationError });
        const config = await prisma_1.prisma.shareProjectConfig.create({ data: req.body });
        res.status(201).json({ success: true, data: config });
    }
    catch (err) {
        res.status(400).json({ error: err.message });
    }
});
router.put("/configs/:id", auth_1.authenticate, async (req, res) => {
    try {
        const validationError = validateConfig(req.body);
        if (validationError)
            return res.status(400).json({ error: validationError });
        const config = await prisma_1.prisma.shareProjectConfig.update({ where: { id: req.params.id }, data: req.body });
        res.json({ success: true, data: config });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
router.delete("/configs/:id", auth_1.authenticate, async (req, res) => {
    try {
        await prisma_1.prisma.shareProjectConfig.delete({ where: { id: req.params.id } });
        res.json({ success: true });
    }
    catch {
        res.status(500).json({ error: "Server error" });
    }
});
exports.default = router;
//# sourceMappingURL=share-project.routes.js.map