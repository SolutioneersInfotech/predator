import test from "node:test";
import assert from "node:assert/strict";
import { createCipheriv, randomBytes } from "node:crypto";
import jwt from "jsonwebtoken";
import axios from "axios";
import ccxt from "ccxt";
import http from "node:http";
import https from "node:https";
import Credential from "../src/models/ExchangeCredential.ts";
import { BotModel } from "../src/models/BotModel.ts";
import { botManager } from "../src/Bot/botManager.ts";
import { startTradingBot } from "../src/Bot/tradingBot.ts";
import { executeOrderForUser } from "../src/services/tradeExecutor.ts";
import { placeOrderAndAwaitFill } from "../src/services/orderExecutor.ts";
import { exchangeFor } from "../src/exchanges/exchangeFactory.ts";
import * as delta from "../src/exchanges/delta.ts";
import { placeBybitOrder } from "../src/exchanges/bybit.ts";
import { placeOKXOrder } from "../src/exchanges/okx.ts";
import { verifyDeltaCredentials } from "../src/services/exchangeVerifiers.ts";
import * as balances from "../src/controllers/deltaController.ts";
import * as history from "../src/controllers/historyController.ts";
import { getActiveTrades } from "../src/controllers/tradecontrollers.ts";
import testRouter from "../src/routes/testdelta.routes.ts";
import tradeRouter from "../src/routes/trade.routes.ts";
import botRouter from "../src/routes/botRoutes.ts";
import exchangeRouter from "../src/routes/exchange.routes.ts";
import accountRouter from "../src/routes/tradeRoutes.ts";
import { externalTradingAllowlist } from "../src/security/executionContainment.ts";
import { createCredentialCipher } from "../src/utils/crypto.ts";
import { safeRequestError } from "../src/middlewares/safeRequestError.ts";

function dispatch(router, method, url, token, body = {}) {
    return new Promise((resolve, reject) => {
        const req = { method, url, headers: token ? { authorization: 'Bearer ' + token } : {}, body };
        const res = { statusCode: 200, status(code) { this.statusCode = code; return this; },
            json(result) { resolve([this.statusCode, result]); } };
        router.handle(req, res, err => err ? reject(err) : resolve([404]));
    });
}

test("closed policy precedes DB, SDK and transport in legacy and direct paths", async t => {
    const calls = [];
    function record(name) { return () => { calls.push(name); throw Error("unexpected dependency"); }; }
    for (const [object, names] of [[Credential, ["findOne","findOneAndUpdate"]], [BotModel, ["find","findOne","create","findByIdAndUpdate"]],
        [ccxt, ["delta","bybit","binance","okx"]], [axios, ["get","post","delete","request"]], [http, ["request"]], [https, ["request"]], [globalThis, ["fetch"]]]) {
        for (const name of names) t.mock.method(object, name, record(name));
    }
    process.env.JWT_SECRET = randomBytes(32).toString("hex");
    const token = jwt.sign({ authId:"fixture", projectId:"Bitbot1" }, process.env.JWT_SECRET);
    assert.deepEqual(externalTradingAllowlist, []);
    assert.ok(Object.isFrozen(externalTradingAllowlist));
    for (const mode of ["LIVE","SANDBOX","PAPER","BACKTEST","unknown"]) {
        process.env.TRADING_MODE = mode;
        process.env.LIVE_ENABLED = "true";
        process.env.EXTERNAL_TRADING_ALLOWLIST = "*";
        const input = {mode, exchange:"delta",status:"running"};
        for (const invoke of [()=>executeOrderForUser(input),()=>placeOrderAndAwaitFill(input),
            ()=>exchangeFor("delta",{}),()=>startTradingBot(input,{}),()=>botManager.startBot({}),
            ...[delta.placeDeltaOrder,delta.cancelAllDeltaOrders,placeBybitOrder,placeOKXOrder,verifyDeltaCredentials,
                delta.fetchDeltaBalance,delta.fetchDeltaOrderById,delta.fetchDeltaOrderHistory,delta.fetchDeltaFillsHistory,delta.fetchEquityChange,
                balances.getDeltaBalance,balances.getEquityChange,history.getDeltaFills,history.getDeltaOrders,getActiveTrades].map(fn=>()=>fn())]) {
            await assert.rejects(async()=>invoke(), /external_trading_disabled/);
        }
        assert.equal((await dispatch(testRouter,"POST","/test-delta-order",null,input))[0],404);
        assert.equal((await dispatch(tradeRouter,"POST","/execute",null,input))[0],403);
        for(const [router,method,url] of [[tradeRouter,"POST","/execute"],[botRouter,"POST","/"],[botRouter,"PUT","/id/status"],
            [exchangeRouter,"POST","/connect"],[accountRouter,"GET","/active-trades"]]) {
            assert.equal((await dispatch(router,method,url,token,input))[0],403);
        }
    }
    await botManager.resumeAllOnStartup();
    assert.deepEqual(calls, []);
});

test("public product discovery remains usable with fixture transport", async t => {
    t.mock.method(axios,"get",async()=>({data:{result:[{symbol:"fixture",id:7}]}}));
    assert.deepEqual(await dispatch(testRouter,"GET","/delta-products"),[200,{count:1,products:[{symbol:"fixture",id:7}]}]);
});

test("key validation, authenticated envelope compatibility, tamper and wrong key rejection", () => {
    for (const invalid of [undefined,"","1".repeat(63),"x".repeat(64)]) assert.throws(()=>createCredentialCipher(invalid));
    const key=randomBytes(32);
    const cipher=createCredentialCipher(key.toString("hex"));
    const iv=randomBytes(12), legacy=createCipheriv("aes-256-gcm",key,iv);
    const ciphertext=Buffer.concat([legacy.update("fixture","utf8"),legacy.final()]);
    assert.equal(cipher.decryptText(Buffer.concat([iv,legacy.getAuthTag(),ciphertext]).toString("base64")), "fixture");
    const value=randomBytes(12).toString("hex");
    const blob=cipher.encryptText(value);
    assert.equal(cipher.decryptText(blob),value);
    assert.notEqual(cipher.encryptText(value),blob);
    assert.throws(()=>createCredentialCipher(randomBytes(32).toString("hex")).decryptText(blob),/decryption failed/);
    for(const offset of [0,12,28]) {
        const bytes=Buffer.from(blob,"base64"); bytes[offset]^=1;
        assert.throws(()=>cipher.decryptText(bytes.toString("base64")),/decryption failed/);
    }
    assert.throws(()=>cipher.decryptText(blob+"!"));
});

test("parser error handling discards nested payloads, tokens and causes", t => {
    const marker=randomBytes(16).toString("hex"), logs=[];
    t.mock.method(console,"error",(...args)=>logs.push(args));
    let body;
    safeRequestError({type:"entity.parse.failed",body:{token:marker},cause:Error(marker)}, {},
        {status(code){assert.equal(code,400);return this;},json(value){body=value;}},()=>assert.fail());
    assert.deepEqual(body,{error:"invalid_request"});
    assert.deepEqual(logs,[["Request rejected"]]);
});

test("invalid startup key stops bootstrap before database access", async t => {
    const {default: mongoose} = await import("mongoose");
    const connect=t.mock.method(mongoose,"connect",()=>assert.fail("bootstrap crossed key check"));
    process.env.MASTER_KEY="invalid";
    await assert.rejects(import("../src/legacy.ts"), /Credential encryption configuration invalid/);
    assert.equal(connect.mock.callCount(),0);
});

test("application logging sites accept only static messages during containment", async () => {
    const { readdirSync, readFileSync } = await import("node:fs");
    const { default: ts } = await import("typescript");
    let emitters=0;
    for (const file of readdirSync("src",{recursive:true}).filter(path=>path.endsWith(".ts"))) {
        const source=ts.createSourceFile(file,readFileSync("src/"+file,"utf8"),ts.ScriptTarget.Latest,true);
        function check(node) {
            if (ts.isCallExpression(node) && /^(console|logger)\.(log|warn|error|info|debug|trace|fatal)$/.test(node.expression.getText(source))) {
                const fn=node.parent.parent.parent;
                const oidc=file.replaceAll('\\','/')==='session/loginDiagnostics.ts' &&
                    ts.isFunctionDeclaration(fn) && fn.name?.text==='emitCallback' &&
                    node.getText(source)==='console.error(JSON.stringify(record))';
                if(oidc) emitters++;
                else assert.ok(node.arguments.every(ts.isStringLiteral), file+" contains a dynamic diagnostic");
            }
            ts.forEachChild(node,check);
        }
        check(source);
    }
    assert.equal(emitters,1);
});

test('OIDC journal rejects arbitrary stages and excludes untrusted fields',async t=>{
 const {traceCallback,loginStage,upstreamStatus,classifyExchange}=await import('../src/session/loginDiagnostics.ts');
 const logs=[],marker=randomBytes(20).toString('hex');
 t.mock.method(console,'error',(...args)=>logs.push(args));
 for(const reason of [marker,{toJSON:()=>marker},Error(marker),null])
  await traceCallback(marker,async()=>loginStage(reason));
 assert.equal(logs.length,0);
 for(const status of [99,600,400.5,'400',NaN,{toJSON:()=>marker}]){
  await traceCallback(marker,async()=>{
   loginStage('token_rejected');
   upstreamStatus(status);
   classifyExchange(Object.assign(Error(marker),{error:marker,token:marker,cause:Error(marker)}));
  });
  const args=logs.pop();
  assert.equal(args.length,1);
  const entry=JSON.parse(args[0]);
  assert.match(entry.correlationId,/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  assert.deepEqual(entry,{event:'oidc_callback',reason:'token_rejected',correlationId:entry.correlationId});
 }
});
