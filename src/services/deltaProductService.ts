import axios from "axios";

const DELTA_BASE_URL = "https://cdn-ind.testnet.deltaex.org";


const PRODUCT_CACHE_TTL = 60 * 1000; // 1 minute
let PRODUCT_CACHE: any[] = [];
let LAST_FETCH = 0;

/**
 * Fetch ALL contract specs from Delta (cached)
 */
export async function getDeltaProducts() {
  const now = Date.now();
  const age = now - LAST_FETCH;


  // Return cached if not expired
  if (PRODUCT_CACHE.length > 0 && age < PRODUCT_CACHE_TTL) {
    return PRODUCT_CACHE;
  }


  try {
    const res = await axios.get(`${DELTA_BASE_URL}/v2/products`);
    PRODUCT_CACHE = res.data.result;
    LAST_FETCH = now;


    return PRODUCT_CACHE;
  } catch (err: any) {
    console.error("❌ [DeltaProducts] Failed to fetch from API");
    throw err;
  }
}

/**
 * Get one specific product by symbol
 */
export async function getDeltaProduct(symbol: string) {

  const products = await getDeltaProducts();

  const match = products.find(
    (p: any) => p.symbol.toUpperCase() === symbol.toUpperCase()
  );

  if (!match) {
  } else {
  }

  return match;
}

/**
 * Convert trade LOTS into real contract SIZE (linear or inverse)
 */
export async function computeContractSize(symbol: string, latestPrice: number) {

  const product = await getDeltaProduct(symbol);

  if (!product) {
    throw new Error(`Delta product not found for symbol ${symbol}`);
  }


  const contractValue = Number(product.contract_value.replace(" USD", ""));

  let size;

  if (product.contract_type === "inverse") {
    size = contractValue / latestPrice;
  } else {
    size = contractValue;
  }


  return size;
}
