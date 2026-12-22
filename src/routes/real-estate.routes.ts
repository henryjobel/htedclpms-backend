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
const UNIT_STATUSES = ["AVAILABLE", "BOOKED", "SOLD", "HOLD"];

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
  for (const key of ["sizeUnit", "facing", "description"] as const) {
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
    const { projectId, type, status } = req.query;
    const where: Record<string, unknown> = {};
    if (projectId) where.projectId = projectId;
    if (type) where.type = type;
    if (status) where.status = status;

    const units = await prisma.propertyUnit.findMany({
      where,
      include: {
        project: { select: { id: true, name: true } },
        block: { select: { id: true, name: true } },
        road: { select: { id: true, name: true } },
      },
      orderBy: { createdAt: "desc" },
    });
    res.json({ success: true, data: units });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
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

    const sale = await prisma.propertySale.create({
      data: {
        ...req.body,
        saleNo,
        saleDate: req.body.saleDate ? new Date(req.body.saleDate) : undefined,
        saleAmount,
        paidAmount,
        dueAmount: saleAmount - paidAmount,
        status: paidAmount >= saleAmount ? "PAID" : paidAmount > 0 ? "PARTIAL" : "DUE",
      },
    });

    await prisma.propertyUnit.update({
      where: { id: req.body.unitId },
      data: { status: "SOLD" },
    });

    if (req.body.bookingId) {
      await prisma.propertyBooking.update({
        where: { id: req.body.bookingId },
        data: { status: "CONVERTED" },
      });
    }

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

    const sale = await prisma.propertySale.update({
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

    const months = Math.max(parseInt(String(req.body.months || 6), 10), 1);
    const startDate = req.body.startDate ? new Date(req.body.startDate) : new Date();
    const perInstallment = sale.dueAmount / months;

    const schedule = Array.from({ length: months }).map((_, index) => {
      const dueDate = new Date(startDate);
      dueDate.setMonth(dueDate.getMonth() + index);
      const amount = index === months - 1
        ? sale.dueAmount - perInstallment * (months - 1)
        : perInstallment;

      return {
        dueDate,
        amount,
        paidAmount: 0,
        status: "unpaid",
      };
    });

    const installment = await prisma.installment.create({
      data: {
        client: sale.customerName,
        clientPhone: sale.customerPhone,
        projectId: sale.project.id,
        unit: sale.unit.unitNo,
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

// POST /api/real-estate/sales/:id/collect — record a collection against a sale
router.post("/sales/:id/collect", authenticate, async (req: Request, res: Response) => {
  try {
    const amount = Number(req.body.amount || 0);
    if (!Number.isFinite(amount) || amount <= 0) return res.status(400).json({ error: "Collection amount must be greater than zero" });
    const sale = await prisma.propertySale.findUnique({ where: { id: req.params.id as string } });
    if (!sale) return res.status(404).json({ error: "Sale not found" });
    if (amount > sale.dueAmount) return res.status(400).json({ error: `Collection exceeds due amount (${sale.dueAmount})` });
    const paidAmount = sale.paidAmount + amount;
    const updated = await prisma.propertySale.update({
      where: { id: sale.id },
      data: { paidAmount, dueAmount: sale.saleAmount - paidAmount, status: paidAmount >= sale.saleAmount ? "PAID" : "PARTIAL" },
    });
    res.json({ success: true, data: updated, message: "Collection recorded" });
  } catch (err: unknown) {
    res.status(400).json({ error: (err as Error).message });
  }
});

export default router;
