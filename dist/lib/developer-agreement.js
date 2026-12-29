"use strict";
// Developer Agreement — Project-wise Land Owner Info (Henry, 2026-12-26).
// Fields: project name, type (Residential/Commercial/Plot), address,
// number of flat/floor, size (sft), price per flat/floor, price per sft,
// total price auto-calculated.
Object.defineProperty(exports, "__esModule", { value: true });
exports.AGREEMENT_TYPES = void 0;
exports.agreementTotal = agreementTotal;
exports.parseAgreementInput = parseAgreementInput;
exports.AGREEMENT_TYPES = ["RESIDENTIAL", "COMMERCIAL", "PLOT"];
const num = (v, field) => {
    if (v === undefined || v === null || v === "")
        return 0;
    if (typeof v === "boolean" || typeof v === "object")
        throw new Error(`${field} must be a number`);
    const n = Number(v);
    if (!Number.isFinite(n))
        throw new Error(`${field} must be a number`);
    if (n < 0)
        throw new Error(`${field} must be at least 0`);
    return n;
};
const int = (v, field) => {
    const n = num(v, field);
    if (!Number.isInteger(n))
        throw new Error(`${field} must be a whole number`);
    return n;
};
const str = (v) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
/**
 * Total price:
 * - price per flat/floor given  -> pricePerFlat x number of flats (or floors)
 * - else price per sft + size   -> size x pricePerSft x number of flats (or floors)
 * Count falls back flats -> floors -> 1.
 */
function agreementTotal(d) {
    const count = d.numberOfFlats > 0 ? d.numberOfFlats : d.numberOfFloors > 0 ? d.numberOfFloors : 1;
    if (d.pricePerFlat > 0)
        return Math.round(d.pricePerFlat * count);
    if (d.pricePerSft > 0 && d.sizeSft > 0)
        return Math.round(d.sizeSft * d.pricePerSft * count);
    return 0;
}
function parseAgreementInput(body) {
    const projectName = str(body.projectName);
    if (!projectName)
        throw new Error("Project name is required");
    const rawType = String(body.projectType || "RESIDENTIAL").toUpperCase();
    if (!exports.AGREEMENT_TYPES.includes(rawType)) {
        throw new Error("Type must be Residential, Commercial or Plot");
    }
    const data = {
        projectId: str(body.projectId) ?? null,
        projectName,
        projectType: rawType,
        landOwnerName: str(body.landOwnerName) ?? null,
        landOwnerPhone: str(body.landOwnerPhone) ?? null,
        address: str(body.address) ?? null,
        numberOfFlats: int(body.numberOfFlats, "Number of flats"),
        numberOfFloors: int(body.numberOfFloors, "Number of floors"),
        sizeSft: num(body.sizeSft, "Size (sft)"),
        pricePerFlat: num(body.pricePerFlat, "Price per flat/floor"),
        pricePerSft: num(body.pricePerSft, "Price per sft"),
        notes: str(body.notes) ?? null,
    };
    return { ...data, totalPrice: agreementTotal(data) };
}
//# sourceMappingURL=developer-agreement.js.map