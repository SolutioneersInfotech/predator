// Feature arithmetic is fixed at 18 places. Intermediates use unbounded integers.
export const SCALE = 10n ** 18n;
const LIMIT = 10n ** 38n;

export function decimal(value: string): bigint {
    if (typeof value !== "string" || !/^-?(0|[1-9]\d{0,19})(\.\d{1,18})?$/.test(value))
        throw new Error("Invalid feature decimal");
    const [whole, fraction = ""] = value.replace(/^-/, "").split(".");
    const magnitude = BigInt(whole) * SCALE + BigInt(fraction.padEnd(18, "0"));
    return value.startsWith("-") ? -magnitude : magnitude;
}

export function format(value: bigint): string {
    const absolute = abs(value);
    if (absolute >= LIMIT) throw new Error("Feature decimal overflow");
    const fraction = (absolute % SCALE).toString().padStart(18, "0").replace(/0+$/, "");
    return (value < 0n ? "-" : "") + absolute / SCALE + (fraction ? "." + fraction : "");
}

export const abs = (value: bigint) => value < 0n ? -value : value;

export function round(numerator: bigint, denominator: bigint): bigint {
    if (denominator <= 0n) throw new Error("Invalid denominator");
    const absolute = abs(numerator);
    const whole = absolute / denominator;
    const remainder = absolute % denominator;
    const up = remainder * 2n > denominator || (remainder * 2n === denominator && whole % 2n === 1n);
    return (numerator < 0n ? -1n : 1n) * (whole + BigInt(up));
}

// Returns the rounded square root of a nonnegative rational in scaled units.
export function sqrt(numerator: bigint, denominator: bigint): bigint {
    if (numerator < 0n || denominator <= 0n) throw new Error("Invalid square root");
    const integer = numerator / denominator;
    let floor = integer;
    if (integer > 1n) {
        let next = (floor + integer / floor) / 2n;
        while (next < floor) {
            floor = next;
            next = (floor + integer / floor) / 2n;
        }
    }
    const midpoint = denominator * (2n * floor + 1n) ** 2n;
    const comparison = 4n * numerator - midpoint;
    return floor + BigInt(comparison > 0n || (comparison === 0n && floor % 2n === 1n));
}

// For 1 <= a/b <= 2, ln(a/b) = 2*atanh((a-b)/(a+b)).
// Each truncated term loses less than one unit. At the first omitted term,
// the positive tail is < 2 units because consecutive terms shrink by <= 1/9.
function logInterval(a: bigint, b: bigint, scale: bigint): [bigint, bigint] {
    if (a === b) return [0n, 0n];
    const p = a - b;
    const q = a + b;
    let num = 2n * scale * p;
    let den = q;
    let sum = 0n;
    let terms = 0n;
    for (let odd = 1n; ; odd += 2n) {
        const term = num / (den * odd);
        if (term === 0n) return [sum, sum + terms + 2n];
        sum += term;
        terms++;
        num *= p * p;
        den *= q * q;
    }
}

export function logRatio(a: bigint, b: bigint): bigint {
    if (a <= 0n || b <= 0n) throw new Error("Invalid logarithm");
    if (a === b) return 0n;
    if (a < b) return -logRatio(b, a);
    let exponent = 0n;
    while (a >= 2n * b) {
        b *= 2n;
        exponent++;
    }
    for (const places of [36n, 54n, 72n, 108n]) {
        const scale = 10n ** places;
        const [low, high] = logInterval(a, b, scale);
        const [twoLow, twoHigh] = exponent ? logInterval(2n, 1n, scale) : [0n, 0n];
        const x = round((low + exponent * twoLow) * SCALE, scale);
        const y = round((high + exponent * twoHigh) * SCALE, scale);
        if (x === y) return x;
    }
    throw new Error("Logarithm could not be rounded unambiguously");
}
