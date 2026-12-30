import type {Identity} from "./news-providers.js";

export type GroundedDisplay={
    mode?:"native";
    text:string;
    suggestionsHtml:string;
    supports:{start:number;end:number;indices:number[]}[];
    citations:{title:string;url:string;publisher:string;publishedAt:string|null}[];
};

// Fixed diagnostic categories only: never include provider text, URL, asset,
// citation content, request data or exception messages in telemetry.
export const groundingFailureReasons=[
    "candidate_incomplete","candidate_parts","answer_invalid","answer_scope_mismatch",
    "suggestions_missing","suggestions_unsupported","search_queries_missing","chunks_missing","chunks_limit",
    "supports_missing","supports_limit","support_shape","segment_mismatch","support_index",
    "coverage_incomplete","unreferenced_chunk","citation_metadata","citation_url",
    "citation_redirect","publication_evidence","citation_title_mismatch"
] as const;
export type GroundingFailureReason=typeof groundingFailureReasons[number];

// Recognize a restricted widget shape, never rewrite or "sanitize" Google's markup.
// The consumer must still isolate the untrusted document with CSP and no scripts.
function supportedWidget(html:string){
    if(!html.trim()||html.length>65536)return false;
    const stack:string[]=[];
    let links=0,offset=0;
    const attr=/\s+([a-zA-Z-]+)\s*=\s*(?:"([^"<>]*)"|'([^'<>]*)')/y;
    for(const token of html.matchAll(/<([^<>]*)>/g)){
        if(html.slice(offset,token.index).includes("<"))return false;
        offset=token.index!+token[0].length;
        const tag=token[1]!;
        if(tag.startsWith("/")){
            if(!stack.length||tag.slice(1).trim()!==stack.pop())return false;
            continue;
        }
        const name=/^(div|span|a|style|svg|path|g|circle|rect)(?=\s|$|\/)/.exec(tag)?.[1];
        if(!name||stack.length>32||stack.at(-1)==="style")return false;
        const seen=new Set<string>();
        let pos=name.length;
        while(pos<tag.length){
            attr.lastIndex=pos;
            const m=attr.exec(tag);
            if(!m)break;
            pos=attr.lastIndex;
            const key=m[1]!,value=m[2]??m[3]!;
            if(seen.has(key))return false;
            seen.add(key);
            if(key==="href"){
                if(name!=="a"||!/^https:\/\/(?:www\.google\.com\/search\?q=|vertexaisearch\.cloud\.google\.com\/grounding-api-redirect\/)[^\s\\]+$/.test(value))return false;
                links++;
            }else if(key==="target"){
                if(value!=="_blank")return false;
            }else if(!/^(class|id|role|aria-label|aria-hidden|rel|dir|lang|xmlns|width|height|viewBox|d|fill|fill-rule|clip-rule|stroke|stroke-width|cx|cy|r|x|y|rx|ry|transform|focusable)$/.test(key)||
                /url\s*\(|\\|&#/i.test(value))return false;
        }
        if(name==="a"&&!seen.has("href"))return false;
        const rest=tag.slice(pos).trim();
        if(!rest)stack.push(name);
        else if(rest!=="/"||!["path","rect","circle"].includes(name))return false;
    }
    return links>0&&!stack.length&&!html.slice(offset).includes("<")&&
        !/url\s*\(|@import|image-set\s*\(|\\|\/\*/i.test(html.replace(/\/\*[^*]*\*\//g,""));
}

// The date must be independently present in publisher evidence. A supported
// model sentence is still generated text, not a publisher's publication time.
export function verifyDisplay(candidate:any,asset:Identity,records:unknown[],native=false,
    onReject?:(reason:GroundingFailureReason)=>void):GroundedDisplay|undefined{
    const reject=(reason:GroundingFailureReason)=>{
        onReject?.(reason);
        return undefined;
    };
    const meta=candidate?.groundingMetadata;
    const parts=candidate?.content?.parts;
    const text=parts?.[0]?.text;
    const suggestionsHtml=meta?.searchEntryPoint?.renderedContent;
    // Preserve the original predicates and their evaluation order. Only the
    // reason for withholding a display changes internally, never acceptance.
    if(candidate?.finishReason!=="STOP")return reject("candidate_incomplete");
    if(!Array.isArray(parts)||parts.length!==1||parts[0].thought)return reject("candidate_parts");
    if(typeof text!=="string"||!text.trim()||text.length>5000)return reject("answer_invalid");
    if(!mentions(text,asset.name))return reject("answer_scope_mismatch");
    if(typeof suggestionsHtml!=="string")return reject("suggestions_missing");
    if(!supportedWidget(suggestionsHtml))return reject("suggestions_unsupported");
    if(!Array.isArray(meta.webSearchQueries)||!meta.webSearchQueries.some((q:unknown)=>typeof q==="string"&&q.trim()))
        return reject("search_queries_missing");
    if(!Array.isArray(meta.groundingChunks)||!meta.groundingChunks.length)return reject("chunks_missing");
    if(meta.groundingChunks.length>5)return reject("chunks_limit");
    if(!Array.isArray(meta.groundingSupports)||!meta.groundingSupports.length)return reject("supports_missing");
    if(meta.groundingSupports.length>40)return reject("supports_limit");
    const bytes=Buffer.from(text);
    const spans:GroundedDisplay["supports"]=[];
    const used=new Set<number>();
    for(const support of meta.groundingSupports){
        const seg=support?.segment,indices=support?.groundingChunkIndices;
        if(!seg||(seg.partIndex??0)!==0||!Array.isArray(indices)||!indices.length||indices.length>5)return reject("support_shape");
        const start=seg.startIndex??0,end=seg.endIndex;
        if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end<=start||end>bytes.length||
           typeof seg.text!=="string"||!seg.text.trim()||!bytes.subarray(start,end).equals(Buffer.from(seg.text)))return reject("segment_mismatch");
        for(const index of indices){
            if(!Number.isSafeInteger(index)||index<0||index>=meta.groundingChunks.length)return reject("support_index");
            used.add(index);
        }
        spans.push({start,end,indices});
    }
    let covered=0;
    for(const span of spans.sort((a,b)=>a.start-b.start)){
        if(!native&&bytes.subarray(covered,span.start).toString().trim())return reject("coverage_incomplete");
        covered=Math.max(covered,span.end);
    }
    if(!native&&bytes.subarray(covered).toString().trim())return reject("coverage_incomplete");
    if(used.size!==meta.groundingChunks.length)return reject("unreferenced_chunk");
    const citations:GroundedDisplay["citations"]=[];
    for(const chunk of meta.groundingChunks){
        const {uri,title}=chunk?.web??{};
        if(typeof uri!=="string"||uri.length>2048||!uri.startsWith("https://")||/[\x00-\x20\\]/.test(uri)||typeof title!=="string"||!title.trim()||
           title.length>300||/[\x00-\x1f]/.test(title))return reject("citation_metadata");
        let url:URL;
        try{url=new URL(uri);}catch{return reject("citation_url");}
        if(url.protocol!=="https:"||url.username||url.password||url.port||url.hostname.length>253||url.pathname==="/"||
            !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(url.hostname))return reject("citation_url");
        // Google commonly returns opaque redirect URLs and source-domain titles.
        // Only the explicitly negotiated native display may present these as
        // citations, without claiming a verified publisher or publication date.
        if(native&&url.origin==="https://vertexaisearch.cloud.google.com"&&
           /^\/grounding-api-redirect\/[A-Za-z0-9_=%.-]+$/.test(url.pathname)&&!url.search&&!url.hash){
            citations.push({url:uri,title,publisher:url.hostname,publishedAt:null});
            continue;
        }
        if(url.pathname.startsWith("/grounding-api-redirect/")||/(^|\.)(google\.[a-z.]+|googleapis\.com|googleusercontent\.com|goo\.gl)$/.test(url.hostname))return reject("citation_redirect");
        const matched=records.filter((r:any)=>r?.url===uri) as {title:string;date_published:string}[];
        if(matched.length>1)return reject("publication_evidence");
        // Standard web chunks supply uri/title only. Accept a date only when
        // explicitly labelled as publication in that title, never from a URL.
        const times=[...title.matchAll(/\bpublished(?: at)?\s*:?\s+(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d))(?=$|[\s|)])/gi)];
        const publishedAt=matched.length?matched[0]?.date_published:times[0]?.[1];
        const headline=matched.length?matched[0]?.title:title;
        if(native&&publishedAt===undefined&&!matched.length&&!times.length){
            citations.push({url:uri,title,publisher:url.hostname,publishedAt:null});
            continue;
        }
        if(typeof publishedAt!=="string"||times.length>1||(times.length&&times[0]?.[1]!==publishedAt)||
           typeof headline!=="string"||headline.length>300||!mentions(headline,asset.name))return reject("publication_evidence");
        if(matched.length&&title!==headline&&title.toLowerCase()!==url.hostname)return reject("citation_title_mismatch");
        citations.push({url:uri,title,publisher:url.hostname,publishedAt});
    }
    return {...(native?{mode:"native" as const}:{}),text,suggestionsHtml,citations,supports:spans};
}

function mentions(text:string,name:string){
    const words=(s:string)=>s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu," ").trim();
    return (" "+words(text)+" ").includes(" "+words(name)+" ");
}
