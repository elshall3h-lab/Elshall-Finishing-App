import test from 'node:test';
import assert from 'node:assert/strict';
import {
  blurScoreFromImageData, sharpnessVerdict, defaultCorners, normalizeCorners,
  outputSize, computeHomography, applyHomography, createCornerStabilizer, isPlausibleQuad,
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

test('مثبت التحديد: لا شكل قبل تجمع 4 تحديدات متفقة', () => {
  const s = createCornerStabilizer();
  assert.equal(s.push(quad(100, 100), 1000, 1400).stable, false);
  assert.equal(s.push(quad(105, 98), 1000, 1400).stable, false);
  assert.equal(s.push(quad(98, 103), 1000, 1400).stable, false);
  const fourth = s.push(quad(102, 101), 1000, 1400);
  assert.equal(fourth.stable, true);
  assert.ok(Math.abs(fourth.corners.topLeft.x - 100) < 6);
});

test('مثبت التحديد: تحديدات مختلفة متناوبة لا تعرض أي شكل', () => {
  const s = createCornerStabilizer();
  // شكوى محمد: أشكال مختلفة في وقت واحد — التناوب بين ورقتين بعيدتين
  for (let i = 0; i < 14; i++) {
    const r = s.push(i % 2 ? quad(50, 50, 400, 500) : quad(300, 400, 500, 700), 1000, 1400);
    assert.equal(r.stable, false, `الدورة ${i}`);
    assert.equal(r.corners, null);
  }
});

test('مثبت التحديد: اهتزاز الكاشف المتناوب لا يهز المعروض', () => {
  // عيب v26: اهتزاز ±60px عدّى سماحية 12% فتذبذب المعروض ~10px شاشة.
  // التتبع الهادئ: متوسط آخر تحديدات + منطقة ميتة، فالمعروض يفضل حوالين
  // مركز الورقة بحركة كلية صغيرة جدًا بدل مطاردة كل اهتزازة.
  const s = createCornerStabilizer();
  let locked;
  for (let i = 0; i < 4; i++) locked = s.push(quad(400, 200, 1100, 950), 1920, 1440);
  assert.equal(locked.stable, true);
  const xs = [locked.corners.topLeft.x];
  for (let i = 0; i < 20; i++) {
    const r = s.push(quad(400 + (i % 2 ? 60 : -60), 200 + (i % 2 ? 40 : -40), 1100, 950), 1920, 1440);
    xs.push(r.corners.topLeft.x);
  }
  const spread = Math.max(...xs) - Math.min(...xs);
  assert.ok(spread < 10, `انتشار المعروض ${spread}px فيديو كبير`);
  assert.ok(Math.abs(xs.at(-1) - 400) < 8, 'المعروض بعد عن مركز الورقة');
});

test('مثبت التحديد: يتبع الورقة بهدوء لما تتحرك ويضبط نفسه عليها', () => {
  // توضيح محمد: التحديد يتحرك ويضبط نفسه، مش تجميد أعمى
  const s = createCornerStabilizer();
  let r;
  for (let i = 0; i < 4; i++) r = s.push(quad(100, 100), 1000, 1400);
  const diag = Math.hypot(1000, 1400);
  let prev = r.corners.topLeft.x;
  // الورقة تنزاح 15px كل تحديث ×10 (150px كلها)
  for (let i = 1; i <= 10; i++) {
    r = s.push(quad(100 + 15 * i, 100 + 8 * i), 1000, 1400);
    const x = r.corners.topLeft.x;
    assert.ok(x >= prev - 0.001, 'المعروض رجع لورا عكس حركة الورقة');
    assert.ok(x - prev <= diag * 0.024 + 0.001, 'خطوة المعروض أكبر من الحد الهادئ');
    prev = x;
  }
  assert.ok(prev > 200, `المعروض ما تبعش الورقة كفاية بتنبؤ السرعة: ${prev}`);
  // الورقة تقف: المعروض يكمل ضبط نفسه لحد ما يوصل لحوافها
  for (let i = 0; i < 10; i++) r = s.push(quad(250, 180), 1000, 1400);
  assert.ok(Math.abs(r.corners.topLeft.x - 250) < 10, `ما ضبطش نفسه: ${r.corners.topLeft.x}`);
  assert.ok(Math.abs(r.corners.topLeft.y - 180) < 10);
});

test('مثبت التحديد: يضبط نفسه على الحواف لما الورقة تكبر وتدور شوية', () => {
  const s = createCornerStabilizer();
  let r;
  for (let i = 0; i < 4; i++) r = s.push(quad(200, 200, 600, 800), 1000, 1400);
  // تقريب تدريجي: الورقة تكبر من كل ناحية
  for (let i = 1; i <= 8; i++) {
    const g = i * 6;
    r = s.push(quad(200 - g, 200 - g, 600 + 2 * g, 800 + 2 * g), 1000, 1400);
  }
  for (let i = 0; i < 10; i++) r = s.push(quad(152, 152, 696, 896), 1000, 1400);
  assert.ok(Math.abs(r.corners.topLeft.x - 152) < 10, `زاوية شمال ما ضبطتش: ${r.corners.topLeft.x}`);
  assert.ok(Math.abs(r.corners.bottomRight.x - 848) < 10, `زاوية يمين ما ضبطتش: ${r.corners.bottomRight.x}`);
});

test('مثبت التحديد: شكل منافس مستمر لا يسحب المعروض إلا بنقلة كاملة', () => {
  const s = createCornerStabilizer();
  let locked;
  for (let i = 0; i < 4; i++) locked = s.push(quad(100, 100), 1000, 1400);
  // 4 تحديدات منافسة: المعروض لا ينجر لها (v26 كان بينزلق لها)
  for (let i = 0; i < 4; i++) {
    const r = s.push(quad(300, 500, 500, 700), 1000, 1400);
    assert.equal(r.rejected, true);
    assert.deepEqual(r.corners, locked.corners);
  }
  // الخامسة المتفقة = نقلة مقصودة: قفل جديد دفعة واحدة لا انزلاق
  const moved = s.push(quad(302, 498, 500, 700), 1000, 1400);
  assert.equal(moved.relocked, true);
  assert.ok(Math.abs(moved.corners.topLeft.x - 300) < 6);
});

test('مثبت التحديد: تناوب منافس بعد القفل لا يحرك ولا يعيد القفل', () => {
  const s = createCornerStabilizer();
  let locked;
  for (let i = 0; i < 4; i++) locked = s.push(quad(100, 100), 1000, 1400);
  for (let i = 0; i < 12; i++) {
    const r = s.push(i % 2 ? quad(300, 500, 500, 700) : quad(60, 60, 420, 560), 1000, 1400);
    assert.deepEqual(r.corners, locked.corners, `تناوب ${i}`);
  }
});

test('مثبت التحديد: غياب متقطع لا يرفّ، والغياب الطويل يفك القفل', () => {
  const s = createCornerStabilizer();
  let locked;
  for (let i = 0; i < 4; i++) locked = s.push(quad(100, 100), 1000, 1400);
  for (let i = 0; i < 7; i++) assert.deepEqual(s.push(null, 1000, 1400).corners, locked.corners);
  const gone = s.push(null, 1000, 1400);
  assert.equal(gone.stable, false);
  assert.equal(gone.corners, null);
});

test('مثبت التحديد: ثقة منخفضة وشكل غير معقول لا يدخلان النصاب', () => {
  const s = createCornerStabilizer();
  for (let i = 0; i < 6; i++) {
    assert.equal(s.push(quad(100, 100), 1000, 1400, 0.5).stable, false);
    assert.equal(s.push(quad(400, 600, 150, 150), 1000, 1400, 0.95).stable, false);
  }
  assert.equal(isPlausibleQuad(quad(100, 100), 1000, 1400), true);
  assert.equal(isPlausibleQuad(quad(400, 600, 150, 150), 1000, 1400), false);
  const concave = { topLeft: { x: 100, y: 100 }, topRight: { x: 900, y: 100 },
    bottomRight: { x: 500, y: 500 }, bottomLeft: { x: 100, y: 1200 } };
  assert.equal(isPlausibleQuad(concave, 1000, 1400), false);
});

test('مثبت التحديد: اكتساب سريع بثلاثة متفقة واثقة، ومبدئي قبلها', () => {
  const s = createCornerStabilizer();
  let r = s.push(quad(100, 100), 1000, 1400, 0.9);
  assert.equal(r.stable, false); assert.equal(r.tentative, null);
  r = s.push(quad(103, 99), 1000, 1400, 0.9);
  assert.equal(r.stable, false);
  r = s.push(quad(99, 102), 1000, 1400, 0.9);
  assert.equal(r.stable, true, 'ثلاثة متفقة واثقة تثبّت فورًا');
  // بثقة متوسطة: مبدئي ظاهر بعد 3، وثبات عند الرابعة
  const s2 = createCornerStabilizer();
  s2.push(quad(100, 100), 1000, 1400, 0.65);
  s2.push(quad(104, 100), 1000, 1400, 0.65);
  const t3 = s2.push(quad(98, 101), 1000, 1400, 0.65);
  assert.equal(t3.stable, false);
  assert.ok(t3.tentative && Math.abs(t3.tentative.topLeft.x - 100) < 6, 'مبدئي للعرض فقط');
  assert.equal(t3.corners, null, 'المبدئي لا يدخل الالتقاط');
  assert.equal(s2.push(quad(101, 100), 1000, 1400, 0.65).stable, true);
});

test('مثبت التحديد: التناوب لا يعرض حتى مبدئيًا', () => {
  const s = createCornerStabilizer();
  for (let i = 0; i < 10; i++) {
    const r = s.push(i % 2 ? quad(50, 50, 400, 500) : quad(300, 400, 500, 700), 1000, 1400, 0.9);
    assert.equal(r.stable, false);
    assert.equal(r.tentative, null, `تناوب ${i}`);
  }
});
