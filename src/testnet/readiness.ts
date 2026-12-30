import { createTestnetPool } from "./store.js";
import { RuntimeDiagnosticError } from "../runtime/diagnostics.js";

export async function validateTestnetStorage(env: NodeJS.ProcessEnv): Promise<void> {
  const key = env.TA_TESTNET_SECRET_KEY;
  if (key === undefined) return;
  if (key.length < 32) {
    throw new RuntimeDiagnosticError("CONFIGURATION_INVALID", "Restore the original persistent TA_TESTNET_SECRET_KEY.");
  }
  const pool = createTestnetPool(env);
  try {
    const { rows: [row] } = await pool.query(`
      select has_function_privilege(current_user,to_regprocedure('ta_testnet.admit_request(text,integer)'),'EXECUTE')
        and has_function_privilege(current_user,to_regprocedure('ta_testnet.emergency_complete(ta_testnet.bot)'),'EXECUTE')
        and has_table_privilege(current_user,to_regclass('ta_testnet.request_metrics'),'SELECT')
        and has_table_privilege(current_user,to_regclass('ta_testnet.retirement'),'SELECT')
        and has_table_privilege(current_user,to_regclass('ta_testnet.daily_risk_day'),'SELECT')
        and has_table_privilege(current_user,to_regclass('ta_testnet.daily_risk_day'),'INSERT')
        and has_table_privilege(current_user,to_regclass('ta_testnet.daily_risk_day'),'UPDATE')
        and has_table_privilege(current_user,to_regclass('ta_testnet.release_admission'),'SELECT')
        and not has_table_privilege(current_user,to_regclass('ta_testnet.release_admission'),'UPDATE')
        and has_function_privilege(current_user,to_regprocedure('ta_testnet.release_entry_allowed()'),'EXECUTE')
        and has_function_privilege(current_user,to_regprocedure('ta_testnet.retire(uuid,uuid,uuid,integer,bigint,text,jsonb)'),'EXECUTE')
        and not has_table_privilege(current_user,to_regclass('ta_testnet.retirement_admin'),'INSERT,UPDATE,DELETE')
        and exists(select from pg_constraint where conrelid=to_regclass('ta_testnet.intent') and conname='intent_outcome_check')
        and exists(select from pg_constraint where conrelid=to_regclass('ta_testnet.intent') and conname='intent_local_abort_check')
        and to_regclass('ta_testnet.command_receipt') is not null
        and has_table_privilege(current_user, to_regclass('ta_testnet.broker_account'), 'SELECT')
        and has_table_privilege(current_user, to_regclass('ta_testnet.intent'), 'INSERT')
        and has_table_privilege(current_user, to_regclass('ta_testnet.event'), 'INSERT')
        and not (select rolsuper or rolbypassrls or rolcreatedb or rolcreaterole from pg_roles where rolname=current_user)
        and has_table_privilege(current_user, to_regclass('ta_testnet.broker_account'), 'UPDATE')
        and has_table_privilege(current_user, to_regclass('ta_testnet.bot'), 'UPDATE')
        and has_table_privilege(current_user, to_regclass('ta_testnet.fill'), 'INSERT')
        and has_table_privilege(current_user, to_regclass('ta_testnet.command_receipt'), 'SELECT,INSERT,UPDATE')
        and not exists(select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
          where n.nspname='ta_testnet' and c.relkind='S' and not has_sequence_privilege(current_user,c.oid,'USAGE')) as ready
    `);
    if (row.ready !== true) {
      throw new RuntimeDiagnosticError("DATABASE_MIGRATIONS_MISSING", "Apply the current versioned TESTNET migrations with db/scripts/admin.mjs migrate using the dedicated administrator. Preserve keys and restricted role passwords.");
    }
  } finally {
    await pool.end();
  }
}
