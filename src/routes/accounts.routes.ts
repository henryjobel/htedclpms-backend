import { scheduleCheques, updateInstallmentCheque } from "../lib/installment-cheques";
import { changeReceipts, dhakaMidnight, paymentDate, receiptsFor } from "../lib/installment-receipts";
import { accountBookMovements } from "../lib/account-book-movements";
import { accountBookRecords } from "../lib/account-book";
import { Router, Request, Response } from "express";
import { prisma } from "../lib/prisma";
import { authenticate } from "../middleware/auth";
import { AuthRequest } from "../middleware/auth";
import { generateVoucherNo } from "../lib/voucher-number";
import {
  httpError, errorStatus, asRecord, reqString, optString, finiteNumber,
  validDate, MAX_INSTALLMENTS,
} from "../lib/real-estate-validation";

const router = Router();

type AccountKind = "ASSET" | "LIABILITY" | "INCOME" | "EXPENSE" | "EQUITY" | "BANK" | "CASH";

type LedgerEntryInput = {
  accountId: string;
  debit?: number;
  credit?: number;
  description?: string;
  projectId?: string;
  entryDate?: string | Date;
};

async function ensureAccount(code: string, name: string, type: AccountKind) {
  return prisma.account.upsert({
    where: { code },
    update: {},
    create: { code, name, type },
  });
}

function inferExpenseAccountCode(description?: string) {
  const text = (description || "").toLowerCase();
  if (text.includes("labour") || text.includes("labor") || text.includes("worker") || text.includes("wage")) return "4002";
  if (text.includes("contractor")) return "4003";
  if (text.includes("transport") || text.includes("fuel") || text.includes("utilities")) return "4004";
  if (text.includes("office") || text.includes("admin")) return "4005";
  return "4001";
}

async function buildVoucherLedgerEntries(params: {
  type: string;
  amount: number;
  projectId?: string;
  description?: string;
  voucherDate?: string | Date;
  entries?: LedgerEntryInput[];
  debitAccountId?: string;
  creditAccountId?: string;
}) {
  const amount = Number(params.amount || 0);
  if (amount <= 0) throw new Error("Voucher amount must be greater than zero");

  const entryDate = params.voucherDate ? new Date(params.voucherDate) : new Date();
  const providedEntries = Array.isArray(params.entries) ? params.entries : [];
  const normalize = (entry: LedgerEntryInput) => ({
    accountId: entry.accountId,
    projectId: entry.projectId ?? params.projectId,
    debit: Number(entry.debit || 0),
    credit: Number(entry.credit || 0),
    description: entry.description ?? params.description,
    entryDate: entry.entryDate ? new Date(entry.entryDate) : entryDate,
  });

  let ledgerEntries = providedEntries.length > 0 ? providedEntries.map(normalize) : [];

  if (ledgerEntries.length === 0) {
    const cashAccount = await ensureAccount("1001", "Cash in Hand", "CASH");
    const bankAccount = await ensureAccount("1002", "Bank Account", "BANK");
    const incomeAccount = await ensureAccount("3002", "Booking Money Income", "INCOME");
    const payableAccount = await ensureAccount("2001", "Accounts Payable - Suppliers", "LIABILITY");
    const expenseCode = inferExpenseAccountCode(params.description);
    const expenseAccount = await ensureAccount(
      expenseCode,
      expenseCode === "4002" ? "Labor Cost Expense" :
        expenseCode === "4003" ? "Contractor Payment Expense" :
          expenseCode === "4004" ? "Equipment & Transport Expense" :
            expenseCode === "4005" ? "Office & Admin Expense" :
              "Material Purchase Expense",
      "EXPENSE"
    );

    const debitAccountId = params.debitAccountId;
    const creditAccountId = params.creditAccountId;
    const common = { projectId: params.projectId, description: params.description, entryDate };

    if (params.type === "RECEIPT") {
      ledgerEntries = [
        { ...common, accountId: debitAccountId || cashAccount.id, debit: amount, credit: 0 },
        { ...common, accountId: creditAccountId || incomeAccount.id, debit: 0, credit: amount },
      ];
    } else if (params.type === "PAYMENT") {
      ledgerEntries = [
        { ...common, accountId: debitAccountId || expenseAccount.id, debit: amount, credit: 0 },
        { ...common, accountId: creditAccountId || cashAccount.id, debit: 0, credit: amount },
      ];
    } else if (params.type === "CONTRA") {
      const toAccountId = debitAccountId || bankAccount.id;
      const fromAccountId = creditAccountId || cashAccount.id;
      if (toAccountId === fromAccountId) throw new Error("Contra debit and credit accounts must be different");
      ledgerEntries = [
        { ...common, accountId: toAccountId, debit: amount, credit: 0 },
        { ...common, accountId: fromAccountId, debit: 0, credit: amount },
      ];
    } else {
      ledgerEntries = [
        { ...common, accountId: debitAccountId || expenseAccount.id, debit: amount, credit: 0 },
        { ...common, accountId: creditAccountId || payableAccount.id, debit: 0, credit: amount },
      ];
    }
  }

  const totalDebit = ledgerEntries.reduce((sum, entry) => sum + Number(entry.debit || 0), 0);
  const totalCredit = ledgerEntries.reduce((sum, entry) => sum + Number(entry.credit || 0), 0);
  if (Math.abs(totalDebit - totalCredit) > 0.01) {
    throw new Error("Debit and credit totals must be equal");
  }
  if (Math.abs(totalDebit - amount) > 0.01) {
    throw new Error("Voucher amount must match ledger debit/credit total");
  }

  return ledgerEntries;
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

function formatMonthKey(date: Date) {
  return date.toLocaleString("en-US", { month: "short", year: "2-digit" });
}

function buildCashFlowSeries(
  schedules: Array<{ paidDate: Date | null; paidAmount: number }>,
  bills: Array<{ billDate: Date; amount: number; status: string }>
) {
  const monthMap: Record<string, { inflow: number; outflow: number }> = {};

  schedules.flatMap(receiptsFor).forEach((schedule) => {
    if (!schedule.paidDate) return;
    const key = formatMonthKey(new Date(schedule.paidDate));
    if (!monthMap[key]) monthMap[key] = { inflow: 0, outflow: 0 };
    monthMap[key].inflow += schedule.amount;
  });

  bills.forEach((bill) => {
    if (bill.status !== "paid") return;
    const key = formatMonthKey(new Date(bill.billDate));
    if (!monthMap[key]) monthMap[key] = { inflow: 0, outflow: 0 };
    monthMap[key].outflow += bill.amount;
  });

  return Object.entries(monthMap).map(([month, { inflow, outflow }]) => ({
    month,
    inflow,
    outflow,
    income: inflow,
    expense: outflow,
    net: inflow - outflow,
  }));
}

// GET /api/accounts/chart
router.get("/chart", authenticate, async (_req: Request, res: Response) => {
  try {
    const accounts = await prisma.account.findMany({
      where: { isActive: true },
      orderBy: [{ type: "asc" }, { code: "asc" }],
    });
    res.json({ success: true, data: accounts });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// POST /api/accounts/chart
router.post("/chart", authenticate, async (req: Request, res: Response) => {
  try {
    const account = await prisma.account.create({ data: req.body });
    res.status(201).json({ success: true, data: account });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// PUT /api/accounts/chart/:id
router.put("/chart/:id", authenticate, async (req: Request, res: Response) => {
  try {
    const accountId = req.params.id as string;
    const account = await prisma.account.update({ where: { id: accountId }, data: req.body });
    res.json({ success: true, data: account });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// DELETE /api/accounts/chart/:id
router.delete("/chart/:id", authenticate, async (req: Request, res: Response) => {
  try {
    const accountId = req.params.id as string;
    await prisma.account.update({ where: { id: accountId }, data: { isActive: false } });
    res.json({ success: true, message: "Account deactivated" });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// GET /api/accounts/vouchers
router.get("/vouchers", authenticate, async (req: Request, res: Response) => {
  try {
    const { type, projectId, status, startDate, endDate } = req.query;
    const where: Record<string, unknown> = {};
    if (type) where.type = type;
    if (projectId) where.projectId = projectId;
    if (status) where.status = status;
    if (startDate && endDate) {
      where.voucherDate = { gte: new Date(startDate as string), lte: new Date(endDate as string) };
    }

    const vouchers = await prisma.voucher.findMany({
      where,
      include: {
        project: { select: { name: true } },
        createdBy: { select: { name: true } },
        boqItem: { select: { id: true, description: true, phase: true, subcategory: true } },
        ledgerEntries: { include: { account: true } },
      },
      orderBy: { voucherDate: "desc" },
    });

    res.json({ success: true, data: vouchers });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// POST /api/accounts/vouchers
router.post("/vouchers", authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const {
      type,
      projectId,
      amount,
      description,
      entries,
      voucherDate,
      debitAccountId,
      creditAccountId,
      boqItemId,
      boqCostType,
      paymentMethod,
    } = req.body;
    const allowedVoucherTypes = ["RECEIPT", "PAYMENT", "CONTRA", "JOURNAL", "ADJUSTMENT"];
    const voucherNo = await generateVoucherNo(type);
    const voucherAmount = Number(amount || 0);

    if (!allowedVoucherTypes.includes(String(type))) {
      throw new Error("Invalid voucher type");
    }
    if (!Number.isFinite(voucherAmount) || voucherAmount <= 0) {
      throw new Error("Voucher amount must be greater than zero");
    }
    const allowedPaymentMethods = ["CASH", "BANK", "BKASH", "NAGAD", "CHEQUE"];
    if (paymentMethod && !allowedPaymentMethods.includes(String(paymentMethod))) {
      throw new Error("Invalid payment method");
    }
    if (voucherDate && Number.isNaN(new Date(voucherDate).getTime())) {
      throw new Error("Invalid voucher date");
    }
    if (debitAccountId && creditAccountId && debitAccountId === creditAccountId) {
      throw new Error("Debit and credit accounts must be different");
    }
    for (const accountId of [debitAccountId, creditAccountId]) {
      if (accountId) {
        const account = await prisma.account.findUnique({ where: { id: accountId } });
        if (!account || !account.isActive) throw new Error("Debit/credit account not found or inactive");
      }
    }

    if (boqItemId && ["RECEIPT", "CONTRA"].includes(type)) {
      throw new Error("Only construction expense vouchers can be linked to a BOQ item");
    }

    if (boqItemId) {
      const boqItem = await prisma.bOQItem.findUnique({ where: { id: boqItemId } });
      if (!boqItem) throw new Error("BOQ item not found");
      if (!projectId || boqItem.projectId !== projectId) {
        throw new Error("BOQ item must belong to the selected project");
      }
    }

    const ledgerEntries = await buildVoucherLedgerEntries({
      type,
      projectId,
      amount: voucherAmount,
      description,
      entries,
      voucherDate,
      debitAccountId,
      creditAccountId,
    });

    const voucher = await prisma.voucher.create({
      data: {
        voucherNo,
        type,
        projectId,
        boqItemId: boqItemId || undefined,
        boqCostType: boqItemId ? (boqCostType === "labor" ? "labor" : "material") : undefined,
        amount: voucherAmount,
        description,
        voucherDate: voucherDate ? new Date(voucherDate) : undefined,
        userId: req.user!.id,
        status: "pending",
        paymentMethod: paymentMethod || undefined,
        ledgerEntries: { create: ledgerEntries },
      },
      include: { ledgerEntries: { include: { account: true } } },
    });

    if (boqItemId && ["PAYMENT", "JOURNAL", "ADJUSTMENT"].includes(type)) {
      const costField = boqCostType === "labor" ? "laborCost" : "materialCost";
      await prisma.bOQItem.update({
        where: { id: boqItemId },
        data: {
          [costField]: { increment: voucherAmount },
          totalCost: { increment: voucherAmount },
        },
      });
    }

    res.status(201).json({ success: true, data: { ...voucher, boqItemId: boqItemId || null, boqCostType: boqCostType || null } });
  } catch (err: unknown) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// PATCH /api/accounts/vouchers/:id/approve
router.patch("/vouchers/:id/approve", authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const voucherId = req.params.id as string;
    const existingVoucher = await prisma.voucher.findUnique({ where: { id: voucherId } });
    if (!existingVoucher) return res.status(404).json({ error: "Voucher not found" });

    if (String(existingVoucher.status).toLowerCase() === "approved") {
      return res.json({ success: true, data: existingVoucher });
    }
    if (String(existingVoucher.status).toLowerCase() !== "pending") {
      return res.status(409).json({ error: `Only a pending voucher can be approved (current status: ${existingVoucher.status})` });
    }

    const eligibleRoles = await getEligibleApprovalRoles("VOUCHER", existingVoucher.amount);
    if (eligibleRoles.length > 0 && !eligibleRoles.includes(req.user!.role)) {
      return res.status(403).json({ error: "Your role is not allowed to approve this voucher" });
    }

    const voucher = await prisma.voucher.update({
      where: { id: voucherId },
      data: { status: "approved" },
    });

    await logApprovalAction({
      module: "VOUCHER",
      entityType: "Voucher",
      entityId: voucher.id,
      action: "APPROVE",
      status: "approved",
      actedById: req.user!.id,
      amount: voucher.amount,
      remarks: req.body?.remarks,
    });
    res.json({ success: true, data: voucher });
  } catch (err: unknown) {
    console.error("Voucher approval failed", err);
    res.status(500).json({ error: "Server error" });
  }
});

// PUT|PATCH /api/accounts/vouchers/:id — edit a PENDING voucher only.
// Approved vouchers are posted to the ledger and must not change; editing
// one is rejected with 409. Ledger entries are rebuilt and any BOQ cost
// linkage is reversed/re-applied so totals stay in sync. voucherNo, status
// and creator are immutable here (approval goes through /approve).
async function updateVoucher(req: AuthRequest, res: Response) {
  try {
    const voucherId = req.params.id as string;
    const existing = await prisma.voucher.findUnique({
      where: { id: voucherId },
      include: { ledgerEntries: true },
    });
    if (!existing) return res.status(404).json({ error: "Voucher not found" });
    if (String(existing.status).toLowerCase() === "approved") {
      return res.status(409).json({ error: "Approved voucher cannot be edited" });
    }
    if (String(existing.status).toLowerCase() !== "pending") {
      return res.status(409).json({ error: `Only a pending voucher can be edited (current status: ${existing.status})` });
    }

    const body = req.body ?? {};
    const allowedVoucherTypes = ["RECEIPT", "PAYMENT", "CONTRA", "JOURNAL", "ADJUSTMENT"];
    const type = body.type !== undefined ? String(body.type) : existing.type;
    if (!allowedVoucherTypes.includes(type)) throw new Error("Invalid voucher type");

    const amount = body.amount !== undefined ? Number(body.amount) : existing.amount;
    if (!Number.isFinite(amount) || amount <= 0) throw new Error("Voucher amount must be greater than zero");

    const allowedPaymentMethods = ["CASH", "BANK", "BKASH", "NAGAD", "CHEQUE"];
    const paymentMethod = body.paymentMethod !== undefined ? (body.paymentMethod || null) : existing.paymentMethod;
    if (paymentMethod && !allowedPaymentMethods.includes(String(paymentMethod))) {
      throw new Error("Invalid payment method");
    }

    const voucherDate = body.voucherDate !== undefined
      ? (body.voucherDate ? new Date(body.voucherDate) : existing.voucherDate)
      : existing.voucherDate;
    if (Number.isNaN(voucherDate.getTime())) throw new Error("Invalid voucher date");

    const projectId = body.projectId !== undefined ? (body.projectId || null) : existing.projectId;
    if (projectId) {
      const project = await prisma.project.findUnique({ where: { id: projectId }, select: { id: true } });
      if (!project) throw new Error("Project not found");
    }
    const description = body.description !== undefined ? (body.description || null) : existing.description;

    let boqItemId = body.boqItemId !== undefined ? (body.boqItemId || null) : existing.boqItemId;
    if (boqItemId && ["RECEIPT", "CONTRA"].includes(type)) {
      if (body.boqItemId !== undefined) throw new Error("Only construction expense vouchers can be linked to a BOQ item");
      boqItemId = null; // type changed away from expense: drop the stale link
    }
    const boqCostType = boqItemId
      ? ((body.boqCostType ?? existing.boqCostType) === "labor" ? "labor" : "material")
      : null;
    if (boqItemId) {
      const boqItem = await prisma.bOQItem.findUnique({ where: { id: boqItemId } });
      if (!boqItem) throw new Error("BOQ item not found");
      if (!projectId || boqItem.projectId !== projectId) {
        throw new Error("BOQ item must belong to the selected project");
      }
    }

    // Reuse the existing debit/credit accounts when the type is unchanged
    // and the caller did not pick new ones; a type change re-infers defaults.
    const typeUnchanged = type === existing.type;
    const debitAccountId = body.debitAccountId
      || (typeUnchanged ? existing.ledgerEntries.find((e) => e.debit > 0)?.accountId : undefined);
    const creditAccountId = body.creditAccountId
      || (typeUnchanged ? existing.ledgerEntries.find((e) => e.credit > 0)?.accountId : undefined);
    if (debitAccountId && creditAccountId && debitAccountId === creditAccountId) {
      throw new Error("Debit and credit accounts must be different");
    }
    for (const accountId of [debitAccountId, creditAccountId]) {
      if (accountId) {
        const account = await prisma.account.findUnique({ where: { id: accountId } });
        if (!account || !account.isActive) throw new Error("Debit/credit account not found or inactive");
      }
    }

    const ledgerEntries = await buildVoucherLedgerEntries({
      type,
      projectId: projectId ?? undefined,
      amount,
      description: description ?? undefined,
      entries: body.entries,
      voucherDate,
      debitAccountId,
      creditAccountId,
    });

    const expenseTypes = ["PAYMENT", "JOURNAL", "ADJUSTMENT"];
    const voucher = await prisma.$transaction(async (tx) => {
      if (existing.boqItemId && expenseTypes.includes(existing.type)) {
        await tx.bOQItem.update({
          where: { id: existing.boqItemId },
          data: {
            [existing.boqCostType === "labor" ? "laborCost" : "materialCost"]: { decrement: existing.amount },
            totalCost: { decrement: existing.amount },
          },
        });
      }
      await tx.ledgerEntry.deleteMany({ where: { voucherId } });
      const updated = await tx.voucher.update({
        where: { id: voucherId },
        data: {
          type: type as never,
          projectId,
          boqItemId,
          boqCostType,
          amount,
          description,
          voucherDate,
          paymentMethod,
        },
      });
      await tx.ledgerEntry.createMany({
        data: ledgerEntries.map((entry) => ({ ...entry, voucherId })),
      });
      if (boqItemId && expenseTypes.includes(type)) {
        await tx.bOQItem.update({
          where: { id: boqItemId },
          data: {
            [boqCostType === "labor" ? "laborCost" : "materialCost"]: { increment: amount },
            totalCost: { increment: amount },
          },
        });
      }
      return updated;
    });

    const full = await prisma.voucher.findUnique({
      where: { id: voucher.id },
      include: {
        project: { select: { name: true } },
        createdBy: { select: { name: true } },
        boqItem: { select: { id: true, description: true, phase: true, subcategory: true } },
        ledgerEntries: { include: { account: true } },
      },
    });
    res.json({ success: true, data: full });
  } catch (err: unknown) {
    res.status(400).json({ error: (err as Error).message });
  }
}
router.put("/vouchers/:id", authenticate, updateVoucher);
router.patch("/vouchers/:id", authenticate, updateVoucher);

// GET /api/accounts/approval-logs
router.get("/approval-logs", authenticate, async (req: Request, res: Response) => {
  try {
    const { module, entityType, entityId } = req.query;
    const where: Record<string, unknown> = {};
    if (module) where.module = module;
    if (entityType) where.entityType = entityType;
    if (entityId) where.entityId = entityId;

    const rows = await prisma.approvalLog.findMany({
      where,
      include: {
        actedBy: { select: { name: true, email: true, role: { select: { name: true } } } },
      },
      orderBy: { createdAt: "desc" },
    });
    res.json({ success: true, data: rows });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// DELETE /api/accounts/vouchers/:id
router.delete("/vouchers/:id", authenticate, async (req: Request, res: Response) => {
  try {
    const voucherId = req.params.id as string;
    const voucher = await prisma.voucher.findUnique({ where: { id: voucherId } });
    if (!voucher) return res.status(404).json({ error: "Voucher not found" });

    await prisma.$transaction([
      prisma.ledgerEntry.deleteMany({ where: { voucherId } }),
      prisma.voucher.delete({ where: { id: voucherId } }),
    ]);

    if (voucher.boqItemId && ["PAYMENT", "JOURNAL", "ADJUSTMENT"].includes(voucher.type)) {
      // Legacy vouchers default to material when no cost classification was stored.
      await prisma.bOQItem.update({
        where: { id: voucher.boqItemId },
        data: {
          [voucher.boqCostType === "labor" ? "laborCost" : "materialCost"]: { decrement: voucher.amount },
          totalCost: { decrement: voucher.amount },
        },
      });
    }
    res.json({ success: true, message: "Voucher deleted" });
  } catch (err: unknown) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// GET /api/accounts/ledger
router.get("/ledger", authenticate, async (req: Request, res: Response) => {
  try {
    const { accountId, projectId, startDate, endDate } = req.query;
    const where: Record<string, unknown> = {};
    if (accountId) where.accountId = accountId;
    if (projectId) where.projectId = projectId;
    if (startDate && endDate) {
      where.entryDate = { gte: new Date(startDate as string), lte: new Date(endDate as string) };
    }

    const entries = await prisma.ledgerEntry.findMany({
      where,
      include: {
        account: true,
        project: { select: { name: true } },
        voucher: { select: { voucherNo: true, type: true } },
      },
      orderBy: { entryDate: "desc" },
    });

    res.json({ success: true, data: entries });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// GET /api/accounts/installments
router.get("/installments", authenticate, async (_req: Request, res: Response) => {
  try {
    const installments = await prisma.installment.findMany({
      include: {
        project: { select: { name: true } },
        schedule: { orderBy: { dueDate: "asc" } },
      },
      orderBy: { createdAt: "desc" },
    });
    res.json({ success: true, data: installments });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// POST /api/accounts/installments
router.post("/installments", authenticate, async (req: Request, res: Response) => {
  try {
    const b = asRecord(req.body ?? {});
    const client = reqString(b.client, "client", 200);
    const clientPhone = optString(b.clientPhone, "clientPhone", 50);
    const projectId = reqString(b.projectId, "projectId", 100);
    const unit = reqString(b.unit, "unit", 100);
    const totalAmount = finiteNumber(b.totalAmount, "totalAmount", { min: 0, exclusiveMin: true });
    const downPayment = b.downPayment === undefined || b.downPayment === null || b.downPayment === ""
      ? 0 : finiteNumber(b.downPayment, "downPayment", { min: 0 });
    const saleId = optString(b.saleId, "saleId", 100);
    const unitId = optString(b.unitId, "unitId", 100);
    if (!Array.isArray(b.schedule) || b.schedule.length === 0)
      throw httpError(400, "schedule must be a non-empty array");
    if (b.schedule.length > MAX_INSTALLMENTS)
      throw httpError(400, `schedule cannot have more than ${MAX_INSTALLMENTS} rows`);
    let scheduleTotal = 0;
    let schedulePaid = 0;
    const schedule = b.schedule.map((row: unknown, i: number) => {
      const r = asRecord(row);
      const amount = finiteNumber(r.amount, `schedule[${i}].amount`, { min: 0, exclusiveMin: true });
      const paidAmount = r.paidAmount === undefined || r.paidAmount === null || r.paidAmount === ""
        ? 0 : finiteNumber(r.paidAmount, `schedule[${i}].paidAmount`, { min: 0 });
      if (paidAmount > amount)
        throw httpError(400, `schedule[${i}].paidAmount cannot exceed its amount`);
      const status = r.status === undefined || r.status === null || r.status === ""
        ? (paidAmount >= amount ? "paid" : paidAmount > 0 ? "partial" : "unpaid")
        : reqString(r.status, `schedule[${i}].status`, 20).toLowerCase();
      if (!["paid", "partial", "unpaid"].includes(status))
        throw httpError(400, `schedule[${i}].status must be one of paid, partial, unpaid`);
      scheduleTotal += amount;
      schedulePaid += paidAmount;
      return {
        dueDate: validDate(r.dueDate, `schedule[${i}].dueDate`),
        amount, paidAmount, status,
        paidDate: paidAmount > 0
          ? (r.paidDate ? validDate(r.paidDate, `schedule[${i}].paidDate`) : new Date())
          : null,
      };
    });
    if (scheduleTotal > totalAmount + 0.01)
      throw httpError(400, "Schedule total cannot exceed totalAmount");
    const installment = await prisma.$transaction(async (tx: any) => {
      const project = await tx.project.findUnique({ where: { id: projectId }, select: { id: true } });
      if (!project) throw httpError(400, "Project not found");
      if (unitId) {
        const u = await tx.propertyUnit.findUnique({ where: { id: unitId }, select: { projectId: true } });
        if (!u) throw httpError(400, "Unit not found");
        if (u.projectId !== projectId) throw httpError(400, "Unit does not belong to the selected project");
      }
      if (saleId) {
        const sale = await tx.propertySale.findUnique({ where: { id: saleId }, select: { projectId: true, unitId: true } });
        if (!sale) throw httpError(400, "Sale not found");
        if (sale.projectId !== projectId) throw httpError(400, "Sale does not belong to the selected project");
        if (unitId && sale.unitId !== unitId) throw httpError(400, "Sale does not belong to the selected unit");
        const existing = await tx.installment.findFirst({ where: { saleId }, select: { id: true } });
        if (existing) throw httpError(409, "Installment plan already exists for this sale");
      }
      return tx.installment.create({
        data: {
          client, clientPhone, projectId, unit, totalAmount, downPayment,
          saleId: saleId ?? undefined, unitId: unitId ?? undefined,
          paid: schedulePaid,
          status: schedulePaid >= totalAmount ? "COMPLETED" : "ACTIVE",
          schedule: { create: schedule },
        },
        include: { schedule: true },
      });
    });
    res.status(201).json({ success: true, data: installment });
  } catch (err: unknown) {
    res.status(errorStatus(err)).json({ error: (err as Error).message });
  }
});

// POST /api/accounts/installments/:id/pay
router.post("/installments/:id/pay", authenticate, async (req: Request, res: Response) => {
  try {
    const b = asRecord(req.body ?? {});
    const scheduleId = reqString(b.scheduleId, "scheduleId", 100);
    // NaN used to slip past `paymentAmount <= 0` and corrupt paid totals.
    const paymentAmount = finiteNumber(b.amount, "amount", { min: 0, exclusiveMin: true });
    const paidDate = paymentDate(b.paidDate);
    const installmentId = req.params.id as string;

    const result = await prisma.$transaction(async (tx: any) => {
      const schedule = await tx.installmentSchedule.findUnique({ where: { id: scheduleId } });
      if (!schedule || schedule.installmentId !== installmentId) {
        throw httpError(404, "Installment schedule not found");
      }
      const remaining = schedule.amount - schedule.paidAmount;
      if (remaining <= 0) throw httpError(400, "This installment is already fully paid");
      if (paymentAmount > remaining) {
        throw httpError(400, `Payment exceeds scheduled remaining amount (${remaining})`);
      }
      const installmentBefore = await tx.installment.findUnique({ where: { id: installmentId } });
      if (!installmentBefore) throw httpError(404, "Installment not found");
      // Keep the linked sale in sync so due actually decreases — and refuse
      // a payment the sale cannot absorb instead of silently capping it
      // while the schedule still increments (the old desync).
      const sale = (installmentBefore.saleId ? await tx.propertySale.findUnique({ where: { id: installmentBefore.saleId } }) : null)
        || await tx.propertySale.findFirst({
          where: { projectId: installmentBefore.projectId, customerName: installmentBefore.client, unit: { unitNo: installmentBefore.unit } },
          orderBy: { saleDate: "desc" },
        });
      if (sale && sale.status === "CANCELLED")
        throw httpError(400, "Cannot collect against a cancelled sale");
      if (sale && paymentAmount > sale.saleAmount - sale.paidAmount)
        throw httpError(400, `Payment exceeds sale due amount (${sale.saleAmount - sale.paidAmount})`);

      const newPaidAmount = schedule.paidAmount + paymentAmount;
      await tx.installmentSchedule.update({
        where: { id: scheduleId },
        data: {
          paidAmount: newPaidAmount,
          ...changeReceipts(schedule, paymentAmount, paidDate, "CASH"),
          status: newPaidAmount >= schedule.amount ? "paid" : "partial",
        },
      });
      const planPaid = Math.min(installmentBefore.paid + paymentAmount, installmentBefore.totalAmount);
      const installment = await tx.installment.update({
        where: { id: installmentId },
        data: { paid: planPaid, status: planPaid >= installmentBefore.totalAmount ? "COMPLETED" : "ACTIVE" },
      });
      if (sale) {
        const paidAmount = sale.paidAmount + paymentAmount;
        await tx.propertySale.update({
          where: { id: sale.id },
          data: { paidAmount, dueAmount: sale.saleAmount - paidAmount, status: paidAmount >= sale.saleAmount ? "PAID" : "PARTIAL" },
        });
      }
      return installment;
    });

    res.json({ success: true, data: result, message: "Payment recorded" });
  } catch (err: unknown) {
    res.status(errorStatus(err)).json({ error: (err as Error).message });
  }
});

// DELETE /api/accounts/installments/:id
router.delete("/installments/:id", authenticate, async (req: Request, res: Response) => {
  try {
    const installmentId = req.params.id as string;
    const existing = await prisma.installment.findUnique({ where: { id: installmentId }, select: { id: true } });
    if (!existing) return res.status(404).json({ error: "Installment not found" });
    if (await prisma.chequeEntry.findFirst({ where: { installmentId } })) throw httpError(409, "Plan has linked cheques");
    await prisma.$transaction([
      prisma.installmentSchedule.deleteMany({ where: { installmentId } }),
      prisma.installment.delete({ where: { id: installmentId } }),
    ]);
    res.json({ success: true, message: "Installment deleted" });
  } catch (err: unknown) {
    res.status(errorStatus(err)).json({ error: (err as Error).message });
  }
});

// GET /api/accounts/bank-accounts
router.get("/bank-accounts", authenticate, async (_req: Request, res: Response) => {
  try {
    const accounts = await prisma.bankAccount.findMany({
      where: { isActive: true },
      include: { transactions: { orderBy: { transDate: "desc" }, take: 5 } },
    });
    res.json({ success: true, data: accounts });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// POST /api/accounts/bank-transactions
router.post("/bank-transactions", authenticate, async (req: Request, res: Response) => {
  try {
    const amount = Number(req.body.amount || 0);
    if (amount <= 0) return res.status(400).json({ error: "Amount must be greater than zero" });

    const isCredit = String(req.body.type || "").toLowerCase() === "credit";

    const transaction = await prisma.$transaction(async (tx) => {
      const account = await tx.bankAccount.findUnique({
        where: { id: req.body.bankAccountId as string },
      });
      if (!account) throw new Error("Bank account not found");

      const projectId = req.body.projectId || undefined;
      if (projectId && !await tx.project.findUnique({ where: { id: projectId }, select: { id: true } }))
        throw httpError(400, "Project not found");
      const nextBalance = isCredit ? account.balance + amount : account.balance - amount;
      const created = await tx.bankTransaction.create({
        data: {
          bankAccountId: account.id,
          projectId,
          type: isCredit ? "credit" : "debit",
          amount,
          description: req.body.description,
          balance: nextBalance,
          transDate: req.body.transDate ? new Date(req.body.transDate) : new Date(),
        },
      });

      await tx.bankAccount.update({
        where: { id: account.id },
        data: { balance: nextBalance },
      });

      return created;
    });

    res.status(201).json({ success: true, data: transaction });
  } catch (err: unknown) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// DELETE /api/accounts/bank-transactions/:id
router.delete("/bank-transactions/:id", authenticate, async (req: Request, res: Response) => {
  try {
    await prisma.$transaction(async (tx) => {
      const transaction = await tx.bankTransaction.findUnique({
        where: { id: req.params.id as string },
      });
      if (!transaction) throw new Error("Bank transaction not found");

      if (transaction.id.startsWith("installment-cheque-")) throw new Error("Linked installment receipt cannot be deleted");
      const reverseAmount = transaction.type === "credit" ? -transaction.amount : transaction.amount;
      await tx.bankAccount.update({
        where: { id: transaction.bankAccountId },
        data: { balance: { increment: reverseAmount } },
      });
      await tx.bankTransaction.delete({ where: { id: transaction.id } });
    });
    res.json({ success: true });
  } catch (err: unknown) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// A manual entry and its cash/bank movements must commit together.
router.post("/account-book/entries", authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const b = asRecord(req.body);
    const requestId = reqString(b.requestId, "requestId", 36);
    if (!/^[a-f0-9-]{36}$/i.test(requestId)) throw httpError(400, "Invalid entry reference");
    const id = "book-" + requestId;
    const previous = await prisma.voucher.findUnique({ where: { id }, select: { userId: true } });
    if (previous?.userId === req.user!.id) return res.json({ success: true });
    const type = reqString(b.type, "type", 12);
    if (type !== "RECEIPT" && type !== "PAYMENT" && type !== "CONTRA") throw httpError(400, "Invalid entry type");
    const amount = finiteNumber(b.amount, "amount", { min: 0, exclusiveMin: true });
    const date = b.transDate ? validDate(b.transDate, "transDate") : new Date();
    const description = optString(b.description, "description", 2000) ?? type;
    const projectId = optString(b.projectId, "projectId", 100) ?? undefined;
    const accountId = reqString(b.accountId, "accountId", 100);
    const toId = type === "CONTRA" ? reqString(b.toAccountId, "toAccountId", 100) : undefined;
    if (toId === accountId) throw httpError(400, "Choose two different accounts");
    const accounts = await prisma.bankAccount.findMany({ where: { id: { in: toId ? [accountId, toId] : [accountId] }, isActive: true } });
    const account = accounts.find(a => a.id === accountId);
    const to = accounts.find(a => a.id === toId);
    if (!account || (toId && !to)) throw httpError(400, "Choose an active account");
    async function ledgerAccount(a: typeof accounts[number]) {
      const cash = [a.type, a.name, a.bankName].join(" ").toLowerCase().includes("cash");
      return cash ? ensureAccount("1001", "Cash in Hand", "CASH") : ensureAccount("1002", "Bank Account", "BANK");
    }
    const fromLedger = await ledgerAccount(account);
    const toLedger = to ? await ledgerAccount(to) : undefined;
    const entries = await buildVoucherLedgerEntries({ type, amount, projectId, description, voucherDate: date,
      debitAccountId: type === "RECEIPT" ? fromLedger.id : undefined,
      creditAccountId: type === "PAYMENT" ? fromLedger.id : undefined,
      entries: toLedger ? [{ accountId: fromLedger.id, credit: amount }, { accountId: toLedger.id, debit: amount }] : undefined,
    });
    const voucherNo = await generateVoucherNo(type);
    await prisma.$transaction(async tx => {
      if (projectId && !await tx.project.findUnique({ where: { id: projectId }, select: { id: true } }))
        throw httpError(400, "Project not found");
      await tx.voucher.create({ data: { id, voucherNo, type, amount, description, projectId, voucherDate: date,
        userId: req.user!.id, status: "pending", ledgerEntries: { create: entries } } });
      async function movement(bankAccountId: string, credit: boolean) {
        const updated = await tx.bankAccount.update({ where: { id: bankAccountId, isActive: true },
          data: { balance: { increment: credit ? amount : -amount } } });
        await tx.bankTransaction.create({ data: { id: id + (credit ? "-credit" : "-debit"), bankAccountId, projectId, amount, description,
          type: credit ? "credit" : "debit", transDate: date, balance: updated.balance } });
      }
      await movement(accountId, type === "RECEIPT");
      if (toId) await movement(toId, true);
    });
    res.status(201).json({ success: true });
  } catch (err) {
    res.status(errorStatus(err)).json({ error: (err as Error).message });
  }
});

router.get("/account-book/movements", authenticate, async (req, res) => {
  try {
    const projectId = req.query.projectId ? reqString(req.query.projectId, "projectId", 100) : undefined;
    res.json({ success: true, data: await accountBookMovements(projectId) });
  } catch {
    res.status(500).json({ error: "Could not load money movements" });
  }
});

router.get("/account-book/records", authenticate, async (req, res) => {
  try {
    const projectId = req.query.projectId ? reqString(req.query.projectId, "projectId", 100) : undefined;
    res.json({ success: true, data: await accountBookRecords(projectId) });
  } catch {
    res.status(500).json({ error: "Could not load account book records" });
  }
});

// GET /api/accounts/cash-book
router.get("/cash-book", authenticate, async (req: Request, res: Response) => {
  try {
    const { bankAccountId, type, startDate, endDate } = req.query;
    const where: Record<string, unknown> = {};
    if (bankAccountId) where.bankAccountId = bankAccountId;
    if (type) where.type = String(type).toLowerCase();
    if (startDate && endDate) {
      where.transDate = {
        gte: new Date(startDate as string),
        lte: new Date(endDate as string),
      };
    }

    const rows = await prisma.bankTransaction.findMany({
      where,
      include: {
        bankAccount: { select: { id: true, name: true, bankName: true, type: true } },
      },
      orderBy: { transDate: "desc" },
    });

    res.json({
      success: true,
      data: {
        rows,
        totalCredit: rows.filter((row) => row.type === "credit").reduce((sum, row) => sum + row.amount, 0),
        totalDebit: rows.filter((row) => row.type === "debit").reduce((sum, row) => sum + row.amount, 0),
      },
    });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// POST /api/accounts/bank-accounts
router.post("/bank-accounts", authenticate, async (req: Request, res: Response) => {
  try {
    const account = await prisma.bankAccount.create({
      data: {
        ...req.body,
        balance: Number(req.body.balance || 0),
      },
    });
    res.status(201).json({ success: true, data: account });
  } catch (err: unknown) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// GET /api/accounts/bank-reconciliations
router.get("/bank-reconciliations", authenticate, async (_req: Request, res: Response) => {
  try {
    const rows = await prisma.bankReconciliation.findMany({
      include: {
        bankAccount: { select: { name: true, bankName: true, accountNo: true } },
      },
      orderBy: { statementDate: "desc" },
    });
    res.json({ success: true, data: rows });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// POST /api/accounts/bank-reconciliations
router.post("/bank-reconciliations", authenticate, async (req: Request, res: Response) => {
  try {
    const bookBalance = Number(req.body.bookBalance || 0);
    const statementBalance = Number(req.body.statementBalance || 0);
    const item = await prisma.bankReconciliation.create({
      data: {
        ...req.body,
        statementDate: req.body.statementDate ? new Date(req.body.statementDate) : new Date(),
        bookBalance,
        statementBalance,
        difference: statementBalance - bookBalance,
      },
    });
    res.status(201).json({ success: true, data: item });
  } catch (err: unknown) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// PUT /api/accounts/bank-reconciliations/:id
router.put("/bank-reconciliations/:id", authenticate, async (req: Request, res: Response) => {
  try {
    const bookBalance = Number(req.body.bookBalance || 0);
    const statementBalance = Number(req.body.statementBalance || 0);
    const item = await prisma.bankReconciliation.update({
      where: { id: req.params.id as string },
      data: {
        ...req.body,
        statementDate: req.body.statementDate ? new Date(req.body.statementDate) : undefined,
        bookBalance,
        statementBalance,
        difference: statementBalance - bookBalance,
      },
    });
    res.json({ success: true, data: item });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// DELETE /api/accounts/bank-reconciliations/:id
router.delete("/bank-reconciliations/:id", authenticate, async (req: Request, res: Response) => {
  try {
    await prisma.bankReconciliation.delete({ where: { id: req.params.id as string } });
    res.json({ success: true, message: "Bank reconciliation deleted" });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

router.post("/installments/:id/cheques", authenticate, async (req, res) => {
  try {
    const result = await prisma.$transaction(tx => scheduleCheques(tx, String(req.params.id), req.body), { timeout: 30000 });
    res.status(201).json({ success: true, data: result });
  } catch (err) {
    if ((err as { code?: string }).code === "P2002") return res.status(409).json({ error: "Cheque number already used" });
    res.status(errorStatus(err)).json({ error: (err as Error).message });
  }
});

router.patch("/cheques/:id/installment", authenticate, async (req, res) => {
  try {
    const result = await prisma.$transaction(tx => updateInstallmentCheque(tx, String(req.params.id), req.body), { timeout: 60000 });
    res.json({ success: true, data: result });
  } catch (err) {
    res.status(errorStatus(err)).json({ error: (err as Error).message });
  }
});

// GET /api/accounts/cheques
router.get("/cheques", authenticate, async (_req: Request, res: Response) => {
  try {
    const rows = await prisma.chequeEntry.findMany({
      include: {
        bankAccount: { select: { name: true, bankName: true, accountNo: true } },
      },
      orderBy: { chequeDate: "desc" },
    });
    res.json({ success: true, data: rows });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// POST /api/accounts/cheques
router.post("/cheques", authenticate, async (req: Request, res: Response) => {
  try {
    if ("installmentId" in req.body) return res.status(400).json({ error: "Use installment collection" });
    const item = await prisma.chequeEntry.create({
      data: {
        ...req.body,
        amount: Number(req.body.amount || 0),
        issueDate: req.body.issueDate ? new Date(req.body.issueDate) : new Date(),
        chequeDate: req.body.chequeDate ? new Date(req.body.chequeDate) : new Date(),
        clearedDate: req.body.clearedDate ? new Date(req.body.clearedDate) : undefined,
      },
    });
    res.status(201).json({ success: true, data: item });
  } catch (err: unknown) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// PUT /api/accounts/cheques/:id
router.put("/cheques/:id", authenticate, async (req: Request, res: Response) => {
  try {
    const booking = await prisma.propertyBooking.findFirst({ where: { chequeId: String(req.params.id) }, select: { bookingAmount: true, status: true } });
    if (booking && (Number(req.body.amount) !== booking.bookingAmount || req.body.type !== "RECEIVED"))
      return res.status(409).json({ error: "The received cheque must match the booking amount." });
    if (booking?.status === "CONVERTED" && req.body.status !== "CLEARED")
      return res.status(409).json({ error: "This cleared cheque is already included in a sale." });
    if (booking?.status === "CANCELLED")
      return res.status(409).json({ error: "This cheque belongs to a cancelled booking." });
    if ("installmentId" in req.body || (await prisma.chequeEntry.findUnique({ where: { id: String(req.params.id) } }))?.installmentId) return res.status(409).json({ error: "Use installment cheque actions" });
    const item = await prisma.chequeEntry.update({
      where: { id: req.params.id as string },
      data: {
        ...req.body,
        amount: Number(req.body.amount || 0),
        issueDate: req.body.issueDate ? new Date(req.body.issueDate) : undefined,
        chequeDate: req.body.chequeDate ? new Date(req.body.chequeDate) : undefined,
        clearedDate: req.body.clearedDate ? new Date(req.body.clearedDate) : undefined,
      },
    });
    res.json({ success: true, data: item });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// DELETE /api/accounts/cheques/:id
router.delete("/cheques/:id", authenticate, async (req: Request, res: Response) => {
  try {
    if ((await prisma.chequeEntry.findUnique({ where: { id: String(req.params.id) } }))?.installmentId) return res.status(409).json({ error: "Cancel the installment cheque instead" });
    await prisma.chequeEntry.delete({ where: { id: req.params.id as string } });
    res.json({ success: true, message: "Cheque deleted" });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// GET /api/accounts/profit-loss
router.get("/profit-loss", authenticate, async (req: Request, res: Response) => {
  try {
    const { projectId } = req.query;

    if (projectId) {
      const project = await prisma.project.findUnique({
        where: { id: projectId as string },
        include: {
          installments: true,
          projectExpenses: true,
          workerAssigns: true,
          contractorAssigns: true,
        },
      });

      if (!project) return res.status(404).json({ error: "Project not found" });

      const income = project.installments.reduce((a, i) => a + i.paid, 0);
      const materialExpense = project.projectExpenses.reduce((a, e) => a + e.amount, 0);
      const laborCost = project.workerAssigns.reduce((a, w) => a + w.totalWage, 0);
      const contractorCost = project.contractorAssigns.reduce((a, c) => a + c.paid, 0);
      const totalExpense = materialExpense + laborCost + contractorCost;

      return res.json({
        success: true,
        data: {
          projectId,
          projectName: project.name,
          income,
          materialExpense,
          laborCost,
          contractorCost,
          totalExpense,
          profit: income - totalExpense,
          margin: income > 0 ? ((income - totalExpense) / income) * 100 : 0,
        },
      });
    }

    res.json({ success: true, data: { message: "Add projectId for project P&L" } });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// GET /api/accounts/balance-sheet
router.get("/balance-sheet", authenticate, async (_req: Request, res: Response) => {
  try {
    const [accounts, bankAccounts, installments, bills] = await Promise.all([
      prisma.account.findMany({ where: { isActive: true } }),
      prisma.bankAccount.findMany({ where: { isActive: true } }),
      prisma.installment.findMany(),
      prisma.bill.findMany(),
    ]);

    const totalCash = bankAccounts.reduce((a, b) => a + b.balance, 0);
    const totalReceivable = installments.reduce((a, i) => a + (i.totalAmount - i.paid), 0);
    const totalPayable = bills.filter((b) => b.status === "unpaid").reduce((a, b) => a + b.amount, 0);
    const equity = totalCash + totalReceivable - totalPayable;

    const assets = [
      { name: "Cash & Bank", amount: totalCash },
      { name: "Accounts Receivable", amount: totalReceivable },
      ...accounts.filter((a) => a.type === "ASSET").map((a) => ({ name: a.name, amount: 0 })),
    ];
    const liabilities = [
      { name: "Accounts Payable", amount: totalPayable },
      ...accounts.filter((a) => a.type === "LIABILITY").map((a) => ({ name: a.name, amount: 0 })),
    ];

    res.json({
      success: true,
      data: {
        assets,
        liabilities,
        equity,
        totalAssets: assets.reduce((a, x) => a + x.amount, 0),
        totalLiabilities: liabilities.reduce((a, x) => a + x.amount, 0),
      },
    });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// GET /api/accounts/cash-flow
router.get("/cash-flow", authenticate, async (_req: Request, res: Response) => {
  try {
    const [installments, bills] = await Promise.all([
      prisma.installment.findMany({ include: { schedule: true } }),
      prisma.bill.findMany(),
    ]);

    const cashFlow = buildCashFlowSeries(
      installments.flatMap((inst) => inst.schedule),
      bills
    );

    res.json({ success: true, data: cashFlow });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// GET /api/accounts/dashboard-summary
router.get("/dashboard-summary", authenticate, async (_req: Request, res: Response) => {
  try {
    const [projects, installments, bills, products, requisitions, rfqs, purchaseOrders, sales, vouchers, paidBills] = await Promise.all([
      prisma.project.findMany({ select: { status: true, budget: true, projectExpenses: { select: { amount: true } } } }),
      prisma.installment.findMany({ select: { schedule: true } }),
      prisma.bill.findMany({ where: { status: "unpaid" }, select: { amount: true } }),
      prisma.product.findMany({ where: { isActive: true }, select: { stock: true, minStock: true } }),
      prisma.materialRequisition.count({ where: { status: "PENDING" } }),
      prisma.rFQ.count({ where: { status: "PENDING" } }),
      prisma.purchaseOrder.count({ where: { status: { in: ["DRAFT", "SENT"] } } }),
      prisma.propertySale.findMany({ select: { paidAmount: true, dueAmount: true } }),
      prisma.voucher.findMany({ where: { status: { in: ["approved", "APPROVED"] } }, select: { type: true, amount: true } }),
      prisma.bill.findMany({ where: { status: "paid" } }),
    ]);

    const salesCollected = sales.reduce((a, s2) => a + s2.paidAmount, 0);
    const receiptVouchers = vouchers.filter((v) => v.type === "RECEIPT").reduce((a, v) => a + v.amount, 0);
    const totalIncome = salesCollected + receiptVouchers;
    const paymentVouchers = vouchers.filter((v) => v.type === "PAYMENT").reduce((a, v) => a + v.amount, 0);
    const totalExpense = projects.flatMap((p) => p.projectExpenses).reduce((a, e) => a + e.amount, 0) + paymentVouchers;
    const accountsPayable = bills.reduce((a, b) => a + b.amount, 0);
    const totalDue = sales.reduce((a, s2) => a + Math.max(s2.dueAmount, 0), 0);
    const lowStockItems = products.filter((p) => p.stock < p.minStock).length;
    const cashFlow = buildCashFlowSeries(
      installments.flatMap((inst) => inst.schedule),
      paidBills
    )
      .sort((a, b) => new Date(`1 ${a.month}`).getTime() - new Date(`1 ${b.month}`).getTime())
      .slice(-6);

    res.json({
      success: true,
      data: {
        totalProjects: projects.length,
        runningProjects: projects.filter((p) => p.status === "ACTIVE").length,
        completedProjects: projects.filter((p) => p.status === "COMPLETED").length,
        totalBudget: projects.reduce((a, p) => a + p.budget, 0),
        totalIncome,
        totalExpense,
        totalProfit: totalIncome - totalExpense,
        accountsPayable,
        accountsReceivable: totalDue,
        totalDue,
        lowStockItems,
        pendingRequisitions: requisitions,
        pendingRFQ: rfqs,
        pendingPurchaseOrders: purchaseOrders,
        cashFlow,
      },
    });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// GET /api/accounts/sales-forecast
router.get("/sales-forecast", authenticate, async (req: Request, res: Response) => {
  try {
    const months = Math.min(parseInt((req.query.months as string) || "6", 10) || 6, 12);
    const now = new Date();
    const startMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const endMonth = new Date(now.getFullYear(), now.getMonth() + months, 0, 23, 59, 59, 999);

    const installments = await prisma.installment.findMany({
      include: {
        project: { select: { id: true, name: true, totalUnits: true, soldUnits: true, budget: true } },
        schedule: true,
      },
    });

    const today = dhakaMidnight(now);
    const forecastMap: Record<string, { expected: number; overdue: number }> = {};
    const projectMap: Record<string, {
      projectId: string;
      projectName: string;
      totalUnits: number;
      soldUnits: number;
      unsoldUnits: number;
      totalReceivable: number;
      overdueReceivable: number;
      nextExpected: number;
      collectionRate: number;
    }> = {};

    for (let i = 0; i < months; i++) {
      const d = new Date(startMonth.getFullYear(), startMonth.getMonth() + i, 1);
      forecastMap[formatMonthKey(d)] = { expected: 0, overdue: 0 };
    }

    installments.forEach((installment) => {
      const totalReceivable = installment.totalAmount - installment.paid;
      const overdueReceivable = installment.schedule
        .filter((s) => s.status !== "paid" && new Date(s.dueDate) < today)
        .reduce((sum, s) => sum + (s.amount - s.paidAmount), 0);
      const nextExpected = installment.schedule
        .filter((s) => s.status !== "paid" && new Date(s.dueDate) >= today && new Date(s.dueDate) <= endMonth)
        .reduce((sum, s) => sum + (s.amount - s.paidAmount), 0);

      if (!projectMap[installment.projectId]) {
        const unsoldUnits = Math.max(installment.project.totalUnits - installment.project.soldUnits, 0);
        projectMap[installment.projectId] = {
          projectId: installment.project.id,
          projectName: installment.project.name,
          totalUnits: installment.project.totalUnits,
          soldUnits: installment.project.soldUnits,
          unsoldUnits,
          totalReceivable: 0,
          overdueReceivable: 0,
          nextExpected: 0,
          collectionRate: 0,
        };
      }

      projectMap[installment.projectId].totalReceivable += totalReceivable;
      projectMap[installment.projectId].overdueReceivable += overdueReceivable;
      projectMap[installment.projectId].nextExpected += nextExpected;

      installment.schedule.forEach((schedule) => {
        if (schedule.status === "paid") return;
        const dueDate = new Date(schedule.dueDate);
        const amountLeft = schedule.amount - schedule.paidAmount;
        if (amountLeft <= 0) return;

        if (dueDate < today) {
          const currentKey = formatMonthKey(startMonth);
          if (!forecastMap[currentKey]) forecastMap[currentKey] = { expected: 0, overdue: 0 };
          forecastMap[currentKey].overdue += amountLeft;
          return;
        }

        if (dueDate > endMonth) return;
        const key = formatMonthKey(new Date(dueDate.getFullYear(), dueDate.getMonth(), 1));
        if (!forecastMap[key]) forecastMap[key] = { expected: 0, overdue: 0 };
        forecastMap[key].expected += amountLeft;
      });
    });

    const projectForecast = Object.values(projectMap)
      .map((project) => ({
        ...project,
        collectionRate:
          project.totalReceivable + project.nextExpected > 0
            ? ((project.nextExpected / (project.totalReceivable + project.nextExpected)) * 100)
            : 0,
      }))
      .sort((a, b) => b.nextExpected - a.nextExpected);

    const monthlyForecast = Object.entries(forecastMap).map(([month, values]) => ({
      month,
      expected: values.expected,
      overdue: values.overdue,
      total: values.expected + values.overdue,
    }));

    res.json({
      success: true,
      data: {
        monthlyForecast,
        projectForecast,
        summary: {
          totalExpected: monthlyForecast.reduce((sum, item) => sum + item.expected, 0),
          overdueAmount: monthlyForecast.reduce((sum, item) => sum + item.overdue, 0),
          totalOutstanding: projectForecast.reduce((sum, item) => sum + item.totalReceivable, 0),
          totalUnsoldUnits: projectForecast.reduce((sum, item) => sum + item.unsoldUnits, 0),
        },
      },
    });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// GET /api/accounts/trial-balance
router.get("/trial-balance", authenticate, async (_req: Request, res: Response) => {
  try {
    const accounts = await prisma.account.findMany({
      where: { isActive: true },
      include: { ledgerEntries: true },
      orderBy: { code: "asc" },
    });

    const rows = accounts.map((account) => {
      const debit = account.ledgerEntries.reduce((sum, entry) => sum + entry.debit, 0);
      const credit = account.ledgerEntries.reduce((sum, entry) => sum + entry.credit, 0);
      return {
        id: account.id,
        code: account.code,
        name: account.name,
        type: account.type,
        debit,
        credit,
        balance: debit - credit,
      };
    });

    res.json({
      success: true,
      data: {
        rows,
        totalDebit: rows.reduce((sum, row) => sum + row.debit, 0),
        totalCredit: rows.reduce((sum, row) => sum + row.credit, 0),
      },
    });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// GET /api/accounts/day-book
router.get("/day-book", authenticate, async (req: Request, res: Response) => {
  try {
    const { startDate, endDate } = req.query;
    const where: Record<string, unknown> = {};
    if (startDate && endDate) {
      where.entryDate = { gte: new Date(startDate as string), lte: new Date(endDate as string) };
    }

    const entries = await prisma.ledgerEntry.findMany({
      where,
      include: {
        account: { select: { code: true, name: true } },
        project: { select: { name: true } },
        voucher: { select: { voucherNo: true, type: true } },
      },
      orderBy: { entryDate: "desc" },
    });

    const rows = entries.map((entry) => ({
      id: entry.id,
      date: entry.entryDate,
      voucherNo: entry.voucher?.voucherNo ?? "—",
      voucherType: entry.voucher?.type ?? "—",
      account: `${entry.account.code} - ${entry.account.name}`,
      project: entry.project?.name ?? "General",
      description: entry.description ?? "—",
      debit: entry.debit,
      credit: entry.credit,
    }));

    res.json({
      success: true,
      data: {
        rows,
        totalDebit: rows.reduce((sum, row) => sum + row.debit, 0),
        totalCredit: rows.reduce((sum, row) => sum + row.credit, 0),
      },
    });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// GET /api/accounts/receive-payment-summary
router.get("/receive-payment-summary", authenticate, async (_req: Request, res: Response) => {
  try {
    const vouchers = await prisma.voucher.findMany({
      include: { project: { select: { name: true } } },
      orderBy: { voucherDate: "desc" },
    });

    const receipts = vouchers.filter((voucher) => voucher.type === "RECEIPT");
    const payments = vouchers.filter((voucher) => voucher.type === "PAYMENT");

    res.json({
      success: true,
      data: {
        receipts: receipts.map((voucher) => ({
          id: voucher.id,
          voucherNo: voucher.voucherNo,
          amount: voucher.amount,
          date: voucher.voucherDate,
          project: voucher.project?.name ?? "General",
          description: voucher.description ?? "—",
          status: voucher.status,
        })),
        payments: payments.map((voucher) => ({
          id: voucher.id,
          voucherNo: voucher.voucherNo,
          amount: voucher.amount,
          date: voucher.voucherDate,
          project: voucher.project?.name ?? "General",
          description: voucher.description ?? "—",
          status: voucher.status,
        })),
        totalReceipt: receipts.reduce((sum, voucher) => sum + voucher.amount, 0),
        totalPayment: payments.reduce((sum, voucher) => sum + voucher.amount, 0),
      },
    });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// GET /api/accounts/pending-approvals
router.get("/pending-approvals", authenticate, async (_req: Request, res: Response) => {
  try {
    const [vouchers, requisitions, purchaseOrders, billings] = await Promise.all([
      prisma.voucher.findMany({
        where: { status: "pending" },
        include: { project: { select: { name: true } }, createdBy: { select: { name: true } } },
        orderBy: { createdAt: "desc" },
      }),
      prisma.materialRequisition.findMany({
        where: { status: "PENDING" },
        include: { project: { select: { name: true } } },
        orderBy: { createdAt: "desc" },
      }),
      prisma.purchaseOrder.findMany({
        where: { status: "SENT" },
        include: { supplier: { select: { name: true } }, project: { select: { name: true } } },
        orderBy: { createdAt: "desc" },
      }),
      prisma.billingRecord.findMany({
        where: { status: { in: ["DRAFT", "SUBMITTED"] } },
        include: { project: { select: { name: true } }, contractor: { select: { name: true } }, worker: { select: { name: true } } },
        orderBy: { createdAt: "desc" },
      }),
    ]);

    const rows = [
      ...vouchers.map((item) => ({
        id: item.id,
        module: "VOUCHER",
        type: item.type,
        reference: item.voucherNo,
        project: item.project?.name ?? "General",
        party: item.createdBy.name,
        amount: item.amount,
        status: item.status,
        createdAt: item.createdAt,
      })),
      ...requisitions.map((item) => ({
        id: item.id,
        module: "PURCHASE",
        type: "REQUISITION",
        reference: item.id.slice(0, 8),
        project: item.project.name,
        party: item.requestedBy,
        amount: 0,
        status: item.status,
        createdAt: item.createdAt,
      })),
      ...purchaseOrders.map((item) => ({
        id: item.id,
        module: "PURCHASE",
        type: "PO",
        reference: item.poNumber,
        project: item.project?.name ?? "General",
        party: item.supplier.name,
        amount: item.totalAmount,
        status: item.status,
        createdAt: item.createdAt,
      })),
      ...billings.map((item) => ({
        id: item.id,
        module: "BILLING",
        type: item.billingType,
        reference: item.billingNo,
        project: item.project?.name ?? "General",
        party: item.contractor?.name ?? item.worker?.name ?? item.vendorName ?? "General",
        amount: item.billedAmount,
        status: item.status,
        createdAt: item.createdAt,
      })),
    ].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    res.json({ success: true, data: rows });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

export default router;
