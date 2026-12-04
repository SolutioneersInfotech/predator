import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {validateContract, matchesMarketDataCapability, contractDigest} from "../src/contracts/validation.ts";
import {diagnostic} from "../src/contracts/diagnostics.ts";

const fixtures = JSON.parse(readFileSync(new URL("../contracts/v1/D03-fixtures-v1.json",import.meta.url)));
for (const fixture of fixtures) test(fixture.case, () => {
    assert.equal(validateContract(fixture.schema, fixture.instance), fixture.valid);
});
test("frozen release, scope, precision and capability constraints", () => {
    assert.equal(contractDigest,"71ad8d3d4c432572a159efab3b9788b00387bb7726992db0c17de9425fecca99");
    const scope=fixtures[0].instance;
    assert.equal(validateContract("Mode","experimental"),false);
    assert.equal(validateContract("Scope",{...scope,tenantId:undefined}),false);
    assert.equal(validateContract("Money",{amount:"1",currency:"usd/lots"}),false);
    assert.equal(validateContract("Decimal","0."+"1".repeat(19)),false);
    assert.equal(validateContract("Decimal",null),false);
    assert.equal(validateContract("Decimal","0"),true);
    const cap={capabilityId:scope.accountId,providerId:"sim",instrumentId:scope.accountId,specId:scope.accountId,mode:"PAPER",revision:"1",dataEligible:true,executionEligible:false,evidence:"simulated",orderTypes:[],positionModes:[],timeframes:["1m"]};
    assert.equal(matchesMarketDataCapability(scope,cap),true);
    assert.equal(matchesMarketDataCapability(scope,{...cap,evidence:"withdrawn"}),false);
    assert.equal(matchesMarketDataCapability(scope,{...cap,mode:"SANDBOX"}),false);
    assert.notEqual(diagnostic("contract_rejected","untrusted").correlationId,"untrusted");
});

test("optional profiles preserve finalized cuts, missing estimates and coalesced reasons", () => {
    const scope=fixtures[0].instance, id=scope.accountId, time="2030-01-01T09:00:00Z";
    const cut={scope,specId:id,timeframe:"1m",sourceId:"fixture",origin:"SIMULATED",closedAt:time,availableAt:time,finalized:true,datasetHash:"0".repeat(64),featureVersion:"TA.std.1",strategyVersionId:id,regime:"range"};
    const pick={pickId:id,revision:"1",cut,expiresAt:time,direction:"BUY",heuristicScore:80,expectedRoePct:null,expectedRoeUnavailableReason:"unqualified_distribution",suggestedLeverage:null,entryLow:"10",entryHigh:"11",stop:"9",targets:["12"]};
    assert.equal(validateContract("PickProjection",pick),true);
    assert.equal(validateContract("PickProjection",{...pick, expectedRoePct:"0"}),false);
    assert.equal(validateContract("FeatureCut",{...cut,finalized:false}),false);
    const notice={notificationId:id,memberId:id,scope,pickId:id,revision:"1",read:false,occurredAt:time,reasons:["PICK_UPDATED","CONFIDENCE_CHANGED"]};
    assert.equal(validateContract("PickNoticeProjection",notice),true);
    assert.equal(validateContract("PickNoticeProjection",{...notice,memberId:undefined}),false);
    assert.equal(typeof diagnostic("contract_accepted",[id]).correlationId,"string");
});
