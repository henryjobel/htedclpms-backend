export declare class SmtpNotConfiguredError extends Error {
    constructor(missing: string[]);
}
export declare function sendEmail(params: {
    to: string;
    subject: string;
    text: string;
    replyTo?: string;
}): Promise<import("nodemailer").SMTPSentMessageInfo>;
//# sourceMappingURL=mailer.d.ts.map