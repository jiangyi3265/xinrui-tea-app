import test from 'node:test';
import assert from 'node:assert/strict';
import { receivingImageType, prepareReceivingImage } from '../src/browser/receiving-image.js';

test('receiving images use file signatures even when a phone omits or misreports MIME metadata', async () => {
  for (const [bytes, expected] of [[[137,80,78,71,13,10,26,10], 'image/png'], [[255,216,255,224], 'image/jpeg'], [Buffer.from('GIF89a'), 'image/gif'], [Buffer.from('RIFF1234WEBP'), 'image/webp']]) {
    for (const type of ['', 'application/octet-stream', 'image/heic']) assert.equal(await receivingImageType(new Blob([new Uint8Array(bytes)], { type })), expected);
  }
  await assert.rejects(receivingImageType(new Blob(['<svg>'], { type: 'image/png' })), /请选择/);
});
test('empty and oversized originals are rejected before browser decoding', async () => {
  await assert.rejects(prepareReceivingImage(new Blob()), /图片为空/);
  await assert.rejects(prepareReceivingImage(new Blob([new Uint8Array(10 * 1024 * 1024 + 1)])), /10 MB/);
});
