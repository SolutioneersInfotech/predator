// Staged private read transport only; no production listener or caller.
// Fixed UDS endpoint and independently pinned mutual TLS identities.
import tls,{type TLSSocket} from "node:tls";
import {lstatSync,realpathSync,chmodSync} from "node:fs";
import {dirname,isAbsolute,resolve} from "node:path";
import {readMaxRequest,readMaxReply,readMaxAge,encodeControlRead,decodeControlRead,type ReadRequest} from "./testnetControlReadV2.js";

type LocalPeer={path:string;ownerUid:number;ca:Buffer;cert:Buffer;key:Buffer;peerFingerprint256:string};
const pins=/^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/;
const unavailable=()=>Error("testnet_control_unavailable");
const maxConnections=8,handshakeMs=3000;
function localPath(config:LocalPeer,socket:boolean){
    const path=config.path,dir=dirname(path);
    if(!isAbsolute(path)||resolve(path)!==path||Buffer.byteLength(path)>100||!pins.test(config.peerFingerprint256)||
       !Number.isSafeInteger(config.ownerUid)||config.ownerUid<0)throw unavailable();
    const parent=lstatSync(dir);
    if(!parent.isDirectory()||parent.uid!==config.ownerUid||(parent.mode&0o777)!==0o700||realpathSync(dir)!==dir)throw unavailable();
    if(socket){
        const file=lstatSync(path);
        if(!file.isSocket()||file.uid!==config.ownerUid||(file.mode&0o777)!==0o600)throw unavailable();
    }
}
function verified(socket:TLSSocket,config:LocalPeer){
    return socket.authorized&&socket.getPeerCertificate().fingerprint256===config.peerFingerprint256;
}
const options=(config:LocalPeer)=>({ca:Buffer.from(config.ca),cert:Buffer.from(config.cert),key:Buffer.from(config.key),
    minVersion:"TLSv1.3" as const,rejectUnauthorized:true});
function framed(body:Buffer,limit:number){
    if(!Buffer.isBuffer(body)||body.length<2||body.length>limit)throw unavailable();
    const header=Buffer.alloc(4);header.writeUInt32BE(body.length);
    return Buffer.concat([header,body]);
}
// One frame only. Validate claimed length before allocating and reject
// trailing bytes in the same chunk. A later pipelined frame can never start
// another operation; the connection is closed after this single reply.
export function createReadFrameDecoder(limit:number){
    if(limit!==readMaxRequest&&limit!==readMaxReply)throw unavailable();
    const header=Buffer.alloc(4);
    let used=0,body:Buffer|null=null,offset=0,done=false;
    return (chunk:Buffer):Buffer|null=>{
        if(done||!Buffer.isBuffer(chunk))throw unavailable();
        let pos=0;
        if(!body){
            const n=Math.min(4-used,chunk.length);chunk.copy(header,used,0,n);used+=n;pos+=n;
            if(used<4)return null;
            const length=header.readUInt32BE();
            if(length<2||length>limit){done=true;throw unavailable();}
            body=Buffer.alloc(length);
        }
        const count=chunk.length-pos;
        if(count>body.length-offset){done=true;throw unavailable();}
        chunk.copy(body,offset,pos);offset+=count;
        if(offset===body.length){done=true;return body;}
        return null;
    };
}
function receiveFrame(socket:TLSSocket,limit:number):Promise<Buffer>{
    return new Promise((accept,reject)=>{
        const decode=createReadFrameDecoder(limit);
        let done=false;
        const finish=(value?:Buffer)=>{
            if(done)return;done=true;
            socket.off("data",data);socket.off("end",ended);socket.off("close",ended);socket.off("error",ended);
            if(value)accept(value);else reject(unavailable());
        };
        const ended=()=>finish();
        const data=(chunk:Buffer)=>{
            try{const value=decode(chunk);if(value)finish(value);}catch{finish();}
        };
        socket.on("data",data);socket.once("end",ended);socket.once("close",ended);socket.once("error",ended);
    });
}
export async function startPrivateReadServer(config:LocalPeer,dispatch:(frame:Buffer)=>Promise<Buffer>){
    // Reject stale/existing sockets; never unlink an unverified target.
    try{localPath(config,false);try{lstatSync(config.path);throw unavailable();}catch(e){if((e as NodeJS.ErrnoException).code!=="ENOENT")throw unavailable();}}
    catch{throw unavailable();}
    const endpoint={...config,ca:Buffer.from(config.ca),cert:Buffer.from(config.cert),key:Buffer.from(config.key)};
    const connections=new Set<import("node:net").Socket>();
    let server:tls.Server;
    try{server=tls.createServer({...options(endpoint),requestCert:true,handshakeTimeout:handshakeMs},socket=>{
        socket.on("error",()=>{});
        if(!verified(socket,endpoint)){socket.destroy();return;}
        void (async()=>{
            try{
                const frame=await receiveFrame(socket,readMaxRequest);
                const response=await dispatch(frame);
                if(!socket.destroyed)socket.end(framed(response,readMaxReply));
            }catch{socket.destroy();}
        })();
    });}catch{throw unavailable();}
    server.maxConnections=maxConnections;
    server.on("connection",socket=>{
        connections.add(socket);
        const timer=setTimeout(()=>socket.destroy(),readMaxAge);
        timer.unref();
        socket.once("close",()=>{clearTimeout(timer);connections.delete(socket);});
        socket.on("error",()=>{});
    });
    server.on("tlsClientError",()=>{});
    try{
        await new Promise<void>((accept,reject)=>{
            server.once("error",reject);
            server.listen(endpoint.path,()=>{
                server.removeListener("error",reject);
                try{chmodSync(endpoint.path,0o600);localPath(endpoint,true);accept();}
                catch{reject(unavailable());}
            });
        });
    }catch{
        for(const socket of connections)socket.destroy();
        if(server.listening)await new Promise<void>(accept=>server.close(()=>accept()));
        throw unavailable();
    }
    server.on("error",()=>{for(const socket of connections)socket.destroy();});
    let closing:Promise<void>|undefined;
    return {close:()=>closing??=(async()=>{
        for(const socket of connections)socket.destroy();
        await new Promise<void>(accept=>server.close(()=>accept()));
    })()};
}
export function createPrivateReadClient(config:LocalPeer){
    try{localPath(config,true);}catch{throw unavailable();}
    const endpoint={...config,ca:Buffer.from(config.ca),cert:Buffer.from(config.cert),key:Buffer.from(config.key)};
    return async<O extends ReadRequest["operation"]>(request:ReadRequest&{operation:O})=>{
        let accepted:typeof request,wire:Buffer;
        try{accepted=structuredClone(request);localPath(endpoint,true);wire=framed(encodeControlRead(accepted),readMaxRequest);}
        catch{throw unavailable();}
        const deadline=accepted.sentAt+readMaxAge,remaining=deadline-Date.now();
        if(remaining<=0||remaining>readMaxAge)throw unavailable();
        // Certificate CA validation plus exact leaf pin, independent of UDS
        // host name. No ambient trust store, TCP, address negotiation or retry.
        let socket:TLSSocket;
        try{socket=tls.connect({...options(endpoint),path:endpoint.path,checkServerIdentity:()=>undefined});}
        catch{throw unavailable();}
        socket.on("error",()=>{});
        const timer=setTimeout(()=>socket.destroy(),remaining);
        timer.unref();
        try{
            await new Promise<void>((accept,reject)=>{
                socket.once("secureConnect",()=>verified(socket,endpoint)?accept():reject(unavailable()));
                socket.once("error",reject);socket.once("close",()=>reject(unavailable()));
            });
            if(Date.now()>=deadline)throw unavailable();
            const result=receiveFrame(socket,readMaxReply);
            socket.write(wire);
            return decodeControlRead<O>(await result,accepted);
        }catch{throw unavailable();}
        finally{clearTimeout(timer);socket.destroy();}
    };
}
