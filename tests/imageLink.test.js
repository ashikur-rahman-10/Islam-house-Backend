import test from 'node:test';
import assert from 'node:assert/strict';
import { directImageUrl } from '../utils/imageLink.js';
import { buildBookDoc } from '../services/bookService.js';

const id = '1DWZkzVCAokdZQoLc-W8hTPAX9IQ2Ra-O';
const want = `https://drive.google.com/thumbnail?id=${id}&sz=w1000`;

test('Drive share links become picture links, everything else is untouched', () => {
  for (const url of [`https://drive.google.com/file/d/${id}/view`, `https://drive.google.com/file/d/${id}/view?usp=sharing`,
    `https://drive.google.com/open?id=${id}`, `https://drive.google.com/uc?export=view&id=${id}`]) assert.equal(directImageUrl(url), want);
  assert.equal(directImageUrl(want), want);
  assert.equal(directImageUrl('https://i.ibb.co/x/a.jpg'), 'https://i.ibb.co/x/a.jpg');
  assert.deepEqual(buildBookDoc({ title: 'A', sellingPrice: 1, coverImages: [`https://drive.google.com/file/d/${id}/view`] }, 'IB-1').coverImages, [want]);
});
