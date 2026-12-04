import { Router } from "express";
import { fetchDeltaProducts } from "../exchanges/delta.js";

const router = Router();

/**
 * ✅ Fetch product list from Delta
 */
router.get("/delta-products", async (req, res) => {
    try {
        const data = await fetchDeltaProducts();
        const products = Object.entries(data).map(([symbol, id]) => ({ symbol, id }));


        res.json({ count: products.length, products });
    } catch (err) {
        console.error("❌ Failed to fetch Delta products");
        res.status(500).json({ error: err.message });
    }
});

export default router;
