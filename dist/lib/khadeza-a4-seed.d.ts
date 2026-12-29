export declare const KHADEZA_A4: {
    readonly unitNo: "A-4";
    readonly floor: "4";
    readonly size: 2850;
    readonly sizeUnit: "SFT";
    readonly type: "FLAT";
    readonly totalPrice: 24000000;
    readonly downPayment: 10000000;
    readonly buyerName: "Demo Buyer (Dummy)";
    readonly description: "Dummy data (deed schedule): 4th floor, 2850 sft. Down payment paid; the balance is payable in milestone installments.";
    readonly installments: readonly [{
        readonly months: 6;
        readonly amount: 5000000;
        readonly label: "1st slab (6 month)";
    }, {
        readonly months: 12;
        readonly amount: 4000000;
        readonly label: "12 month";
    }, {
        readonly months: 18;
        readonly amount: 3000000;
        readonly label: "18 month";
    }, {
        readonly months: 24;
        readonly amount: 2000000;
        readonly label: "Registration";
    }];
};
export declare function khadezaA4Due(): number;
export declare function khadezaA4Schedule(saleDate: Date): {
    dueDate: Date;
    amount: 5000000 | 4000000 | 3000000 | 2000000;
    label: "1st slab (6 month)" | "12 month" | "18 month" | "Registration";
    paidAmount: number;
    status: string;
}[];
//# sourceMappingURL=khadeza-a4-seed.d.ts.map