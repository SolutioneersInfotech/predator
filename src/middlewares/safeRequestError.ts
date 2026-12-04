import type { ErrorRequestHandler } from "express";

// Deliberately discard the exception and request payload, including nested causes.
export const safeRequestError: ErrorRequestHandler = (error, _req, res, _next) => {
    if (res.headersSent) {
        res.destroy();
        return;
    }
    const status = error?.type === "entity.parse.failed" ? 400 :
        error?.type === "entity.too.large" ? 413 : 500;
    console.error("Request rejected");
    res.status(status).json({ error: status === 500 ? "internal_error" : "invalid_request" });
};
