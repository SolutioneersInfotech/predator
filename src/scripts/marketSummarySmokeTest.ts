const baseUrl = process.env.SMOKE_BASE_URL || "http://localhost:3000";
const symbol = process.env.TEST_SYMBOL || "BTCUSDT";
const timeframe = process.env.TEST_TIMEFRAME || "4h";

async function run() {
  const url = `${baseUrl}/api/analysis/summary?symbol=${encodeURIComponent(symbol)}&timeframe=${encodeURIComponent(timeframe)}`;
  try {
    const res = await fetch(url);
    const body = (await res.json()) as Record<string, unknown>;

    if (!res.ok) {
      console.error("marketSummarySmokeTest operation failed");
      process.exitCode = 1;
      return;
    }

    if (!body || typeof body !== "object") {
      console.error("marketSummarySmokeTest operation failed");
      process.exitCode = 1;
      return;
    }

    const requiredFields = ["symbol", "timeframe", "timestamp", "bias", "confidence", "bullishFactors", "riskFactors", "signals", "source"];
    const hasRequired = requiredFields.every((field) => field in body);
    if (!hasRequired) {
      console.error("marketSummarySmokeTest operation failed");
      process.exitCode = 1;
      return;
    }

    console.log("marketSummarySmokeTest diagnostic");
    console.log("marketSummarySmokeTest diagnostic");
  } catch (error) {
    console.error("marketSummarySmokeTest operation failed");
    process.exitCode = 1;
  }
}

run();
