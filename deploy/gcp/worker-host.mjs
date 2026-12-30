// Installed by root, runs as tradeastra under the existing worker unit.
// The only release selector is the root-owned current symlink. No IPC payload
// can specify an executable, environment, command, or credential.
import {fork} from "node:child_process";
import {realpathSync} from "node:fs";
import {dirname,basename,join} from "node:path";
import {pathToFileURL} from "node:url";

export function supervise(base,timeout=60000){
    const current=()=>{
        const path=realpathSync(join(base,"current"));
        if(dirname(path)!==base||!/^[a-f0-9]{40}$/.test(basename(path)))throw Error("invalid release");
        return path;
    };
    let owner,candidate,retiring,timer,stopping=false;
    function fail(){
        // systemd's control-group kill and restart policy covers the whole
        // generation. Never promote on a timeout or an abnormal exit.
        process.exit(1);
    }
    function acquire(child){
        if(owner||retiring||candidate!==child||child.release!==current())return fail();
        owner=child;
        candidate=undefined;
        clearTimeout(timer);
        timer=setTimeout(fail,timeout);
        child.send("acquire");
    }
    function prepare(){
        if(stopping||candidate||retiring||owner&&!owner.ready)return;
        const release=current();
        if(owner?.release===release)return;
        const child=fork(join(release,"dist/runtime/worker.js"),[],{
            cwd:release,execArgv:["--max-old-space-size=160"],env:{...process.env,TA_WORKER_HOST:"1"}
        });
        child.release=release;
        candidate=child;
        timer=setTimeout(()=>{
            if(owner?.ready&&candidate===child&&!retiring)child.kill("SIGKILL");
            else fail();
        },timeout);
        child.on("error",fail);
        child.on("message",message=>{
            if(stopping)return;
            if(message==="prepared"&&candidate===child&&!retiring){
                if(release!==current()){child.kill();return;}
                if(!owner)return acquire(child);
                // Do not force termination of an in-flight write on a
                // deadline. The activator times out with admission closed.
                clearTimeout(timer);
                retiring=owner;
                // Stop scheduling, finish in-flight work and close pools. The
                // successor waits for physical process exit, not an ack.
                retiring.kill("SIGTERM");
            }else if(message==="ready"&&owner===child&&!child.ready){
                clearTimeout(timer);
                child.ready=true;
                process.chdir(release);
                console.info("tradeastra_worker_owner",basename(release),child.pid);
            }else fail();
        });
        child.on("exit",(code,signal)=>{
            if(stopping)return;
            if(child===candidate&&owner?.ready&&!retiring){
                clearTimeout(timer);
                candidate=undefined;
                console.error("tradeastra_standby_failed");
                return;
            }
            if(child!==retiring||code!==0||signal||!candidate)return fail();
            owner=retiring=undefined;
            acquire(candidate);
        });
    }
    process.on("SIGUSR2",prepare);
    process.once("SIGTERM",()=>{
        stopping=true;
        clearTimeout(timer);
        candidate?.kill();
        if(!retiring)owner?.kill();
    });
    prepare();
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)supervise("/opt/tradeastra");
