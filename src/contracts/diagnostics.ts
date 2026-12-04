import {randomUUID} from "node:crypto";

export function correlationId(input?: string): string {
    return typeof input === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input)
        ? input : randomUUID();
}

// Only server-owned codes and a validated correlation identifier cross the sink boundary.
export function diagnostic(code: "contract_rejected" | "contract_accepted", id: string) {
    if (code !== "contract_rejected" && code !== "contract_accepted") throw new Error("Invalid diagnostic");
    return {code, correlationId: correlationId(id)};
}
