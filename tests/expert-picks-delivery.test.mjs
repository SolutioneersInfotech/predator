import {test} from "node:test";
import assert from "node:assert/strict";
import {recordingNotificationPort,externalNotificationCapabilities} from "../src/picks/delivery.ts";
test("external channels remain disabled while recording port deduplicates generic notices",async()=>{
 const {port,deliveries}=recordingNotificationPort();
 const notice={id:"synthetic-notice.1",origin:"SIMULATED",message:"Workspace update"};
 assert.ok(Object.values(externalNotificationCapabilities).every(enabled=>enabled===false));
 await Promise.all([port.deliver(notice),port.deliver(notice)]);
 assert.equal(deliveries.size,1);
 assert.deepEqual(deliveries.get(notice.id),notice);
});

test("inbox authorization separates research and operational access",async()=>{
 const {noticeAccess}=await import("../src/picks/notifications.ts");
 const env={TA_MARKET_PICKS:"1",TA_TESTNET_SECRET_KEY:"x".repeat(32)};
 assert.deepEqual(noticeAccess(env,["notifications.manageOwn","audit.read"]),[]);
 assert.deepEqual(noticeAccess({},["picks.read"]),["picks"]);
 assert.deepEqual(noticeAccess(env,["picks.read"]),["picks","market"]);
 assert.deepEqual(noticeAccess({},["bot.manage","audit.read"]),["paper"]);
 assert.deepEqual(noticeAccess(env,["bot.manage","audit.read"]),["paper","testnet"]);
});
