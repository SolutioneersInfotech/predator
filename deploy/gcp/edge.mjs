// Cloudflare Worker route on the Pages hostname. Secret binding INGRESS_KEY.
export default {
 async fetch(request,env){
  const url=new URL(request.url);
  if(!env.INGRESS_KEY||url.origin!=="https://tradeastra.solutioneers.in"||!url.pathname.startsWith("/api/v1/"))return new Response(null,{status:403});
  url.hostname="ta-origin.solutioneers.in";
  const headers=new Headers(request.headers);
  headers.set("X-TradeAstra-Ingress",env.INGRESS_KEY);
  return fetch(url,{method:request.method,headers,body:request.body,redirect:"manual",cf:{cacheEverything:false,cacheTtl:0}});
 }
};
