import { spawnSync } from "node:child_process";
import { createConnection } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

export function validLocalDatabase(values) {
    return values.B03_HOST === "127.0.0.1" && /^\d+$/.test(values.B03_PORT ?? "") &&
        Number(values.B03_PORT) > 0 && Number(values.B03_PORT) <= 65535;
}

export function localDatabaseListening(values) {
    if (!validLocalDatabase(values)) return Promise.resolve(false);
    return new Promise(resolve => {
        const socket = createConnection({host: values.B03_HOST, port: Number(values.B03_PORT)});
        const finish = ready => {
            socket.destroy();
            resolve(ready);
        };
        socket.setTimeout(1500);
        socket.once("timeout", () => finish(false));
        socket.once("error", () => finish(false));
        socket.once("connect", () => finish(true));
    });
}

export async function resumeLocalDatabase(values, execute = spawnSync, listening = localDatabaseListening) {
    if (!validLocalDatabase(values)) throw Error("LOCAL_DATABASE_CONFIGURATION");
    if (await listening(values)) return;
    if (values.TA_LOCAL_POSTGRES_PROFILE !== "container") throw Error("LOCAL_DATABASE_UNREACHABLE");
    if (!values.B03_ADMIN_PASSWORD) throw Error("LOCAL_DATABASE_CONFIGURATION");
    const result = execute("docker", ["compose", "-p", "tradeastra-b03", "-f", "compose.postgres.yml",
        "start", "postgres"], {
        env: {...process.env, B03_PORT: values.B03_PORT, B03_ADMIN_PASSWORD: values.B03_ADMIN_PASSWORD},
        stdio: "ignore", windowsHide: true, timeout: 20_000,
    });
    if (result.status === 0) {
        const deadline = performance.now() + 30_000;
        do {
            if (await listening(values)) return;
            await delay(250);
        } while (performance.now() < deadline);
    }
    throw Error("LOCAL_DATABASE_UNREACHABLE");
}
