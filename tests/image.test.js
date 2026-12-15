import test from 'node:test';
import assert from 'node:assert/strict';
import { detectImageType, parseImageInput, uploadCover, MAX_IMAGE_BYTES } from '../services/imageService.js';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200, 1)]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 2)]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(200)]);
const GIF = Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(200)]);
const b64 = (b) => b.toString('base64');

test('image type is detected from the file bytes', () => {
  assert.deepEqual([PNG, JPG, WEBP, GIF].map(detectImageType), ['png', 'jpeg', 'webp', 'gif']);
  assert.equal(detectImageType(Buffer.from('<?php echo 1; ?>')), null);
  assert.equal(detectImageType(Buffer.from('%PDF-1.7 fake')), null);
});

test('parseImageInput accepts plain base64 and data URLs, rejects bad input', () => {
  assert.equal(parseImageInput(b64(PNG)).type, 'png');
  assert.equal(parseImageInput(`data:image/jpeg;base64,${b64(JPG)}`).type, 'jpeg');
  assert.throws(() => parseImageInput('not base64 !!!'), /valid base64/);
  assert.throws(() => parseImageInput(b64(Buffer.from('just some text, not an image at all'))), /Only JPEG/);
  assert.throws(() => parseImageInput(b64(Buffer.concat([JPG, Buffer.alloc(MAX_IMAGE_BYTES)]))), /too large/);
});

const okFetch = (calls) => async (url, init) => {
  calls.push({ url, init });
  return { ok: true, status: 200, json: async () => ({ success: true, data: { url: 'https://i.ibb.co/abc/cover.jpg', display_url: 'https://i.ibb.co/abc/cover.jpg', thumb: { url: 'https://i.ibb.co/t/cover.jpg' }, medium: { url: 'https://i.ibb.co/m/cover.jpg' } } }) };
};

test('uploadCover sends the image to ImgBB with the key in the query string only, and returns the https links', async () => {
  const calls = [];
  const r = await uploadCover({ image: b64(JPG), name: 'My Book Cover.jpg' }, { apiKey: 'SECRETKEY', fetchImpl: okFetch(calls) });
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /^https:\/\/api\.imgbb\.com\/1\/upload\?key=SECRETKEY$/);
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.body.get('image'), b64(JPG));
  assert.equal(calls[0].init.body.get('name'), 'My-Book-Cover.jpg');
  assert.equal(calls[0].init.body.get('key'), null);
  assert.equal(r.url, 'https://i.ibb.co/abc/cover.jpg');
  assert.equal(r.thumbUrl, 'https://i.ibb.co/t/cover.jpg');
});

test('uploadCover errors never leak the API key, and bad files never reach ImgBB', async () => {
  await assert.rejects(() => uploadCover({ image: b64(JPG) }, { apiKey: '' }), (e) => e.status === 503 && !/SECRET/.test(e.message));
  let called = false;
  const spy = async () => { called = true; throw new Error('should not be called'); };
  await assert.rejects(() => uploadCover({ image: b64(Buffer.from('plain text file here, definitely not an image')) }, { apiKey: 'SECRETKEY', fetchImpl: spy }), /Only JPEG/);
  assert.equal(called, false);

  const down = async () => { throw new Error('connect ECONNREFUSED https://api.imgbb.com/1/upload?key=SECRETKEY'); };
  await assert.rejects(() => uploadCover({ image: b64(PNG) }, { apiKey: 'SECRETKEY', fetchImpl: down }), (e) => e.status === 502 && !/SECRETKEY/.test(JSON.stringify(e.message) + JSON.stringify(e.details || '')));

  const rejected = async () => ({ ok: false, status: 400, json: async () => ({ success: false, error: { message: 'Invalid API key' } }) });
  await assert.rejects(() => uploadCover({ image: b64(PNG) }, { apiKey: 'SECRETKEY', fetchImpl: rejected }), (e) => e.status === 502);

  const insecure = async () => ({ ok: true, status: 200, json: async () => ({ success: true, data: { url: 'http://evil.example/x.jpg' } }) });
  await assert.rejects(() => uploadCover({ image: b64(PNG) }, { apiKey: 'SECRETKEY', fetchImpl: insecure }), (e) => e.status === 502);
});
