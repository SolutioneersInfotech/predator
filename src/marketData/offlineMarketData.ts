import type {AccountScope, OperationalStore} from "../storage/operationalStore.js";
import {marketDataGateway, syntheticRegistry} from "./gateway.js";

// Construct only from an authenticated internal principal. B03 rechecks ownership
// inside every transaction. The entitlement callback is an explicit synthetic-use grant.
export function offlineMarketData(db: OperationalStore, principal: AccountScope,
    syntheticEntitlement: (scope: Readonly<AccountScope>) => Promise<boolean>) {
    const scope = Object.freeze({...principal});
    return marketDataGateway(db.mode, syntheticRegistry, {
        async append(fact) {
            for (let attempt = 0; ; attempt++) {
                try {
                    return await db.transaction(scope, tx => tx.syntheticBars.append(fact));
                } catch (failure) {
                    // Only retry a known rolled-back transaction using the same revision.
                    const code = (failure as {code?: string})?.code;
                    if (attempt >= 3 || (code !== "40001" && code !== "40P01")) throw failure;
                }
            }
        },
        asOf: (...query) => db.transaction(scope, tx => tx.syntheticBars.asOf(...query)),
    }, () => syntheticEntitlement(scope));
}
