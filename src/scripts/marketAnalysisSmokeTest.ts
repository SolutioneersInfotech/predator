const baseUrl = process.env.SMOKE_BASE_URL || "http://localhost:3000";
const symbol = process.env.TEST_SYMBOL || "BTCUSDT";

type NewsResponse = {
  symbol?: string;
  items?: unknown[];
  pagination?: {
    page?: number;
    pageSize?: number;
    totalPages?: number;
    hasMore?: boolean;
  };
  overallSentiment?: string;
  keyThemes?: string[];
  watchlist?: string[];
  warning?: string;
};

async function run() {
  const url = `${baseUrl}/api/analysis/news/${symbol}`;
  try {
    const res = await fetch(url);
    const body = (await res.json()) as NewsResponse;

    if (!res.ok) {
      console.error("marketAnalysisSmokeTest operation failed");
      process.exitCode = 1;
      return;
    }

    if (!body || typeof body !== "object") {
      console.error("marketAnalysisSmokeTest operation failed");
      process.exitCode = 1;
      return;
    }

    const hasRequiredFields =
      typeof body.symbol === "string" &&
      Array.isArray(body.items) &&
      typeof body.overallSentiment === "string" &&
      Array.isArray(body.keyThemes) &&
      Array.isArray(body.watchlist) &&
      typeof body.pagination === "object";

    if (!hasRequiredFields) {
      console.error("marketAnalysisSmokeTest operation failed");
      process.exitCode = 1;
      return;
    }

    if (!process.env.GEMINI_API_KEY && !body.warning) {
      console.error("marketAnalysisSmokeTest operation failed");
      process.exitCode = 1;
      return;
    }

    console.log("marketAnalysisSmokeTest diagnostic");
    console.log("marketAnalysisSmokeTest diagnostic");
  } catch (error) {
    console.error("marketAnalysisSmokeTest operation failed");
    process.exitCode = 1;
  }
}

run();
