// Demo service: inventory cache with a subtle flaky timing check

export async function fetchStockWithCache(sku, fetcher, { ttlMs = 15 } = {}) {
  const startedAt = Date.now();
  const value = await fetcher(sku);
  const elapsed = Date.now() - startedAt;
  return {
    sku,
    inStock: value > 0,
    quantity: value,
    fresh: elapsed <= ttlMs
  };
}
