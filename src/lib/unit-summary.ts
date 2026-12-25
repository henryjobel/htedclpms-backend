// Canonical flat/land summary — ONE source of truth for status, buyer and
// price on every screen (unit list, Team & Flats, project hub, Flat/Land
// grid and the click popup). Before this, each endpoint picked a different
// sale (cancelled included, oldest vs newest) and showed unit.price in
// lists but sale.saleAmount in the popup, so the same flat read
// "SOLD ৳50,00,000" in the list and "BOOKED ৳45,00,000" in the popup.

export type UnitLike = { id: string; status?: string | null; price?: number | null };
export type SaleLike = {
  id: string; unitId?: string | null; status?: string | null;
  saleAmount?: number | null; downPayment?: number | null;
  paidAmount?: number | null; dueAmount?: number | null;
  customerName?: string | null; customerPhone?: string | null;
  customerEmail?: string | null; customerAddress?: string | null; customerNid?: string | null;
  installmentCount?: number | null; installmentAmount?: number | null;
  saleDate?: Date | string | null; createdAt?: Date | string | null;
};
export type BookingLike = {
  id: string; unitId?: string | null; status?: string | null;
  bookingAmount?: number | null; customerName?: string | null;
  customerPhone?: string | null; bookingDate?: Date | string | null;
  createdAt?: Date | string | null;
};

const time = (d: Date | string | null | undefined) => (d ? new Date(d).getTime() || 0 : 0);
const byNewest = <T extends { createdAt?: Date | string | null }>(
  dateOf: (r: T) => Date | string | null | undefined,
) => (a: T, b: T) => time(b.createdAt) - time(a.createdAt) || time(dateOf(b)) - time(dateOf(a));

/** Latest sale that is still live (cancelled sales never count). */
export function pickLiveSale<T extends SaleLike>(sales: T[] = []): T | null {
  return sales.filter((s) => String(s.status || "").toUpperCase() !== "CANCELLED")
    .sort(byNewest((s) => s.saleDate))[0] || null;
}

/** Latest booking that is still active. */
export function pickActiveBooking<T extends BookingLike>(bookings: T[] = []): T | null {
  return bookings.filter((b) => String(b.status || "").toUpperCase() === "ACTIVE")
    .sort(byNewest((b) => b.bookingDate))[0] || null;
}

/**
 * Status every screen must show. A live sale means SOLD (or HANDED_OVER
 * once handed over) even if the stored unit.status was left at BOOKED by
 * an older flow; an active booking means BOOKED even if stored status
 * says SOLD/AVAILABLE. HOLD is a manual state and is respected when
 * there is no live sale/booking.
 */
export function effectiveUnitStatus(unit: UnitLike, sale: SaleLike | null, booking: BookingLike | null): string {
  const stored = String(unit.status || "AVAILABLE").toUpperCase();
  if (sale) return stored === "HANDED_OVER" ? "HANDED_OVER" : "SOLD";
  if (booking) return "BOOKED";
  return stored === "HOLD" ? "HOLD" : "AVAILABLE";
}

export function summarizeUnit<U extends UnitLike, S extends SaleLike, B extends BookingLike>(
  unit: U, sales: S[] = [], bookings: B[] = [],
) {
  const sale = pickLiveSale(sales.filter((s) => !s.unitId || s.unitId === unit.id));
  const booking = pickActiveBooking(bookings.filter((b) => !b.unitId || b.unitId === unit.id));
  const effectiveStatus = effectiveUnitStatus(unit, sale, booking);
  const listPrice = Number(unit.price || 0);
  const salePrice = sale ? Number(sale.saleAmount || 0) : null;
  return {
    sale, booking, effectiveStatus,
    storedStatus: String(unit.status || "AVAILABLE").toUpperCase(),
    listPrice, salePrice,
    buyer: sale
      ? { name: sale.customerName || null, phone: sale.customerPhone || null, kind: "SALE" as const }
      : booking
        ? { name: booking.customerName || null, phone: booking.customerPhone || null, kind: "BOOKING" as const }
        : null,
    payment: sale ? {
      total: salePrice, listPrice,
      downPayment: Number(sale.downPayment || 0),
      paid: Number(sale.paidAmount || 0),
      due: sale.dueAmount != null ? Number(sale.dueAmount) : Math.max((salePrice || 0) - Number(sale.paidAmount || 0), 0),
    } : null,
  };
}
