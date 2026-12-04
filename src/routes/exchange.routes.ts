import { Router } from "express";
import ExchangeCredential from "../models/ExchangeCredential.js";
import { verifyAuth } from "../middlewares/authMiddleware.js";
import { rejectExternalTrading } from "../middlewares/externalTradingDisabled.js";

const router = Router();
router.post("/connect", verifyAuth("Bitbot1"), rejectExternalTrading);

router.get("/list", verifyAuth("Bitbot1"), async (req: any, res) => {
    try {
        const authId = req.user.authId; // 🔥 FROM JWT

        const creds = await ExchangeCredential.find({ authId })
            .select("-apiKey_enc -apiSecret_enc -passphrase_enc");

        return res.json(creds);
    } catch (err: any) {
        return res.status(500).json({ error: "Credential list unavailable" });
    }
});

export default router;
