import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export function createCredentialCipher(encodedKey: string | undefined) {
    if (!encodedKey || !/^[a-fA-F0-9]{64}$/.test(encodedKey)) {
        throw new Error("Credential encryption configuration invalid");
    }
    const key = Buffer.from(encodedKey, "hex");
    return {
        encryptText(plain: string): string {
            const iv = randomBytes(12);
            const cipher = createCipheriv("aes-256-gcm", key, iv);
            const encrypted = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
            return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64");
        },
        decryptText(encoded: string): string {
            try {
                const record = Buffer.from(encoded, "base64");
                if (record.length < 28 || record.toString("base64") !== encoded) throw new Error();
                const decipher = createDecipheriv("aes-256-gcm", key, record.subarray(0, 12));
                decipher.setAuthTag(record.subarray(12, 28));
                return Buffer.concat([decipher.update(record.subarray(28)), decipher.final()]).toString("utf8");
            } catch {
                throw new Error("Credential decryption failed");
            }
        }
    };
}

export const encryptText = (plain: string) => createCredentialCipher(process.env.MASTER_KEY).encryptText(plain);
export const decryptText = (encoded: string) => createCredentialCipher(process.env.MASTER_KEY).decryptText(encoded);
