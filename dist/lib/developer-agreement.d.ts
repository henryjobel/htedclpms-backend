export declare const AGREEMENT_TYPES: readonly ["RESIDENTIAL", "COMMERCIAL", "PLOT"];
export type AgreementType = (typeof AGREEMENT_TYPES)[number];
/**
 * Total price:
 * - price per flat/floor given  -> pricePerFlat x number of flats (or floors)
 * - else price per sft + size   -> size x pricePerSft x number of flats (or floors)
 * Count falls back flats -> floors -> 1.
 */
export declare function agreementTotal(d: {
    numberOfFlats: number;
    numberOfFloors: number;
    sizeSft: number;
    pricePerFlat: number;
    pricePerSft: number;
}): number;
export declare function parseAgreementInput(body: Record<string, unknown>): {
    totalPrice: number;
    projectId: string | null;
    projectName: string;
    projectType: AgreementType;
    landOwnerName: string | null;
    landOwnerPhone: string | null;
    address: string | null;
    numberOfFlats: number;
    numberOfFloors: number;
    sizeSft: number;
    pricePerFlat: number;
    pricePerSft: number;
    notes: string | null;
};
//# sourceMappingURL=developer-agreement.d.ts.map