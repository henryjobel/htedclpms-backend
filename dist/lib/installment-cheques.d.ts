import type { Prisma } from "@prisma/client";
type Tx = Prisma.TransactionClient;
export declare function scheduleCheques(tx: Tx, installmentId: string, input: unknown): Promise<Prisma.BatchPayload>;
export declare function updateInstallmentCheque(tx: Tx, id: string, input: unknown): Promise<{
    id: string;
    createdAt: Date;
    updatedAt: Date;
    type: import("@prisma/client").$Enums.ChequeType;
    amount: number;
    status: import("@prisma/client").$Enums.ChequeStatus;
    remarks: string | null;
    bankAccountId: string | null;
    depositedDate: Date | null;
    scheduleId: string | null;
    issuingBank: string | null;
    installmentId: string | null;
    chequeNo: string;
    receivedAs: string | null;
    payeeName: string;
    issueDate: Date;
    chequeDate: Date;
    clearedDate: Date | null;
}>;
export {};
//# sourceMappingURL=installment-cheques.d.ts.map