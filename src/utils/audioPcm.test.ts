import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeRmsLevel,
  float32ToInt16PcmBase64,
  int16PcmBase64ToFloat32,
} from './audioPcm';

test('float32ToInt16PcmBase64 and int16PcmBase64ToFloat32 round-trip cleanly', () => {
  const input = new Float32Array([0, 0.5, -0.5, 1, -1, 0.25]);
  const b64 = float32ToInt16PcmBase64(input);
  const output = int16PcmBase64ToFloat32(b64);

  assert.equal(output.length, input.length);
  for (let i = 0; i < input.length; i += 1) {
    assert.ok(Math.abs(output[i] - input[i]) < 0.0005, `Sample ${i} mismatch: ${output[i]} vs ${input[i]}`);
  }
});

test('float32ToInt16PcmBase64 clamps out-of-range samples', () => {
  const input = new Float32Array([2.5, -2.5]);
  const output = int16PcmBase64ToFloat32(float32ToInt16PcmBase64(input));
  assert.ok(Math.abs(output[0] - 1) < 0.0005);
  assert.ok(Math.abs(output[1] + 1) < 0.0005);
});

test('computeRmsLevel handles silence and active speech levels', () => {
  assert.equal(computeRmsLevel(new Float32Array(0)), 0);
  assert.equal(computeRmsLevel(new Float32Array([0, 0, 0, 0])), 0);
  const level = computeRmsLevel(new Float32Array([0.15, -0.15, 0.15, -0.15]));
  assert.ok(level > 0.4 && level <= 1);
});
