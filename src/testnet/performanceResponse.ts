// Older strict clients reject additional response properties.
export function performanceResponse(value:unknown,accept?:string){
    if(accept==="application/json; history=closed-positions-v1"||
        !value||typeof value!=="object"||!("closedPositions" in value))return value;
    const {closedPositions,...legacy}=value;
    return legacy;
}
