import { getCollections } from '../config/db.js';
import { AppError } from '../utils/AppError.js';

let cache;
export async function getWarehouseId() {
  if (cache) return cache;
  const w = await getCollections().warehouses.findOne({ status: 'active' }, { sort: { createdAt: 1 } });
  if (!w) throw new AppError(500, 'No warehouse configured. Run: npm run seed:admin');
  cache = w._id;
  return cache;
}
