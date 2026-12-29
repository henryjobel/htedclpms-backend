export declare class HttpError extends Error {
    status: number;
    constructor(status: number, message: string);
}
export declare function httpError(status: number, message: string): HttpError;
/** Status to send for a caught error: HttpError keeps its own, Prisma
 *  "record not found" (P2025) is a 404, anything else is the fallback. */
export declare function errorStatus(err: unknown, fallback?: number): number;
export declare function asRecord(body: unknown): Record<string, unknown>;
export declare function optString(value: unknown, field: string, maxLength?: number): string | null | undefined;
export declare function reqString(value: unknown, field: string, maxLength?: number): string;
type NumberOptions = {
    min?: number;
    exclusiveMin?: boolean;
    max?: number;
    integer?: boolean;
};
/** Parse a finite number from a JSON number or numeric string.
 *  Booleans, null, objects, "" and "abc" are rejected (Number(true) === 1
 *  and Number("") === 0 silently corrupted amounts before). */
export declare function finiteNumber(value: unknown, field: string, opts?: NumberOptions): number;
export declare function optNumber(value: unknown, field: string, opts?: NumberOptions): number | null | undefined;
export declare function validDate(value: unknown, field: string): Date;
export declare function optDate(value: unknown, field: string): Date | undefined;
export declare const MATERIAL_STATUSES: readonly ["PENDING", "CONFIRMED", "ORDERED", "DELIVERED", "INSTALLED", "REJECTED"];
export declare function normalizeMaterialStatus(value: unknown): string;
/** Display status for a stored row (legacy lowercase values included). */
export declare function displayMaterialStatus(value: unknown): string;
export declare const MATERIAL_CHOICE_TYPES: readonly ["standard", "premium", "custom", "none"];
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
export declare function parseMaterialChoiceInput(body: unknown, opts: {
    partial: boolean;
}): MaterialChoiceInput;
/**
 * Shape a stored material-choice row for the hub/flat tables: flat number,
 * brand/color/qty/cost fallbacks for rows seeded before those columns
 * existed (estimatedCost falls back to the legacy extraCost).
 */
export declare function enrichMaterialChoice(row: Record<string, unknown>, unitNoById?: Map<string, string>): Record<string, unknown>;
export declare const MAX_INSTALLMENTS = 360;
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
export declare function buildSchedule(due: number, count: number, start: Date, per?: number): ScheduleRow[];
/** Remaining on a schedule row, clamped so legacy over-paid rows never
 *  report a negative remaining/overdue amount. */
export declare function scheduleRemaining(row: {
    amount: number;
    paidAmount: number;
}): number;
export {};
//# sourceMappingURL=real-estate-validation.d.ts.map