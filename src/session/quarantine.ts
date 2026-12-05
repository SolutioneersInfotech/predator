import type {Express} from "express";
import {randomUUID} from "node:crypto";

// Legacy paths without current membership and account checks stay closed in either profile.
export function quarantinePrivateRoutes(app: Express, canonicalEnabled: boolean) {
    if (!canonicalEnabled) app.use("/api/v1", (_req,res)=>res.set("Cache-Control","no-store").status(503).json({
        code:"profile_unavailable",status:503,message:"Session profile unavailable",
        retryable:false,correlationId:randomUUID(),issues:[]
    }));
    app.use(["/api/bots","/api/exchange","/api/user","/api/platform-metrics","/api/active-trades",
        "/api/history","/api/delta"], (_req,res)=>res.set("Cache-Control","no-store").sendStatus(403));
}
