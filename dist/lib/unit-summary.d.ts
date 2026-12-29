export type UnitLike = {
    id: string;
    status?: string | null;
    price?: number | null;
};
export type SaleLike = {
    id: string;
    unitId?: string | null;
    status?: string | null;
    saleAmount?: number | null;
    downPayment?: number | null;
    paidAmount?: number | null;
    dueAmount?: number | null;
    customerName?: string | null;
    customerPhone?: string | null;
    customerEmail?: string | null;
    customerAddress?: string | null;
    customerNid?: string | null;
    installmentCount?: number | null;
    installmentAmount?: number | null;
    saleDate?: Date | string | null;
    createdAt?: Date | string | null;
};
export type BookingLike = {
    id: string;
    unitId?: string | null;
    status?: string | null;
    bookingAmount?: number | null;
    customerName?: string | null;
    customerPhone?: string | null;
    bookingDate?: Date | string | null;
    createdAt?: Date | string | null;
};
/** Latest sale that is still live (cancelled sales never count). */
export declare function pickLiveSale<T extends SaleLike>(sales?: T[]): T | null;
/** Latest booking that is still active. */
export declare function pickActiveBooking<T extends BookingLike>(bookings?: T[]): T | null;
/**
 * Status every screen must show. A live sale means SOLD (or HANDED_OVER
 * once handed over) even if the stored unit.status was left at BOOKED by
 * an older flow; an active booking means BOOKED even if stored status
 * says SOLD/AVAILABLE. HOLD is a manual state and is respected when
 * there is no live sale/booking.
 */
export declare function effectiveUnitStatus(unit: UnitLike, sale: SaleLike | null, booking: BookingLike | null): string;
export declare function summarizeUnit<U extends UnitLike, S extends SaleLike, B extends BookingLike>(unit: U, sales?: S[], bookings?: B[]): {
    sale: S | null;
    booking: B | null;
    effectiveStatus: string;
    storedStatus: string;
    listPrice: number;
    salePrice: number | null;
    buyer: {
        name: string | null;
        phone: string | null;
        kind: "SALE";
    } | {
        name: string | null;
        phone: string | null;
        kind: "BOOKING";
    } | null;
    payment: {
        total: number | null;
        listPrice: number;
        downPayment: number;
        paid: number;
        due: number;
    } | null;
};
//# sourceMappingURL=unit-summary.d.ts.map