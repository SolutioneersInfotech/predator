import { Router } from "express";
import { rejectExternalTrading } from "../middlewares/externalTradingDisabled.js";

const router = Router();
router.post("/execute", rejectExternalTrading);
export default router;
