"use strict";
// Shared validation for project-hub / material-choice / installment APIs.
//
// These endpoints previously trusted req.body: negative or NaN amounts,
// invalid dates, unknown fields (raw Prisma errors), cross-project unit/sale
// links and mass assignment all reached the database or failed as opaque
// 400/500s. Everything here throws HttpError with a client-safe message and
// the HTTP status the route should return.
Object.defineProperty(exports, "__esModule", { value: true });
exports.MAX_INSTALLMENTS = exports.MATERIAL_CHOICE_TYPES = exports.MATERIAL_STATUSES = exports.HttpError = void 0;
exports.httpError = httpError;
exports.errorStatus = errorStatus;
exports.asRecord = asRecord;
exports.optString = optString;
exports.reqString = reqString;
exports.finiteNumber = finiteNumber;
exports.optNumber = optNumber;
exports.validDate = validDate;
exports.optDate = optDate;
exports.normalizeMaterialStatus = normalizeMaterialStatus;
exports.displayMaterialStatus = displayMaterialStatus;
exports.parseMaterialChoiceInput = parseMaterialChoiceInput;
exports.enrichMaterialChoice = enrichMaterialChoice;
exports.buildSchedule = buildSchedule;
exports.scheduleRemaining = scheduleRemaining;
class HttpError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}
exports.HttpError = HttpError;
function httpError(status, message) {
    return new HttpError(status, message);
}
/** Status to send for a caught error: HttpError keeps its own, Prisma
 *  "record not found" (P2025) is a 404, anything else is the fallback. */
function errorStatus(err, fallback = 400) {
    if (err instanceof HttpError)
        return err.status;
    if (err?.code === "P2025")
        return 404;
    return fallback;
}
function asRecord(body) {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
        throw httpError(400, "Request body must be a JSON object");
    }
    return body;
}
const MAX_TEXT = 500;
function optString(value, field, maxLength = MAX_TEXT) {
    if (value === undefined)
        return undefined;
    if (value === null || value === "")
        return null;
    if (typeof value !== "string")
        throw httpError(400, `${field} must be a string`);
    const trimmed = value.trim();
    if (!trimmed)
        return null;
    if (trimmed.length > maxLength)
        throw httpError(400, `${field} is too long`);
    return trimmed;
}
function reqString(value, field, maxLength = MAX_TEXT) {
    const parsed = optString(value, field, maxLength);
    if (!parsed)
        throw httpError(400, `${field} is required`);
    return parsed;
}
/** Parse a finite number from a JSON number or numeric string.
 *  Booleans, null, objects, "" and "abc" are rejected (Number(true) === 1
 *  and Number("") === 0 silently corrupted amounts before). */
function finiteNumber(value, field, opts = {}) {
    if (typeof value === "boolean" || value === null || value === undefined ||
        (typeof value !== "number" && typeof value !== "string") ||
        (typeof value === "string" && value.trim() === "")) {
        throw httpError(400, `${field} must be a number`);
    }
    const num = Number(value);
    if (!Number.isFinite(num))
        throw httpError(400, `${field} must be a number`);
    if (opts.integer && !Number.isInteger(num))
        throw httpError(400, `${field} must be a whole number`);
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
function optNumber(value, field, opts = {}) {
    if (value === undefined)
        return undefined;
    if (value === null || value === "")
        return null;
    return finiteNumber(value, field, opts);
}
function validDate(value, field) {
    if (typeof value !== "string" && typeof value !== "number" && !(value instanceof Date)) {
        throw httpError(400, `${field} must be a valid date`);
    }
    const date = new Date(value);
    if (Number.isNaN(date.getTime()))
        throw httpError(400, `${field} must be a valid date`);
    return date;
}
function optDate(value, field) {
    if (value === undefined || value === null || value === "")
        return undefined;
    return validDate(value, field);
}
// ---- Material choices -------------------------------------------------------
exports.MATERIAL_STATUSES = [
    "PENDING", "CONFIRMED", "ORDERED", "DELIVERED", "INSTALLED", "REJECTED",
];
// Statuses written by the first hub release / demo seed.
const LEGACY_MATERIAL_STATUS = {
    requested: "PENDING",
    approved: "CONFIRMED",
    done: "INSTALLED",
};
function normalizeMaterialStatus(value) {
    const raw = reqString(value, "status", 50);
    const canonical = LEGACY_MATERIAL_STATUS[raw.toLowerCase()] || raw.toUpperCase();
    if (!exports.MATERIAL_STATUSES.includes(canonical)) {
        throw httpError(400, `status must be one of ${exports.MATERIAL_STATUSES.join(", ")}`);
    }
    return canonical;
}
/** Display status for a stored row (legacy lowercase values included). */
function displayMaterialStatus(value) {
    const raw = String(value || "PENDING");
    return LEGACY_MATERIAL_STATUS[raw.toLowerCase()] || raw.toUpperCase();
}
exports.MATERIAL_CHOICE_TYPES = ["standard", "premium", "custom", "none"];
/**
 * Whitelist + validate a material-choice payload, accepting the alias field
 * names the frontend sends (item/choice/unit/notes/cost). Unknown fields are
 * dropped instead of reaching Prisma. With `partial: false` (create),
 * projectId and itemName are required and defaults are filled in.
 */
function parseMaterialChoiceInput(body, opts) {
    const b = asRecord(body);
    const out = {};
    const has = (...keys) => keys.some((k) => b[k] !== undefined);
    const pick = (...keys) => {
        for (const k of keys)
            if (b[k] !== undefined)
                return b[k];
        return undefined;
    };
    if (has("projectId"))
        out.projectId = reqString(b.projectId, "projectId", 100);
    else if (!opts.partial)
        throw httpError(400, "projectId is required");
    if (has("unitId"))
        out.unitId = optString(b.unitId, "unitId", 100);
    if (has("saleId"))
        out.saleId = optString(b.saleId, "saleId", 100);
    if (has("customerName"))
        out.customerName = optString(b.customerName, "customerName", 200);
    if (has("category"))
        out.category = reqString(b.category, "category", 100);
    else if (!opts.partial)
        out.category = "Other";
    if (has("itemName", "item", "material", "name")) {
        out.itemName = reqString(pick("itemName", "item", "material", "name"), "itemName", 200);
    }
    else if (!opts.partial)
        throw httpError(400, "itemName is required");
    if (has("choice", "selectedOption", "option", "selection")) {
        out.choice = optString(pick("choice", "selectedOption", "option", "selection"), "choice", 300);
    }
    if (has("choiceType")) {
        const choiceType = reqString(b.choiceType, "choiceType", 50).toLowerCase();
        if (!exports.MATERIAL_CHOICE_TYPES.includes(choiceType)) {
            throw httpError(400, `choiceType must be one of ${exports.MATERIAL_CHOICE_TYPES.join(", ")}`);
        }
        out.choiceType = choiceType;
    }
    else if (!opts.partial)
        out.choiceType = "standard";
    if (has("brand"))
        out.brand = optString(b.brand, "brand", 200);
    if (has("color"))
        out.color = optString(b.color, "color", 100);
    if (has("specification", "spec")) {
        out.specification = optString(pick("specification", "spec"), "specification", 500);
    }
    if (has("quantity")) {
        out.quantity = optNumber(b.quantity, "quantity", { min: 0, exclusiveMin: true, max: 1000000 });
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
    }
    else if (!opts.partial) {
        out.estimatedCost = 0;
        out.extraCost = 0;
    }
    if (has("status"))
        out.status = normalizeMaterialStatus(b.status);
    else if (!opts.partial)
        out.status = "PENDING";
    if (has("note", "notes"))
        out.note = optString(pick("note", "notes"), "note", 1000);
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
function enrichMaterialChoice(row, unitNoById) {
    const unitId = row.unitId || null;
    const unitNo = row.unitNo ||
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
exports.MAX_INSTALLMENTS = 360;
/**
 * Monthly schedule rows summing exactly to `due`; the last row absorbs the
 * rounding remainder. Rejects counts/amounts/dates that previously produced
 * NaN-length arrays, negative rows, or a schedule totalling more than due.
 */
function buildSchedule(due, count, start, per) {
    finiteNumber(due, "due amount", { min: 0, exclusiveMin: true });
    finiteNumber(count, "installment count", { min: 1, max: exports.MAX_INSTALLMENTS, integer: true });
    if (!(start instanceof Date) || Number.isNaN(start.getTime())) {
        throw httpError(400, "installment start date must be a valid date");
    }
    let each;
    if (per !== undefined && per !== null && per !== 0) {
        each = finiteNumber(per, "installment amount", { min: 0, exclusiveMin: true });
        if (each * (count - 1) >= due) {
            throw httpError(400, "installment amount is too large for the due amount and installment count");
        }
    }
    else {
        each = due / count;
    }
    const round2 = (n) => Math.round(n * 100) / 100;
    const rows = [];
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
function scheduleRemaining(row) {
    return Math.max(Number(row.amount || 0) - Number(row.paidAmount || 0), 0);
}
//# sourceMappingURL=real-estate-validation.js.map