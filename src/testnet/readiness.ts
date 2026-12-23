import { createTestnetPool } from "./store.js";
import { RuntimeDiagnosticError } from "../runtime/diagnostics.js";

export async function validateTestnetStorage(env: NodeJS.ProcessEnv): Promise<void> {
  const key = env.TA_TESTNET_SECRET_KEY;
  if (key === undefined) return;
  if (key.length < 32) {
    throw new RuntimeDiagnosticError("CONFIGURATION_INVALID", "Restore the stable local TA_TESTNET_SECRET_KEY.");
  }
  const pool = createTestnetPool(env);
  try {
    const { rows: [row] } = await pool.query(`
      select to_regclass('ta_testnet.command_receipt') is not null
        and has_table_privilege(current_user, to_regclass('ta_testnet.broker_account'), 'SELECT')
        and has_table_privilege(current_user, to_regclass('ta_testnet.intent'), 'INSERT')
        and has_table_privilege(current_user, to_regclass('ta_testnet.event'), 'INSERT') as ready
    `);
    if (row.ready !== true) {
      throw new RuntimeDiagnosticError("DATABASE_MIGRATIONS_MISSING", "Apply TESTNET migration 027 with npm run setup:local.");
    }
  } finally {
    await pool.end();
  }
}
