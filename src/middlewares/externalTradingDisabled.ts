import type { RequestHandler } from "express";
import { externalTradingDisabled } from "../security/executionContainment.js";

export const rejectExternalTrading: RequestHandler = (_req, res) => {
    res.status(403).json({ error: externalTradingDisabled });
};
