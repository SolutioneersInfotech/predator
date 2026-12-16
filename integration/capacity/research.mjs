import {demonstrate} from '../../src/backtest/cli.ts';
try{await demonstrate(process.env,()=>{});}catch(e){
 const message=String(e?.message??'');
 const known=['STALE_REPLAY_FENCE','Replay lease unavailable','replay financial checkpoint mismatch','replay order reconciliation required'];
 console.error(JSON.stringify({code:typeof e?.code==='string'?e.code:null,kind:known.find(x=>message.includes(x))??'unclassified_research_failure'}));
 process.exitCode=1;
}
