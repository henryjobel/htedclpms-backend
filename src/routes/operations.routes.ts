import { Request, Response, Router } from "express";
import { authenticate, AuthRequest } from "../middleware/auth";
import { prisma } from "../lib/prisma";
import { generateVoucherNo } from "../lib/voucher-number";

const router = Router();

function validateAsset(body: Record<string, unknown>, existing?: { purchaseValue: number; currentValue: number; name: string; category: string }) {
  // Reject booleans/objects/arrays that Number() would silently coerce (true->1, []->0)
  for (const key of ["purchaseValue", "currentValue"] as const) {
    const v = body[key];
    if (v !== undefined && v !== null && v !== "" && typeof v !== "number" && typeof v !== "string") return `${key} must be a non-negative number`;
    if (typeof v === "string" && v.trim() !== "" && Number.isNaN(Number(v))) return `${key} must be a non-negative number`;
  }
  const purchaseValue = body.purchaseValue === undefined || body.purchaseValue === "" ? (existing?.purchaseValue ?? 0) : Number(body.purchaseValue);
  const currentValue = body.currentValue === undefined || body.currentValue === "" ? (existing?.currentValue ?? 0) : Number(body.currentValue);
  if (existing) {
    if (body.name === undefined) body.name = existing.name;
    if (body.category === undefined) body.category = existing.category;
  }
  if (!body.name || String(body.name).trim() === "") return "name is required";
  if (!body.category || String(body.category).trim() === "") return "category is required";
  if (![purchaseValue, currentValue].every((value) => Number.isFinite(value) && value >= 0)) return "asset values must be non-negative numbers";
  if (currentValue > purchaseValue) return "currentValue cannot exceed purchaseValue";
  if (body.purchaseDate && Number.isNaN(new Date(String(body.purchaseDate)).getTime())) return "purchaseDate must be valid";
  return null;
}

function validateMaintenance(body: Record<string, unknown>) {
  const cost = Number(body.cost ?? 0);
  if (!body.assetId || !body.description || String(body.description).trim() === "") return "assetId and description are required";
  if (!Number.isFinite(cost) || cost < 0) return "cost must be a non-negative number";
  if (body.maintenanceDate && Number.isNaN(new Date(String(body.maintenanceDate)).getTime())) return "maintenanceDate must be valid";
  if (body.nextDueDate && Number.isNaN(new Date(String(body.nextDueDate)).getTime())) return "nextDueDate must be valid";
  return null;
}

function validateApprovalLayer(body: Record<string, unknown>) {
  const level = Number(body.level ?? 1);
  const minAmount = body.minAmount === undefined || body.minAmount === "" ? undefined : Number(body.minAmount);
  const maxAmount = body.maxAmount === undefined || body.maxAmount === "" ? undefined : Number(body.maxAmount);
  if (!body.module || !body.roleName || String(body.roleName).trim() === "") return "module and roleName are required";
  if (!Number.isInteger(level) || level < 1) return "level must be a positive whole number";
  if (minAmount !== undefined && (!Number.isFinite(minAmount) || minAmount < 0)) return "minAmount must be non-negative";
  if (maxAmount !== undefined && (!Number.isFinite(maxAmount) || maxAmount < 0)) return "maxAmount must be non-negative";
  if (minAmount !== undefined && maxAmount !== undefined && maxAmount < minAmount) return "maxAmount cannot be less than minAmount";
  return null;
}

async function ensureAccount(code: string, name: string, type: "ASSET" | "LIABILITY" | "INCOME" | "EXPENSE" | "EQUITY" | "BANK" | "CASH") {
  const existing = await prisma.account.findUnique({ where: { code } });
  if (existing) return existing;
  return prisma.account.create({ data: { code, name, type } });
}

async function getEligibleApprovalRoles(module: string, amount: number) {
  const layers = await prisma.approvalLayer.findMany({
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

async function logApprovalAction(params: {
  module: string;
  entityType: string;
  entityId: string;
  action: string;
  status: string;
  actedById?: string;
  amount?: number;
  remarks?: string;
}) {
  await prisma.approvalLog.create({ data: params });
}

function normalizeBillingAmounts(body: Record<string, unknown>, existing?: {
  quantity: number;
  unitRate: number;
  percentage: number | null;
  previousAmount: number;
  adjustmentAmount: number;
  retentionAmount: number;
  billedAmount: number;
  paidAmount: number;
}) {
  const quantity = body.quantity !== undefined ? Number(body.quantity || 0) : existing?.quantity ?? 0;
  const unitRate = body.unitRate !== undefined ? Number(body.unitRate || 0) : existing?.unitRate ?? 0;
  const percentage = body.percentage !== undefined
    ? Number(body.percentage)
    : existing?.percentage ?? undefined;
  const previousAmount = body.previousAmount !== undefined ? Number(body.previousAmount || 0) : existing?.previousAmount ?? 0;
  const adjustmentAmount = body.adjustmentAmount !== undefined ? Number(body.adjustmentAmount || 0) : existing?.adjustmentAmount ?? 0;
  const retentionAmount = body.retentionAmount !== undefined ? Number(body.retentionAmount || 0) : existing?.retentionAmount ?? 0;
  const computedAmount = quantity * unitRate + adjustmentAmount - retentionAmount;
  const billedAmount = body.billedAmount !== undefined ? Number(body.billedAmount || 0) : existing?.billedAmount ?? computedAmount;
  const paidAmount = body.paidAmount !== undefined ? Number(body.paidAmount || 0) : existing?.paidAmount ?? 0;

  if (paidAmount > billedAmount) {
    throw new Error("Paid amount cannot exceed billed amount");
  }

  return {
    quantity,
    unitRate,
    percentage,
    previousAmount,
    adjustmentAmount,
    retentionAmount,
    billedAmount,
    paidAmount,
    dueAmount: billedAmount - paidAmount,
  };
}

// GET /api/operations/billing
router.get("/billing", authenticate, async (_req: Request, res: Response) => {
  try {
    const rows = await prisma.billingRecord.findMany({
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
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// POST /api/operations/billing
router.post("/billing", authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const amounts = normalizeBillingAmounts(req.body);
    const billing = await prisma.billingRecord.create({
      data: {
        ...req.body,
        billingNo: `BR-${Date.now()}`,
        ...amounts,
        billingDate: req.body.billingDate ? new Date(req.body.billingDate) : new Date(),
        dueDate: req.body.dueDate ? new Date(req.body.dueDate) : undefined,
        createdById: req.user?.id,
      },
    });
    res.status(201).json({ success: true, data: billing });
  } catch (err: unknown) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// PUT /api/operations/billing/:id
router.put("/billing/:id", authenticate, async (req: Request, res: Response) => {
  try {
    const existing = await prisma.billingRecord.findUnique({ where: { id: req.params.id as string } });
    if (!existing) return res.status(404).json({ error: "Billing record not found" });

    const amounts = normalizeBillingAmounts(req.body, existing);
    const billing = await prisma.billingRecord.update({
      where: { id: req.params.id as string },
      data: {
        ...req.body,
        ...amounts,
        billingDate: req.body.billingDate ? new Date(req.body.billingDate) : undefined,
        dueDate: req.body.dueDate ? new Date(req.body.dueDate) : undefined,
      },
    });
    res.json({ success: true, data: billing });
  } catch (err: unknown) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// PATCH /api/operations/billing/:id/status
router.patch("/billing/:id/status", authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const item = await prisma.billingRecord.findUnique({ where: { id: req.params.id as string } });
    if (!item) return res.status(404).json({ error: "Billing record not found" });

    const paidAmount = req.body.paidAmount !== undefined ? Number(req.body.paidAmount) : item.paidAmount;
    const billedAmount = item.billedAmount;
    const status = req.body.status
      || (paidAmount >= billedAmount ? "PAID" : paidAmount > 0 ? "PARTIAL" : item.status);

    if (status === "APPROVED") {
      const eligibleRoles = await getEligibleApprovalRoles("BILLING", billedAmount);
      if (eligibleRoles.length > 0 && !eligibleRoles.includes(req.user!.role)) {
        return res.status(403).json({ error: "Your role is not allowed to approve this billing record" });
      }
    }

    const updated = await prisma.billingRecord.update({
      where: { id: req.params.id as string },
      data: {
        status,
        paidAmount,
        dueAmount: billedAmount - paidAmount,
      },
    });

    if (status === "APPROVED") {
      const expenseAccount = await ensureAccount("5000", "Project Billing Expense", "EXPENSE");
      const payableAccount = await ensureAccount("2100", "Billing Payable", "LIABILITY");

      const existingVoucher = await prisma.voucher.findFirst({
        where: { description: `Billing approval ${updated.billingNo}` },
      });

      if (!existingVoucher) {
        await prisma.voucher.create({
          data: {
            voucherNo: await generateVoucherNo("JOURNAL"),
            type: "JOURNAL",
            projectId: updated.projectId,
            amount: updated.billedAmount,
            description: `Billing approval ${updated.billingNo}`,
            status: "approved",
            userId: req.user!.id,
            ledgerEntries: {
              create: [
                {
                  accountId: expenseAccount.id,
                  projectId: updated.projectId,
                  debit: updated.billedAmount,
                  credit: 0,
                  description: `Expense for ${updated.billingNo}`,
                },
                {
                  accountId: payableAccount.id,
                  projectId: updated.projectId,
                  debit: 0,
                  credit: updated.billedAmount,
                  description: `Payable for ${updated.billingNo}`,
                },
              ],
            },
          },
        });
      }
    }

    await logApprovalAction({
      module: "BILLING",
      entityType: "BillingRecord",
      entityId: updated.id,
      action: status === "APPROVED" ? "APPROVE" : "STATUS_CHANGE",
      status,
      actedById: req.user!.id,
      amount: updated.billedAmount,
      remarks: req.body.remarks,
    });

    res.json({ success: true, data: updated });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// DELETE /api/operations/billing/:id
router.delete("/billing/:id", authenticate, async (req: Request, res: Response) => {
  try {
    await prisma.billingRecord.delete({ where: { id: req.params.id as string } });
    res.json({ success: true, message: "Billing record deleted" });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// GET /api/operations/assets
router.get("/assets", authenticate, async (_req: Request, res: Response) => {
  try {
    const rows = await prisma.assetItem.findMany({
      include: { project: { select: { name: true } } },
      orderBy: { createdAt: "desc" },
    });
    res.json({ success: true, data: rows });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// POST /api/operations/assets
router.post("/assets", authenticate, async (req: Request, res: Response) => {
  try {
    const validationError = validateAsset(req.body as Record<string, unknown>);
    if (validationError) return res.status(400).json({ error: validationError });
    const { name, category, status, location, projectId, serialNo, remarks } = req.body;
    const asset = await prisma.assetItem.create({
      data: {
        name, category, status, location, projectId: projectId || undefined, serialNo, remarks,
        assetCode: `AST-${Date.now()}`,
        purchaseDate: req.body.purchaseDate ? new Date(req.body.purchaseDate) : undefined,
        purchaseValue: Number(req.body.purchaseValue || 0),
        currentValue: Number(req.body.currentValue || 0),
      },
    });
    res.status(201).json({ success: true, data: asset });
  } catch (err: unknown) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// PUT /api/operations/assets/:id
router.put("/assets/:id", authenticate, async (req: Request, res: Response) => {
  try {
    const existing = await prisma.assetItem.findUnique({ where: { id: req.params.id as string }, select: { purchaseValue: true, currentValue: true, name: true, category: true } });
    if (!existing) return res.status(404).json({ error: "Asset not found" });
    const validationError = validateAsset(req.body as Record<string, unknown>, existing);
    if (validationError) return res.status(400).json({ error: validationError });
    const { name, category, status, location, projectId, serialNo, remarks } = req.body;
    const asset = await prisma.assetItem.update({
      where: { id: req.params.id as string },
      data: {
        name, category, status, location, projectId: projectId || undefined, serialNo, remarks,
        purchaseDate: req.body.purchaseDate ? new Date(req.body.purchaseDate) : undefined,
        purchaseValue: req.body.purchaseValue === undefined || req.body.purchaseValue === "" ? existing.purchaseValue : Number(req.body.purchaseValue),
        currentValue: req.body.currentValue === undefined || req.body.currentValue === "" ? existing.currentValue : Number(req.body.currentValue),
      },
    });
    res.json({ success: true, data: asset });
  } catch (err: unknown) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// DELETE /api/operations/assets/:id
router.delete("/assets/:id", authenticate, async (req: Request, res: Response) => {
  try {
    const assetId = req.params.id as string;
    await prisma.$transaction([
      prisma.assetMaintenanceLog.deleteMany({ where: { assetId } }),
      prisma.assetItem.delete({ where: { id: assetId } }),
    ]);
    res.json({ success: true, message: "Asset deleted" });
  } catch (err: unknown) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// GET /api/operations/asset-maintenance
router.get("/asset-maintenance", authenticate, async (_req: Request, res: Response) => {
  try {
    const rows = await prisma.assetMaintenanceLog.findMany({
      include: {
        asset: {
          select: { id: true, assetCode: true, name: true, category: true },
        },
      },
      orderBy: { maintenanceDate: "desc" },
    });
    res.json({ success: true, data: rows });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// POST /api/operations/asset-maintenance
router.post("/asset-maintenance", authenticate, async (req: Request, res: Response) => {
  try {
    const validationError = validateMaintenance(req.body as Record<string, unknown>);
    if (validationError) return res.status(400).json({ error: validationError });
    const row = await prisma.assetMaintenanceLog.create({
      data: {
        ...req.body,
        maintenanceDate: req.body.maintenanceDate ? new Date(req.body.maintenanceDate) : new Date(),
        nextDueDate: req.body.nextDueDate ? new Date(req.body.nextDueDate) : undefined,
        cost: Number(req.body.cost || 0),
      },
    });
    res.status(201).json({ success: true, data: row });
  } catch (err: unknown) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// PUT /api/operations/asset-maintenance/:id
router.put("/asset-maintenance/:id", authenticate, async (req: Request, res: Response) => {
  try {
    const validationError = validateMaintenance(req.body as Record<string, unknown>);
    if (validationError) return res.status(400).json({ error: validationError });
    const row = await prisma.assetMaintenanceLog.update({
      where: { id: req.params.id as string },
      data: {
        ...req.body,
        maintenanceDate: req.body.maintenanceDate ? new Date(req.body.maintenanceDate) : undefined,
        nextDueDate: req.body.nextDueDate ? new Date(req.body.nextDueDate) : undefined,
        cost: Number(req.body.cost || 0),
      },
    });
    res.json({ success: true, data: row });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// DELETE /api/operations/asset-maintenance/:id
router.delete("/asset-maintenance/:id", authenticate, async (req: Request, res: Response) => {
  try {
    await prisma.assetMaintenanceLog.delete({ where: { id: req.params.id as string } });
    res.json({ success: true, message: "Maintenance log deleted" });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// GET /api/operations/assets/depreciation-summary
router.get("/assets/depreciation-summary", authenticate, async (_req: Request, res: Response) => {
  try {
    const assets = await prisma.assetItem.findMany();
    const totalPurchaseValue = assets.reduce((sum, item) => sum + item.purchaseValue, 0);
    const totalCurrentValue = assets.reduce((sum, item) => sum + item.currentValue, 0);

    const rows = assets.map((asset) => ({
      id: asset.id,
      assetCode: asset.assetCode,
      name: asset.name,
      purchaseValue: asset.purchaseValue,
      currentValue: asset.currentValue,
      depreciation: asset.purchaseValue - asset.currentValue,
      depreciationRate:
        asset.purchaseValue > 0 ? ((asset.purchaseValue - asset.currentValue) / asset.purchaseValue) * 100 : 0,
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
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// GET /api/operations/approval-layers
router.get("/approval-layers", authenticate, async (_req: Request, res: Response) => {
  try {
    const rows = await prisma.approvalLayer.findMany({
      orderBy: [{ module: "asc" }, { level: "asc" }],
    });
    res.json({ success: true, data: rows });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// POST /api/operations/approval-layers
router.post("/approval-layers", authenticate, async (req: Request, res: Response) => {
  try {
    const validationError = validateApprovalLayer(req.body as Record<string, unknown>);
    if (validationError) return res.status(400).json({ error: validationError });
    const row = await prisma.approvalLayer.create({
      data: {
        ...req.body,
        level: Number(req.body.level || 1),
        minAmount: req.body.minAmount !== undefined ? Number(req.body.minAmount) : undefined,
        maxAmount: req.body.maxAmount !== undefined ? Number(req.body.maxAmount) : undefined,
      },
    });
    res.status(201).json({ success: true, data: row });
  } catch (err: unknown) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// PUT /api/operations/approval-layers/:id
router.put("/approval-layers/:id", authenticate, async (req: Request, res: Response) => {
  try {
    const validationError = validateApprovalLayer(req.body as Record<string, unknown>);
    if (validationError) return res.status(400).json({ error: validationError });
    const row = await prisma.approvalLayer.update({
      where: { id: req.params.id as string },
      data: {
        ...req.body,
        level: Number(req.body.level || 1),
        minAmount: req.body.minAmount !== undefined ? Number(req.body.minAmount) : undefined,
        maxAmount: req.body.maxAmount !== undefined ? Number(req.body.maxAmount) : undefined,
      },
    });
    res.json({ success: true, data: row });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// DELETE /api/operations/approval-layers/:id
router.delete("/approval-layers/:id", authenticate, async (req: Request, res: Response) => {
  try {
    await prisma.approvalLayer.delete({ where: { id: req.params.id as string } });
    res.json({ success: true, message: "Approval layer deleted" });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

export default router;
