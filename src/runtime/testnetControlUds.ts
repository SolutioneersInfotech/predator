// Staged private read transport only; no production listener or caller.
// Fixed UDS endpoint and independently pinned mutual TLS identities.
import tls,{type TLSSocket} from "node:tls";
import {lstatSync,realpathSync,chmodSync,type Stats} from "node:fs";
import {basename,dirname,isAbsolute,resolve} from "node:path";
import {observeCrossUidCustody,sameCrossUidAncestors,sameCrossUidSocket,type CrossUidCustody,type CrossUidSocketName,type CustodySnapshot} from "./testnetCrossUidPath.js";
import {readMaxRequest,readMaxReply,readMaxAge,readProtocol,encodeControlRead,decodeControlRead,type ReadRequest} from "./testnetControlReadV2.js";

import {commandProtocol,encodeCommand,decodeCommandReply,type CommandRequest,type CommandReply,type createCommandDispatcher} from "./testnetControlCommand.js";
import {retirementProtocol,retirementMaxAge,encodeRetirement,decodeRetirementReply,type RetirementRequest,type RetirementReply,type createRetirementDispatcher} from "./testnetControlRetirement.js";

import {refreshProtocol,refreshMaxAge,encodeRefresh,decodeRefreshReply,type RefreshRequest,type RefreshReply,type createRefreshDispatcher} from "./testnetControlRefresh.js";

import {admissionProtocol,admissionMaxAge,encodeAdmission,decodeAdmissionReply,type AdmissionRequest,type AdmissionReply,type createAdmissionDispatcher} from "./testnetControlAdmission.js";
import {disconnectProtocol,disconnectMaxAge,encodeDisconnect,decodeDisconnectReply,type DisconnectRequest,type DisconnectReply,type createDisconnectDispatcher} from "./testnetControlDisconnect.js";
import {enrollProtocol,enrollMaxAge,encodeEnroll,decodeEnrollReply,type EnrollRequest,type EnrollReply,type createEnrollDispatcher} from "./testnetControlEnroll.js";
import {revealProtocol,revealMaxAge,encodeReveal,decodeRevealReply,type RevealRequest,type RevealReply,type createRevealDispatcher} from "./testnetControlReveal.js";

type LocalPeer={path:string;ownerUid:number;ca:Buffer;cert:Buffer;key:Buffer;peerFingerprint256:string;crossUidCustody?:CrossUidCustody};
const pins=/^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/;
const unavailable=()=>Error("testnet_control_unavailable");
const maxConnections=8,handshakeMs=3000;
type PathPhase="directory"|"bound"|"ready";
// Same-UID fixture trust only. Every ancestor is owned by root or the
// configured effective UID, non-writable by other UIDs; the sole exception
// is root-owned sticky /tmp with a directly owned 0700 child. No external
// owner, group-writable ancestor, symlink or privileged chmod indirection.
export function validatePrivateReadPath(config:Pick<LocalPeer,"path"|"ownerUid"|"peerFingerprint256">,phase:PathPhase):Stats|undefined{
    try{
        const path=config.path,dir=dirname(path),uid=process.geteuid?.();
        if(!isAbsolute(path)||resolve(path)!==path||Buffer.byteLength(path)>100||!pins.test(config.peerFingerprint256)||
           !Number.isSafeInteger(config.ownerUid)||config.ownerUid<0||uid!==config.ownerUid||
           !["directory","bound","ready"].includes(phase)||realpathSync(dir)!==dir)throw unavailable();
        let child:Stats|undefined;
        for(let current=dir;;current=dirname(current)){
            const item=lstatSync(current);
            if(!item.isDirectory()||(item.uid!==0&&item.uid!==uid))throw unavailable();
            if(current===dir&&(item.uid!==uid||(item.mode&0o7777)!==0o700))throw unavailable();
            const stickyFixture=current==="/tmp"&&item.uid===0&&(item.mode&0o1000)!==0&&
              child?.uid===uid&&(child.mode&0o7777)===0o700;
            if((item.mode&0o022)!==0&&!stickyFixture)throw unavailable();
            if(current===dirname(current))break;
            child=item;
        }
        if(phase==="directory")return undefined;
        const file=lstatSync(path);
        if(!file.isSocket()||file.uid!==uid||phase==="ready"&&(file.mode&0o7777)!==0o600)throw unavailable();
        return file;
    }catch{throw unavailable();}
}
function sameSocket(a:Stats|undefined,b:Stats|undefined){
    return !!a&&!!b&&a.dev===b.dev&&a.ino===b.ino;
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
type Dispatch=(frame:Buffer,signal?:AbortSignal)=>Promise<Buffer>;
function crossPath(config:LocalPeer,role:"kernel"|"api",name:CrossUidSocketName,phase:PathPhase):CustodySnapshot{
    if(!config.crossUidCustody||config.ownerUid!==config.crossUidCustody.kernelUid)throw unavailable();
    return observeCrossUidCustody(config.crossUidCustody,role,config.path,name,config.peerFingerprint256,phase);
}
function endpointCopy(config:LocalPeer):LocalPeer{
    return {...config,...(Object.hasOwn(config,"crossUidCustody")?{crossUidCustody:structuredClone(config.crossUidCustody)}:{}),ca:Buffer.from(config.ca),cert:Buffer.from(config.cert),key:Buffer.from(config.key)};
}
// Explicit split property presence, including malformed values, never falls back.
const split=(config:LocalPeer)=>Object.hasOwn(config,"crossUidCustody");
async function startPrivateServer(config:LocalPeer,dispatch:Dispatch,name:CrossUidSocketName,lifetime=readMaxAge,connectionsLimit=maxConnections){
    // Reject stale/existing sockets; never unlink an unverified target.
    let crossDirectory:CustodySnapshot|undefined,crossBound:CustodySnapshot|undefined,endpoint:LocalPeer;
    try{endpoint=endpointCopy(config);
        if(split(endpoint))crossDirectory=crossPath(endpoint,"kernel",name,"directory");
        else{validatePrivateReadPath(endpoint,"directory");try{lstatSync(endpoint.path);throw unavailable();}catch(e){if((e as NodeJS.ErrnoException).code!=="ENOENT")throw unavailable();}}
    }catch{throw unavailable();}
    const requireBound=()=>{if(split(endpoint)&&(!crossBound||!sameCrossUidSocket(crossBound,crossPath(endpoint,"kernel",name,"ready"))))throw unavailable();};
    const connections=new Set<import("node:net").Socket>();
    let server:tls.Server;
    try{server=tls.createServer({...options(endpoint),requestCert:true,handshakeTimeout:handshakeMs},socket=>{
        socket.on("error",()=>{});
        try{if(!verified(socket,endpoint))throw unavailable();requireBound();}catch{socket.destroy();return;}
        const disconnected=new AbortController();
        socket.once("close",()=>disconnected.abort());
        socket.once("end",()=>disconnected.abort());
        socket.once("error",()=>disconnected.abort());
        void (async()=>{
            try{
                const frame=await receiveFrame(socket,readMaxRequest);
                requireBound();
                const response=await dispatch(frame,disconnected.signal);
                requireBound();
                if(!socket.destroyed)socket.end(framed(response,readMaxReply));
            }catch{socket.destroy();}
        })();
    });}catch{throw unavailable();}
    server.maxConnections=connectionsLimit;
    server.on("connection",socket=>{
        connections.add(socket);
        const timer=setTimeout(()=>socket.destroy(),lifetime);
        timer.unref();
        socket.once("close",()=>{clearTimeout(timer);connections.delete(socket);});
        socket.on("error",()=>{});
    });
    server.on("tlsClientError",()=>{});
    let bound:Stats|undefined;
    try{
        await new Promise<void>((accept,reject)=>{
            server.once("error",reject);
            server.listen(endpoint.path,()=>{
                server.removeListener("error",reject);
                try{
                    // Check exact type/owner/ancestry before touching mode.
                    // The trusted same-UID directory excludes other UIDs.
                    if(split(endpoint)){
                        const observed=crossPath(endpoint,"kernel",name,"bound");
                        if(!crossDirectory||!sameCrossUidAncestors(crossDirectory,observed))throw unavailable();
                        chmodSync(endpoint.path,0o660);
                        const ready=crossPath(endpoint,"kernel",name,"ready");
                        if(!sameCrossUidSocket(observed,ready))throw unavailable();crossBound=ready;
                    }else{bound=validatePrivateReadPath(endpoint,"bound");chmodSync(endpoint.path,0o600);if(!sameSocket(bound,validatePrivateReadPath(endpoint,"ready")))throw unavailable();}
                    accept();
                }catch{reject(unavailable());}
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
        let certain=false;
        try{if(split(endpoint)){requireBound();certain=true;}else certain=sameSocket(bound,validatePrivateReadPath(endpoint,"ready"));}catch{/* refuse uncertainty */}
        for(const socket of connections)socket.destroy();
        // Never chmod or manually unlink a discovered/replacement path.
        // Node owns cleanup of the bound listener; same-UID/root path
        // mutation is outside this fixture trust boundary.
        await new Promise<void>(accept=>server.close(()=>accept()));
        if(!certain)throw unavailable();
    })()};
}
// Fixed protocol admission at the socket boundary, independent of the
// structurally similar injected dispatcher. A mispaired dispatcher cannot see
// a frame for the other capability; no client-selected protocol negotiation.
function bindPrivateProtocol(expected:typeof readProtocol|typeof commandProtocol|typeof retirementProtocol|typeof refreshProtocol|typeof admissionProtocol|typeof revealProtocol|typeof enrollProtocol|typeof disconnectProtocol,dispatch:Dispatch){
    return async(frame:Buffer,signal?:AbortSignal)=>{
        try{
            if(!Buffer.isBuffer(frame)||frame.length<2||frame.length>readMaxRequest)throw unavailable();
            const text=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(frame),v:unknown=JSON.parse(text);
            if(!v||typeof v!=="object"||Array.isArray(v)||JSON.stringify(v)!==text||
               (v as {protocol?:unknown}).protocol!==expected)throw unavailable();
        }catch{
            return Buffer.from(JSON.stringify({protocol:expected,...(expected===commandProtocol?{operation:"bot-lifecycle"}:expected===retirementProtocol?{operation:"retirement",action:null}:expected===refreshProtocol?{operation:"broker-refresh"}:expected===admissionProtocol?{operation:"bot-admission"}:expected===revealProtocol?{operation:"broker-reveal"}:expected===enrollProtocol?{operation:"broker-enroll"}:expected===disconnectProtocol?{operation:"broker-disconnect"}:{}),
                requestId:null,ok:false,code:"invalid_request"}),"utf8");
        }
        return dispatch(frame,signal);
    };
}
export function bindPrivateReadProtocol(dispatch:(frame:Buffer)=>Promise<Buffer>){return bindPrivateProtocol(readProtocol,dispatch);}
export function bindPrivateCommandProtocol(dispatch:ReturnType<typeof createCommandDispatcher>){return bindPrivateProtocol(commandProtocol,dispatch);}
export function bindPrivateRetirementProtocol(dispatch:ReturnType<typeof createRetirementDispatcher>){return bindPrivateProtocol(retirementProtocol,dispatch);}
export function startPrivateReadServer(config:LocalPeer,dispatch:(frame:Buffer)=>Promise<Buffer>){
    if(["command.sock","retirement.sock","refresh.sock","admission.sock","reveal.sock","enroll.sock","disconnect.sock"].includes(basename(config.path)))return Promise.reject(unavailable());
    return startPrivateServer(config,bindPrivateReadProtocol(dispatch),"control.sock");
}
export function startPrivateCommandServer(config:LocalPeer,dispatch:ReturnType<typeof createCommandDispatcher>){
    if(basename(config.path)!=="command.sock")return Promise.reject(unavailable());
    return startPrivateServer(config,bindPrivateCommandProtocol(dispatch),"command.sock");
}
export function startPrivateRetirementServer(config:LocalPeer,dispatch:ReturnType<typeof createRetirementDispatcher>){
    if(basename(config.path)!=="retirement.sock")return Promise.reject(unavailable());
    return startPrivateServer(config,bindPrivateRetirementProtocol(dispatch),"retirement.sock",retirementMaxAge,4);
}
function privateClient(config:LocalPeer,name:CrossUidSocketName,lifetime=readMaxAge){
    let endpoint:LocalPeer;try{endpoint=endpointCopy(config);if(split(endpoint))crossPath(endpoint,"api",name,"ready");else validatePrivateReadPath(endpoint,"ready");}catch{throw unavailable();}
    return async<R extends {sentAt:number},T>(request:R,encode:(request:R)=>Buffer,decode:(frame:Buffer,request:R)=>T,command=false):Promise<T>=>{
        let accepted:R,wire:Buffer,before:CustodySnapshot|undefined;
        try{accepted=structuredClone(request);if(split(endpoint))before=crossPath(endpoint,"api",name,"ready");else validatePrivateReadPath(endpoint,"ready");wire=framed(encode(accepted),readMaxRequest);}
        catch{throw unavailable();}
        const deadline=accepted.sentAt+lifetime,remaining=deadline-Date.now();
        if(remaining<=0||remaining>lifetime)throw unavailable();
        // Certificate CA validation plus exact leaf pin, independent of UDS
        // host name. No ambient trust store, TCP, address negotiation or retry.
        let socket:TLSSocket;
        try{socket=tls.connect({...options(endpoint),path:endpoint.path,checkServerIdentity:()=>undefined});}
        catch{throw unavailable();}
        socket.on("error",()=>{});
        const timer=setTimeout(()=>socket.destroy(),remaining);
        timer.unref();
        let sent=false;
        try{
            await new Promise<void>((accept,reject)=>{
                socket.once("secureConnect",()=>verified(socket,endpoint)?accept():reject(unavailable()));
                socket.once("error",reject);socket.once("close",()=>reject(unavailable()));
            });
            if(Date.now()>=deadline||split(endpoint)&&(!before||!sameCrossUidSocket(before,crossPath(endpoint,"api",name,"ready"))))throw unavailable();
            const result=receiveFrame(socket,readMaxReply);
            sent=true;
            socket.write(wire);
            const reply=await result;
            if(split(endpoint)&&(!before||!sameCrossUidSocket(before,crossPath(endpoint,"api",name,"ready"))))throw unavailable();
            return decode(reply,accepted);
        }catch{throw command&&sent?Error("testnet_command_outcome_unknown"):unavailable();}
        finally{clearTimeout(timer);socket.destroy();}
    };
}

export function createPrivateReadClient(config:LocalPeer){
    if(["command.sock","retirement.sock","refresh.sock","admission.sock","reveal.sock","enroll.sock","disconnect.sock"].includes(basename(config.path)))throw unavailable();
    const call=privateClient(config,"control.sock");
    return <O extends ReadRequest["operation"]>(request:ReadRequest&{operation:O})=>
      call(request,(input:typeof request)=>encodeControlRead(input),(reply,expected)=>decodeControlRead<O>(reply,expected));
}
export function createPrivateCommandClient(config:LocalPeer){
    if(basename(config.path)!=="command.sock")throw unavailable();
    const call=privateClient(config,"command.sock");
    return (request:CommandRequest):Promise<CommandReply>=>call(request,encodeCommand,decodeCommandReply,true);
}

export function createPrivateRetirementClient(config:LocalPeer){
    if(basename(config.path)!=="retirement.sock")throw unavailable();
    const call=privateClient(config,"retirement.sock",retirementMaxAge);
    return (request:RetirementRequest):Promise<RetirementReply>=>call(request,encodeRetirement,decodeRetirementReply,true);
}

export function bindPrivateRefreshProtocol(dispatch:ReturnType<typeof createRefreshDispatcher>){return bindPrivateProtocol(refreshProtocol,dispatch);}
export function startPrivateRefreshServer(config:LocalPeer,dispatch:ReturnType<typeof createRefreshDispatcher>){
    if(basename(config.path)!=="refresh.sock")return Promise.reject(unavailable());
    return startPrivateServer(config,bindPrivateRefreshProtocol(dispatch),"refresh.sock",refreshMaxAge,4);
}
export function createPrivateRefreshClient(config:LocalPeer){
    if(basename(config.path)!=="refresh.sock")throw unavailable();
    const call=privateClient(config,"refresh.sock",refreshMaxAge);
    return (request:RefreshRequest):Promise<RefreshReply>=>call(request,encodeRefresh,decodeRefreshReply,true);
}

export function bindPrivateAdmissionProtocol(dispatch:ReturnType<typeof createAdmissionDispatcher>){return bindPrivateProtocol(admissionProtocol,dispatch);}
export function startPrivateAdmissionServer(config:LocalPeer,dispatch:ReturnType<typeof createAdmissionDispatcher>){
    if(basename(config.path)!=="admission.sock")return Promise.reject(unavailable());
    return startPrivateServer(config,bindPrivateAdmissionProtocol(dispatch),"admission.sock",admissionMaxAge,4);
}
export function createPrivateAdmissionClient(config:LocalPeer){
    if(basename(config.path)!=="admission.sock")throw unavailable();
    const call=privateClient(config,"admission.sock",admissionMaxAge);
    return (request:AdmissionRequest):Promise<AdmissionReply>=>call(request,encodeAdmission,decodeAdmissionReply,true);
}

export function bindPrivateRevealProtocol(dispatch:ReturnType<typeof createRevealDispatcher>){return bindPrivateProtocol(revealProtocol,dispatch);}
export function startPrivateRevealServer(config:LocalPeer,dispatch:ReturnType<typeof createRevealDispatcher>){
    if(basename(config.path)!=="reveal.sock")return Promise.reject(unavailable());
    return startPrivateServer(config,bindPrivateRevealProtocol(dispatch),"reveal.sock",revealMaxAge,4);
}
export function createPrivateRevealClient(config:LocalPeer){
    if(basename(config.path)!=="reveal.sock")throw unavailable();
    const call=privateClient(config,"reveal.sock",revealMaxAge);
    return (request:RevealRequest):Promise<RevealReply>=>call(request,encodeReveal,decodeRevealReply);
}

export function bindPrivateEnrollProtocol(dispatch:ReturnType<typeof createEnrollDispatcher>){return bindPrivateProtocol(enrollProtocol,dispatch);}
export function startPrivateEnrollServer(config:LocalPeer,dispatch:ReturnType<typeof createEnrollDispatcher>){
    if(basename(config.path)!=="enroll.sock")return Promise.reject(unavailable());
    return startPrivateServer(config,bindPrivateEnrollProtocol(dispatch),"enroll.sock",enrollMaxAge,4);
}
export function createPrivateEnrollClient(config:LocalPeer){
    if(basename(config.path)!=="enroll.sock")throw unavailable();
    const call=privateClient(config,"enroll.sock",enrollMaxAge);
    return (request:EnrollRequest):Promise<EnrollReply>=>call(request,encodeEnroll,decodeEnrollReply,true);
}

export function bindPrivateDisconnectProtocol(dispatch:ReturnType<typeof createDisconnectDispatcher>){return bindPrivateProtocol(disconnectProtocol,dispatch);}
export function startPrivateDisconnectServer(config:LocalPeer,dispatch:ReturnType<typeof createDisconnectDispatcher>){
    if(basename(config.path)!=="disconnect.sock")return Promise.reject(unavailable());
    return startPrivateServer(config,bindPrivateDisconnectProtocol(dispatch),"disconnect.sock",disconnectMaxAge,4);
}
export function createPrivateDisconnectClient(config:LocalPeer){
    if(basename(config.path)!=="disconnect.sock")throw unavailable();
    const call=privateClient(config,"disconnect.sock",disconnectMaxAge);
    return (request:DisconnectRequest):Promise<DisconnectReply>=>call(request,encodeDisconnect,decodeDisconnectReply,true);
}

// Startup/readiness-only pinned TLS transport probe. A TLS 1.3 client-side
// handshake cannot establish application acceptance of the client identity.
// No frame is ever sent, no
// session token, application request or provider operation is introduced.
// Socket custody is checked both before and after the authenticated handshake.
export async function probeSplitPrivatePeer(config:LocalPeer,name:CrossUidSocketName):Promise<void>{
    let endpoint:LocalPeer,before:CustodySnapshot;
    try{endpoint=endpointCopy(config);if(!split(endpoint))throw unavailable();before=crossPath(endpoint,"api",name,"ready");}
    catch{throw unavailable();}
    let socket:TLSSocket|undefined;
    let timer:ReturnType<typeof setTimeout>|undefined;
    try{
        socket=tls.connect({...options(endpoint),path:endpoint.path,checkServerIdentity:()=>undefined});
        const connection=socket;
        await new Promise<void>((accept,reject)=>{
            timer=setTimeout(()=>reject(unavailable()),handshakeMs);
            timer.unref();
            connection.on("error",()=>reject(unavailable()));
            connection.once("close",()=>reject(unavailable()));
            connection.once("secureConnect",()=>verified(connection,endpoint)?accept():reject(unavailable()));
        });
        if(!sameCrossUidSocket(before,crossPath(endpoint,"api",name,"ready")))throw unavailable();
    }catch{throw unavailable();}
    finally{if(timer)clearTimeout(timer);socket?.destroy();}
}
