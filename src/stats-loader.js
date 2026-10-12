export function createStatsLoader({ getStats, getLicense, getFreeKey, maximum = 4 }) {
  const pending = new Map();
  return function load(userId) {
    if (pending.has(userId)) return pending.get(userId);
    if (pending.size >= maximum) {
      return Promise.reject(Object.assign(new Error("Stats are busy. Try again shortly."), { statusCode: 429 }));
    }
    const request = Promise.allSettled([
      getStats(userId),
      getLicense(userId).catch((error) => {
        if (error.statusCode === 404) return null;
        throw error;
      }),
      getFreeKey(userId).catch(() => null)
    ]).then(([statsResult, licenseResult, freeKeyResult]) => {
      if (statsResult.status === "rejected") throw statsResult.reason;
      if (licenseResult.status === "rejected") throw licenseResult.reason;
      const freeKey = freeKeyResult.value;
      return { stats: { ...statsResult.value, ...(freeKey ? { freeKey } : {}) }, license: licenseResult.value };
    }).finally(() => pending.delete(userId));
    pending.set(userId, request);
    return request;
  };
}
