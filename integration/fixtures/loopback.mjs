import {createServer} from "node:net";
import {once} from "node:events";

export async function loopbackPort(){
 const probe=createServer(socket=>socket.destroy());
 try{
  probe.listen(0,'127.0.0.1');
  await once(probe,'listening');
  return String(probe.address().port);
 }finally{
  if(probe.listening)await new Promise((resolve,reject)=>probe.close(error=>error?reject(error):resolve()));
 }
}

// A competing process can claim the port between probe close and runtime bind.
export async function listenOnLoopback(port,start){
 for(let attempt=1;;attempt++){
  try{return await start(port);}
  catch(error){
   if(error.code!=='EADDRINUSE'||attempt>=5)throw error;
   port=await loopbackPort();
  }
 }
}
