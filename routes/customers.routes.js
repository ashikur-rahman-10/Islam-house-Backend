import { customerValues } from '../services/auditValues.js';
import { Router } from 'express';
import { getCollections } from '../config/db.js';
import { P } from '../config/permissions.js';
import { requireAuth } from '../middleware/auth.js';
import { authorize } from '../middleware/authorize.js';
import { validate } from '../middleware/validate.js';
import { customerSchema, customerEditSchema, profileSchema } from '../validators/schemas.js';
import { changedFields } from '../utils/diff.js';
import { normalizePhone } from '../utils/phone.js';
import { logAudit } from '../services/auditService.js';
import { createCustomer, customersWithDue, ledger, searchCustomers, withDues } from '../services/customerService.js';
import { asyncHandler as h } from '../utils/asyncHandler.js';
import { toObjectId } from '../utils/objectId.js';
import { AppError } from '../utils/AppError.js';

const router = Router();
router.use(requireAuth);

// ---- logged-in customer's own profile (declared before /:id) ----
router.get('/me', h(async (req, res) => {
  const c = await getCollections().customers.findOne({ userId: req.user._id });
  if (!c) throw new AppError(404, 'No customer profile');
  res.json(c);
}));
router.patch('/me', validate(profileSchema), h(async (req, res) => {
  const { customers, users } = getCollections();
  if (req.body.addresses && req.body.addresses.filter((a) => a.isDefault).length > 1) throw new AppError(400, 'Only one default address');
  const c = await customers.findOneAndUpdate({ userId: req.user._id }, { $set: req.body }, { returnDocument: 'after' });
  if (!c) throw new AppError(404, 'No customer profile');
  if (req.body.name || req.body.phone) await users.updateOne({ _id: req.user._id }, { $set: { ...(req.body.name && { name: req.body.name }), ...(req.body.phone && { phone: req.body.phone }), updatedAt: new Date() } });
  res.json(c);
}));

// ---- staff ----
const staff = authorize(P.POS_SELL, P.PAYMENTS_COLLECT, P.PAYMENTS_COLLECT_OWN, P.PAYMENTS_VIEW, P.SALES_VIEW_ALL);
router.get('/', staff, h(async (req, res) => {
  const found = await searchCustomers(req.query);
  if (req.query.withDue === '1') found.items = await withDues(found.items, req.user);
  res.json(found);
}));
router.post('/', authorize(P.POS_SELL, P.PAYMENTS_COLLECT), validate(customerSchema), h(async (req, res) => {
  res.status(201).json(await createCustomer(req.body)); // always a new record - shared mobile numbers are allowed
}));
// Edit a customer profile. Old invoices keep their own name/phone/address snapshot, so history never changes.
// Several customers may share one mobile number, so there is no uniqueness check on phone.
router.patch('/:id', authorize(P.CUSTOMERS_EDIT), validate(customerEditSchema), h(async (req, res) => {
  const { customers } = getCollections();
  const _id = toObjectId(req.params.id);
  const before = await customers.findOne({ _id });
  if (!before) throw new AppError(404, 'Customer not found');
  const { address, ...rest } = req.body;
  const set = { ...rest };
  if (set.phone) set.phoneNormalized = normalizePhone(set.phone);
  if (address !== undefined) {
    const list = [...(before.addresses || [])];
    const i = Math.max(0, list.findIndex((a) => a.isDefault));
    if (list.length) list[i] = { ...list[i], address }; else list.push({ label: 'Home', address, area: '', isDefault: true });
    set.addresses = list.filter((a) => a.address);
  }
  if (!Object.keys(set).length) throw new AppError(400, 'Nothing to change');
  const view = (c) => ({ ...c, address: c.addresses?.find((a) => a.isDefault)?.address ?? c.addresses?.[0]?.address ?? '' });
  const diff = changedFields(view(before), { ...rest, ...(address !== undefined && { address }) }, ['name', 'phone', 'email', 'address', 'notes']);
  if (!diff) return res.json(before);
  set.updatedAt = new Date();
  await customers.updateOne({ _id }, { $set: set });
  const after = await customers.findOne({ _id });
  await logAudit({ actorId: req.user._id, action: 'customer.updated', entityType: 'customer', entityId: _id, label: after.name, full: { before: customerValues(before), after: customerValues(after) } });
  res.json(after);
}));
router.get('/with-due', staff, h(async (req, res) => res.json(await customersWithDue(req.query, req.user))));
router.get('/:id/ledger', staff, h(async (req, res) => res.json(await ledger(toObjectId(req.params.id), req.user))));

export default router;
