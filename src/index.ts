import { createCredentialCipher } from "./utils/crypto.js";
import dotenv from "dotenv";
dotenv.config({ quiet: true });
import express from "express";
import { safeRequestError } from "./middlewares/safeRequestError.js";
import cors from "cors";
import http from "http";
import { createSessionAuthority } from "./session/authority.js";
import { createStreamFoundation } from "./session/streams.js";
import { sessionRouter } from "./session/router.js";

import mongoose from "mongoose";
import strategyRouter from "./routes/strategy.routes.js";
import commodityRoutes from "./routes/commodityRoutes.js";
import tradeRouter from "./routes/trade.routes.js";
import { verifyAuth } from "./middlewares/authMiddleware.js";
import tradeRoutes from "./routes/tradeRoutes.js";
import analysisRoutes from "./routes/analysisRoutes.js";

import testDeltaRoutes from "./routes/testdelta.routes.js"

import { botManager } from "./Bot/botManager.js";



// dotenv.config();
createCredentialCipher(process.env.MASTER_KEY);

const app = express();
const origin = process.env.B04_ORIGIN;
const authority = process.env.B04_SESSION_API === "1" ? createSessionAuthority(process.env) : undefined;
if (authority && (!origin || new URL(origin).origin !== origin || new URL(origin).protocol !== "https:"))
    throw new Error("Canonical API requires an explicit HTTPS origin");
const streams = authority && createStreamFoundation({origin: origin!, authorize: authority.authorize,readSession:authority.readPassive});
if (authority && streams) app.use("/api/v1",sessionRouter(origin!,authority,streams));
else app.use("/api/v1",(_req,res)=>res.set("Cache-Control","no-store").sendStatus(503));

// Legacy private reads have no verified D03 scope or generation. Preserve public market-data reads.
app.use(["/api/bots","/api/exchange","/api/user","/api/platform-metrics","/api/active-trades","/api/history",
    "/api/delta"],(_req,res)=>res.set("Cache-Control","no-store").sendStatus(403));
app.use(cors());
app.use(express.json());

// ✅ MongoDB Connection
const connectDB = async () => {
    try {
        const mongoURI = process.env.MONGO_URI;
        if (!mongoURI) throw new Error("Database configuration missing");
        await mongoose.connect(mongoURI, {
            serverSelectionTimeoutMS: 5000, // 5 sec  timeout
        });
        console.log("✅ MongoDB Connected");
        //resume all bots on server start
        await botManager.resumeAllOnStartup();
    } catch (err) {
        console.error("❌ MongoDB Connection Error");
        process.exit(1);
    }
};

// Test route
app.get("/", (_req, res) => res.json({ message: "Predator API running" }));

// Routes
app.use("/api/strategy", verifyAuth("Bitbot1"), strategyRouter);
app.use("/api/commodities", verifyAuth("Bitbot1"), commodityRoutes);
app.use("/api/analysis", verifyAuth("Bitbot1"), analysisRoutes);
app.use("/api/trade", tradeRouter);
app.use("/api", tradeRoutes);

app.use("/api/test", testDeltaRoutes);



app.use(safeRequestError);





// Start server after DB connection
const PORT = Number(process.env.PORT || 3000);
connectDB().then(() => {
    // Create HTTP server
    const server = http.createServer(app);

    // Start WebSocket server on same port
    if (streams) streams.attach(server);
    else server.on("upgrade", (_req,socket)=>socket.destroy());

    // Start Express HTTP server
    server.listen(PORT, () => {
        console.log("index diagnostic");
        console.log("index diagnostic");
    });
});
