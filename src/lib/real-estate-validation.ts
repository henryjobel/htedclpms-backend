// Shared validation for project-hub / material-choice / installment APIs.
//
// These endpoints previously trusted req.body: negative or NaN amounts,
// invalid dates, unknown fields (raw Prisma errors), cross-project unit/sale
// links and mass assignment all reached the database or failed as opaque
// 400/500s. Everything here throws HttpError with a client-safe message and
// the HTTP status the route should return.

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function httpError(status: number, message: string): HttpError {
  return new HttpError(status, message);
}

/** Status to send for a caught error: HttpError keeps its own, Prisma
 *  "record not found" (P2025) is a 404, anything else is the fallback. */
export function errorStatus(err: unknown, fallback = 400): number {
  if (err instanceof HttpError) return err.status;
  if ((err as { code?: string })?.code === "P2025") return 404;
  return fallback;
}

export function asRecord(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw httpError(400, "Request body must be a JSON object");
  }
  return body as Record<string, unknown>;
}

const MAX_TEXT = 500;

export function optString(
  value: unknown,
  field: string,
  maxLength = MAX_TEXT,
): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  if (typeof value !== "string") throw httpError(400, `${field} must be a string`);
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > maxLength) throw httpError(400, `${field} is too long`);
  return trimmed;
}

export function reqString(value: unknown, field: string, maxLength = MAX_TEXT): string {
  const parsed = optString(value, field, maxLength);
  if (!parsed) throw httpError(400, `${field} is required`);
  return parsed;
}

type NumberOptions = {
  min?: number;
  exclusiveMin?: boolean;
  max?: number;
  integer?: boolean;
};

/** Parse a finite number from a JSON number or numeric string.
 *  Booleans, null, objects, "" and "abc" are rejected (Number(true) === 1
 *  and Number("") === 0 silently corrupted amounts before). */
export function finiteNumber(value: unknown, field: string, opts: NumberOptions = {}): number {
  if (typeof value === "boolean" || value === null || value === undefined ||
      (typeof value !== "number" && typeof value !== "string") ||
      (typeof value === "string" && value.trim() === "")) {
    throw httpError(400, `${field} must be a number`);
  }
  const num = Number(value);
  if (!Number.isFinite(num)) throw httpError(400, `${field} must be a number`);
  if (opts.integer && !Number.isInteger(num)) throw httpError(400, `${field} must be a whole number`);
  if (opts.min !== undefined) {
    if (opts.exclusiveMin ? num <= opts.min : num < opts.min) {
      throw httpError(400, opts.exclusiveMin
        ? `${field} must be greater than ${opts.min}`
        : `${field} must be at least ${opts.min}`);
    }
  }
  if (opts.max !== undefined && num > opts.max) {
    throw httpError(400, `${field} must be at most ${opts.max}`);
  }
  return num;
}

export function optNumber(
  value: unknown,
  field: string,
  opts: NumberOptions = {},
): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  return finiteNumber(value, field, opts);
}

export function validDate(value: unknown, field: string): Date {
  if (typeof value !== "string" && typeof value !== "number" && !(value instanceof Date)) {
    throw httpError(400, `${field} must be a valid date`);
  }
  const date = new Date(value as string);
  if (Number.isNaN(date.getTime())) throw httpError(400, `${field} must be a valid date`);
  return date;
}

export function optDate(value: unknown, field: string): Date | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  return validDate(value, field);
}

// ---- Material choices -------------------------------------------------------

export const MATERIAL_STATUSES = [
  "PENDING", "CONFIRMED", "ORDERED", "DELIVERED", "INSTALLED", "REJECTED",
] as const;

// Statuses written by the first hub release / demo seed.
const LEGACY_MATERIAL_STATUS: Record<string, string> = {
  requested: "PENDING",
  approved: "CONFIRMED",
  done: "INSTALLED",
};

export function normalizeMaterialStatus(value: unknown): string {
  const raw = reqString(value, "status", 50);
  const canonical = LEGACY_MATERIAL_STATUS[raw.toLowerCase()] || raw.toUpperCase();
  if (!(MATERIAL_STATUSES as readonly string[]).includes(canonical)) {
    throw httpError(400, `status must be one of ${MATERIAL_STATUSES.join(", ")}`);
  }
  return canonical;
}

/** Display status for a stored row (legacy lowercase values included). */
export function displayMaterialStatus(value: unknown): string {
  const raw = String(value || "PENDING");
  return LEGACY_MATERIAL_STATUS[raw.toLowerCase()] || raw.toUpperCase();
}

export const MATERIAL_CHOICE_TYPES = ["standard", "premium", "custom", "none"] as const;

export type MaterialChoiceInput = {
  projectId?: string;
  unitId?: string | null;
  saleId?: string | null;
  customerName?: string | null;
  category?: string;
  itemName?: string;
  choice?: string | null;
  choiceType?: string;
  brand?: string | null;
  color?: string | null;
  specification?: string | null;
  quantity?: number | null;
  unitName?: string | null;
  estimatedCost?: number;
  extraCost?: number;
  status?: string;
  note?: string | null;
};

/**
 * Whitelist + validate a material-choice payload, accepting the alias field
 * names the frontend sends (item/choice/unit/notes/cost). Unknown fields are
 * dropped instead of reaching Prisma. With `partial: false` (create),
 * projectId and itemName are required and defaults are filled in.
 */
export function parseMaterialChoiceInput(
  body: unknown,
  opts: { partial: boolean },
): MaterialChoiceInput {
  const b = asRecord(body);
  const out: MaterialChoiceInput = {};
  const has = (...keys: string[]) => keys.some((k) => b[k] !== undefined);
  const pick = (...keys: string[]) => {
    for (const k of keys) if (b[k] !== undefined) return b[k];
    return undefined;
  };

  if (has("projectId")) out.projectId = reqString(b.projectId, "projectId", 100);
  else if (!opts.partial) throw httpError(400, "projectId is required");

  if (has("unitId")) out.unitId = optString(b.unitId, "unitId", 100);
  if (has("saleId")) out.saleId = optString(b.saleId, "saleId", 100);
  if (has("customerName")) out.customerName = optString(b.customerName, "customerName", 200);

  if (has("category")) out.category = reqString(b.category, "category", 100);
  else if (!opts.partial) out.category = "Other";

  if (has("itemName", "item", "material", "name")) {
    out.itemName = reqString(pick("itemName", "item", "material", "name"), "itemName", 200);
  } else if (!opts.partial) throw httpError(400, "itemName is required");

  if (has("choice", "selectedOption", "option", "selection")) {
    out.choice = optString(pick("choice", "selectedOption", "option", "selection"), "choice", 300);
  }
  if (has("choiceType")) {
    const choiceType = reqString(b.choiceType, "choiceType", 50).toLowerCase();
    if (!(MATERIAL_CHOICE_TYPES as readonly string[]).includes(choiceType)) {
      throw httpError(400, `choiceType must be one of ${MATERIAL_CHOICE_TYPES.join(", ")}`);
    }
    out.choiceType = choiceType;
  } else if (!opts.partial) out.choiceType = "standard";

  if (has("brand")) out.brand = optString(b.brand, "brand", 200);
  if (has("color")) out.color = optString(b.color, "color", 100);
  if (has("specification", "spec")) {
    out.specification = optString(pick("specification", "spec"), "specification", 500);
  }
  if (has("quantity")) {
    out.quantity = optNumber(b.quantity, "quantity", { min: 0, exclusiveMin: true, max: 1_000_000 });
  }
  if (has("unitName", "measureUnit", "unit")) {
    out.unitName = optString(pick("unitName", "measureUnit", "unit"), "unit", 50);
  }

  // estimatedCost is what the hub table shows; extraCost is the older field
  // totals were summed from. Keep both in sync whichever one was sent.
  const hasEstimated = has("estimatedCost", "cost", "price", "amount");
  if (hasEstimated || has("extraCost")) {
    // Both sent: estimatedCost is the full estimate, extraCost the amount
    // above standard — they may legitimately differ. Only one sent: sync.
    const estimated = hasEstimated
      ? finiteNumber(pick("estimatedCost", "cost", "price", "amount"), "estimatedCost", { min: 0 })
      : undefined;
    const extra = has("extraCost")
      ? finiteNumber(b.extraCost, "extraCost", { min: 0 }) : undefined;
    out.estimatedCost = estimated ?? extra;
    out.extraCost = extra ?? estimated;
  } else if (!opts.partial) {
    out.estimatedCost = 0;
    out.extraCost = 0;
  }

  if (has("status")) out.status = normalizeMaterialStatus(b.status);
  else if (!opts.partial) out.status = "PENDING";

  if (has("note", "notes")) out.note = optString(pick("note", "notes"), "note", 1000);

  if (opts.partial && Object.keys(out).length === 0) {
    throw httpError(400, "No updatable material choice fields provided");
  }
  return out;
}

/**
 * Shape a stored material-choice row for the hub/flat tables: flat number,
 * brand/color/qty/cost fallbacks for rows seeded before those columns
 * existed (estimatedCost falls back to the legacy extraCost).
 */
export function enrichMaterialChoice(
  row: Record<string, unknown>,
  unitNoById?: Map<string, string>,
): Record<string, unknown> {
  const unitId = (row.unitId as string | null) || null;
  const unitNo = (row.unitNo as string | undefined) ||
    (unitId ? unitNoById?.get(unitId) : undefined) || null;
  const estimatedCost = Number(row.estimatedCost || 0) || Number(row.extraCost || 0) || 0;
  return {
    ...row,
    status: displayMaterialStatus(row.status),
    estimatedCost,
    extraCost: Number(row.extraCost || 0),
    quantity: row.quantity ?? null,
    brand: row.brand ?? null,
    color: row.color ?? null,
    unitNo,
    flat: unitNo,
    unit: unitId ? { id: unitId, unitNo } : null,
    notes: row.note ?? null,
  };
}

// ---- Installment schedules --------------------------------------------------

export const MAX_INSTALLMENTS = 360;

export type ScheduleRow = {
  dueDate: Date;
  amount: number;
  paidAmount: number;
  status: string;
};

/**
 * Monthly schedule rows summing exactly to `due`; the last row absorbs the
 * rounding remainder. Rejects counts/amounts/dates that previously produced
 * NaN-length arrays, negative rows, or a schedule totalling more than due.
 */
export function buildSchedule(
  due: number,
  count: number,
  start: Date,
  per?: number,
): ScheduleRow[] {
  finiteNumber(due, "due amount", { min: 0, exclusiveMin: true });
  finiteNumber(count, "installment count", { min: 1, max: MAX_INSTALLMENTS, integer: true });
  if (!(start instanceof Date) || Number.isNaN(start.getTime())) {
    throw httpError(400, "installment start date must be a valid date");
  }
  let each: number;
  if (per !== undefined && per !== null && per !== 0) {
    each = finiteNumber(per, "installment amount", { min: 0, exclusiveMin: true });
    if (each * (count - 1) >= due) {
      throw httpError(
        400,
        "installment amount is too large for the due amount and installment count",
      );
    }
  } else {
    each = due / count;
  }
  const round2 = (n: number) => Math.round(n * 100) / 100;
  const rows: ScheduleRow[] = [];
  let allocated = 0;
  for (let i = 0; i < count; i += 1) {
    const dueDate = new Date(start);
    dueDate.setMonth(dueDate.getMonth() + i);
    const amount = i === count - 1 ? round2(due - allocated) : round2(each);
    if (amount <= 0) {
      throw httpError(400, "installment amount is too large for the due amount");
    }
    allocated = round2(allocated + amount);
    rows.push({ dueDate, amount, paidAmount: 0, status: "unpaid" });
  }
  return rows;
}

/** Remaining on a schedule row, clamped so legacy over-paid rows never
 *  report a negative remaining/overdue amount. */
export function scheduleRemaining(row: { amount: number; paidAmount: number }): number {
  return Math.max(Number(row.amount || 0) - Number(row.paidAmount || 0), 0);
}
