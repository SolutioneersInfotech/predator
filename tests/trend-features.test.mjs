import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createTrendFeatures, dailyCrypto, midrank} from "../src/quantitative/trendFeatures.ts";
import {decimal, format, round, sqrt} from "../src/quantitative/decimal.ts";

const {vectors} = JSON.parse(readFileSync(new URL(
    "../docs/codex-evidence/03-design/D05-golden-vectors.json", import.meta.url)));
const vector = id => vectors.find(v => v.id === id);
const day = 86_400_000;
const params = {...dailyCrypto, fast: 2, slow: 3, momentum: 2, wilder: 2,
    efficiency: 2, volatility: 2, annualObservations: "1", channel: 2, rank: 2};
const engine = (extras = {}) => createTrendFeatures("fixture-generation", day, {...params, ...extras});

function advance(subject, i, close, low = close, high = close) {
    const opensAt = day * i;
    const closesAt = opensAt + day;
    return subject.advance({opensAt, closesAt, availableAt: closesAt, high, low, close}, closesAt);
}

const values = (rows, name) => rows.map(row => row.features[name].value ?? null);

test("D05 CR-01 feature projections match independent golden vectors", () => {
    const ema = vector("feature-ema-legacy-seed");
    const e = engine({fast: ema.inputs.period, slow: 4});
    const emaRows = ema.inputs.closes.map((close, i) => advance(e, i, close));
    assert.deepEqual(values(emaRows, "emaFast"), ema.expected.standardEMA);
    assert.notDeepEqual(values(emaRows, "emaFast"), ema.expected.legacyEMA);

    const wilder = vector("feature-wilder-adx-atr");
    const w = engine({wilder: wilder.inputs.period});
    const wilderRows = wilder.inputs.close.map((close, i) =>
        advance(w, i, close, wilder.inputs.low[i], wilder.inputs.high[i]));
    for (const [name, key] of [["trueRange", "tr"], ["atr", "atr"], ["dx", "dx"], ["adx", "adx"]])
        assert.deepEqual(values(wilderRows, name), wilder.expected[key]);

    const ch = vector("feature-donchian-prior");
    const c = engine({channel: ch.inputs.period});
    const channels = ch.inputs.close.map((close,i) => advance(c,i,close,ch.inputs.low[i],ch.inputs.high[i]));
    assert.deepEqual(values(channels,"priorHigh"), ch.expected.upper);
    assert.deepEqual(values(channels,"priorLow"), ch.expected.lower);
    assert.deepEqual(channels.map(row => row.regime.breakout === null ? null : row.regime.breakout === 1),
        ch.expected.breakAbove);

    const returns = vector("feature-price-returns-vol");
    const r = engine({annualObservations: returns.inputs.annualObservations, volatility: returns.inputs.nReturns});
    const volatility = returns.inputs.close.map((close,i) => advance(r,i,close));
    assert.deepEqual(values(volatility,"barLog"),returns.expected.log);
    assert.deepEqual(values(volatility,"realizedVol"),returns.expected.volatility);

    const regime = vector("feature-relative-regime-drawdown");
    const q = engine({efficiency: regime.inputs.lag});
    const efficiency = regime.inputs.asset.map((close,i) => advance(q,i,close)).at(-1);
    assert.equal(efficiency.features.efficiency.value,regime.expected.efficiencyRatio);
    assert.equal(format(midrank(regime.inputs.priorVol.map(decimal),decimal(regime.inputs.latestVol))),
        regime.expected.volPercentile);
});

test("feature-gap-reset projection preserves missing reasons and new contiguous seed", () => {
    const v = vector("feature-gap-reset");
    const e = engine();
    const outputs = v.inputs.expectedIndices.map(i => {
        const sample = v.inputs.arrivals.find(row => row.i === i);
        return sample ? advance(e,i,sample.v) : e.gap((i+1)*day);
    });
    assert.deepEqual(values(outputs,"emaFast"),v.expected.sma);
    assert.deepEqual(outputs.map(row => row.features.emaFast.reason ?? null),v.expected.missingReasons);
    assert.equal(outputs[2].regime.quality,"missing");
});

test("default warmup, one-bar lag, regime persistence and batch/restart parity", () => {
    const cold = createTrendFeatures("same-cut",day);
    const resumed = createTrendFeatures("same-cut",day);
    const closes = Array.from({length:110},(_,i) => String(100+i));
    const batch = closes.map((close,i) => advance(cold,i,close));
    const prefix = closes.slice(0,76).map((close,i) => advance(resumed,i,close));
    const restored = createTrendFeatures("same-cut",day);
    restored.restore(resumed.snapshot());
    const suffix = closes.slice(76).map((close,i) => advance(restored,i+76,close));
    assert.deepEqual([...prefix,...suffix],batch);
    assert.equal(restored.snapshot(),cold.snapshot());
    assert.equal(batch[19].features.realizedVol.reason,"warmup");
    assert.equal(batch[20].features.laggedVol.reason,"warmup");
    assert.deepEqual(batch[21].features.laggedVol,batch[20].features.realizedVol);
    assert.equal(batch[79].regime.quality,"warming");
    assert.equal(batch[80].regime.quality,"transition");
    assert.equal(batch[81].regime.direction,"trend");
    assert.equal(batch[81].regime.breakout,1);
    assert.throws(() => createTrendFeatures("other-generation",day).restore(restored.snapshot()),/checkpoint/);
    assert.throws(() => restored.restore(restored.snapshot().replace(/"digest":"./,'"digest":"?')),/checkpoint/);
});

test("contiguous cut, bounds, known zero and half-even arithmetic", () => {
    const e = engine({channel:12});
    const flat = Array.from({length:10},(_,i) => advance(e,i,"10"));
    assert.equal(flat.at(-1).regime.quality,"warming");
    assert.equal(flat.at(-1).features.realizedVol.value,"0");
    const pending = {opensAt:10*day,closesAt:11*day,availableAt:12*day,high:"10",low:"9",close:"10"};
    assert.throws(() => e.advance(pending,11*day),/Ineligible/);
    assert.throws(() => advance(e,11,"10"),/Ineligible/);
    assert.throws(() => advance(e,10,"0"),/Invalid spot/);
    assert.equal(round(-5n,2n),-2n);
    assert.equal(round(7n,2n),4n);
    assert.equal(sqrt(25n,4n),2n);
    assert.equal(sqrt(49n,4n),4n);
    assert.equal(format(decimal("-0.000")), "0");
    assert.throws(() => decimal("1.0000000000000000001"),/decimal/);
    assert.throws(() => format(10n**38n),/overflow/);
});

test("rolling volatility matches independent batch variance windows", () => {
    const e = engine({volatility:4,annualObservations:"2.5"});
    const closes = ["10","10","10.01","10.29","9.98","10.01","10.29","9.98","10","25","20"];
    const features = closes.map((close,i) => advance(e,i,close).features);
    for (let i = 4; i < features.length; i++) {
        const logWindow = features.slice(i-3,i+1).map(row => decimal(row.barLog.value));
        // Pairwise squared differences equal n*sum(r^2)-sum(r)^2.
        let squaredPairs = 0n;
        for (let j = 0; j < logWindow.length; j++) {
            for (let k = 0; k < j; k++) squaredPairs += (logWindow[j] - logWindow[k]) ** 2n;
        }
        const expected = format(sqrt(5n * squaredPairs, 24n));
        assert.equal(features[i].realizedVol.value,expected);
    }
});
