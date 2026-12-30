export type NotificationEnvelope=Readonly<{id:string;origin:"SIMULATED"|"TESTNET"|"HYPOTHETICAL";message:"Workspace update"}>;
export interface NotificationPort {
    deliver(notice:NotificationEnvelope):Promise<"accepted"|"uncertain"|"rejected">;
}
export function recordingNotificationPort(){
    const deliveries=new Map<string,NotificationEnvelope>();
    const port:NotificationPort={async deliver(notice){
        if(!deliveries.has(notice.id))deliveries.set(notice.id,structuredClone(notice));
        return "accepted";
    }};
    return {port,deliveries};
}
export const externalNotificationCapabilities=Object.freeze({
    WHATSAPP:false,WEB_PUSH:false,EMAIL:false,TELEGRAM:false,DISCORD:false,MOBILE:false
});
