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
