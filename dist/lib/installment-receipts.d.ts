interface Receipt {
    method?: string | null;
    chequeNo?: string | null;
    paidDate: Date | null;
    amount: number;
    legacy: boolean;
}
interface ScheduleBalance {
    paidAmount: number;
    paidDate: Date | null;
    receipts?: Receipt[];
}
export declare function dhakaMidnight(date?: Date): Date;
export declare function overdueDays(due: Date, today: Date): number;
export declare function paymentDate(value: unknown): Date;
export declare function receiptsFor(row: ScheduleBalance): Receipt[];
export declare function changeReceipts(row: ScheduleBalance, delta: number, date: Date, method?: string, chequeNo?: string): {
    receipts: {
        set: {
            method?: string | null;
            chequeNo?: string | null;
            paidDate: Date | null;
            amount: number;
            legacy: boolean;
        }[];
    };
    paidDate: Date | null;
};
export interface CarryRequest {
    targetId: string;
    balance: number;
    targetRemaining: number;
}
interface ScheduledAmount {
    id: string;
    dueDate: Date;
    amount: number;
    paidAmount: number;
    carriedIn?: number;
    carriedOut?: number;
}
export declare function planCarryForward(rows: ScheduledAmount[], sourceId: string, payment: number, request: CarryRequest): {
    source: {
        amount: number;
        carriedOut: number;
        carriedToDate: Date;
    };
    targetId: string;
    target: {
        amount: number;
        carriedIn: number;
    };
};
export {};
//# sourceMappingURL=installment-receipts.d.ts.map