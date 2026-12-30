import {spawnSync} from 'node:child_process';
import {loadLocalEnvironment} from './local-env.mjs';
const values=await loadLocalEnvironment();
if(!values||values.TA_IDENTITY_STORE!=='database'||!process.env.TA_ONBOARDING_POLICY_FILE||process.env.TA_ONBOARDING_APPROVAL!=='synthetic-paper-v1'){
 console.error('Policy approval requires a protected database configuration, TA_ONBOARDING_POLICY_FILE and TA_ONBOARDING_APPROVAL=synthetic-paper-v1.');process.exitCode=1;
}else{
 const result=spawnSync(process.execPath,['db/scripts/configure-onboarding.mjs','--apply'],{env:{...process.env,...values,TA_ONBOARDING_POLICY_FILE:process.env.TA_ONBOARDING_POLICY_FILE,TA_ONBOARDING_APPROVAL:process.env.TA_ONBOARDING_APPROVAL},stdio:'inherit',windowsHide:true});
 process.exitCode=result.status??1;
}
