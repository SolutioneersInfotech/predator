// Administrative tooling for a disposable loopback cluster; never imported by the server.
import pg from "pg";
import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { pathToFileURL } from "node:url";

export const modes = Object.freeze(["BACKTEST", "PAPER"]);
// Shared store order includes the isolated futures migrations. B09 fingerprints its spot dependencies only.
const migrationDirs = ["../migrations/", "../derivative-migrations/"].map(path => new URL(path, import.meta.url));
const identifiers = mode => {
    if (!modes.includes(mode)) throw Error("Unsupported migration mode");
    const database = "ta_" + mode.toLowerCase();
    return {database, role:database + "_app"};
};

function password(name) {
    const value = process.env["B03_" + name + "_PASSWORD"];
    if (!value || value.length < 24) throw Error("Invalid disposable credential configuration");
    return value;
}

export async function admin(database) {
    const host = process.env.B03_HOST;
    const port = Number(process.env.B03_PORT);
    const privateHost=process.env.TA_PROFILE==="protected-synthetic-paper" &&
        process.env.TA_MIGRATION_APPROVAL==="dedicated-synthetic-cluster" &&
        /^[a-z0-9-]+\.railway\.internal$/.test(host??"") && process.env.TA_POSTGRES_CA?.includes("BEGIN CERTIFICATE");
    if ((!privateHost && host !== "127.0.0.1") || !Number.isInteger(port) || port < 1 || port > 65535)
        throw Error("Use explicit loopback host and port");
    const client = new pg.Client({host, port, database, user:process.env.B03_ADMIN_USER??"postgres", password:password("ADMIN"),
        ssl:privateHost?{ca:process.env.TA_POSTGRES_CA,rejectUnauthorized:true,servername:host}:false, application_name:"b03_disposable_admin", connectionTimeoutMillis:5000});
    await client.connect();
    return client;
}

// Send only a salted verifier in role DDL, even if server-side statement logging is enabled.
// Disposable generated passwords are ASCII, avoiding differing SASLprep normalizations.
export function verifier(secret) {
    if (!/^[A-Za-z0-9_-]+$/.test(secret)) throw Error("Use a randomly generated ASCII password");
    const salt = randomBytes(16);
    const salted = pbkdf2Sync(secret, salt, 4096, 32, "sha256");
    const derive = label => createHmac("sha256",salted).update(label).digest();
    const stored = createHash("sha256").update(derive("Client Key")).digest("base64");
    return "SCRAM-SHA-256$4096:" + salt.toString("base64") + "$" + stored + ":" + derive("Server Key").toString("base64");
}

export async function provision() {
    if (new Set(["ADMIN",...modes].map(password)).size !== 3) throw Error("Distinct passwords required");
    const client = await admin("postgres");
    try {
        await client.query("SELECT pg_advisory_lock(30301)");
        const {rows:[version]} = await client.query("SHOW server_version_num");
        if (Math.floor(Number(version.server_version_num)/10000) !== 16) throw Error("Expected PostgreSQL 16");
        const {rows:foreign} = await client.query("SELECT 1 FROM pg_database WHERE datname NOT IN ('postgres','template0','template1','ta_paper','ta_backtest')");
        if (foreign.length) throw Error("Refusing a shared cluster");
        for (const database of ["postgres","template1"]) await client.query("REVOKE ALL ON DATABASE "+database+" FROM PUBLIC");
        for (const mode of modes) {
            const {database,role} = identifiers(mode);
            const {rows:roles} = await client.query("SELECT * FROM pg_roles WHERE rolname=$1",[role]);
            if (!roles.length) {
                await client.query("CREATE ROLE "+role+" LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION PASSWORD '"+verifier(password(mode))+"'");
            } else {
                const r = roles[0];
                const {rows:memberships} = await client.query("SELECT 1 FROM pg_auth_members WHERE member=$1",[r.oid]);
                if (!r.rolcanlogin || r.rolsuper || r.rolbypassrls || r.rolcreatedb || r.rolcreaterole || r.rolinherit || r.rolreplication || memberships.length)
                    throw Error("Unsafe existing application role");
            }
            const {rows:dbs} = await client.query("SELECT pg_get_userbyid(datdba) AS owner FROM pg_database WHERE datname=$1",[database]);
            if (!dbs.length) await client.query("CREATE DATABASE "+database+" TEMPLATE template0");
            else if (dbs[0].owner !== client.user) throw Error("Unexpected database owner");
            await client.query("REVOKE ALL ON DATABASE "+database+" FROM PUBLIC");
            await client.query("REVOKE CREATE, TEMPORARY ON DATABASE "+database+" FROM "+role);
            await client.query("GRANT CONNECT ON DATABASE "+database+" TO "+role);
            const {rows:[access]} = await client.query(
                "SELECT has_database_privilege($1::name,$2::name,'CREATE,TEMPORARY') AS excessive",[role,database]);
            if (access.excessive) throw Error("Unexpected app database privilege");
        }
        for (const mode of modes) {
            const {database,role} = identifiers(mode);
            const {rows} = await client.query("SELECT 1 FROM pg_database WHERE datallowconn AND datname<>$1 AND has_database_privilege($2::name,oid,'CONNECT')",[database,role]);
            if (rows.length) throw Error("Application role has unexpected database access");
        }
    } finally { await client.end(); }
}

export async function migrations() {
    const files = (await Promise.all(migrationDirs.map(async dir =>
        (await readdir(dir)).map(name => ({name, dir}))))).flat().sort((a,b) => a.name.localeCompare(b.name));
    const names = files.map(file => file.name);
    if (!names.length || names.some((name,i)=>!/^\d{3}-[a-z][a-z0-9-]*\.sql$/.test(name) || Number(name.slice(0,3)) !== i+1))
        throw Error("Expected consecutive numbered migration files");
    return Promise.all(files.map(async ({name,dir})=>({name,sql:await readFile(new URL(name,dir),"utf8")})));
}

export async function migrate(mode, files) {
    const client = await admin(identifiers(mode).database);
    try {
        if (process.env.B03_ONLINE_EXPANSION==="1") {
            await client.query("SET lock_timeout = '1s'");
            await client.query("SET statement_timeout = '5s'");
        }
        await client.query("SELECT pg_advisory_lock(30302)");
        await client.query("CREATE SCHEMA IF NOT EXISTS b03_admin AUTHORIZATION CURRENT_USER");
        await client.query("CREATE TABLE IF NOT EXISTS b03_admin.migrations(version integer PRIMARY KEY, name text NOT NULL, digest text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())");
        const {rows:applied} = await client.query("SELECT version,name,digest FROM b03_admin.migrations ORDER BY version");
        if (applied.length > files.length) throw Error("Database is ahead of this release");
        for (const [index, file] of files.entries()) {
            const version=index+1;
            const digest=createHash("sha256").update(file.sql).digest("hex");
            if (index<applied.length) {
                if (applied[index].version!==version || applied[index].name!==file.name || applied[index].digest!==digest)
                    throw Error("Applied migration digest or ordering changed");
                continue;
            }
            await client.query("BEGIN");
            try {
                await client.query("SET LOCAL search_path=ta,pg_catalog");
                await client.query(file.sql);
                await client.query("INSERT INTO b03_admin.migrations(version,name,digest) VALUES ($1,$2,$3)",[version,file.name,digest]);
                await client.query("COMMIT");
            } catch (error) {
                await client.query("ROLLBACK");
                throw error;
            }
        }
    } finally { await client.end(); }
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
    try {
        switch (process.argv[2]) {
            case "provision": await provision(); break;
            case "migrate": {
                const files=await migrations();
                for (const mode of modes) await migrate(mode,files);
                break;
            }
            default: throw Error("Unknown administrative command");
        }
    } catch (error) {
        // Even SQL syntax errors and auth failures can carry input fields. Expose only SQLSTATE.
        const state = typeof error.code==="string" && /^[A-Z0-9]{5}$/.test(error.code) ? error.code : "CONFIG";
        process.stderr.write("B03 administrative command failed ("+state+")\n");
        process.exitCode=1;
    }
}
