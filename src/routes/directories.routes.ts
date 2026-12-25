import { Router, Request, Response } from "express";
import { prisma } from "../lib/prisma";
import { authenticate } from "../middleware/auth";
import { summarizeUnit } from "../lib/unit-summary";

// Contractor / Consultant / Supplier directories + project team links +
// one-place project overview (flats, buyers, budget, day-to-day account).
// Henry request 2026-12-22.
const router = Router();
const TYPES = ["CONTRACTOR", "CONSULTANT", "ENGINEER", "ACCOUNTANT", "SUPPLIER", "OTHER"];
const num = (v: unknown) => { const n = Number(v ?? 0); return Number.isFinite(n) ? n : 0; };
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const date = (v: unknown) => { if (!v) return undefined; const d = new Date(String(v)); return Number.isNaN(d.getTime()) ? undefined : d; };

function partyData(body: Record<string, unknown>) {
  return {
    projectId: String(body.projectId || ""),
    partyType: TYPES.includes(String(body.partyType)) ? String(body.partyType) : "OTHER",
    partyId: str(body.partyId), name: String(body.name || "").trim(),
    company: str(body.company), role: str(body.role), phone: str(body.phone),
    email: str(body.email), address: str(body.address),
    contractValue: num(body.contractValue), paidAmount: num(body.paidAmount),
    startDate: date(body.startDate), endDate: date(body.endDate),
    status: str(body.status) || "active", notes: str(body.notes),
  };
}

// GET /api/directories — unified contractor + consultant + supplier directory
router.get("/", authenticate, async (_req: Request, res: Response) => {
  try {
    const [contractors, consultants, suppliers, parties] = await Promise.all([
      prisma.contractor.findMany({ where: { isActive: true }, include: { assignments: { include: { project: { select: { id: true, name: true } } } } }, orderBy: { name: "asc" } }),
      prisma.designConsultant.findMany({ where: { isActive: true }, include: { designRecords: { include: { project: { select: { id: true, name: true } } } } }, orderBy: { name: "asc" } }),
      prisma.supplier.findMany({ where: { isActive: true }, include: {
        purchaseOrders: { select: { project: { select: { id: true, name: true } } } },
        bills: { select: { project: { select: { id: true, name: true } } } },
      }, orderBy: { name: "asc" } }),
      prisma.projectParty.findMany({ where: { status: "active" }, include: { project: { select: { id: true, name: true } } }, orderBy: { createdAt: "desc" } }),
    ]);
    const partyProjects = (type: string, row: { id: string; name: string }) =>
      parties.filter((pt: any) => pt.partyType === type && (pt.partyId === row.id || pt.name.trim().toLowerCase() === row.name.trim().toLowerCase()))
        .map((pt: any) => pt.project?.name).filter(Boolean) as string[];
    const withProjects = (rows: any[], type: string, own: (r: any) => (string | undefined)[]) =>
      rows.map((r) => ({ ...r, projects: [...new Set([...own(r).filter(Boolean) as string[], ...partyProjects(type, r)])] }));
    res.json({ success: true, data: {
      contractors: withProjects(contractors, "CONTRACTOR", (r) => r.assignments.map((a: any) => a.project?.name)),
      consultants: withProjects(consultants, "CONSULTANT", (r) => r.designRecords.map((d: any) => d.project?.name)),
      suppliers: withProjects(suppliers, "SUPPLIER", (r) => [
        ...r.purchaseOrders.map((po: any) => po.project?.name),
        ...r.bills.map((b: any) => b.project?.name),
      ]),
      parties,
    } });
  } catch (e) { res.status(500).json({ error: (e as Error).message }); }
});

// Project team links CRUD
router.get("/project-parties", authenticate, async (req: Request, res: Response) => {
  const where = req.query.projectId ? { projectId: String(req.query.projectId) } : {};
  const data = await prisma.projectParty.findMany({ where, include: { project: { select: { id: true, name: true } } }, orderBy: { createdAt: "desc" } });
  res.json({ success: true, data });
});
router.post("/project-parties", authenticate, async (req: Request, res: Response) => {
  const d = partyData(req.body || {});
  if (!d.projectId || !d.name) return res.status(400).json({ error: "projectId and name are required" });
  if (d.contractValue < 0 || d.paidAmount < 0 || (d.contractValue > 0 && d.paidAmount > d.contractValue))
    return res.status(400).json({ error: "paidAmount must be between 0 and contractValue" });
  const project = await prisma.project.findUnique({ where: { id: d.projectId }, select: { id: true } });
  if (!project) return res.status(404).json({ error: "Project not found" });
  const data = await prisma.projectParty.create({ data: d });
  res.status(201).json({ success: true, data });
});
router.put("/project-parties/:id", authenticate, async (req: Request, res: Response) => {
  const d = partyData(req.body || {});
  if (!d.name) return res.status(400).json({ error: "name is required" });
  const data = await prisma.projectParty.update({ where: { id: req.params.id as string }, data: d });
  res.json({ success: true, data });
});
router.delete("/project-parties/:id", authenticate, async (req: Request, res: Response) => {
  await prisma.projectParty.update({ where: { id: req.params.id as string }, data: { status: "inactive" } });
  res.json({ success: true, message: "Removed from project team" });
});

// GET /api/directories/project-overview/:projectId — everything in one place
router.get("/project-overview/:projectId", authenticate, async (req: Request, res: Response) => {
  try {
    const projectId = req.params.projectId as string;
    const project = await prisma.project.findUnique({ where: { id: projectId } });
    if (!project) return res.status(404).json({ error: "Project not found" });
    const [parties, contractorAssigns, designRecords, units, sales, bookings, installments, vouchers, expenses, bills] = await Promise.all([
      prisma.projectParty.findMany({ where: { projectId, status: "active" }, orderBy: { partyType: "asc" } }),
      prisma.contractorAssignment.findMany({ where: { projectId }, include: { contractor: { select: { id: true, name: true, specialty: true, phone: true, email: true } } } }),
      prisma.projectDesignRecord.findMany({ where: { projectId }, include: { consultant: { select: { id: true, name: true, company: true, consultantType: true, phone: true, email: true } } } }),
      prisma.propertyUnit.findMany({ where: { projectId }, orderBy: { unitNo: "asc" } }),
      prisma.propertySale.findMany({ where: { projectId }, orderBy: { createdAt: "desc" } }),
      prisma.propertyBooking.findMany({ where: { projectId }, orderBy: { createdAt: "desc" } }),
      prisma.installment.findMany({ where: { projectId }, include: { schedule: { orderBy: { dueDate: "asc" } } } }),
      prisma.voucher.findMany({ where: { projectId }, orderBy: { voucherDate: "desc" }, take: 200 }),
      prisma.projectExpense.findMany({ where: { projectId }, orderBy: { expenseDate: "desc" }, take: 200 }),
      prisma.bill.findMany({ where: { projectId }, orderBy: { billDate: "desc" }, take: 200 }),
    ]);
    const flats = units.map((u) => {
      const sum = summarizeUnit(u, sales, bookings);
      const s = sum.sale;
      const b = sum.booking;
      const inst = installments.find((i) => i.saleId === s?.id || i.unitId === u.id || (s && i.client === s.customerName && i.unit === u.unitNo));
      return {
        unitId: u.id, unitNo: u.unitNo, type: u.type, size: u.size, sizeUnit: u.sizeUnit,
        floor: (u as any).floor ?? null, facing: (u as any).facing ?? null,
        listPrice: sum.listPrice, salePrice: sum.salePrice, price: sum.listPrice,
        status: sum.effectiveStatus, effectiveStatus: sum.effectiveStatus, storedStatus: sum.storedStatus,
        booking: b ? { bookingId: b.id, name: b.customerName, phone: b.customerPhone, bookingAmount: b.bookingAmount, bookingDate: b.bookingDate, status: b.status } : null,
        buyer: s ? {
          saleId: s.id, name: s.customerName, phone: s.customerPhone, email: s.customerEmail,
          address: s.customerAddress, nid: s.customerNid, saleDate: s.saleDate,
          sellPrice: s.saleAmount, downPayment: s.downPayment, paidAmount: s.paidAmount,
          dueAmount: s.dueAmount, installmentCount: s.installmentCount,
          installmentAmount: s.installmentAmount, status: s.status, kind: "SALE",
        } : b ? {
          bookingId: b.id, name: b.customerName, phone: b.customerPhone,
          sellPrice: null, downPayment: b.bookingAmount, paidAmount: null,
          dueAmount: null, installmentCount: null, installmentAmount: null,
          status: b.status, kind: "BOOKING",
        } : null,
        installment: inst ? { id: inst.id, totalAmount: inst.totalAmount, paid: inst.paid, downPayment: inst.downPayment, status: inst.status, schedule: inst.schedule } : null,
      };
    });
    // Day-to-day account: money in / out by date
    const dayBook = [
      ...vouchers.map((v) => ({ date: v.voucherDate, kind: v.type === "RECEIPT" ? "IN" : "OUT", source: `Voucher ${v.voucherNo} (${v.type})`, description: v.description || "", amount: v.amount, status: v.status })),
      ...expenses.map((e) => ({ date: e.expenseDate, kind: "OUT", source: `Expense: ${e.category}`, description: e.description || "", amount: e.amount, status: "recorded" })),
      ...sales.map((s) => ({ date: s.saleDate, kind: "IN", source: `Flat sale ${s.saleNo} — ${s.customerName}`, description: `Down payment ৳${s.downPayment}`, amount: s.paidAmount, status: s.status })),
    ].sort((a, b) => +new Date(b.date) - +new Date(a.date));
    const totals = {
      budget: project.budget,
      flatsTotal: units.length, flatsSold: flats.filter((f) => f.effectiveStatus === "SOLD" || f.effectiveStatus === "HANDED_OVER").length,
      flatsBooked: flats.filter((f) => f.effectiveStatus === "BOOKED").length,
      flatsAvailable: flats.filter((f) => f.effectiveStatus === "AVAILABLE").length,
      listValue: units.reduce((a, u) => a + u.price, 0),
      sellValue: sales.filter((x) => x.status !== "CANCELLED").reduce((a, s) => a + s.saleAmount, 0),
      collected: sales.filter((x) => x.status !== "CANCELLED").reduce((a, s) => a + s.paidAmount, 0),
      due: sales.filter((x) => x.status !== "CANCELLED").reduce((a, s) => a + s.dueAmount, 0),
      partyContract: parties.reduce((a, p) => a + p.contractValue, 0) + contractorAssigns.reduce((a, c) => a + c.contractValue, 0)
        + designRecords.reduce((a, d) => a + (d.feeAmount || 0), 0),
      partyPaid: parties.reduce((a, p) => a + p.paidAmount, 0) + contractorAssigns.reduce((a, c) => a + c.paid, 0)
        + designRecords.reduce((a, d) => a + (d.paidAmount || 0), 0),
      consultantContract: designRecords.reduce((a, d) => a + (d.feeAmount || 0), 0),
      consultantPaid: designRecords.reduce((a, d) => a + (d.paidAmount || 0), 0),
      expenseTotal: expenses.reduce((a, e) => a + e.amount, 0),
      billTotal: bills.reduce((a, b) => a + b.amount, 0),
    };
    res.json({ success: true, data: { project, parties, contractorAssigns, designRecords, flats, dayBook, totals } });
  } catch (e) { res.status(500).json({ error: (e as Error).message }); }
});

export default router;
