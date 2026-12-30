// Explicit integration-fixture setup. No live database or Mongo connection is supported.
import {readFile} from "node:fs/promises";
import {admin,modes} from "./admin.mjs";
const sql=await readFile(new URL("../../integration/seed.sql",import.meta.url),"utf8");
for(const mode of modes) {
    const client=await admin("ta_"+mode.toLowerCase());
    try {
        await client.query("BEGIN");
        await client.query("SET LOCAL search_path=ta,pg_catalog");
        await client.query(sql);
        await client.query("COMMIT");
    } finally {await client.end();}
}
