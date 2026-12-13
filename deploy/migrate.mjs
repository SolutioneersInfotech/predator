import {spawnSync} from "node:child_process";
if(process.env.TA_PROFILE!=="protected-synthetic-paper"||process.env.TA_MIGRATION_APPROVAL!=="dedicated-synthetic-cluster"||
   !/^[a-z0-9-]+\.railway\.internal$/.test(process.env.B03_HOST??""))throw Error("Migration admission denied");
for(const [script,...args] of [["admin","provision"],["admin","migrate"],["provision-identity"],["seed-fixtures"],["seed-demo"],["provision-linear"]]){
    const result=spawnSync(process.execPath,["db/scripts/"+script+".mjs",...args],{stdio:"ignore",timeout:120000});
    console.log(JSON.stringify({stage:[script,...args].join("/"),success:result.status===0}));
    if(result.status!==0)process.exit(1);
}
