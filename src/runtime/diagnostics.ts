export type RuntimeFailureCode=
 |"CONFIGURATION_MISSING"|"CONFIGURATION_INVALID"|"IDENTITY_BINDINGS_MISSING"|"IDENTITY_BINDINGS_INVALID"
 |"DATABASE_UNREACHABLE"|"DATABASE_MISSING"|"DATABASE_ROLE_CREDENTIALS_INVALID"|"DATABASE_PRIVILEGES_INVALID"
 |"DATABASE_MIGRATIONS_MISSING"|"IDENTITY_BINDING_NOT_PROVISIONED"|"OIDC_CONFIGURATION_INVALID"
 |"OIDC_DISCOVERY_FAILED"|"OIDC_ISSUER_MISMATCH"|"OIDC_CLIENT_UNSUPPORTED"|"API_PORT_UNAVAILABLE"
 |"ONBOARDING_POLICY_MISSING"|"RUNTIME_START_FAILED";

export class RuntimeDiagnosticError extends Error {
 constructor(readonly code:RuntimeFailureCode,readonly action:string){super(code);this.name="RuntimeDiagnosticError";}
}

export function diagnosticFor(error:unknown,stage:"configuration"|"database"|"oidc"|"api"|"worker"):RuntimeDiagnosticError {
 if(error instanceof RuntimeDiagnosticError)return error;
 const value=error as {code?:unknown;errno?:unknown;message?:unknown};
 const sqlState=typeof value?.code==="string"?value.code:"";
 if(stage==="database"){
  if(sqlState.startsWith("08")||sqlState==="ECONNREFUSED"||sqlState==="ETIMEDOUT"||value?.errno==="ECONNREFUSED"||value?.errno==="ETIMEDOUT"||(typeof value?.message==="string"&&/^(timeout expired|connection timeout|Connection terminated due to connection timeout)$/i.test(value.message)))
   return new RuntimeDiagnosticError("DATABASE_UNREACHABLE","Start the existing PostgreSQL instance and confirm B03_HOST and B03_PORT in the protected file. For the Compose profile, rerun setup:local with the existing protected configuration.");
  if(sqlState==="3D000")return new RuntimeDiagnosticError("DATABASE_MISSING","Run npm run setup:local against the intended local PostgreSQL instance; existing databases are preserved.");
  if(sqlState.startsWith("28"))return new RuntimeDiagnosticError("DATABASE_ROLE_CREDENTIALS_INVALID","The named restricted database role rejected its password. Reuse the protected setup configuration or repair that role through local administration.");
  if(sqlState==="42501")return new RuntimeDiagnosticError("DATABASE_PRIVILEGES_INVALID","The existing restricted role lacks a required grant. Review local provisioning; do not grant it superuser or bypass-RLS privileges.");
  if(sqlState==="42P01"||sqlState==="42883"||sqlState==="42704")return new RuntimeDiagnosticError("DATABASE_MIGRATIONS_MISSING","Apply the versioned local migrations with npm run setup:local; startup never migrates automatically.");
  return new RuntimeDiagnosticError("RUNTIME_START_FAILED","Run npm run doctor for read-only prerequisite diagnostics. No raw database error was logged.");
 }
 if(stage==="oidc")return new RuntimeDiagnosticError("OIDC_DISCOVERY_FAILED","Check the exact HTTPS TA_OIDC_ISSUER, owner-registered TA_OIDC_CLIENT_ID and public/confidential client type. Check approved proxy access; startup does not fall back to fixture identity.");
 if(stage==="configuration")return new RuntimeDiagnosticError("CONFIGURATION_INVALID","Run npm run doctor and correct the named protected configuration fields.");
 if(stage==="api"&&sqlState==="EADDRINUSE")return new RuntimeDiagnosticError("API_PORT_UNAVAILABLE","Choose a free loopback PORT and set TA_ORIGIN to the matching loopback origin, then rerun npm run doctor.");
 return new RuntimeDiagnosticError("RUNTIME_START_FAILED","Run npm run doctor for read-only prerequisite diagnostics.");
}
