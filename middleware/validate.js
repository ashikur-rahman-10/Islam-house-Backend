import { AppError } from '../utils/AppError.js';

// validate(z.object({ body, query, params })) - only the keys you declare are checked
export const validate = (schema) => (req, _res, next) => {
  const result = schema.safeParse({ body: req.body, query: req.query, params: req.params });
  if (!result.success) {
    const details = result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
    return next(new AppError(400, 'Validation failed', details));
  }
  const { body, query } = result.data;
  if (body !== undefined) req.body = body;
  if (query !== undefined) req.query = query;
  next();
};
