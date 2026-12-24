// @ts-nocheck
import { Router, Request, Response } from "express";
import { prisma } from "../lib/prisma";
import { authenticate } from "../middleware/auth";

const router = Router();

function getAgingBucket(daysOverdue: number) {
  if (daysOverdue <= 0) return "Current";
  if (daysOverdue <= 30) return "1-30 Days";
  if (daysOverdue <= 60) return "31-60 Days";
  if (daysOverdue <= 90) return "61-90 Days";
  return "90+ Days";
}

// GET /api/real-estate/summary
router.get("/summary", authenticate, async (_req: Request, res: Response) => {
  try {
    const [units, bookings, sales] = await Promise.all([
      prisma.propertyUnit.findMany(),
      prisma.propertyBooking.findMany(),
      prisma.propertySale.findMany(),
    ]);

    const totalSales = sales.reduce((sum, item) => sum + item.saleAmount, 0);
    const totalCollected = sales.reduce((sum, item) => sum + item.paidAmount, 0);
    const totalDue = sales.reduce((sum, item) => sum + item.dueAmount, 0);

    res.json({
      success: true,
      data: {
        totalUnits: units.length,
        availableUnits: units.filter((item) => item.status === "AVAILABLE").length,
        bookedUnits: units.filter((item) => item.status === "BOOKED").length,
        soldUnits: units.filter((item) => item.status === "SOLD").length,
        totalBookings: bookings.length,
        totalSales,
        totalCollected,
        totalDue,
      },
    });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// GET /api/real-estate/collection-report
router.get("/collection-report", authenticate, async (_req: Request, res: Response) => {
  try {
    const sales = await prisma.propertySale.findMany({
      include: {
        project: { select: { name: true } },
        unit: { select: { unitNo: true, type: true } },
      },
      orderBy: { saleDate: "desc" },
    });

    const monthlyCollectionsMap = new Map<string, { period: string; collected: number; sales: number; due: number }>();
    const projectSummaryMap = new Map<
      string,
      { projectId: string; projectName: string; totalSales: number; collected: number; due: number; units: number }
    >();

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
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// GET /api/real-estate/aging-report
router.get("/aging-report", authenticate, async (_req: Request, res: Response) => {
  try {
    const now = new Date();
    const sales = await prisma.propertySale.findMany({
      where: { dueAmount: { gt: 0 } },
      include: {
        project: { select: { name: true } },
        unit: { select: { unitNo: true, type: true } },
      },
      orderBy: { saleDate: "asc" },
    });

    const bucketMap = new Map<string, number>([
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
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// GET /api/real-estate/blocks
router.get("/blocks", authenticate, async (_req: Request, res: Response) => {
  try {
    const blocks = await prisma.propertyBlock.findMany({
      include: { project: { select: { name: true } } },
      orderBy: { createdAt: "desc" },
    });
    res.json({ success: true, data: blocks });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

router.post("/blocks", authenticate, async (req: Request, res: Response) => {
  try {
    const block = await prisma.propertyBlock.create({ data: req.body });
    res.status(201).json({ success: true, data: block });
  } catch (err: unknown) {
    res.status(400).json({ error: (err as Error).message });
  }
});

router.put("/blocks/:id", authenticate, async (req: Request, res: Response) => {
  try {
    const block = await prisma.propertyBlock.update({
      where: { id: req.params.id as string },
      data: req.body,
    });
    res.json({ success: true, data: block });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

router.delete("/blocks/:id", authenticate, async (req: Request, res: Response) => {
  try {
    const blockId = req.params.id as string;
    await prisma.$transaction([
      prisma.propertyUnit.updateMany({ where: { blockId }, data: { blockId: null } }),
      prisma.propertyBlock.delete({ where: { id: blockId } }),
    ]);
    res.json({ success: true, message: "Block deleted" });
  } catch (err: unknown) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// GET /api/real-estate/roads
router.get("/roads", authenticate, async (_req: Request, res: Response) => {
  try {
    const roads = await prisma.propertyRoad.findMany({
      include: { project: { select: { name: true } } },
      orderBy: { createdAt: "desc" },
    });
    res.json({ success: true, data: roads });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

router.post("/roads", authenticate, async (req: Request, res: Response) => {
  try {
    const road = await prisma.propertyRoad.create({ data: req.body });
    res.status(201).json({ success: true, data: road });
  } catch (err: unknown) {
    res.status(400).json({ error: (err as Error).message });
  }
});

router.put("/roads/:id", authenticate, async (req: Request, res: Response) => {
  try {
    const road = await prisma.propertyRoad.update({
      where: { id: req.params.id as string },
      data: req.body,
    });
    res.json({ success: true, data: road });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

router.delete("/roads/:id", authenticate, async (req: Request, res: Response) => {
  try {
    const roadId = req.params.id as string;
    await prisma.$transaction([
      prisma.propertyUnit.updateMany({ where: { roadId }, data: { roadId: null } }),
      prisma.propertyRoad.delete({ where: { id: roadId } }),
    ]);
    res.json({ success: true, message: "Road deleted" });
  } catch (err: unknown) {
    res.status(400).json({ error: (err as Error).message });
  }
});

const UNIT_TYPES = ["FLAT", "LAND", "SHOP", "OFFICE"];
const UNIT_STATUSES = ["AVAILABLE", "BOOKED", "SOLD", "HANDED_OVER", "HOLD"];
const UNIT_TRANSITIONS: Record<string, string[]> = {
  AVAILABLE: ["BOOKED", "HOLD"],
  BOOKED: ["AVAILABLE", "SOLD"],
  SOLD: ["HANDED_OVER"],
  HANDED_OVER: ["SOLD"],
  HOLD: ["AVAILABLE"],
};


// Buyer phone fallback: sale form may leave customerPhone empty while the
// booking (or a prior installment plan for same buyer/unit) has it.
async function resolveCustomerPhone(tx: any, opts: { customerPhone?: unknown; bookingId?: unknown; unitId?: unknown; customerName?: unknown }): Promise<string | null> {
  const direct = typeof opts.customerPhone === "string" ? opts.customerPhone.trim() : "";
  if (direct) return direct;
  if (opts.bookingId) {
    const b = await tx.propertyBooking.findUnique({ where: { id: String(opts.bookingId) }, select: { customerPhone: true } });
    if (b?.customerPhone?.trim()) return b.customerPhone.trim();
  }
  if (opts.unitId) {
    const b = await tx.propertyBooking.findFirst({ where: { unitId: String(opts.unitId), customerPhone: { not: null } }, orderBy: { bookingDate: "desc" }, select: { customerPhone: true } });
    if (b?.customerPhone?.trim()) return b.customerPhone.trim();
    const plan = await tx.installment.findFirst({ where: { unitId: String(opts.unitId), clientPhone: { not: null } }, orderBy: { createdAt: "desc" }, select: { clientPhone: true } });
    if (plan?.clientPhone?.trim()) return plan.clientPhone.trim();
  }
  if (opts.customerName) {
    const b = await tx.propertyBooking.findFirst({ where: { customerName: String(opts.customerName), customerPhone: { not: null } }, orderBy: { bookingDate: "desc" }, select: { customerPhone: true } });
    if (b?.customerPhone?.trim()) return b.customerPhone.trim();
  }
  return null;
}

// Allocate a payment delta across a sale's installment schedule:
// positive = oldest-first (partial supported), negative = reverse newest-first.
async function allocateToSchedule(tx: any, sale: { id: string; unitId: string; customerName?: string; customerPhone?: string | null }, delta: number) {
  if (!delta) return;
  const plan = await tx.installment.findFirst({
    where: { OR: [{ saleId: sale.id }, { unitId: sale.unitId }] },
    include: { schedule: { orderBy: { dueDate: "asc" } } }, orderBy: { createdAt: "desc" },
  });
  if (!plan) return;
  let left = Math.abs(delta);
  const rows = delta > 0 ? plan.schedule : [...plan.schedule].reverse();
  for (const row of rows) {
    if (left <= 0) break;
    if (delta > 0) {
      const remaining = row.amount - row.paidAmount;
      if (remaining <= 0) continue;
      const take = Math.min(remaining, left); left -= take;
      const newPaid = row.paidAmount + take;
      await tx.installmentSchedule.update({ where: { id: row.id },
        data: { paidAmount: newPaid, paidDate: new Date(), status: newPaid >= row.amount ? "paid" : "partial" } });
    } else {
      if (row.paidAmount <= 0) continue;
      const take = Math.min(row.paidAmount, left); left -= take;
      const newPaid = row.paidAmount - take;
      await tx.installmentSchedule.update({ where: { id: row.id },
        data: { paidAmount: newPaid, paidDate: newPaid > 0 ? row.paidDate : null, status: newPaid >= row.amount ? "paid" : newPaid > 0 ? "partial" : "unpaid" } });
    }
  }
  const applied = Math.abs(delta) - left;
  const planPaid = Math.max(0, Math.min(plan.totalAmount, plan.paid + (delta > 0 ? applied : -applied)));
  await tx.installment.update({ where: { id: plan.id },
    data: { paid: planPaid, status: planPaid >= plan.totalAmount ? "COMPLETED" : "ACTIVE",
      ...(sale.customerPhone ? { clientPhone: sale.customerPhone } : {}),
      ...(sale.customerName ? { client: sale.customerName } : {}) } });
}

// Heal plans where Paid Amount was edited before allocation existed:
// when plan total == saleAmount - downPayment, schedule paid should equal
// paidAmount - downPayment. Allocate/reverse only the difference.
async function reconcileSchedule(tx: any, sale: any) {
  const plan = await tx.installment.findFirst({
    where: { OR: [{ saleId: sale.id }, { unitId: sale.unitId }] },
    include: { schedule: true }, orderBy: { createdAt: "desc" },
  });
  if (!plan) return;
  if (Math.abs((sale.saleAmount - plan.totalAmount) - (sale.downPayment || 0)) > 0.01) return;
  const target = Math.max(0, Math.min(plan.totalAmount, sale.paidAmount - (sale.downPayment || 0)));
  const current = plan.schedule.reduce((a: number, r: any) => a + r.paidAmount, 0);
  if (Math.abs(target - current) > 0.01) await allocateToSchedule(tx, sale, target - current);
}

// Monthly schedule rows; last row absorbs rounding remainder.
function buildSchedule(due: number, count: number, start: Date, per?: number) {
  const each = per && per > 0 ? per : due / count;
  return Array.from({ length: count }).map((_, i) => {
    const dueDate = new Date(start); dueDate.setMonth(dueDate.getMonth() + i);
    const amount = i === count - 1 ? Math.max(due - each * (count - 1), 0) : each;
    return { dueDate, amount, paidAmount: 0, status: "unpaid" };
  }).filter((r) => r.amount > 0);
}

// Whitelist + validate a unit payload. `existing` is set on update so a
// projectId change can be checked against the target project (existence,
// block/road ownership, duplicate unitNo) instead of failing as a raw 500.
async function buildUnitData(body: Record<string, unknown>, existing?: { id: string; projectId: string; blockId: string | null; roadId: string | null }) {
  const data: Record<string, unknown> = {};
  const projectId = body.projectId !== undefined ? String(body.projectId || "") : existing?.projectId;
  if (!projectId) throw Object.assign(new Error("projectId is required"), { status: 400 });
  const project = await prisma.project.findUnique({ where: { id: projectId }, select: { id: true } });
  if (!project) throw Object.assign(new Error("Project not found"), { status: 400 });
  data.projectId = projectId;

  if (body.unitNo !== undefined || !existing) {
    const unitNo = String(body.unitNo ?? "").trim();
    if (!unitNo) throw Object.assign(new Error("unitNo is required"), { status: 400 });
    data.unitNo = unitNo;
  }
  if (body.type !== undefined || !existing) {
    const type = String(body.type ?? "FLAT");
    if (!UNIT_TYPES.includes(type)) throw Object.assign(new Error(`type must be one of ${UNIT_TYPES.join(", ")}`), { status: 400 });
    data.type = type;
  }
  if (body.status !== undefined) {
    const status = String(body.status);
    if (!UNIT_STATUSES.includes(status)) throw Object.assign(new Error(`status must be one of ${UNIT_STATUSES.join(", ")}`), { status: 400 });
    data.status = status;
  }
  for (const key of ["size", "price"] as const) {
    if (body[key] !== undefined) {
      if (body[key] === null || body[key] === "") {
        data[key] = key === "size" ? null : 0;
      } else {
        const value = Number(body[key]);
        if (!Number.isFinite(value) || value < 0) throw Object.assign(new Error(`${key} must be a non-negative number`), { status: 400 });
        data[key] = value;
      }
    }
  }
  for (const key of ["sizeUnit", "facing", "floor", "description"] as const) {
    if (body[key] !== undefined) data[key] = body[key] === null || body[key] === "" ? null : String(body[key]);
  }

  // Block/road must belong to the (possibly new) project. When the project
  // changes and no block/road is supplied, drop the old project's links
  // rather than leaving the unit pointing at another project's block/road.
  const projectChanged = existing !== undefined && projectId !== existing.projectId;
  for (const key of ["blockId", "roadId"] as const) {
    if (body[key] !== undefined) {
      const value = body[key] ? String(body[key]) : null;
      if (value) {
        const row = key === "blockId"
          ? await prisma.propertyBlock.findUnique({ where: { id: value }, select: { projectId: true } })
          : await prisma.propertyRoad.findUnique({ where: { id: value }, select: { projectId: true } });
        const label = key === "blockId" ? "Block" : "Road";
        if (!row) throw Object.assign(new Error(`${label} not found`), { status: 400 });
        if (row.projectId !== projectId) throw Object.assign(new Error(`${label} does not belong to the selected project`), { status: 400 });
      }
      data[key] = value;
    } else if (projectChanged) {
      data[key] = null;
    }
  }

  const unitNo = (data.unitNo as string | undefined) ?? undefined;
  if (unitNo !== undefined || projectChanged) {
    const clash = await prisma.propertyUnit.findFirst({
      where: {
        projectId,
        unitNo: unitNo ?? (await prisma.propertyUnit.findUnique({ where: { id: existing!.id }, select: { unitNo: true } }))?.unitNo,
        ...(existing ? { id: { not: existing.id } } : {}),
      },
      select: { id: true },
    });
    if (clash) throw Object.assign(new Error("A unit with this unitNo already exists in the selected project"), { status: 409 });
  }
  return data;
}

// GET /api/real-estate/units
router.get("/units", authenticate, async (req: Request, res: Response) => {
  try {
    const { projectId, type, status, search } = req.query;
    const where: Record<string, unknown> = {};
    if (projectId) where.projectId = projectId;
    if (type) where.type = type;
    if (status) where.status = status;
    if (search) {
      const q = String(search);
      where.OR = [
        { unitNo: { contains: q, mode: "insensitive" } },
        { sales: { some: { customerName: { contains: q, mode: "insensitive" } } } },
        { bookings: { some: { customerName: { contains: q, mode: "insensitive" } } } },
      ];
    }
    const units = await prisma.propertyUnit.findMany({
      where: where as never,
      include: {
        project: { select: { id: true, name: true } },
        block: { select: { id: true, name: true } },
        road: { select: { id: true, name: true } },
        sales: { orderBy: { saleDate: "desc" }, take: 1, select: { id: true, customerName: true, customerPhone: true, saleAmount: true, paidAmount: true, dueAmount: true } },
        bookings: { where: { status: "ACTIVE" }, orderBy: { bookingDate: "desc" }, take: 1, select: { id: true, customerName: true, customerPhone: true } },
      },
      orderBy: { createdAt: "desc" },
    });
    res.json({ success: true, data: units });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// GET /api/real-estate/units/:id — flat detail: buyer, payment summary, schedule
router.get("/units/:id", authenticate, async (req: Request, res: Response) => {
  try {
    const unit = await prisma.propertyUnit.findUnique({
      where: { id: req.params.id as string },
      include: {
        project: { select: { id: true, name: true } },
        block: { select: { id: true, name: true } },
        road: { select: { id: true, name: true } },
        bookings: { orderBy: { bookingDate: "desc" } },
        sales: { orderBy: { saleDate: "desc" } },
      },
    });
    if (!unit) return res.status(404).json({ error: "Unit not found" });
    const sale = unit.sales[0] || null;
    const installment = sale
      ? await prisma.installment.findFirst({
          where: { OR: [{ saleId: sale.id }, { unitId: unit.id }] },
          include: { schedule: { orderBy: { dueDate: "asc" } } },
          orderBy: { createdAt: "desc" },
        })
      : null;
    const now = new Date();
    const schedule = (installment?.schedule || []).map((r) => ({
      ...r,
      remaining: Math.max(r.amount - r.paidAmount, 0),
      overdue: r.status !== "paid" && r.dueDate < now,
      daysOverdue: r.status !== "paid" && r.dueDate < now ? Math.floor((now.getTime() - r.dueDate.getTime()) / 86400000) : 0,
    }));
    const nextDue = schedule.find((r) => r.remaining > 0) || null;
    const lastPayment = [...schedule].filter((r) => r.paidDate).sort((a, b) => +new Date(b.paidDate!) - +new Date(a.paidDate!))[0] || null;
    res.json({ success: true, data: { ...unit, sale, installment: installment ? { ...installment, schedule } : null,
      paymentSummary: sale ? { total: sale.saleAmount, downPayment: sale.downPayment, paid: sale.paidAmount, due: sale.dueAmount,
        nextDueDate: nextDue?.dueDate || null, nextDueAmount: nextDue?.remaining || 0, lastPaymentDate: lastPayment?.paidDate || null } : null } });
  } catch (err: unknown) { res.status(500).json({ error: (err as Error).message }); }
});

// PATCH /api/real-estate/units/:id/status — validated status flow.
// BOOKED -> AVAILABLE cancels the active booking (flat free again).
router.patch("/units/:id/status", authenticate, async (req: Request, res: Response) => {
  try {
    const status = String(req.body.status || "");
    if (!UNIT_STATUSES.includes(status)) return res.status(400).json({ error: `status must be one of ${UNIT_STATUSES.join(", ")}` });
    const unit = await prisma.propertyUnit.findUnique({ where: { id: req.params.id as string } });
    if (!unit) return res.status(404).json({ error: "Unit not found" });
    if (unit.status !== status && !(UNIT_TRANSITIONS[unit.status] || []).includes(status))
      return res.status(400).json({ error: `Cannot move ${unit.status} -> ${status}` });
    const updated = await prisma.$transaction(async (tx) => {
      if (unit.status === "BOOKED" && status === "AVAILABLE")
        await tx.propertyBooking.updateMany({ where: { unitId: unit.id, status: "ACTIVE" }, data: { status: "CANCELLED" } });
      return tx.propertyUnit.update({ where: { id: unit.id }, data: { status: status as never } });
    });
    res.json({ success: true, data: updated });
  } catch (err: unknown) { res.status(400).json({ error: (err as Error).message }); }
});

// GET /api/real-estate/overdue-installments — unpaid/partial kisti past due date
router.get("/overdue-installments", authenticate, async (_req: Request, res: Response) => {
  try {
    const now = new Date();
    // Heal any plan whose Paid Amount edit was never allocated to kisti.
    const saleIds = (await prisma.installment.findMany({ where: { saleId: { not: null } }, select: { saleId: true } }))
      .map((x) => x.saleId).filter(Boolean) as string[];
    if (saleIds.length) {
      const sales = await prisma.propertySale.findMany({ where: { id: { in: saleIds } } });
      for (const sale of sales) await prisma.$transaction(async (tx) => reconcileSchedule(tx, sale));
    }
    const rows = await prisma.installmentSchedule.findMany({
      where: { dueDate: { lt: now }, status: { not: "paid" } },
      include: { installment: { include: { project: { select: { id: true, name: true } } } } },
      orderBy: { dueDate: "asc" },
    });
    const phoneBySale = new Map<string, string>();
    if (saleIds.length) {
      const sales = await prisma.propertySale.findMany({ where: { id: { in: saleIds } }, select: { id: true, customerPhone: true, customerName: true, bookingId: true, unitId: true } });
      for (const sale of sales) {
        const phone = sale.customerPhone?.trim() || await resolveCustomerPhone(prisma, sale);
        if (phone) {
          phoneBySale.set(sale.id, phone);
          // Heal stored sale + plan so phone shows everywhere, not only overdue.
          if (!sale.customerPhone?.trim()) await prisma.propertySale.update({ where: { id: sale.id }, data: { customerPhone: phone } });
          await prisma.installment.updateMany({ where: { saleId: sale.id, OR: [{ clientPhone: null }, { clientPhone: "" }] }, data: { clientPhone: phone } });
        }
      }
    }
    const data = rows.filter((r) => r.amount > r.paidAmount).map((r) => ({
      scheduleId: r.id, installmentId: r.installmentId, buyer: r.installment.client,
      phone: r.installment.clientPhone || (r.installment.saleId ? phoneBySale.get(r.installment.saleId) : undefined) || null,
      project: r.installment.project?.name || null, flat: r.installment.unit, dueDate: r.dueDate,
      amount: r.amount, paidAmount: r.paidAmount, remaining: r.amount - r.paidAmount,
      daysOverdue: Math.floor((now.getTime() - r.dueDate.getTime()) / 86400000),
    }));
    res.json({ success: true, data, totalRemaining: data.reduce((a, r) => a + r.remaining, 0) });
  } catch (err: unknown) { res.status(500).json({ error: (err as Error).message }); }
});

router.post("/units", authenticate, async (req: Request, res: Response) => {
  try {
    const data = await buildUnitData(req.body as Record<string, unknown>);
    const unit = await prisma.propertyUnit.create({
      data: data as never,
      include: { project: { select: { id: true, name: true } } },
    });
    res.status(201).json({ success: true, data: unit });
  } catch (err: unknown) {
    res.status((err as { status?: number }).status ?? 400).json({ error: (err as Error).message });
  }
});

// PUT /api/real-estate/units/:id — supports moving the unit to another
// project via projectId; linked bookings/sales follow so their projectId
// never disagrees with the unit's.
router.put("/units/:id", authenticate, async (req: Request, res: Response) => {
  try {
    const unitId = req.params.id as string;
    const existing = await prisma.propertyUnit.findUnique({
      where: { id: unitId },
      select: { id: true, projectId: true, blockId: true, roadId: true },
    });
    if (!existing) return res.status(404).json({ error: "Unit not found" });

    const data = await buildUnitData(req.body as Record<string, unknown>, existing);
    const unit = await prisma.$transaction(async (tx) => {
      const updated = await tx.propertyUnit.update({
        where: { id: unitId },
        data: data as never,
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
  } catch (err: unknown) {
    res.status((err as { status?: number }).status ?? 400).json({ error: (err as Error).message });
  }
});

router.delete("/units/:id", authenticate, async (req: Request, res: Response) => {
  try {
    const unitId = req.params.id as string;
    await prisma.$transaction([
      prisma.propertySale.deleteMany({ where: { unitId } }),
      prisma.propertyBooking.deleteMany({ where: { unitId } }),
      prisma.propertyUnit.delete({ where: { id: unitId } }),
    ]);
    res.json({ success: true, message: "Unit deleted" });
  } catch (err: unknown) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// GET /api/real-estate/bookings
router.get("/bookings", authenticate, async (_req: Request, res: Response) => {
  try {
    const bookings = await prisma.propertyBooking.findMany({
      include: {
        project: { select: { name: true } },
        unit: { select: { unitNo: true, type: true } },
      },
      orderBy: { bookingDate: "desc" },
    });
    res.json({ success: true, data: bookings });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

router.post("/bookings", authenticate, async (req: Request, res: Response) => {
  try {
    const bookingNo = `BK-${Date.now()}`;
    const booking = await prisma.propertyBooking.create({
      data: {
        ...req.body,
        bookingNo,
        bookingDate: req.body.bookingDate ? new Date(req.body.bookingDate) : undefined,
      },
    });

    await prisma.propertyUnit.update({
      where: { id: req.body.unitId },
      data: { status: "BOOKED" },
    });

    res.status(201).json({ success: true, data: booking });
  } catch (err: unknown) {
    res.status(400).json({ error: (err as Error).message });
  }
});

router.put("/bookings/:id", authenticate, async (req: Request, res: Response) => {
  try {
    const existing = await prisma.propertyBooking.findUnique({
      where: { id: req.params.id as string },
    });
    if (!existing) return res.status(404).json({ error: "Booking not found" });

    const booking = await prisma.propertyBooking.update({
      where: { id: req.params.id as string },
      data: {
        ...req.body,
        bookingDate: req.body.bookingDate ? new Date(req.body.bookingDate) : undefined,
        bookingAmount: req.body.bookingAmount !== undefined ? Number(req.body.bookingAmount || 0) : undefined,
      },
    });

    if (req.body.unitId && req.body.unitId !== existing.unitId) {
      await prisma.propertyUnit.update({
        where: { id: existing.unitId },
        data: { status: "AVAILABLE" },
      });
      await prisma.propertyUnit.update({
        where: { id: req.body.unitId as string },
        data: { status: "BOOKED" },
      });
    }

    res.json({ success: true, data: booking });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

router.delete("/bookings/:id", authenticate, async (req: Request, res: Response) => {
  try {
    const bookingId = req.params.id as string;
    const booking = await prisma.propertyBooking.findUnique({ where: { id: bookingId } });
    if (!booking) return res.status(404).json({ error: "Booking not found" });

    const linkedSale = await prisma.propertySale.findUnique({ where: { bookingId } });
    await prisma.$transaction(async (tx) => {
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
  } catch (err: unknown) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// POST /api/real-estate/bookings/:id/cancel
router.post("/bookings/:id/cancel", authenticate, async (req: Request, res: Response) => {
  try {
    const booking = await prisma.propertyBooking.findUnique({ where: { id: req.params.id as string } });
    if (!booking) return res.status(404).json({ error: "Booking not found" });
    if (booking.status === "CONVERTED") {
      return res.status(400).json({ error: "Converted booking cannot be cancelled" });
    }

    const refundAmount = Number(req.body.refundAmount || 0);
    const remarks = req.body.remarks
      ? `${booking.remarks ? `${booking.remarks} | ` : ""}Cancelled: ${req.body.remarks}${refundAmount > 0 ? ` | Refund: ${refundAmount}` : ""}`
      : booking.remarks;

    const updated = await prisma.propertyBooking.update({
      where: { id: booking.id },
      data: {
        status: "CANCELLED",
        remarks,
      },
    });

    await prisma.propertyUnit.update({
      where: { id: booking.unitId },
      data: { status: "AVAILABLE" },
    });

    res.json({ success: true, data: updated });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// GET /api/real-estate/sales
router.get("/sales", authenticate, async (_req: Request, res: Response) => {
  try {
    const sales = await prisma.propertySale.findMany({
      include: {
        project: { select: { name: true } },
        unit: { select: { unitNo: true, type: true } },
        booking: { select: { bookingNo: true } },
      },
      orderBy: { saleDate: "desc" },
    });
    res.json({ success: true, data: sales });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

router.post("/sales", authenticate, async (req: Request, res: Response) => {
  try {
    const saleNo = `SAL-${Date.now()}`;
    const saleAmount = Number(req.body.saleAmount || 0);
    const downPayment = Number(req.body.downPayment || 0);
    const paidAmount = req.body.paidAmount !== undefined ? Number(req.body.paidAmount || 0) : downPayment;
    if (downPayment < 0 || downPayment > saleAmount) {
      return res.status(400).json({ error: "Down payment must be between 0 and sale amount" });
    }
    if (paidAmount > saleAmount) {
      return res.status(400).json({ error: "Paid amount cannot exceed sale amount" });
    }
    req.body.downPayment = downPayment;
    if (req.body.installmentCount !== undefined && req.body.installmentCount !== null && req.body.installmentCount !== "")
      req.body.installmentCount = Number(req.body.installmentCount); else delete req.body.installmentCount;
    if (req.body.installmentAmount !== undefined && req.body.installmentAmount !== null && req.body.installmentAmount !== "")
      req.body.installmentAmount = Number(req.body.installmentAmount); else delete req.body.installmentAmount;

    const { installmentStartDate, ...saleBody } = req.body;
    const sale = await prisma.$transaction(async (tx) => {
      saleBody.customerPhone = await resolveCustomerPhone(tx, saleBody);
      const created = await tx.propertySale.create({
        data: {
          ...saleBody,
          saleNo,
          saleDate: req.body.saleDate ? new Date(req.body.saleDate) : undefined,
          saleAmount,
          paidAmount,
          dueAmount: saleAmount - paidAmount,
          status: paidAmount >= saleAmount ? "PAID" : paidAmount > 0 ? "PARTIAL" : "DUE",
        },
      });
      await tx.propertyUnit.update({ where: { id: req.body.unitId }, data: { status: "SOLD" } });
      if (req.body.bookingId)
        await tx.propertyBooking.update({ where: { id: req.body.bookingId }, data: { status: "CONVERTED" } });
      // Auto monthly installment schedule when count given and due remains.
      const count = Number(req.body.installmentCount || 0);
      const due = saleAmount - paidAmount;
      if (count > 0 && due > 0) {
        const unit = await tx.propertyUnit.findUnique({ where: { id: req.body.unitId }, select: { unitNo: true } });
        const start = installmentStartDate ? new Date(installmentStartDate) : (() => { const d = req.body.saleDate ? new Date(req.body.saleDate) : new Date(); d.setMonth(d.getMonth() + 1); return d; })();
        await tx.installment.create({
          data: {
            client: created.customerName, clientPhone: created.customerPhone, projectId: created.projectId,
            unit: unit?.unitNo || "", saleId: created.id, unitId: created.unitId, downPayment,
            totalAmount: due, paid: 0,
            schedule: { create: buildSchedule(due, count, start, Number(req.body.installmentAmount || 0) || undefined) },
          },
        });
      }
      return created;
    });

    res.status(201).json({ success: true, data: sale });
  } catch (err: unknown) {
    res.status(400).json({ error: (err as Error).message });
  }
});

router.put("/sales/:id", authenticate, async (req: Request, res: Response) => {
  try {
    const existing = await prisma.propertySale.findUnique({
      where: { id: req.params.id as string },
    });
    if (!existing) return res.status(404).json({ error: "Sale not found" });

    const saleAmount = req.body.saleAmount !== undefined ? Number(req.body.saleAmount || 0) : existing.saleAmount;
    const paidAmount = req.body.paidAmount !== undefined ? Number(req.body.paidAmount || 0) : existing.paidAmount;
    if (paidAmount > saleAmount) {
      return res.status(400).json({ error: "Paid amount cannot exceed sale amount" });
    }

    const sale = await prisma.$transaction(async (tx) => {
      req.body.customerPhone = await resolveCustomerPhone(tx, {
        customerPhone: req.body.customerPhone || existing.customerPhone,
        bookingId: req.body.bookingId || existing.bookingId,
        unitId: req.body.unitId || existing.unitId,
        customerName: req.body.customerName || existing.customerName,
      });
      const upd = await tx.propertySale.update({
        where: { id: req.params.id as string },
        data: {
          ...req.body,
          saleDate: req.body.saleDate ? new Date(req.body.saleDate) : undefined,
          saleAmount,
          paidAmount,
          dueAmount: saleAmount - paidAmount,
          status: paidAmount >= saleAmount ? "PAID" : paidAmount > 0 ? "PARTIAL" : "DUE",
        },
      });
      // Paid Amount edit = collection: allocate delta to kisti schedule
      // (oldest-first, partial ok; decrease reverses newest-first), then
      // reconcile any older unallocated edit. Also sync buyer phone.
      await allocateToSchedule(tx, upd, paidAmount - existing.paidAmount);
      await reconcileSchedule(tx, upd);
      if (upd.customerPhone) await tx.installment.updateMany({ where: { saleId: upd.id }, data: { clientPhone: upd.customerPhone } });
      return upd;
    });

    if (req.body.unitId && req.body.unitId !== existing.unitId) {
      await prisma.propertyUnit.update({
        where: { id: existing.unitId },
        data: { status: "AVAILABLE" },
      });
      await prisma.propertyUnit.update({
        where: { id: req.body.unitId as string },
        data: { status: "SOLD" },
      });
    }

    res.json({ success: true, data: sale });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

router.delete("/sales/:id", authenticate, async (req: Request, res: Response) => {
  try {
    const saleId = req.params.id as string;
    const sale = await prisma.propertySale.findUnique({ where: { id: saleId } });
    if (!sale) return res.status(404).json({ error: "Sale not found" });

    await prisma.$transaction(async (tx) => {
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
  } catch (err: unknown) {
    res.status(400).json({ error: (err as Error).message });
  }
});


// GET /api/real-estate/sales/:id/installment-plan — plan + schedule for modal
router.get("/sales/:id/installment-plan", authenticate, async (req: Request, res: Response) => {
  try {
    const sale = await prisma.propertySale.findUnique({ where: { id: req.params.id as string } });
    if (!sale) return res.status(404).json({ error: "Sale not found" });
    await prisma.$transaction(async (tx) => reconcileSchedule(tx, sale));
    const plan = await prisma.installment.findFirst({
      where: { OR: [{ saleId: sale.id }, { unitId: sale.unitId }] },
      include: { schedule: { orderBy: { dueDate: "asc" } }, project: { select: { name: true } } },
      orderBy: { createdAt: "desc" },
    });
    if (!plan) return res.json({ success: true, data: null });
    const now = new Date();
    res.json({ success: true, data: { ...plan,
      clientPhone: plan.clientPhone || sale.customerPhone || await resolveCustomerPhone(prisma, sale),
      schedule: plan.schedule.map((r) => ({ ...r, remaining: Math.max(r.amount - r.paidAmount, 0),
        overdue: r.status !== "paid" && r.dueDate < now,
        daysOverdue: r.status !== "paid" && r.dueDate < now ? Math.floor((now.getTime() - r.dueDate.getTime()) / 86400000) : 0 })) } });
  } catch (err: unknown) { res.status(500).json({ error: (err as Error).message }); }
});

// POST /api/real-estate/sales/:id/installment-plan
router.post("/sales/:id/installment-plan", authenticate, async (req: Request, res: Response) => {
  try {
    const sale = await prisma.propertySale.findUnique({
      where: { id: req.params.id as string },
      include: {
        project: { select: { id: true, name: true } },
        unit: { select: { unitNo: true } },
      },
    });

    if (!sale) return res.status(404).json({ error: "Sale not found" });
    if (sale.dueAmount <= 0) return res.status(400).json({ error: "This sale has no due amount for installments" });

    const existingPlan = await prisma.installment.findFirst({ where: { saleId: sale.id } });
    if (existingPlan) return res.status(409).json({ error: "Installment plan already exists for this sale" });
    const months = Math.max(parseInt(String(req.body.months || sale.installmentCount || 6), 10), 1);
    const startDate = req.body.startDate ? new Date(req.body.startDate) : new Date();
    const schedule = buildSchedule(sale.dueAmount, months, startDate, Number(req.body.amount || sale.installmentAmount || 0) || undefined);

    const installment = await prisma.installment.create({
      data: {
        client: sale.customerName,
        clientPhone: await resolveCustomerPhone(prisma, sale),
        projectId: sale.project.id,
        unit: sale.unit.unitNo,
        saleId: sale.id,
        unitId: sale.unitId,
        downPayment: sale.downPayment,
        totalAmount: sale.dueAmount,
        paid: 0,
        schedule: { create: schedule },
      },
      include: { schedule: true, project: { select: { name: true } } },
    });

    res.status(201).json({ success: true, data: installment });
  } catch (err: unknown) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// POST /api/real-estate/sales/:id/collect — record a collection against a sale;
// allocates oldest-first across unpaid/partial kisti (partial supported).
router.post("/sales/:id/collect", authenticate, async (req: Request, res: Response) => {
  try {
    const amount = Number(req.body.amount || 0);
    if (!Number.isFinite(amount) || amount <= 0) return res.status(400).json({ error: "Collection amount must be greater than zero" });
    const sale = await prisma.propertySale.findUnique({ where: { id: req.params.id as string } });
    if (!sale) return res.status(404).json({ error: "Sale not found" });
    if (amount > sale.dueAmount) return res.status(400).json({ error: `Collection exceeds due amount (${sale.dueAmount})` });
    const updated = await prisma.$transaction(async (tx) => {
      const paidAmount = sale.paidAmount + amount;
      const upd = await tx.propertySale.update({
        where: { id: sale.id },
        data: { paidAmount, dueAmount: sale.saleAmount - paidAmount, status: paidAmount >= sale.saleAmount ? "PAID" : "PARTIAL" },
      });
      await allocateToSchedule(tx, upd, amount);
      return upd;
    });
    res.json({ success: true, data: updated, message: "Collection recorded" });
  } catch (err: unknown) {
    res.status(400).json({ error: (err as Error).message });
  }
});


// ---- Project Hub + Material Choices + Demo seed ----
const mc = () => (prisma as any).materialChoice;
router.get("/material-choices", authenticate, async (req: Request, res: Response) => {
  const where: any = {};
  if (req.query.projectId) where.projectId = String(req.query.projectId);
  if (req.query.unitId) where.unitId = String(req.query.unitId);
  res.json({ success: true, data: await mc().findMany({ where, orderBy: { createdAt: "desc" } }) });
});
router.post("/material-choices", authenticate, async (req: Request, res: Response) => {
  try {
    const b = req.body;
    if (!b.projectId || !b.itemName) return res.status(400).json({ error: "projectId and itemName required" });
    const data = await mc().create({ data: { projectId: b.projectId, unitId: b.unitId || null, saleId: b.saleId || null, customerName: b.customerName || null, category: b.category || "other", itemName: b.itemName, choiceType: b.choiceType || "standard", extraCost: Number(b.extraCost || 0), status: b.status || "requested", note: b.note || null } });
    res.status(201).json({ success: true, data });
  } catch (e: any) { res.status(400).json({ error: e.message }); }
});
router.put("/material-choices/:id", authenticate, async (req: Request, res: Response) => {
  try { const b = { ...req.body }; if (b.extraCost !== undefined) b.extraCost = Number(b.extraCost || 0); delete b.id;
    res.json({ success: true, data: await mc().update({ where: { id: req.params.id }, data: b }) });
  } catch (e: any) { res.status(400).json({ error: e.message }); }
});
router.delete("/material-choices/:id", authenticate, async (req: Request, res: Response) => {
  try { await mc().delete({ where: { id: req.params.id } }); res.json({ success: true }); }
  catch (e: any) { res.status(400).json({ error: e.message }); }
});

router.get("/project-hub/:projectId", authenticate, async (req: Request, res: Response) => {
  try {
    const projectId = req.params.projectId;
    const [project, units, sales, bookings, installments, materialChoices] = await Promise.all([
      prisma.project.findUnique({ where: { id: projectId } }),
      prisma.propertyUnit.findMany({ where: { projectId }, orderBy: { unitNo: "asc" } }),
      prisma.propertySale.findMany({ where: { projectId }, orderBy: { createdAt: "desc" } }),
      prisma.propertyBooking.findMany({ where: { projectId }, orderBy: { createdAt: "desc" } }),
      prisma.installment.findMany({ where: { projectId }, include: { schedule: { orderBy: { dueDate: "asc" } } } }),
      mc().findMany({ where: { projectId }, orderBy: { createdAt: "desc" } }).catch(() => []),
    ]);
    if (!project) return res.status(404).json({ error: "Project not found" });
    const now = new Date();
    const sched = (saleId?: string, unitId?: string) => installments.filter((i: any) => (saleId && i.saleId === saleId) || (unitId && i.unitId === unitId)).flatMap((i: any) => i.schedule);
    const enrich = (rows: any[]) => rows.map((r: any) => { const rem = r.amount - r.paidAmount; const overdue = rem > 0 && new Date(r.dueDate) < now; return { ...r, remaining: rem, overdue, daysOverdue: overdue ? Math.floor((now.getTime() - new Date(r.dueDate).getTime()) / 86400000) : 0 }; });
    const unitsOut = units.map((u: any) => {
      const sale = sales.find((s: any) => s.unitId === u.id && s.status !== "CANCELLED") || null;
      const booking = bookings.find((b: any) => b.unitId === u.id && b.status === "ACTIVE") || null;
      const rows = enrich(sched(sale?.id, u.id));
      const next = rows.find((r: any) => r.remaining > 0) || null;
      return { ...u, sale, booking, buyer: sale ? { name: sale.customerName, phone: sale.customerPhone, address: sale.customerAddress, nid: sale.customerNid } : booking ? { name: booking.customerName, phone: booking.customerPhone } : null,
        payment: sale ? { total: sale.saleAmount, downPayment: sale.downPayment, paid: sale.paidAmount, due: sale.dueAmount, nextKisti: next, kistiBaki: rows.filter((r: any) => r.remaining > 0).length, overdueAmount: rows.filter((r: any) => r.overdue).reduce((a: number, r: any) => a + r.remaining, 0) } : null,
        schedule: rows, materialChoices: materialChoices.filter((m: any) => m.unitId === u.id) };
    });
    const custMap = new Map<string, any>();
    for (const u of unitsOut) { if (!u.buyer) continue; const k = u.buyer.name;
      if (!custMap.has(k)) custMap.set(k, { name: k, phone: u.buyer.phone, address: (u.buyer as any).address, nid: (u.buyer as any).nid, units: [], sales: [], paid: 0, due: 0, downPayment: 0, total: 0, overdueAmount: 0, nextKisti: null, materialChoices: [] });
      const c = custMap.get(k); c.units.push(u); if (u.sale) { c.sales.push(u.sale); c.paid += u.sale.paidAmount; c.due += u.sale.dueAmount; c.downPayment += u.sale.downPayment; c.total += u.sale.saleAmount; c.overdueAmount += u.payment?.overdueAmount || 0; if (!c.nextKisti || (u.payment?.nextKisti && new Date(u.payment.nextKisti.dueDate) < new Date(c.nextKisti.dueDate))) c.nextKisti = u.payment?.nextKisti || c.nextKisti; }
      c.materialChoices.push(...u.materialChoices);
    }
    const allRows = enrich(installments.flatMap((i: any) => i.schedule.map((r: any) => ({ ...r, client: i.client, clientPhone: i.clientPhone, unit: i.unit, unitId: i.unitId, saleId: i.saleId }))));
    const totals = { totalFlats: units.length, sold: units.filter((u: any) => u.status === "SOLD" || u.status === "HANDED_OVER").length, booked: units.filter((u: any) => u.status === "BOOKED").length, available: units.filter((u: any) => u.status === "AVAILABLE").length,
      sellValue: sales.filter((s: any) => s.status !== "CANCELLED").reduce((a: number, s: any) => a + s.saleAmount, 0), collected: sales.reduce((a: number, s: any) => a + s.paidAmount, 0), due: sales.reduce((a: number, s: any) => a + s.dueAmount, 0),
      overdueAmount: allRows.filter((r: any) => r.overdue).reduce((a: number, r: any) => a + r.remaining, 0), materialExtraCost: materialChoices.reduce((a: number, m: any) => a + (m.extraCost || 0), 0) };
    res.json({ success: true, data: { project, totals, units: unitsOut, customers: [...custMap.values()], installments: allRows, materialChoices, sales, bookings } });
  } catch (e: any) { res.status(400).json({ error: e.message }); }
});

router.post("/seed-demo", authenticate, async (_req: Request, res: Response) => {
  try {
    let project = await prisma.project.findFirst({ where: { name: "HET Khadeza (Demo)" } });
    if (project) { const c = await prisma.propertyUnit.count({ where: { projectId: project.id } }); if (c >= 8) return res.json({ success: true, data: { projectId: project.id, already: true } }); }
    if (!project) project = await prisma.project.create({ data: { name: "HET Khadeza (Demo)", location: "Jolshiri Abashon, Dhaka", type: "Residential", status: "ACTIVE", budget: 120000000, startDate: new Date("2026-01-01"), endDate: new Date("2028-12-31"), manager: "Henry Joy Saha", totalUnits: 8, description: "Demo project for sir presentation - 8 flats" } });
    const flats = [["A1","1",1250,8500000],["A2","1",1250,8500000],["B1","2",1450,9800000],["B2","2",1450,9800000],["C1","3",1650,11200000],["C2","3",1650,11200000],["D1","4",1850,12800000],["D2","4",1850,12800000]];
    const buyers = [
      { unit: "A1", name: "Demo Buyer Rahim Uddin", phone: "01711111111", down: 1700000, monthsAgo: 4, choices: [["tiles","Premium marble tiles","premium",350000,"approved","Dami tiles nibe"],["sanitary","Premium sanitary fittings","premium",120000,"requested",""]] },
      { unit: "B1", name: "Demo Buyer Fatema Begum", phone: "01722222222", down: 2000000, monthsAgo: 2, choices: [["tiles","No tiles - own arrangement","none",0,"approved","Tiles lagabe na"],["paint","Premium paint","premium",80000,"requested",""]] },
      { unit: "C1", name: "Demo Buyer Tanvir Ahmed", phone: "01733333333", down: 2500000, monthsAgo: 1, choices: [["kitchen","Modular kitchen cabinet","custom",450000,"approved",""],["door","Solid teak main door","premium",150000,"done",""]] },
      { unit: "D1", name: "Demo Buyer Sharmin Akter", phone: "01744444444", down: 3000000, monthsAgo: 0, choices: [["tiles","Standard tiles","standard",0,"approved",""]] },
    ];
    for (const [unitNo, floor, size, price] of flats as any[]) {
      let unit = await prisma.propertyUnit.findFirst({ where: { projectId: project.id, unitNo } });
      if (!unit) unit = await prisma.propertyUnit.create({ data: { unitNo, floor, size, sizeUnit: "SFT", facing: "South", type: "FLAT", price, status: "AVAILABLE", projectId: project.id } });
      const b = buyers.find((x) => x.unit === unitNo); if (!b) continue;
      const existingSale = await prisma.propertySale.findFirst({ where: { unitId: unit.id } }); if (existingSale) continue;
      const saleDate = new Date(); saleDate.setMonth(saleDate.getMonth() - b.monthsAgo);
      const booking = await prisma.propertyBooking.create({ data: { bookingNo: `BK-DEMO-${unitNo}-${Date.now()}`, customerName: b.name, customerPhone: b.phone, bookingAmount: 200000, status: "CONVERTED", projectId: project.id, unitId: unit.id } });
      const due = price - b.down; const count = 36; const per = Math.round(due / count);
      const sale = await prisma.propertySale.create({ data: { saleNo: `SAL-DEMO-${unitNo}-${Date.now()}`, customerName: b.name, customerPhone: b.phone, customerAddress: "Dhaka, Bangladesh", saleDate, saleAmount: price, downPayment: b.down, paidAmount: b.down, dueAmount: due, installmentCount: count, installmentAmount: per, status: "PARTIAL", projectId: project.id, unitId: unit.id, bookingId: booking.id } });
      await prisma.propertyUnit.update({ where: { id: unit.id }, data: { status: "SOLD" } });
      const start = new Date(saleDate); start.setMonth(start.getMonth() + 1);
      await prisma.installment.create({ data: { client: b.name, clientPhone: b.phone, projectId: project.id, unit: unitNo, saleId: sale.id, unitId: unit.id, downPayment: b.down, totalAmount: due, paid: 0, schedule: { create: buildSchedule(due, count, start, per) } } });
      for (const [category, itemName, choiceType, extraCost, status, note] of b.choices as any[])
        await mc().create({ data: { projectId: project.id, unitId: unit.id, saleId: sale.id, customerName: b.name, category, itemName, choiceType, extraCost, status, note: note || null } });
    }
    // one booked flat
    const a2 = await prisma.propertyUnit.findFirst({ where: { projectId: project.id, unitNo: "A2" } });
    if (a2 && a2.status === "AVAILABLE") { await prisma.propertyBooking.create({ data: { bookingNo: `BK-DEMO-A2-${Date.now()}`, customerName: "Demo Buyer Kamal Hossain", customerPhone: "01755555555", bookingAmount: 200000, status: "ACTIVE", projectId: project.id, unitId: a2.id } }); await prisma.propertyUnit.update({ where: { id: a2.id }, data: { status: "BOOKED" } }); }
    res.json({ success: true, data: { projectId: project.id } });
  } catch (e: any) { res.status(400).json({ error: e.message }); }
});

export default router;
