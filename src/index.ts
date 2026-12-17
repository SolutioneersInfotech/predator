import dotenv from "dotenv";
dotenv.config({quiet:true});
if(process.env.TA_RUNTIME==="legacy")await import("./legacy.js");
else if(process.env.TA_RUNTIME===undefined||process.env.TA_RUNTIME==="postgres")await (await import("./runtime/api.js")).main();
else throw Error("Unsupported runtime");
