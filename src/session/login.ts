import {loginStage} from "./loginDiagnostics.js";
// The existing issuer must qualify a server-side code exchange before this port is registered.
import {createHash,randomBytes} from "node:crypto";
import {readCookie} from "./cookies.js";
import type {Request,Response} from "express";

export interface VerifiedIssuer {
    authorizationEndpoint: string;
    clientId: string;
    // Verify issuer, audience, signature, expiry, nonce and PKCE; resolve an enrolled tenant.
    exchange(input: {code:string; verifier:string; nonce:string; redirectUri:string; state?:string; responseIssuer?:string}):
        Promise<{issuer:string; subject:string; tenantId:string}>;
}

// Allow time for provider MFA, password recovery and explicit identity linking.
// This is a bounded one-use attempt, not the lifetime of an application session.
export const LOGIN_ATTEMPT_TTL_MS = 15 * 60 * 1000;
export const cookieOptions = {httpOnly:true,secure:true,sameSite:"lax" as const,path:"/"};
export function cookie(req: Request,name:string):string {
    return readCookie(req.headers.cookie,name);
}

export function loginFlow(origin:string, issuer?:VerifiedIssuer,operational:()=>boolean=()=>true) {
    const available=()=>{try{return operational()===true;}catch{return false;}};
    const gate=()=>{if(!available())throw Error("unavailable");};
    const random=()=>randomBytes(32).toString("base64url");
    const pending=new Map<string,{state:string;nonce:string;verifier:string;expires:number}>();
    // A consumed attempt remains cancelable while exchange or session issuance is in flight.
    // It counts against the same bounded capacity and cannot be exchanged again.
    const inFlight=new Map<string,{canceled:boolean}>();
    const redirectUri=origin+"/api/v1/auth/callback";
    return {
        begin(res:Response,interactive=false) {
            gate();if(!issuer) throw Error("unavailable");
            const endpoint=new URL(issuer.authorizationEndpoint);
            if(endpoint.protocol!=="https:" || endpoint.username || endpoint.password) throw Error("unavailable");
            for(const [key,login] of pending) if(login.expires<=Date.now()) pending.delete(key);
            if(pending.size+inFlight.size>=1024) throw Error("unavailable");
            const browser=random(),state=random(),nonce=random(),verifier=random();
            pending.set(browser,{state,nonce,verifier,expires:Date.now()+LOGIN_ATTEMPT_TTL_MS});
            endpoint.search=new URLSearchParams({response_type:"code",scope:"openid",client_id:issuer.clientId,
                redirect_uri:redirectUri,state,nonce,code_challenge_method:"S256",
                code_challenge:createHash("sha256").update(verifier).digest("base64url")}).toString();
            if(interactive) endpoint.searchParams.set("prompt","login");
            res.cookie("__Host-ta_login",browser,{...cookieOptions,maxAge:LOGIN_ATTEMPT_TTL_MS}).redirect(303,endpoint.href);
        },
        cancel(req:Request,res:Response) {
            const browser=cookie(req,"__Host-ta_login");
            if(browser){
                pending.delete(browser);
                const active=inFlight.get(browser);
                if(active)active.canceled=true;
            }
            res.clearCookie("__Host-ta_login",cookieOptions);
        },
        async finish(req:Request,res:Response,complete:(identity:Awaited<ReturnType<VerifiedIssuer["exchange"]>>,current:()=>boolean)=>Promise<void>) {
            gate();if(!issuer) throw Error("unavailable");
            const browser=cookie(req,"__Host-ta_login"), login=pending.get(browser);
            const {code,state,iss}=req.query;
            const now=Date.now();
            loginStage(!browser?"login_cookie_missing":!login?"pending_missing":
                login.expires<=now?"pending_expired":state!==login.state?"state_mismatch":"authorization_response_invalid");
            // A stale callback (e.g. another tab or an earlier retry) must
            // not consume or clear the browser's different, current attempt.
            // An unbound failure cannot safely identify which cookie to clear.
            if(!login)throw Error("invalid_login");
            if(login.expires<=now){
                pending.delete(browser);
                if(state===login.state)res.clearCookie("__Host-ta_login",cookieOptions);
                throw Error("invalid_login");
            }
            if(state!==login.state)throw Error("invalid_login");
            // Exact browser/state match: consume synchronously before any
            // asynchronous exchange. Even a malformed or failed response is
            // terminal for this specific attempt; replay cannot issue a session.
            pending.delete(browser);
            res.clearCookie("__Host-ta_login",cookieOptions);
            if(iss!==undefined&&typeof iss!=="string")throw Error("invalid_login");
            if(typeof code!=="string" || !code || code.length>4096)throw Error("invalid_login");
            const active={canceled:false};
            inFlight.set(browser,active);
            const current=()=>available()&&!active.canceled&&inFlight.get(browser)===active;
            try {
                let identity:Awaited<ReturnType<VerifiedIssuer["exchange"]>>;
                try {identity=await issuer.exchange({code,nonce:login.nonce,verifier:login.verifier,redirectUri,state:login.state,...(typeof iss==="string"?{responseIssuer:iss}:{})});}
                catch {throw Error(available()?"invalid_login":"unavailable");}
                gate();if(!current())throw Error("invalid_login");
                await complete(identity,current);
            }finally{inFlight.delete(browser);}
        }
    };
}
