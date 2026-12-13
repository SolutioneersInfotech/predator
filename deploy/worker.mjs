if(process.env.TA_PROFILE!=="protected-synthetic-paper"||process.env.B03_ADMIN_PASSWORD||
   !/^[a-z0-9-]+\.railway\.internal$/.test(process.env.B03_HOST??""))throw Error("Invalid worker binding");
process.env.B132B_OFFLINE_PAPER="1";
process.env.B132B_FIXTURE="1";
process.argv=[process.execPath,"continuous","dashboard-worker"];
await import("../dist/derivatives/continuous/cli.js");
