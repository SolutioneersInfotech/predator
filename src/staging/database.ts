// Local compositions retain their explicit loopback boundary.
export function privatePaperConnection(env:NodeJS.ProcessEnv) {
    if (!Object.hasOwn(env,"TA_PROFILE") || env.TA_PROFILE!=="protected-synthetic-paper") return undefined;
    const host=env.B03_HOST,ca=env.TA_POSTGRES_CA;
    if(!host || !/^[a-z0-9][a-z0-9-]*\.railway\.internal$/.test(host) || !ca?.includes("BEGIN CERTIFICATE"))
        throw Error("Private database binding unavailable");
    return {host,ssl:{ca,rejectUnauthorized:true as const,servername:host}};
}
