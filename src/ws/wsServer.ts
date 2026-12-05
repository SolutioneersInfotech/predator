// Legacy producer hooks remain internal while the unscoped browser gateway is quarantined.
import eventBus from "./eventBus.js";
export function publishTrade(botId:string,trade:unknown) {
    eventBus.emit("trade",{botId,trade});
}
export function publishRuntime(botId:string,payload:Record<string,unknown>) {
    eventBus.emit("runtime",{...payload,botId});
}
