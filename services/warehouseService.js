import { ensureWarehouse } from './defaultsService.js';

// Not cached: the data can be cleared or restored while the server is running, and an old id would then be wrong.
export async function getWarehouseId() {
  return (await ensureWarehouse())._id;
}
