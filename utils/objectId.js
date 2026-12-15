import { ObjectId } from 'mongodb';
import { AppError } from './AppError.js';

export function toObjectId(id, label = 'id') {
  if (!ObjectId.isValid(id) || String(new ObjectId(id)) !== String(id).toLowerCase()) {
    throw new AppError(400, `Invalid ${label}`);
  }
  return new ObjectId(id);
}
