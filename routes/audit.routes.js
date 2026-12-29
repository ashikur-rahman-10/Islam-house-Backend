import { Router } from 'express';
import { P } from '../config/permissions.js';
import { requireAuth } from '../middleware/auth.js';
import { authorize } from '../middleware/authorize.js';
import { validate } from '../middleware/validate.js';
import { auditReportSchema } from '../validators/audit.validators.js';
import { auditReport, auditWorkbook } from '../services/auditReportService.js';
import { asyncHandler as h } from '../utils/asyncHandler.js';

const router = Router();
router.use(requireAuth, authorize(P.AUDIT_VIEW, P.AUDIT_VIEW_LIMITED));

router.get('/', validate(auditReportSchema), h(async (req, res) => {
  if (req.query.format !== 'xlsx') return res.json(await auditReport(req.query, req.user));
  const { buffer } = await auditWorkbook(req.query, req.user);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="audit-${req.query.group}.xlsx"`);
  res.send(Buffer.from(buffer));
}));

export default router;
