import { Router, Request, Response } from "express";
import { prisma } from "../lib/prisma";
import { authenticate, AuthRequest } from "../middleware/auth";
import { sendEmail, SmtpNotConfiguredError } from "../lib/mailer";

const router = Router();

function validateProduct(body: Record<string, unknown>) {
  const stock = Number(body.stock ?? 0);
  const minStock = Number(body.minStock ?? 0);
  const purchasePrice = Number(body.purchasePrice ?? 0);
  if (!body.name || String(body.name).trim() === "") return "name is required";
  if (!body.category || String(body.category).trim() === "") return "category is required";
  if (!body.unit || String(body.unit).trim() === "") return "unit is required";
  if (![stock, minStock, purchasePrice].every((value) => Number.isFinite(value) && value >= 0)) return "stock values must be non-negative numbers";
  return null;
}

function validateRFQ(body: Record<string, unknown>) {
  const quotedAmount = body.quotedAmount === undefined || body.quotedAmount === "" ? undefined : Number(body.quotedAmount);
  const deliveryDays = body.deliveryDays === undefined || body.deliveryDays === "" ? undefined : Number(body.deliveryDays);
  if (!body.supplierId) return "supplierId is required";
  if (quotedAmount !== undefined && (!Number.isFinite(quotedAmount) || quotedAmount < 0)) return "quotedAmount must be non-negative";
  if (deliveryDays !== undefined && (!Number.isInteger(deliveryDays) || deliveryDays < 0)) return "deliveryDays must be a non-negative whole number";
  if (body.deadline && Number.isNaN(new Date(String(body.deadline)).getTime())) return "deadline must be valid";
  return null;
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

// GET /api/inventory/products
router.get("/products", authenticate, async (req: Request, res: Response) => {
  try {
    const { category, lowStock } = req.query;
    const where: Record<string, unknown> = { isActive: true };
    if (category) where.category = category;

    const products = await prisma.product.findMany({
      where,
      include: { supplier: { select: { name: true, email: true } } },
      orderBy: { name: "asc" },
    });

    const data = lowStock === "true"
      ? products.filter((p) => p.stock < p.minStock)
      : products;

    res.json({ success: true, data, total: data.length });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// POST /api/inventory/products
router.post("/products", authenticate, async (req: Request, res: Response) => {
  try {
    const validationError = validateProduct(req.body as Record<string, unknown>);
    if (validationError) return res.status(400).json({ error: validationError });
    const product = await prisma.product.create({ data: req.body });
    res.status(201).json({ success: true, data: product });
  } catch (err: unknown) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// PUT /api/inventory/products/:id
router.put("/products/:id", authenticate, async (req: Request, res: Response) => {
  try {
    const validationError = validateProduct(req.body as Record<string, unknown>);
    if (validationError) return res.status(400).json({ error: validationError });
    const productId = req.params.id as string;
    const product = await prisma.product.update({ where: { id: productId }, data: req.body });
    res.json({ success: true, data: product });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// POST /api/inventory/products/:id/adjustment
router.post("/products/:id/adjustment", authenticate, async (req: Request, res: Response) => {
  try {
    const { type, quantity, reason, adjustedBy } = req.body;
    const productId = req.params.id as string;
    const adjustmentQty = Number(quantity || 0);
    if (!['add', 'subtract'].includes(String(type))) return res.status(400).json({ error: "Adjustment type must be add or subtract" });
    if (!Number.isFinite(adjustmentQty) || adjustmentQty <= 0) return res.status(400).json({ error: "Quantity must be greater than zero" });

    const product = await prisma.product.findUnique({ where: { id: productId } });
    if (!product) return res.status(404).json({ error: "Product not found" });

    const newStock = type === "add" ? product.stock + adjustmentQty : product.stock - adjustmentQty;
    if (newStock < 0) return res.status(400).json({ error: "Insufficient stock" });

    await prisma.$transaction([
      prisma.product.update({ where: { id: productId }, data: { stock: newStock } }),
      prisma.stockAdjustment.create({ data: { productId, type, quantity: adjustmentQty, reason, adjustedBy } }),
    ]);

    res.json({ success: true, message: "Stock adjusted", newStock });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// POST /api/inventory/products/:id/order-email
router.post("/products/:id/order-email", authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const productId = req.params.id as string;
    const type = String(req.body?.type || "").trim();
    const to = String(req.body?.to || "").trim();
    const subject = String(req.body?.subject || "").trim();
    const message = String(req.body?.message || "").trim();

    if (!["order", "cancel"].includes(type)) return res.status(400).json({ error: "type must be order or cancel" });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return res.status(400).json({ error: "A valid supplier email is required" });
    if (!subject || subject.length > 200) return res.status(400).json({ error: "Subject is required and must be 200 characters or less" });
    if (!message || message.length > 10000) return res.status(400).json({ error: "Message is required and must be 10000 characters or less" });

    const product = await prisma.product.findFirst({ where: { id: productId, isActive: true } });
    if (!product) return res.status(404).json({ error: "Product not found" });

    const info = await sendEmail({ to, subject, text: message, replyTo: req.user?.email });
    res.json({
      success: true,
      message: type === "cancel" ? "Cancel order email sent" : "Order email sent",
      data: { productId: product.id, type, to, messageId: info.messageId },
    });
  } catch (err) {
    if (err instanceof SmtpNotConfiguredError) return res.status(503).json({ error: err.message });
    console.error("Inventory order email failed", err);
    res.status(502).json({ error: "Email could not be sent. Please check SMTP settings and try again." });
  }
});

// DELETE /api/inventory/products/:id
router.delete("/products/:id", authenticate, async (req: Request, res: Response) => {
  try {
    const productId = req.params.id as string;
    await prisma.product.update({ where: { id: productId }, data: { isActive: false } });
    res.json({ success: true, message: "Product deleted" });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// GET /api/inventory/suppliers
router.get("/suppliers", authenticate, async (_req: Request, res: Response) => {
  try {
    const suppliers = await prisma.supplier.findMany({ where: { isActive: true }, orderBy: { name: "asc" } });
    res.json({ success: true, data: suppliers });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// POST /api/inventory/suppliers
router.post("/suppliers", authenticate, async (req: Request, res: Response) => {
  try {
    const supplier = await prisma.supplier.create({ data: req.body });
    res.status(201).json({ success: true, data: supplier });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// GET /api/inventory/requisitions
router.get("/requisitions", authenticate, async (req: Request, res: Response) => {
  try {
    const { status, projectId } = req.query;
    const where: Record<string, unknown> = {};
    if (status) where.status = status;
    if (projectId) where.projectId = projectId;

    const requisitions = await prisma.materialRequisition.findMany({
      where,
      include: {
        project: { select: { name: true } },
        items: { include: { product: { select: { name: true, unit: true } } } },
      },
      orderBy: { createdAt: "desc" },
    });

    res.json({ success: true, data: requisitions });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// POST /api/inventory/requisitions
router.post("/requisitions", authenticate, async (req: Request, res: Response) => {
  try {
    const { projectId, requestedBy, requiredDate, priority, remarks, items } = req.body;
    if (!projectId || !String(requestedBy ?? "").trim() || !requiredDate || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: "Project, requester, required date and at least one item are required" });
    }
    const parsedDate = new Date(requiredDate);
    if (Number.isNaN(parsedDate.getTime())) {
      return res.status(400).json({ error: "Required date must be a valid date" });
    }
    const invalidItem = items.find((item: { productId?: string; quantity?: number; unit?: string }) => (
      !item.productId || !Number.isFinite(Number(item.quantity)) || Number(item.quantity) <= 0 || !String(item.unit ?? "").trim()
    ));
    if (invalidItem) {
      return res.status(400).json({ error: "Each requisition item needs a product, unit and quantity greater than zero" });
    }
    const requisition = await prisma.materialRequisition.create({
      data: {
        projectId,
        requestedBy,
        requiredDate: parsedDate,
        priority,
        remarks,
        items: { create: items },
      },
      include: { items: true },
    });
    res.status(201).json({ success: true, data: requisition });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// PATCH /api/inventory/requisitions/:id/status
router.patch("/requisitions/:id/status", authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const { status } = req.body;
    const requisitionId = req.params.id as string;
    const existingRequisition = await prisma.materialRequisition.findUnique({
      where: { id: requisitionId },
      include: { items: true },
    });
    if (!existingRequisition) return res.status(404).json({ error: "Requisition not found" });

    if (status === "APPROVED") {
      const totalQty = existingRequisition.items.reduce((sum, item) => sum + item.quantity, 0);
      const eligibleRoles = await getEligibleApprovalRoles("PURCHASE", totalQty);
      if (eligibleRoles.length > 0 && !eligibleRoles.includes(req.user!.role)) {
        return res.status(403).json({ error: "Your role is not allowed to approve this requisition" });
      }
    }

    const requisition = await prisma.materialRequisition.update({
      where: { id: requisitionId },
      data: { status },
    });

    await logApprovalAction({
      module: "PURCHASE",
      entityType: "MaterialRequisition",
      entityId: requisition.id,
      action: status === "APPROVED" ? "APPROVE" : "STATUS_CHANGE",
      status,
      actedById: req.user!.id,
      amount: existingRequisition.items.reduce((sum, item) => sum + item.quantity, 0),
      remarks: req.body.remarks,
    });
    res.json({ success: true, data: requisition });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// DELETE /api/inventory/requisitions/:id
router.delete("/requisitions/:id", authenticate, async (req: Request, res: Response) => {
  try {
    const id = req.params.id as string;
    await prisma.$transaction([
      prisma.requisitionItem.deleteMany({ where: { requisitionId: id } }),
      prisma.materialRequisition.delete({ where: { id } }),
    ]);
    res.json({ success: true, message: "Requisition deleted" });
  } catch (err: unknown) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// GET /api/inventory/rfqs
router.get("/rfqs", authenticate, async (_req: Request, res: Response) => {
  try {
    const rfqs = await prisma.rFQ.findMany({
      include: {
        supplier: { select: { name: true } },
        project: { select: { name: true } },
      },
      orderBy: { createdAt: "desc" },
    });
    res.json({ success: true, data: rfqs });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// POST /api/inventory/rfqs
router.post("/rfqs", authenticate, async (req: Request, res: Response) => {
  try {
    const validationError = validateRFQ(req.body as Record<string, unknown>);
    if (validationError) return res.status(400).json({ error: validationError });
    const rfq = await prisma.rFQ.create({ data: req.body });
    res.status(201).json({ success: true, data: rfq });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// PUT /api/inventory/rfqs/:id
router.put("/rfqs/:id", authenticate, async (req: Request, res: Response) => {
  try {
    const validationError = validateRFQ(req.body as Record<string, unknown>);
    if (validationError) return res.status(400).json({ error: validationError });
    const rfq = await prisma.rFQ.update({
      where: { id: req.params.id as string },
      data: {
        ...req.body,
        quotedAmount: req.body.quotedAmount !== undefined ? Number(req.body.quotedAmount) : undefined,
        deliveryDays: req.body.deliveryDays !== undefined ? Number(req.body.deliveryDays) : undefined,
        deadline: req.body.deadline ? new Date(req.body.deadline) : undefined,
      },
    });
    res.json({ success: true, data: rfq });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// GET /api/inventory/rfqs/comparison
router.get("/rfqs/comparison", authenticate, async (req: Request, res: Response) => {
  try {
    const { projectId } = req.query;
    const where: Record<string, unknown> = {};
    if (projectId) where.projectId = projectId;

    const rfqs = await prisma.rFQ.findMany({
      where,
      include: {
        supplier: { select: { name: true } },
        project: { select: { name: true } },
      },
      orderBy: [{ projectId: "asc" }, { quotedAmount: "asc" }],
    });

    const grouped: Record<string, unknown[]> = {};
    rfqs.forEach((rfq) => {
      const key = rfq.project?.name ?? "General";
      if (!grouped[key]) grouped[key] = [];
      grouped[key].push(rfq);
    });

    res.json({ success: true, data: { rows: rfqs, grouped } });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// PATCH /api/inventory/rfqs/:id/select
router.patch("/rfqs/:id/select", authenticate, async (req: Request, res: Response) => {
  try {
    const rfq = await prisma.rFQ.findUnique({ where: { id: req.params.id as string } });
    if (!rfq) return res.status(404).json({ error: "RFQ not found" });

    if (rfq.projectId) {
      await prisma.rFQ.updateMany({
        where: { projectId: rfq.projectId },
        data: { isSelected: false },
      });
    }

    const updated = await prisma.rFQ.update({
      where: { id: rfq.id },
      data: { isSelected: true, status: "APPROVED" },
    });

    res.json({ success: true, data: updated });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// DELETE /api/inventory/rfqs/:id
router.delete("/rfqs/:id", authenticate, async (req: Request, res: Response) => {
  try {
    const id = req.params.id as string;
    await prisma.$transaction([
      prisma.purchaseOrder.updateMany({ where: { rfqId: id }, data: { rfqId: null } }),
      prisma.rFQ.delete({ where: { id } }),
    ]);
    res.json({ success: true, message: "RFQ deleted" });
  } catch (err: unknown) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// GET /api/inventory/purchase-orders
router.get("/purchase-orders", authenticate, async (_req: Request, res: Response) => {
  try {
    const pos = await prisma.purchaseOrder.findMany({
      include: {
        supplier: { select: { name: true } },
        project: { select: { name: true } },
        items: { include: { product: { select: { name: true } } } },
      },
      orderBy: { createdAt: "desc" },
    });
    res.json({ success: true, data: pos });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// POST /api/inventory/purchase-orders
router.post("/purchase-orders", authenticate, async (req: Request, res: Response) => {
  try {
    const { supplierId, projectId, rfqId, items, deliveryDate, remarks } = req.body;
    const normalizedItems = (items ?? []).map((item: { quantity: number; unitRate: number }) => {
      const quantity = Number(item.quantity || 0);
      const unitRate = Number(item.unitRate || 0);
      return { ...item, quantity, unitRate, totalAmount: quantity * unitRate };
    });
    const totalAmount = normalizedItems.reduce((a: number, i: { totalAmount: number }) => a + i.totalAmount, 0);
    const poNumber = `PO-${Date.now()}`;

    const po = await prisma.purchaseOrder.create({
      data: {
        poNumber,
        supplierId,
        projectId,
        rfqId,
        status: "DRAFT",
        totalAmount,
        deliveryDate: deliveryDate ? new Date(deliveryDate) : undefined,
        remarks,
        items: { create: normalizedItems },
      },
      include: { items: true },
    });

    res.status(201).json({ success: true, data: po });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// PATCH /api/inventory/purchase-orders/:id/status
router.patch("/purchase-orders/:id/status", authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const { status } = req.body;
    const id = req.params.id as string;
    const po = await prisma.purchaseOrder.findUnique({ where: { id } });
    if (!po) return res.status(404).json({ error: "Purchase order not found" });

    if (status === "CONFIRMED") {
      const eligibleRoles = await getEligibleApprovalRoles("PURCHASE", po.totalAmount);
      if (eligibleRoles.length > 0 && !eligibleRoles.includes(req.user!.role)) {
        return res.status(403).json({ error: "Your role is not allowed to approve this purchase order" });
      }
    }

    const updated = await prisma.purchaseOrder.update({
      where: { id },
      data: { status },
    });

    await logApprovalAction({
      module: "PURCHASE",
      entityType: "PurchaseOrder",
      entityId: updated.id,
      action: status === "CONFIRMED" ? "APPROVE" : "STATUS_CHANGE",
      status,
      actedById: req.user!.id,
      amount: updated.totalAmount,
      remarks: req.body.remarks,
    });
    res.json({ success: true, data: updated });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// DELETE /api/inventory/purchase-orders/:id
router.delete("/purchase-orders/:id", authenticate, async (req: Request, res: Response) => {
  try {
    const id = req.params.id as string;
    await prisma.$transaction(async (tx) => {
      const grns = await tx.gRN.findMany({ where: { poId: id }, include: { items: true } });
      for (const grn of grns) {
        for (const item of grn.items) {
          const product = await tx.product.findUnique({ where: { id: item.productId } });
          if (product && product.stock >= item.acceptedQty) {
            await tx.product.update({
              where: { id: item.productId },
              data: { stock: { decrement: item.acceptedQty } },
            });
          }
        }
        await tx.gRNItem.deleteMany({ where: { grnId: grn.id } });
      }
      await tx.gRN.deleteMany({ where: { poId: id } });
      await tx.bill.deleteMany({ where: { poId: id } });
      await tx.purchaseOrderItem.deleteMany({ where: { poId: id } });
      await tx.purchaseOrder.delete({ where: { id } });
    });
    res.json({ success: true, message: "Purchase order deleted" });
  } catch (err: unknown) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// GET /api/inventory/grns
router.get("/grns", authenticate, async (_req: Request, res: Response) => {
  try {
    const grns = await prisma.gRN.findMany({
      include: {
        po: { include: { supplier: { select: { name: true } } } },
        items: { include: { product: { select: { name: true } } } },
      },
      orderBy: { createdAt: "desc" },
    });
    res.json({ success: true, data: grns });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// POST /api/inventory/grns
router.post("/grns", authenticate, async (req: Request, res: Response) => {
  try {
    const { poId, receivedBy, items, remarks } = req.body;
    const grnNumber = `GRN-${Date.now()}`;

    const grn = await prisma.$transaction(async (tx) => {
      const created = await tx.gRN.create({
        data: {
          grnNumber,
          poId,
          receivedBy,
          remarks,
          items: { create: items },
        },
      });

      for (const item of items) {
        await tx.product.update({
          where: { id: item.productId },
          data: { stock: { increment: Number(item.acceptedQty || 0) } },
        });
      }

      await tx.purchaseOrder.update({ where: { id: poId }, data: { status: "RECEIVED" } });
      return created;
    });

    res.status(201).json({ success: true, data: grn });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// GET /api/inventory/adjustments
router.get("/adjustments", authenticate, async (_req: Request, res: Response) => {
  try {
    const adjustments = await prisma.stockAdjustment.findMany({
      include: { product: { select: { name: true, unit: true } } },
      orderBy: { createdAt: "desc" },
      take: 100,
    });
    res.json({ success: true, data: adjustments });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// DELETE /api/inventory/adjustments/:id
router.delete("/adjustments/:id", authenticate, async (req: Request, res: Response) => {
  try {
    await prisma.stockAdjustment.delete({ where: { id: req.params.id as string } });
    res.json({ success: true });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// DELETE /api/inventory/grns/:id
router.delete("/grns/:id", authenticate, async (req: Request, res: Response) => {
  try {
    await prisma.$transaction(async (tx) => {
      const grn = await tx.gRN.findUnique({
        where: { id: req.params.id as string },
        include: { items: true },
      });
      if (!grn) throw new Error("GRN not found");

      for (const item of grn.items) {
        const product = await tx.product.findUnique({ where: { id: item.productId } });
        if (!product || product.stock < item.acceptedQty) {
          throw new Error(`Cannot reverse GRN because stock is lower than accepted quantity`);
        }
        await tx.product.update({
          where: { id: item.productId },
          data: { stock: { decrement: item.acceptedQty } },
        });
      }

      await tx.gRNItem.deleteMany({ where: { grnId: grn.id } });
      await tx.gRN.delete({ where: { id: grn.id } });
    });
    res.json({ success: true });
  } catch (err: unknown) {
    res.status(400).json({ error: (err as Error).message });
  }
});

export default router;
