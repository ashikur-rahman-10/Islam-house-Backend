import { featureEnabled } from '../services/featureService.js';
import { AppError } from '../utils/AppError.js';
import { asyncHandler } from '../utils/asyncHandler.js';

// requireFeature('advancedReports') -> 403 when the Super Admin switched the module off. Old data is untouched.
export const requireFeature = (key) => asyncHandler(async (_req, _res, next) => {
  if (!(await featureEnabled(key))) throw new AppError(403, 'This feature is turned off');
  next();
});
