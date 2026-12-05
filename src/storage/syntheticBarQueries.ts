import type {PoolClient} from "pg";
import {classifyAppend, type ClosedBarStore, type ClosedFact} from "../marketData/closedBars.js";

const projection = `spec_id as "specId", source_id as "sourceId", revision,
    opens_at as "opensAt", closes_at as "closesAt", observed_at as "observedAt", received_at as "receivedAt", available_at as "availableAt",
    open, high, low, close, volume`;

type Row = Omit<ClosedFact, "opensAt" | "closesAt" | "observedAt" | "receivedAt" | "availableAt"> &
    Record<"opensAt" | "closesAt" | "observedAt" | "receivedAt" | "availableAt", string>;

function decode(row: Row): ClosedFact {
    return {...row, opensAt: Number(row.opensAt), closesAt: Number(row.closesAt),
        observedAt: Number(row.observedAt), receivedAt: Number(row.receivedAt), availableAt: Number(row.availableAt)};
}

export function syntheticBarQueries(client: PoolClient, run: <T>(action: () => Promise<T>) => Promise<T>): ClosedBarStore {
    return {
        append: fact => run(async () => {
            const key = [fact.specId, fact.sourceId, fact.opensAt];
            const scoped = `tenant_id=ta.tenant_key() and account_id=ta.account_key()
                and spec_id=$1 and source_id=$2 and opens_at=$3`;
            const {rows} = await client.query<Row>(`select ${projection} from ta.synthetic_closed_bar
                where ${scoped} order by (revision=$4) desc,revision desc limit 1`, [...key, fact.revision]);
            const previous = rows[0] && decode(rows[0]);
            // A redelivery of an older revision may match. A fresh revision must extend the latest fact.
            const disposition = classifyAppend(previous, fact);
            if (disposition === "duplicate") return disposition;
            await client.query(`insert into ta.synthetic_closed_bar
                (tenant_id,account_id,spec_id,source_id,opens_at,closes_at,revision,observed_at,received_at,available_at,
                 open,high,low,close,volume)
                values(ta.tenant_key(),ta.account_key(),$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
                [...key, fact.closesAt, fact.revision, fact.observedAt, fact.receivedAt, fact.availableAt,
                    fact.open,fact.high,fact.low,fact.close,fact.volume]);
            return disposition;
        }),
        asOf: (spec, source, from, to, cut) => run(async () => {
            const {rows} = await client.query<Row>(`select distinct on (opens_at) ${projection}
                from ta.synthetic_closed_bar where tenant_id=ta.tenant_key() and account_id=ta.account_key()
                and spec_id=$1 and source_id=$2 and opens_at >= $3 and closes_at <= $4 and available_at <= $5
                order by opens_at, revision desc`, [spec, source, from, to, cut]);
            return rows.map(decode);
        }),
    };
}
