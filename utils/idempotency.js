// Duplicate-request protection: the same (user, requestId) returns the first result
// instead of creating a second record. A unique index on idempotencyKey backs this up.
export async function withIdempotency(collection, key, run) {
  if (key) {
    const existing = await collection.findOne({ idempotencyKey: key });
    if (existing) return { doc: existing, duplicate: true };
  }
  try {
    return { doc: await run(), duplicate: false };
  } catch (err) {
    if (key && err.code === 11000 && err.keyPattern?.idempotencyKey) {
      const existing = await collection.findOne({ idempotencyKey: key });
      if (existing) return { doc: existing, duplicate: true };
    }
    throw err;
  }
}
