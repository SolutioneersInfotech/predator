import dotenv from "dotenv";
if(process.env.TRADEASTRA_LOCAL_ENV_LOADED!=="1")dotenv.config({quiet:true});
if(process.env.TA_RUNTIME==="legacy")await import("./legacy.js");
else if(process.env.TA_RUNTIME===undefined||process.env.TA_RUNTIME==="postgres")await (await import("./runtime/api.js")).main();
else throw Error("Unsupported runtime");
