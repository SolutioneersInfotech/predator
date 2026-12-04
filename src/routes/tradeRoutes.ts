import { rejectExternalTrading } from "../middlewares/externalTradingDisabled.js";
import express from "express";
import { verifyAuth } from "../middlewares/authMiddleware.js";

const router = express.Router();
const PROJECT_ID = "Bitbot1";

// These legacy private reads instantiate trading-capable clients or sign private requests.
for (const path of ["/active-trades", "/delta/balance", "/delta/equity_change", "/history/orders", "/history/fills"]) {
    router.get(path, verifyAuth(PROJECT_ID), rejectExternalTrading);
}
export default router;
