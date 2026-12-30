import {test} from "node:test";
import assert from "node:assert/strict";
import {commissionAllowed,deltaIndiaTradingFeePolicy,openingReservation} from "../src/brokers/sandbox/fees.ts";
import {format} from "../src/quantitative/decimal.ts";

test("GST-inclusive limits and reservations use exact decimal ceilings",()=>{
    const terms={multiplier:"0.001",maxFeeRate:"0.0005",feePolicy:deltaIndiaTradingFeePolicy};
    assert.ok(commissionAllowed("100",1,"0.000059",terms));
    assert.equal(commissionAllowed("100",1,"0.000059000000000001",terms),false);
    assert.equal(commissionAllowed("100",1,"-0.00001",terms),false);
    assert.equal(commissionAllowed("100",1,"0",{...terms,feePolicy:"unsupported"}),false);
    assert.equal(format(openingReservation("100","0.001",1,"0.0005")),"0.100118");

    const subQuantum={...terms,multiplier:"1",maxFeeRate:"0.000000000000000001"};
    assert.ok(commissionAllowed("1",1,"0.000000000000000002",subQuantum));
    assert.equal(commissionAllowed("1",1,"0.000000000000000003",subQuantum),false);
    assert.equal(format(openingReservation("1","1",1,subQuantum.maxFeeRate)),"1.000000000000000004");
    assert.equal(format(openingReservation("1","0.000000000000000001",2,"0.0005")),"0.000000000000000006");
});

test("pre-policy intents retain their original base ceiling for new fills",()=>{
    const legacy={multiplier:"0.001",maxFeeRate:"0.0005"};
    assert.ok(commissionAllowed("100",1,"0.00005",legacy));
    assert.equal(commissionAllowed("100",1,"0.000059",legacy),false);
});
