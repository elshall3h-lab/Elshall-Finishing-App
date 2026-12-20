import test from 'node:test';
import assert from 'node:assert/strict';
import {
  blurScoreFromImageData, sharpnessVerdict, defaultCorners, normalizeCorners,
  outputSize, computeHomography, applyHomography, createCornerStabilizer,
} from '../src/ui/camera.js';

function imageData(width, height, painter) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const v = painter(x, y);
    const i = (y * width + x) * 4;
    data[i] = data[i + 1] = data[i + 2] = v; data[i + 3] = 255;
  }
  return { data, width, height };
}

test('بوابة الوضوح: الحادة عالية والمموّهة منخفضة', () => {
  const sharp = imageData(120, 120, (x, y) => ((x + y) % 2 ? 255 : 0));
  const blurred = imageData(120, 120, (x) => 120 + Math.round(20 * Math.sin(x / 18)));
  assert.ok(blurScoreFromImageData(sharp) > 1000);
  assert.ok(blurScoreFromImageData(blurred) < 45);
  assert.equal(sharpnessVerdict(500).level, 'sharp');
  assert.equal(sharpnessVerdict(80).level, 'borderline');
  assert.equal(sharpnessVerdict(10).level, 'blurry');
});

test('الزوايا الافتراضية والتطبيع داخل حدود الصورة', () => {
  const d = defaultCorners(1000, 1400);
  assert.deepEqual(d.topLeft, { x: 80, y: 112 });
  const n = normalizeCorners({ topLeft: { x: -20, y: 50 } }, 1000, 1400);
  assert.equal(n.topLeft.x, 0);
  assert.equal(n.bottomRight.x, 920);
});

test('مقاس المصححة من أطوال الأضلاع مع سقف الجودة', () => {
  const corners = {
    topLeft: { x: 100, y: 100 }, topRight: { x: 900, y: 140 },
    bottomRight: { x: 860, y: 1200 }, bottomLeft: { x: 140, y: 1160 },
  };
  const size = outputSize(corners, 1800);
  assert.ok(size.width > 700 && size.width < 850);
  assert.ok(size.height > 1000 && size.height < 1120);
  assert.ok(Math.max(outputSize(corners, 600).width, outputSize(corners, 600).height) <= 600);
});

test('المنظور يحوّل زوايا الورقة المائلة لمستطيل بالضبط', () => {
  const src = [
    { x: 100, y: 100 }, { x: 900, y: 140 },
    { x: 860, y: 1200 }, { x: 140, y: 1160 },
  ];
  const dst = [{ x: 0, y: 0 }, { x: 799, y: 0 }, { x: 799, y: 1099 }, { x: 0, y: 1099 }];
  const h = computeHomography(src, dst);
  src.forEach((p, i) => {
    const q = applyHomography(h, p.x, p.y);
    assert.ok(Math.abs(q.x - dst[i].x) < 0.001);
    assert.ok(Math.abs(q.y - dst[i].y) < 0.001);
  });
});

const quad = (x, y, w = 600, h = 800) => ({
  topLeft: { x, y }, topRight: { x: x + w, y },
  bottomRight: { x: x + w, y: y + h }, bottomLeft: { x, y: y + h },
});

test('مثبت التحديد: لا شكل قبل 3 تحديدات متفقة', () => {
  const s = createCornerStabilizer();
  assert.equal(s.push(quad(100, 100), 1000, 1400).stable, false);
  assert.equal(s.push(quad(105, 98), 1000, 1400).stable, false);
  const third = s.push(quad(98, 103), 1000, 1400);
  assert.equal(third.stable, true);
  assert.ok(Math.abs(third.corners.topLeft.x - 100) < 6);
});

test('مثبت التحديد: تحديدات مختلفة متناوبة لا تعرض أي شكل', () => {
  const s = createCornerStabilizer();
  // شكوى محمد: أشكال مختلفة في وقت واحد — التناوب بين ورقتين بعيدتين
  for (let i = 0; i < 8; i++) {
    const r = s.push(i % 2 ? quad(50, 50, 400, 500) : quad(300, 400, 500, 700), 1000, 1400);
    assert.equal(r.stable, false, `الدورة ${i}`);
    assert.equal(r.corners, null);
  }
});

test('مثبت التحديد: قفزة بعيدة بعد الثبات لا تحرك المعروض', () => {
  const s = createCornerStabilizer();
  s.push(quad(100, 100), 1000, 1400); s.push(quad(102, 100), 1000, 1400);
  const stable = s.push(quad(100, 102), 1000, 1400);
  const jumped = s.push(quad(400, 500, 400, 600), 1000, 1400);
  assert.equal(jumped.rejected, true);
  assert.deepEqual(jumped.corners, stable.corners);
  // اهتزاز صغير يتنعم ولا يقفز بالكامل
  const nudged = s.push(quad(130, 100), 1000, 1400);
  assert.ok(nudged.corners.topLeft.x < 125);
});

test('مثبت التحديد: اختفاء التحديد 3 مرات يرجع للإطار الثابت', () => {
  const s = createCornerStabilizer();
  s.push(quad(100, 100), 1000, 1400); s.push(quad(100, 100), 1000, 1400);
  assert.equal(s.push(quad(100, 100), 1000, 1400).stable, true);
  assert.equal(s.push(null, 1000, 1400).stable, true);
  assert.equal(s.push(null, 1000, 1400).stable, true);
  const gone = s.push(null, 1000, 1400);
  assert.equal(gone.stable, false);
  assert.equal(gone.corners, null);
});
