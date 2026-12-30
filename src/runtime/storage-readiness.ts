import {strategyDailyStore} from "../strategyDaily/store.js";
import { validateTestnetStorage } from "../testnet/readiness.js";
import { configuration, mergeBindings, validateStorage, type Binding } from './config.js';
import { identityDirectory } from './directory.js';
import { diagnosticFor } from './diagnostics.js';

export async function validateRuntimeStorage(
    env: NodeJS.ProcessEnv,
    config: ReturnType<typeof configuration>,
    directory: ReturnType<typeof identityDirectory> | undefined,
    enrollment: boolean,
): Promise<Binding[]> {
    try {
        await directory?.health(enrollment);
        const bindings = mergeBindings(config.bindings, directory ? await directory.list() : []);
        await validateStorage(env, bindings);
        await validateTestnetStorage(env);
        if(env.TA_STRATEGY_SIMULATION==="1"){
            const store=strategyDailyStore(env);
            try{await store.read();}finally{await store.close();}
        }
        return bindings;
    } catch (error) {
        throw diagnosticFor(error, 'database');
    }
}
