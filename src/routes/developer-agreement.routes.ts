import { Router, Request, Response } from "express";
import { prisma } from "../lib/prisma";
import { authenticate } from "../middleware/auth";
import { parseAgreementInput } from "../lib/developer-agreement";

// Developer Agreement — Project-wise Land Owner Info (Henry, 2026-12-26).
const router = Router();
const include = { project: { select: { id: true, name: true } } };

router.get("/", authenticate, async (req: Request, res: Response) => {
  try {
    const where: Record<string, unknown> = {};
    if (req.query.projectId) where.projectId = String(req.query.projectId);
    if (req.query.projectType) where.projectType = String(req.query.projectType).toUpperCase();
    const data = await prisma.developerAgreement.findMany({ where, include, orderBy: { createdAt: "desc" } });
    res.json({ success: true, data });
  } catch (e) { res.status(500).json({ error: (e as Error).message }); }
});

router.post("/", authenticate, async (req: Request, res: Response) => {
  try {
    const data = parseAgreementInput(req.body || {});
    if (data.projectId) {
      const project = await prisma.project.findUnique({ where: { id: data.projectId }, select: { id: true } });
      if (!project) return res.status(400).json({ error: "Selected project not found" });
    }
    const created = await prisma.developerAgreement.create({ data, include });
    res.status(201).json({ success: true, data: created });
  } catch (e) { res.status(400).json({ error: (e as Error).message }); }
});

router.put("/:id", authenticate, async (req: Request, res: Response) => {
  try {
    const data = parseAgreementInput(req.body || {});
    if (data.projectId) {
      const project = await prisma.project.findUnique({ where: { id: data.projectId }, select: { id: true } });
      if (!project) return res.status(400).json({ error: "Selected project not found" });
    }
    const updated = await prisma.developerAgreement.update({ where: { id: req.params.id as string }, data, include });
    res.json({ success: true, data: updated });
  } catch (e) { res.status(400).json({ error: (e as Error).message }); }
});

router.delete("/:id", authenticate, async (req: Request, res: Response) => {
  try {
    await prisma.developerAgreement.delete({ where: { id: req.params.id as string } });
    res.json({ success: true });
  } catch (e) { res.status(400).json({ error: (e as Error).message }); }
});

export default router;
