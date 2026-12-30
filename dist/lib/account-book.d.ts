interface BookRecord {
    id: string;
    category: string;
    projectId: string | null;
    description: string;
    date: Date | null;
    amount: number;
    paid?: number;
    due?: number;
    status?: string;
    unitId?: string;
    flatReceived?: number;
    flatDue?: number;
}
export declare function accountBookRecords(projectId?: string): Promise<{
    projects: {
        name: string;
        id: string;
        createdAt: Date;
        budget: number;
    }[];
    rows: BookRecord[];
}>;
export {};
//# sourceMappingURL=account-book.d.ts.map