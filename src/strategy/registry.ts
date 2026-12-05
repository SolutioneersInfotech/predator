import {definition, trendVersion} from "./trendRider.js";

const registered = new Map([[trendVersion,definition]]);

export function compileStrategy(version: string, params: unknown) {
    const configure = registered.get(version);
    if (!configure) throw new Error("Unsupported strategy version");
    return configure(params);
}

export type CompiledStrategy = ReturnType<typeof compileStrategy>;
