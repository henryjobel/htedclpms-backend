"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const prisma_1 = require("../lib/prisma");
const auth_1 = require("../middleware/auth");
const developer_agreement_1 = require("../lib/developer-agreement");
// Developer Agreement — Project-wise Land Owner Info (Henry, 2026-12-26).
const router = (0, express_1.Router)();
const include = { project: { select: { id: true, name: true } } };
router.get("/", auth_1.authenticate, async (req, res) => {
    try {
        const where = {};
        if (req.query.projectId)
            where.projectId = String(req.query.projectId);
        if (req.query.projectType)
            where.projectType = String(req.query.projectType).toUpperCase();
        const data = await prisma_1.prisma.developerAgreement.findMany({ where, include, orderBy: { createdAt: "desc" } });
        res.json({ success: true, data });
    }
    catch (e) {
        res.status(500).json({ error: e.message });
    }
});
router.post("/", auth_1.authenticate, async (req, res) => {
    try {
        const data = (0, developer_agreement_1.parseAgreementInput)(req.body || {});
        if (data.projectId) {
            const project = await prisma_1.prisma.project.findUnique({ where: { id: data.projectId }, select: { id: true } });
            if (!project)
                return res.status(400).json({ error: "Selected project not found" });
        }
        const created = await prisma_1.prisma.developerAgreement.create({ data, include });
        res.status(201).json({ success: true, data: created });
    }
    catch (e) {
        res.status(400).json({ error: e.message });
    }
});
router.put("/:id", auth_1.authenticate, async (req, res) => {
    try {
        const data = (0, developer_agreement_1.parseAgreementInput)(req.body || {});
        if (data.projectId) {
            const project = await prisma_1.prisma.project.findUnique({ where: { id: data.projectId }, select: { id: true } });
            if (!project)
                return res.status(400).json({ error: "Selected project not found" });
        }
        const updated = await prisma_1.prisma.developerAgreement.update({ where: { id: req.params.id }, data, include });
        res.json({ success: true, data: updated });
    }
    catch (e) {
        res.status(400).json({ error: e.message });
    }
});
router.delete("/:id", auth_1.authenticate, async (req, res) => {
    try {
        await prisma_1.prisma.developerAgreement.delete({ where: { id: req.params.id } });
        res.json({ success: true });
    }
    catch (e) {
        res.status(400).json({ error: e.message });
    }
});
exports.default = router;
//# sourceMappingURL=developer-agreement.routes.js.map