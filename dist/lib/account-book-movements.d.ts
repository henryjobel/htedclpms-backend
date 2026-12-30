type Direction = "in" | "out" | "transfer" | "record";
type Posting = {
    voucherId?: string;
    voucherNo?: string;
    voucherType?: string;
    status?: string;
    cashIn?: number;
    cashOut?: number;
    bankIn?: number;
    bankOut?: number;
    debitAmount?: number;
    creditAmount?: number;
    debitAccounts?: string;
    creditAccounts?: string;
};
type Movement = Posting & {
    id: string;
    projectId: string | null;
    direction: Direction;
    category: string;
    description: string;
    amount: number;
    date: Date | null;
    unitId?: string;
};
export declare function accountBookMovements(projectId?: string): Promise<{
    projects: {
        name: string;
        id: string;
    }[];
    rows: Movement[];
}>;
export {};
//# sourceMappingURL=account-book-movements.d.ts.map