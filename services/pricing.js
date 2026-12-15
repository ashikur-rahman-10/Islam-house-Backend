import { AppError } from '../utils/AppError.js';

export const PRICE_LISTS = ['retail', 'wholesale'];

/** Price for one item from a price list. `effective` = the normal selling price function (handles sale prices). */
export function priceFor(book, priceList, effective) {
  if (priceList === 'wholesale') {
    if (book.wholesalePrice === null || book.wholesalePrice === undefined) {
      throw new AppError(400, `No wholesale price is set for "${book.title}"`);
    }
    return book.wholesalePrice;
  }
  return effective(book);
}
