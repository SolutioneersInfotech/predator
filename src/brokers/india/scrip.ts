import {decimal,format} from "../../quantitative/decimal.js";
import {date,day,text,valid} from "../upstox/india.js";

export const fySegments:Record<string,string>={"1010":"NSE_CM","1011":"NSE_FO","1210":"BSE_CM","1211":"BSE_FO","1120":"MCX_FO"};
export const angelSegments:Record<string,number>={NSE:1,NFO:2,BSE:3,BFO:4,MCX:5};
const months="JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC".split(" ");
function expiry(value:string){
    const match=/^(\d\d)([A-Z]{3})(\d{4})$/.exec(value);
    valid(match);
    return date(match[3]+"-"+String(months.indexOf(match[2]!)+1).padStart(2,"0")+"-"+match[1]);
}

// Convert a pinned native row into the shared Indian master fields, retaining the full token.
export function scrip(angel:boolean,row:Record<string,string>){
    const token=text(row.token),symbol=text(row.symbol),prefix=token.slice(0,4);
    const segment=text(angel?row.exch_seg:fySegments[prefix]);
    const exchange=angel?segment:symbol.split(":")[0]!;
    valid(angel?Object.hasOwn(angelSegments,segment)&&/^[1-9]\d{0,11}$/.test(token):
        /^\d{11,22}$/.test(token)&&segment.startsWith(exchange+"_")&&symbol.startsWith(exchange+":")&&
        token.slice(10)===row.exchangeToken);
    const cash=["NSE","BSE","NSE_CM","BSE_CM"].includes(segment);
    const type=angel?row.instrumenttype:row.type;
    let instrument=type;
    if(angel){
        if(type==="OPTFUT")instrument="OPTCOM";
        if(cash&&!type)instrument="EQ";
        if(type==="AMXIDX")instrument="INDEX";
    }else{
        const code:Record<string,string>={"0":"EQ","10":"INDEX","11":"FUTIDX","13":"FUTSTK","14":"OPTIDX","15":"OPTSTK",
            "30":"FUTCOM","31":"OPTCOM"};
        instrument=text(code[text(type)]);
    }
    valid(/^(EQ|INDEX|ETF|(?:FUT|OPT)(?:COM|IDX|STK))$/.test(instrument!));
    const derivative=!cash&&instrument!=="INDEX",option=instrument!.startsWith("OPT");
    valid(derivative===(option||instrument!.startsWith("FUT")));
    const side=option?(angel?symbol.slice(-2):row.side):"";
    if(option)valid(side==="CE"||side==="PE");
    const tick=decimal(text(row.tick_size));
    const strike=option?decimal(text(row.strike)):0n;
    if(angel&&option)valid(strike%100n===0n);
    if(!angel&&derivative)valid(/^\d{10}$/.test(row.expiry!));
    return {exchange,segment,token,symbol,row:{...row,INSTRUMENT:instrument!,OPTION_TYPE:side!,
        SM_EXPIRY_DATE:derivative?(angel?expiry(row.expiry!):day(Number(row.expiry)*1000)):"",
        LOT_SIZE:row.lotsize!,TICK_SIZE:format(angel?tick:tick*100n),STRIKE_PRICE:format(angel?strike/100n:strike),
        ISIN:row.isin||"",UNDERLYING_SYMBOL:row.underlying||row.name||symbol,DISPLAY_NAME:row.name||symbol}};
}
