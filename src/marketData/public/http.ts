export async function boundedText(response:Response,limit:number,provider:string) {
    const reader=response.body?.getReader();
    if(!reader) throw Error("Missing "+provider+" response");
    const decoder=new TextDecoder("utf-8",{fatal:true});
    let bytes=0,contents="";
    try {
        for(;;){
            const item=await reader.read();
            if(item.done) return contents+decoder.decode();
            bytes+=item.value.byteLength;
            if(bytes>limit) throw Error(provider+" response exceeds byte limit");
            contents+=decoder.decode(item.value,{stream:true});
        }
    } finally {void reader.cancel().catch(()=>{});}
}
