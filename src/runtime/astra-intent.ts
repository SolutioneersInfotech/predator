import {boundedText} from "../marketData/public/http.js";

const topics=["portfolio","bots","running","attention","orders","archive","reconcile","margin","exposure","activity","connect","help"] as const;
export type Topic=typeof topics[number]|"blocked"|"technical";
export type Question={question:string;mode:"paper"|"testnet"|"guide";provider?:string;accountId?:string;previous?:Topic;symbol?:string;useAI?:boolean;research?:boolean;frames?:string[]};
export function localIntent({question,previous,research}:Question):Topic{
    const q=question.toLowerCase();
    if(/\b(password|otp|secret|token|api[ _-]?key|bearer|private key|passphrase)\b/.test(q))return "blocked";
    const asking=/^(?:how (?:do|can|to)|why|what|which|explain|when|show|list|are|is|tell)\b/.test(q);
    if(!asking&&/\b(buy|sell|place|submit|open(?! positions?\b)|create|start|stop|restart|cancel|liquidate|withdraw|transfer|delete|archive|resume|pause|close|change|execute|flatten|disable|enable|trade)\b/.test(q))return "blocked";
    if(/\b(should i (buy|sell|trade)|guaranteed returns?|predict|price prediction)\b/.test(q))return "blocked";
    if(research&&(/\b(technical|analyse|analyze|timeframes?|bullish|bearish|sentiment)\b/.test(q)||
        (previous==="technical"&&/^(and |what about |how about |same for |again\b|\d+[mhd]\b)/.test(q)&&!/\b(bots?|positions?|margin|orders?|portfolio|pnl|balance)\b/.test(q))))return "technical";
    if(/\b(connect|link|setup|onboarding|integrate|broker setup|reauthorize)\b/.test(q))return "connect";
    if(/\b(archive|archived|archival|retire|retirement)\b/.test(q))return "archive";
    if(/\b(reconcil\w*|quarantin\w*|mismatch)\b/.test(q))return "reconcile";
    if(/\b(orders?|reject\w*|fills?|fail\w*)\b/.test(q))return "orders";
    if(/\b(attention|problems?|wrong|trouble|issues?|stuck|warnings?|stopped|paused)\b/.test(q))return "attention";
    if(/\b(losing|profitable|performance|performing|pnl|p&l|profits?|losses?|fees?|commissions?)\b/.test(q))return "portfolio";
    if(/\b(running|active bots?)\b/.test(q))return "running";
    if(/\b(activity|happened|overnight|events?|history|since|changed)\b/.test(q))return "activity";
    if(/\b(margin|balance\w*|wallet\w*|funds?|available capital)\b/.test(q))return "margin";
    if(/\b(risks?|exposed|exposure|positions?|inventory|contracts?)\b/.test(q))return "exposure";
    if(/\b(portfolio|p\s*&?\s*l|pnl|profits?|performance|perform\w*|loss\w*|gains?|returns?)\b/.test(q))return "portfolio";
    if(/\b(compare|comparison|rank)\b.*\b(bots?|strategies)\b/.test(q))return "portfolio";
    if(/\bbots?\b/.test(q))return "bots";
    if(previous&&previous!=="technical"&&/^(?:and |what about |how about |same for |show (?:me )?more|again\b)/.test(q))return previous;
    return "help";
}

// No user text, financial evidence, identifiers, or history in the model payload.
// Only fixed dictionary entries can cross this boundary, in dictionary order.
const vocabulary="money value tied locked free cash equity utilization usage used allocated holding holdings short long leverage allocation open outstanding pending accepted denied executed transaction execution failed working losing profitable earned made doing trouble needs review status disabled eligible remove setup integrate account broker bot robots automation strategy strategies yesterday recent updates report".split(" ");
export interface IntentProvider {classify(words:readonly string[]):Promise<Topic>}
export function gemini(env:NodeJS.ProcessEnv,request:typeof fetch):IntentProvider|undefined{
    const model=env.TA_ASTRA_MODEL,key=env.TA_ASTRA_GEMINI_KEY;
    if(!model||!/^gemini-[a-z0-9.-]{1,64}$/.test(model)||!key)return;
    return {async classify(words){
        const result=await request("https://generativelanguage.googleapis.com/v1beta/models/"+model+":generateContent",{
            method:"POST",redirect:"error",signal:AbortSignal.timeout(3500),
            headers:{"Content-Type":"application/json","x-goog-api-key":key},
            body:JSON.stringify({contents:[{parts:[{text:"Classify trading dashboard keywords into one read-only topic. Use help if unclear. "+
                "margin includes available cash. exposure includes holdings. portfolio includes earnings. Keywords "+words.join(" ")}]}],
                generationConfig:{temperature:0,maxOutputTokens:128,responseMimeType:"text/x.enum",responseSchema:{type:"STRING",enum:topics}}})
        });
        if(!result.ok)throw Error("provider_unavailable");
        const response=JSON.parse(await boundedText(result,16384,"astra"));
        const topic=response?.candidates?.[0]?.content?.parts?.[0]?.text;
        if(!topics.includes(topic))throw Error("invalid_topic");
        return topic;
    }};
}
type Allow=(key:string[],limit:number,window:number)=>Promise<boolean>;
export async function routeQuestion(q:Question,tenant:string,env:NodeJS.ProcessEnv,allow:Allow,provider?:IntentProvider){
    const topic=localIntent(q);
    if(topic!=="help"||!q.useAI)return {topic,routing:"local"};
    const words=new Set(q.question.toLowerCase().match(/[a-z]+/g));
    const matches=vocabulary.filter(word=>words.has(word));
    const budget=Number(env.TA_ASTRA_AI_PER_HOUR??0);
    if(provider&&matches.length&&env.TA_ASTRA_AI_TENANTS?.split(",").includes(tenant)&&Number.isSafeInteger(budget)&&budget>0&&budget<=60){
        try{
            if(await allow(["ai",tenant],budget,3600000)&&await allow(["ai"],budget,3600000)){
                const result=await provider.classify(matches);
                if(result!=="technical"&&result!=="blocked"&&topics.includes(result))return {topic:result,routing:"gemini"};
            }
        }catch{/* An unavailable processor or quota cannot authorize a private read. */}
    }
    return {topic,routing:"unavailable"};
}
