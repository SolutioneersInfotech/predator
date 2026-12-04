// Changing this release policy requires reviewed source changes. No runtime overrides.
export const externalTradingAllowlist: readonly never[] = Object.freeze([] as never[]);
export const externalTradingDisabled = "external_trading_disabled";

export function denyExternalExecution(): void {
    throw new Error(externalTradingDisabled);
}
