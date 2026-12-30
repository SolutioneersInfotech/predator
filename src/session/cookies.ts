// Reject duplicate names rather than choosing a browser- or proxy-dependent cookie.
export function readCookie(header: string | undefined, name: string): string {
    const matches = (header ?? "").split(";").map(part => part.trim())
        .filter(part => part.startsWith(name + "="));
    if (matches.length !== 1) return "";
    const value = matches[0].slice(name.length + 1);
    return /^[A-Za-z0-9_-]{32,256}$/.test(value) ? value : "";
}
