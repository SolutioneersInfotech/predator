import {createHmac,randomBytes,timingSafeEqual} from "node:crypto";

export function demoCursors() {
    const key=randomBytes(32);
    const mac=(encoded:string,binding:string)=>createHmac("sha256",key).update(binding).update(".").update(encoded).digest();
    return {
        issue(value:string,binding:string) {
            const encoded=Buffer.from(JSON.stringify([Date.now()+300_000,value])).toString("base64url");
            return encoded+"."+mac(encoded,binding).toString("base64url");
        },
        read(token:unknown,binding:string) {
            if(typeof token!=="string"||!/^[-\w]{1,220}\.[-\w]{43}$/.test(token)) return null;
            const [encoded,signature]=token.split(".") as [string,string];
            const received=Buffer.from(signature,"base64url"),expected=mac(encoded,binding);
            if(received.length!==expected.length||!timingSafeEqual(received,expected)) return null;
            const [expiry,value]=JSON.parse(Buffer.from(encoded,"base64url").toString("utf8")) as [number,string];
            return expiry>Date.now()?value:null;
        }
    };
}
