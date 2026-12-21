// كاميرا الشال — وحدة تصوير مستندات محلية بالكامل.
// كشف الحواف التلقائي عبر Scanic 1.8.0 (MIT، اعتمده محمد 20 ديسمبر 2026؛
// يُحمَّل كسولًا من vendor/scanic.js محليًا بلا CDN، والكاشف الكلاسيكي فقط)، وبقية الخط بكودنا: معاينة حية، زوايا باللمس، بوابة وضوح
// Laplacian، قص وتصحيح منظور، وحفظ الأصل والمصححة معًا. الرفع وكاميرا
// النظام بديلان دائمان، ولا تخرج أي صورة من الجهاز.

export const CORNER_KEYS = ['topLeft', 'topRight', 'bottomRight', 'bottomLeft'];
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export function defaultCorners(width, height, inset = 0.08) {
  const x = width * inset, y = height * inset;
  return {
    topLeft: { x, y },
    topRight: { x: width - x, y },
    bottomRight: { x: width - x, y: height - y },
    bottomLeft: { x, y: height - y },
  };
}

export function normalizeCorners(corners, width, height) {
  const fallback = defaultCorners(width, height);
  const out = {};
  for (const key of CORNER_KEYS) {
    const p = corners?.[key];
    out[key] = {
      x: clamp(Number.isFinite(p?.x) ? p.x : fallback[key].x, 0, width),
      y: clamp(Number.isFinite(p?.y) ? p.y : fallback[key].y, 0, height),
    };
  }
  return out;
}

// وضوح الصورة: تباين Laplacian على نسخة مصغرة. الحادة مئات/آلاف،
// والمموّهة أرقام صغيرة — بوابة قبل الحفظ حتى لا تُحفظ فاتورة مهزوزة.
export function blurScoreFromImageData(imageData) {
  const { data, width, height } = imageData;
  if (width < 3 || height < 3) return 0;
  const gray = new Float32Array(width * height);
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    gray[p] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  }
  let sum = 0, sumSq = 0, n = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      const lap = gray[i - width] + gray[i + width] + gray[i - 1] + gray[i + 1] - 4 * gray[i];
      sum += lap; sumSq += lap * lap; n++;
    }
  }
  if (!n) return 0;
  const mean = sum / n;
  return Math.max(0, sumSq / n - mean * mean);
}

export function sharpnessVerdict(score) {
  if (score >= 120) return { level: 'sharp', label: 'الصورة واضحة' };
  if (score >= 45) return { level: 'borderline', label: 'الوضوح متوسط — قرّب وثبّت إيدك لو تقدر' };
  return { level: 'blurry', label: 'الصورة مهزوزة — صوّر تاني' };
}

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

// شكل ورقة معقول هندسيًا؟ تحديدات منافسة كتير بتكون جدولًا داخليًا
// صغيرًا أو شكلًا مقعرًا/مقلوبًا — دي تترفض قبل ما تدخل المثبت أصلًا.
export function isPlausibleQuad(corners, width, height) {
  if (!corners || !width || !height) return false;
  const pts = CORNER_KEYS.map((k) => corners[k]);
  if (pts.some((p) => !p || !Number.isFinite(p.x) || !Number.isFinite(p.y))) return false;
  let area2 = 0;
  for (let i = 0; i < 4; i++) {
    const a = pts[i], b = pts[(i + 1) % 4];
    area2 += a.x * b.y - b.x * a.y;
  }
  const areaRatio = Math.abs(area2) / 2 / (width * height);
  if (areaRatio < 0.10 || areaRatio > 0.98) return false;
  // محدّب: إشارة كل انعطاف واحدة، بلا تقاطع ولا زاوية مقلوبة
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = pts[i], b = pts[(i + 1) % 4], c = pts[(i + 2) % 4];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(cross) < 1e-6) return false;
    const s = Math.sign(cross);
    if (sign && s !== sign) return false;
    sign = s;
  }
  const avgW = (dist(pts[0], pts[1]) + dist(pts[3], pts[2])) / 2;
  const avgH = (dist(pts[0], pts[3]) + dist(pts[1], pts[2])) / 2;
  const ratio = avgW / Math.max(1, avgH);
  return ratio >= 0.3 && ratio <= 3.2;
}

// مثبت تحديد الورقة — تتبع هادئ يضبط نفسه (توضيح محمد 21 ديسمبر 2026:
// التحديد المفروض يتحرك ويضبط نفسه على حواف الورقة، مش تجميد أعمى،
// وفي نفس الوقت بلا اهتزاز ولا تناوب بين أشكال).
//
// الاكتساب: لا شكل قبل ما 4 تحديدات من آخر 5 تتجمع حوالين نفس الورقة
// في نطاق ضيق (3% من القطر) — التناوب بين شكلين ما يكملش النصاب أبدًا،
// والقفل الأول على وسيط التجمع (يقاوم القيم الشاذة).
// التتبع بعد الاكتساب: الهدف هو متوسط آخر 5 تحديدات قريبة من المعروض
// (التناوب ±اهتزاز حوالين نفس الورقة متوسطه ثابت في النص)، ومنطقة ميتة
// 0.4% من القطر تبتلع الاهتزاز الصغير فلا حركة أصلًا، ولو الورقة اتحركت
// فعلًا يتحرك المعروض ناحية الهدف بجزء من المسافة وبحد أقصى 1.8% من
// القطر في التحديث الواحد — يتبعها بهدوء ويضبط نفسه على حوافها من غير
// قفز ولا مطاردة لكل اهتزازة. الواجهة تنزلق بصريًا بين التحديثات.
// التتبع يقبل التحديد القريب من المعروض أو القريب من آخر تحديد مقبول
// (الورقة بتتحرك بخطوات صغيرة متتالية حتى لو بعدت عن المعروض المتأخر
// وراها)، أما شكل بعيد منافس ظهر فجأة فلا يسحب المعروض: إعادة الاكتساب
// محتاجة 5 تحديدات بعيدة متفقة على بعضها (نقلة مقصودة)، والغياب 8 مرات
// يفك التحديد للإطار
// الإرشادي الثابت. ثقة أقل من 0.6 وشكل غير معقول هندسيًا لا يدخلان.
export function createCornerStabilizer({
  requiredCluster = 4, historySize = 5, clusterRatio = 0.035,
  nearLockedRatio = 0.045, relockCluster = 5, maxMisses = 8,
  minConfidence = 0.55, deadbandRatio = 0.003,
  followAlpha = 0.6, maxStepRatio = 0.024, trackStepRatio = 0.05,
} = {}) {
  let locked = null;      // الشكل المعروض فعلًا (يتبع الورقة بهدوء)
  let history = [];       // آخر تحديدات أثناء البحث
  let trackHistory = [];  // آخر تحديدات قريبة أثناء التتبع
  let lastAccepted = null; // آخر تحديد دخل التتبع (بوابة الخطوة الصغيرة)
  let moveHistory = [];   // تحديدات بعيدة عن المعروض (نقلة محتملة)
  let misses = 0;
  const clone = (c) => Object.fromEntries(CORNER_KEYS.map((k) => [k, { ...c[k] }]));
  const maxShift = (a, b, diagonal) =>
    Math.max(...CORNER_KEYS.map((k) => dist(a[k], b[k]))) / diagonal;
  const medianOf = (list) => Object.fromEntries(CORNER_KEYS.map((k) => [k, {
    x: [...list.map((c) => c[k].x)].sort((m, n) => m - n)[Math.floor(list.length / 2)],
    y: [...list.map((c) => c[k].y)].sort((m, n) => m - n)[Math.floor(list.length / 2)],
  }]));
  const meanOf = (list) => Object.fromEntries(CORNER_KEYS.map((k) => [k, {
    x: list.reduce((sum, c) => sum + c[k].x, 0) / list.length,
    y: list.reduce((sum, c) => sum + c[k].y, 0) / list.length,
  }]));
  // أكبر تجمع تحديدات متفقة على نفس الورقة داخل القائمة
  const bestCluster = (list, diagonal) => {
    let best = [];
    for (const seed of list) {
      const cluster = list.filter((c) => maxShift(c, seed, diagonal) <= clusterRatio);
      if (cluster.length > best.length) best = cluster;
    }
    return best;
  };
  // تحديد مبدئي للعرض فقط: آخر 3 تحديدات متتالية متفقة — التناوب بين
  // شكلين لا يعرض شيئًا، والتقاط الفاتورة لا يستخدم المبدئي أبدًا.
  const tentativeOf = (diagonal) => {
    if (locked || history.length < 3) return null;
    const last3 = history.slice(-3);
    const ok = last3.every((c) => maxShift(c, last3[1], diagonal) <= 0.05);
    return ok ? medianOf(last3) : null;
  };
  const out = (diagonal, extra = {}) => ({
    stable: !!locked, corners: locked && clone(locked),
    tentative: tentativeOf(diagonal),
    streak: locked ? requiredCluster : history.length, misses, ...extra,
  });
  return {
    push(found, width, height, confidence = null) {
      const diagonal = Math.hypot(width, height) || 1;
      const usable = found && isPlausibleQuad(found, width, height) &&
        (confidence == null || confidence >= minConfidence);
      if (!usable) {
        misses++;
        if (locked && misses >= maxMisses) { locked = null; moveHistory = []; trackHistory = []; lastAccepted = null; }
        if (!locked && misses >= 3) history = [];
        return out(diagonal);
      }
      misses = 0;
      if (locked) {
        const nearShown = maxShift(found, locked, diagonal) <= nearLockedRatio;
        const smallStep = lastAccepted &&
          maxShift(found, lastAccepted, diagonal) <= trackStepRatio;
        if (nearShown || smallStep) {
          moveHistory = [];
          lastAccepted = clone(found);
          trackHistory = [...trackHistory, clone(found)].slice(-historySize);
          // الهدف: متوسط آخر 5 (يبتلع اهتزاز الكاشف المتناوب) + تعويض
          // تأخر المتوسط بتنبؤ سرعة الورقة من آخر تحديدين مقابل اللي
          // قبلهم — فيتبع المعروض الورقة المتحركة بلا تأخر وبلا قفز،
          // والاهتزاز المتناوب سرعته صفر فلا يحرّكه.
          const base = meanOf(trackHistory);
          let target = base;
          if (trackHistory.length >= 4) {
            // تنبؤ السرعة فقط لو خطوات كل زاوية متفقة الاتجاه (حركة
            // ورقة حقيقية) — الاهتزاز المتناوب خطواته متعاكسة فسرعته
            // صفر ولا يضخّم الحركة. التعويض بسقف 1.2% من القطر.
            const recent = meanOf(trackHistory.slice(-2));
            const before = meanOf(trackHistory.slice(-4, -2));
            const cap = diagonal * 0.012;
            target = Object.fromEntries(CORNER_KEYS.map((k) => {
              const steps = [];
              for (let i = 1; i < trackHistory.length; i++) {
                steps.push({
                  x: trackHistory[i][k].x - trackHistory[i - 1][k].x,
                  y: trackHistory[i][k].y - trackHistory[i - 1][k].y,
                });
              }
              const consistent = (axis) => {
                const big = steps.filter((st) => Math.abs(st[axis]) >= 3);
                return big.length >= 3 &&
                  (big.every((st) => st[axis] > 0) || big.every((st) => st[axis] < 0));
              };
              const vx = consistent('x') ? clamp(recent[k].x - before[k].x, -cap, cap) : 0;
              const vy = consistent('y') ? clamp(recent[k].y - before[k].y, -cap, cap) : 0;
              return [k, { x: base[k].x + vx, y: base[k].y + vy }];
            }));
          }
          const shift = maxShift(target, locked, diagonal);
          if (shift <= deadbandRatio) return out(diagonal); // اهتزاز صغير: لا حركة
          // إزاحة صغيرة = اهتزاز غالبًا فاستجابة أهدأ، وكبيرة = حركة ورقة
          const alpha = shift < 0.01 ? 0.35 : followAlpha;
          const factor = Math.min(alpha, maxStepRatio / shift);
          for (const k of CORNER_KEYS) {
            locked[k] = {
              x: locked[k].x + (target[k].x - locked[k].x) * factor,
              y: locked[k].y + (target[k].y - locked[k].y) * factor,
            };
          }
          return out(diagonal, { tracking: true });
        }
        moveHistory = [...moveHistory, clone(found)].slice(-6);
        const cluster = bestCluster(moveHistory, diagonal);
        if (cluster.length >= relockCluster) {
          locked = medianOf(cluster);
          trackHistory = cluster.map(clone);
          lastAccepted = clone(found);
          moveHistory = [];
          return out(diagonal, { relocked: true });
        }
        return out(diagonal, { rejected: true });
      }
      history = [...history, clone(found)].slice(-historySize);
      const cluster = bestCluster(history, diagonal);
      // اكتساب سريع: 3 متتالية متفقة جدًا وبثقة عالية تثبّت فورًا،
      // وإلا نصاب 4 من 5 كالمعتاد — التناوب لا يكمل أيًّا منهما.
      const last3 = history.slice(-3);
      const fastLock = last3.length === 3 && (confidence ?? 0) >= 0.75 &&
        last3.every((c) => maxShift(c, last3[1], diagonal) <= 0.025);
      if (cluster.length >= requiredCluster || fastLock) {
        const seed = fastLock && cluster.length < requiredCluster ? last3 : cluster;
        locked = medianOf(seed);
        trackHistory = seed.map(clone);
        lastAccepted = clone(found);
        history = [];
        return out(diagonal, { streak: seed.length });
      }
      return out(diagonal, { streak: cluster.length });
    },
    reset() { locked = null; history = []; moveHistory = []; trackHistory = []; lastAccepted = null; misses = 0; },
  };
}

export function outputSize(corners, maxDimension = 1800) {
  const width = Math.max(1, Math.round((dist(corners.topLeft, corners.topRight) +
    dist(corners.bottomLeft, corners.bottomRight)) / 2));
  const height = Math.max(1, Math.round((dist(corners.topLeft, corners.bottomLeft) +
    dist(corners.topRight, corners.bottomRight)) / 2));
  const scale = Math.min(1, maxDimension / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

// Homography من 4 نقاط (حل خطي 8×8) — أساس تصحيح المنظور الاحتياطي
// بكودنا، ويُستخدم أيضًا للتحقق من زوايا Scanic.
export function computeHomography(src, dst) {
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = src[i], { x: u, y: v } = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  for (let col = 0; col < 8; col++) {
    let pivot = col;
    for (let r = col + 1; r < 8; r++) if (Math.abs(A[r][col]) > Math.abs(A[pivot][col])) pivot = r;
    if (Math.abs(A[pivot][col]) < 1e-12) throw new Error('زوايا غير صالحة للقص');
    [A[col], A[pivot]] = [A[pivot], A[col]];
    [b[col], b[pivot]] = [b[pivot], b[col]];
    const div = A[col][col];
    for (let c = col; c < 8; c++) A[col][c] /= div;
    b[col] /= div;
    for (let r = 0; r < 8; r++) {
      if (r === col) continue;
      const factor = A[r][col];
      if (!factor) continue;
      for (let c = col; c < 8; c++) A[r][c] -= factor * A[col][c];
      b[r] -= factor * b[col];
    }
  }
  return [...b, 1];
}

export function applyHomography(h, x, y) {
  const w = h[6] * x + h[7] * y + h[8];
  return { x: (h[0] * x + h[1] * y + h[2]) / w, y: (h[3] * x + h[4] * y + h[5]) / w };
}

export function warpPerspective(source, corners, { maxDimension = 1800 } = {}) {
  const size = outputSize(corners, maxDimension);
  const dst = [
    { x: 0, y: 0 }, { x: size.width - 1, y: 0 },
    { x: size.width - 1, y: size.height - 1 }, { x: 0, y: size.height - 1 },
  ];
  const srcPts = CORNER_KEYS.map((k) => corners[k]);
  const inv = computeHomography(dst, srcPts);
  const sctx = source.getContext('2d', { willReadFrequently: true });
  const srcData = sctx.getImageData(0, 0, source.width, source.height);
  const out = document.createElement('canvas');
  out.width = size.width; out.height = size.height;
  const octx = out.getContext('2d');
  const outData = octx.createImageData(size.width, size.height);
  const sd = srcData.data, od = outData.data, sw = source.width, sh = source.height;
  for (let y = 0; y < size.height; y++) {
    for (let x = 0; x < size.width; x++) {
      const p = applyHomography(inv, x, y);
      const o = (y * size.width + x) * 4;
      if (p.x < 0 || p.y < 0 || p.x > sw - 1 || p.y > sh - 1) {
        od[o] = od[o + 1] = od[o + 2] = 255; od[o + 3] = 255; continue;
      }
      const x0 = Math.floor(p.x), y0 = Math.floor(p.y);
      const x1 = Math.min(sw - 1, x0 + 1), y1 = Math.min(sh - 1, y0 + 1);
      const fx = p.x - x0, fy = p.y - y0;
      for (let c = 0; c < 4; c++) {
        const top = sd[(y0 * sw + x0) * 4 + c] * (1 - fx) + sd[(y0 * sw + x1) * 4 + c] * fx;
        const bot = sd[(y1 * sw + x0) * 4 + c] * (1 - fx) + sd[(y1 * sw + x1) * 4 + c] * fx;
        od[o + c] = top * (1 - fy) + bot * fy;
      }
    }
  }
  octx.putImageData(outData, 0, 0);
  return out;
}

function canvasToFile(canvas, name, type = 'image/webp', quality = 0.86) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) return reject(new Error('تعذر تجهيز الصورة'));
      const ext = blob.type.includes('webp') ? 'webp' : 'jpg';
      resolve(new File([blob], name.replace(/\.[^.]+$/, '') + '.' + ext, { type: blob.type }));
    }, type, quality);
  });
}

async function loadScanic() {
  // تحميل كسول محلي من vendor/ — بلا CDN، ولا يُفعَّل كاشف ML أبدًا.
  try {
    const mod = await import('./vendor/scanic.js');
    if (typeof mod.scanDocument === 'function') return mod;
  } catch { /* تعذر التحميل: الزوايا اليدوية والقص بكودنا */ }
  return null;
}

const el = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
};
const button = (cls, text, onClick) => {
  const b = el('button', cls, text);
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
};

// كشف الحواف بتمريرتين: أساسية، وإنقاذ بعتبات Canny منخفضة عند فشلها
// فقط (انظر detectRaw داخل الكاميرا). مُصدَّرة للاختبار والقياس المحلي.
export async function detectDocumentCorners(mod, source, width, height,
  { maxProcessingDimension = 900 } = {}) {
  if (!mod?.scanDocument) return null;
  const attempt = async (extra) => {
    try {
      const result = await mod.scanDocument(source, {
        mode: 'detect', detector: 'classical',
        maxProcessingDimension, minDetectionConfidence: 0, ...extra,
      });
      if (result?.corners) {
        const corners = normalizeCorners(result.corners, width, height);
        if (isPlausibleQuad(corners, width, height)) {
          return { corners, confidence: result.confidence ?? null, isValid: result.isValid ?? null };
        }
      }
      return { corners: null, confidence: result?.confidence ?? null, isValid: result?.isValid ?? null };
    } catch { return { corners: null, confidence: null, isValid: null }; }
  };
  const base = await attempt({});
  if (base.corners && base.isValid !== false && (base.confidence ?? 0) >= 0.6) return base;
  const rescue = await attempt({ lowThreshold: 15, highThreshold: 45 });
  if (rescue.corners && rescue.isValid !== false && (rescue.confidence ?? 0) >= 0.6) {
    return { ...rescue, rescued: true };
  }
  if (base.corners && base.isValid !== false) return base;
  if (rescue.corners && rescue.isValid !== false) return rescue;
  return null;
}

export async function openDocumentCamera({
  onSave,
  onSystemCamera,
  initialFile = null,
  initialCorners = null,
  scanicLoader = loadScanic,
} = {}) {
  const scanicPromise = Promise.resolve().then(() => scanicLoader()).catch(() => null);
  let scanic = null;
  scanicPromise.then((mod) => { scanic = mod; updateStatus(); });

  const overlay = el('div', 'cam-overlay');
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', 'كاميرا الشال لتصوير المستند');
  const sheet = el('section', 'cam-sheet');
  const head = el('div', 'cam-head');
  const titleWrap = el('div');
  titleWrap.append(el('div', 'cam-title', 'كاميرا الشال'), el('div', 'cam-sub', 'فاتورة واضحة ومقصوصة على قد الورقة'));
  const closeBtn = button('cam-close', '✕', () => close());
  closeBtn.setAttribute('aria-label', 'إغلاق الكاميرا');
  head.append(titleWrap, closeBtn);
  const status = el('div', 'cam-status', 'بنجهّز الكاميرا…');
  const stage = el('div', 'cam-stage');
  const actions = el('div', 'cam-actions');
  sheet.append(head, status, stage, actions);
  overlay.append(sheet);
  document.body.append(overlay);
  document.body.classList.add('cam-open');

  const uploadIn = el('input', 'hidden-file');
  uploadIn.type = 'file';
  uploadIn.accept = 'image/*';
  overlay.append(uploadIn);

  let stream = null;
  let detectTimer = 0;
  let cancelLiveAnim = null;
  let sourceCanvas = null;
  let originalFile = null;
  let corners = null;
  let blurScore = 0;
  let blurOverride = false;
  let autoDetected = false;
  let correctedCanvas = null;
  let objectUrls = [];
  let closed = false;

  let lastStatusExtra = '';
  function updateStatus(extra) {
    if (closed) return;
    if (extra != null) lastStatusExtra = extra;
    const engine = scanic ? 'كشف الحواف التلقائي شغال' : 'زوايا يدوية';
    status.textContent = lastStatusExtra ? `${lastStatusExtra} · ${engine}` : engine;
  }
  function trackUrl(url) { objectUrls.push(url); return url; }
  function stopStream() {
    clearInterval(detectTimer);
    cancelLiveAnim?.(); cancelLiveAnim = null;
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
  }
  function close() {
    closed = true;
    stopStream();
    objectUrls.forEach((u) => URL.revokeObjectURL(u));
    overlay.remove();
    document.body.classList.remove('cam-open');
    document.removeEventListener('keydown', onKey);
  }
  function onKey(e) { if (e.key === 'Escape') close(); }
  document.addEventListener('keydown', onKey);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });

  function quadSvg(points, width, height) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'cam-quad');
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    svg.setAttribute('preserveAspectRatio', 'none');
    const poly = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
    poly.setAttribute('points', CORNER_KEYS.map((k) => `${points[k].x},${points[k].y}`).join(' '));
    svg.append(poly);
    return svg;
  }

  async function detectRaw(source, width, height, opts) {
    const mod = scanic || await scanicPromise;
    return detectDocumentCorners(mod, source, width, height, opts);
  }
  async function detectOn(source, width, height, opts) {
    return (await detectRaw(source, width, height, opts))?.corners || null;
  }

  async function showLive() {
    stopStream();
    stage.replaceChildren();
    actions.replaceChildren();
    const video = el('video', 'cam-video');
    video.playsInline = true;
    video.muted = true;
    video.autoplay = true;
    const frame = el('div', 'cam-frame');
    frame.append(video);
    stage.append(frame);
    const captureBtn = button('cam-btn gold', 'التقاط الفاتورة', async () => {
      if (!video.videoWidth) return;
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth; canvas.height = video.videoHeight;
      canvas.getContext('2d').drawImage(video, 0, 0);
      const file = await canvasToFile(canvas, 'فاتورة-أصل.jpg', 'image/jpeg', 0.92);
      await showEditor(canvas, file, liveCorners);
    });
    const uploadBtn = button('cam-btn', 'رفع صورة', () => uploadIn.click());
    const systemBtn = button('cam-btn', 'كاميرا النظام', () => { close(); onSystemCamera?.(); });
    let liveCorners = null;
    let tentativeCorners = null;
    let liveStabilizer = null;
    let liveDraw = null;
    let clearLiveDisplay = null;
    const resetBtn = button('cam-btn', 'إعادة التحديد', () => {
      liveStabilizer?.reset();
      liveCorners = null;
      clearLiveDisplay?.();
      liveDraw?.();
      updateStatus('بنحدد الورقة… ثبّت إيدك');
    });
    actions.append(captureBtn, uploadBtn, resetBtn, systemBtn);
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1440 } },
        audio: false,
      });
      video.srcObject = stream;
      await video.play();
      // تركيز مستمر إن دعمه الجهاز — حواف أحدّ وتحديد أثبت (تجاهل صامت)
      try {
        await stream.getVideoTracks()[0]?.applyConstraints({ advanced: [{ focusMode: 'continuous' }] });
      } catch { /* غير مدعوم هنا */ }
      updateStatus('بنحدد الورقة… ثبّت إيدك');
      // شكل واحد ثابت يُحدَّث في مكانه — لا حذف وإعادة إنشاء كل مرة
      // (كان يرفّ ويعرض أشكالًا متحركة)، ولا شكل قبل ثبات التحديد:
      // قبل الثبات إطار إرشادي ثابت فقط.
      let quadEl = null;
      // المعروض ينزلق بصريًا ناحية هدف المثبت بين تحديثات الكشف (كل
      // 300ms) فالحركة ناعمة متصلة، لا خطوات ولا اهتزاز. الالتقاط
      // يستخدم هدف المثبت نفسه (liveCorners) لا المعروض المنزلق.
      let displayCorners = null;
      let animId = 0;
      let lastAnimTs = 0;
      clearLiveDisplay = () => { displayCorners = null; tentativeCorners = null; };
      const drawQuad = () => {
        if (!video.videoWidth) return;
        frame.style.setProperty('--cam-ratio', String(video.videoWidth / video.videoHeight));
        frame.style.aspectRatio = `${video.videoWidth} / ${video.videoHeight}`;
        const points = displayCorners || tentativeCorners ||
          defaultCorners(video.videoWidth, video.videoHeight, 0.06);
        if (!quadEl) { quadEl = quadSvg(points, video.videoWidth, video.videoHeight); frame.append(quadEl); }
        quadEl.setAttribute('viewBox', `0 0 ${video.videoWidth} ${video.videoHeight}`);
        quadEl.querySelector('polygon').setAttribute('points',
          CORNER_KEYS.map((k) => `${points[k].x},${points[k].y}`).join(' '));
        quadEl.classList.toggle('stable', !!liveCorners);
        quadEl.classList.toggle('tentative', !liveCorners && !!tentativeCorners);
      };
      const animateQuad = (ts) => {
        animId = requestAnimationFrame(animateQuad);
        if (!liveCorners) { displayCorners = null; lastAnimTs = ts; drawQuad(); return; }
        if (!displayCorners) {
          displayCorners = Object.fromEntries(CORNER_KEYS.map((k) => [k, { ...liveCorners[k] }]));
          lastAnimTs = ts; drawQuad(); return;
        }
        const dt = Math.min(100, Math.max(0, ts - lastAnimTs));
        lastAnimTs = ts;
        const factor = 1 - Math.exp(-dt / 140); // انزلاق هادئ ~140ms
        let maxMove = 0;
        for (const k of CORNER_KEYS) {
          const dx = liveCorners[k].x - displayCorners[k].x;
          const dy = liveCorners[k].y - displayCorners[k].y;
          maxMove = Math.max(maxMove, Math.hypot(dx, dy));
          displayCorners[k] = {
            x: displayCorners[k].x + dx * factor,
            y: displayCorners[k].y + dy * factor,
          };
        }
        if (maxMove < 0.5) displayCorners = Object.fromEntries(
          CORNER_KEYS.map((k) => [k, { ...liveCorners[k] }]));
        drawQuad();
      };
      cancelLiveAnim = () => cancelAnimationFrame(animId);
      drawQuad();
      animId = requestAnimationFrame(animateQuad);
      const stabilizer = createCornerStabilizer();
      liveStabilizer = stabilizer;
      liveDraw = drawQuad;
      let detecting = false; // كشف واحد في المرة — لا تحديثات متزامنة متنافسة
      const probe = document.createElement('canvas');
      detectTimer = setInterval(async () => {
        if (!video.videoWidth || closed || detecting) return;
        detecting = true;
        try {
          // الكشف على نسخة 900px (كانت 720 فتضيع دقة الزوايا عند
          // التكبير للإطار الكامل) — واحد في المرة فلا تنافس
          const scale = Math.min(1, 900 / Math.max(video.videoWidth, video.videoHeight));
          probe.width = Math.round(video.videoWidth * scale);
          probe.height = Math.round(video.videoHeight * scale);
          probe.getContext('2d').drawImage(video, 0, 0, probe.width, probe.height);
          const raw = await detectRaw(probe, probe.width, probe.height);
          const foundSmall = raw?.corners;
          const found = foundSmall && Object.fromEntries(CORNER_KEYS.map((k) => [k, {
            x: foundSmall[k].x / scale, y: foundSmall[k].y / scale,
          }]));
          const usable = raw && raw.isValid !== false ? found : null;
          const result = stabilizer.push(usable, video.videoWidth, video.videoHeight, raw?.confidence ?? null);
          const wasStable = !!liveCorners;
          liveCorners = result.corners;
          tentativeCorners = result.tentative && Object.fromEntries(CORNER_KEYS.map((k) => [k, {
            x: result.tentative[k].x, y: result.tentative[k].y,
          }]));
          drawQuad();
          if (result.stable && !wasStable) updateStatus('اتحددت الورقة — التقط الفاتورة');
          else if (!result.stable && wasStable) updateStatus('بنحدد الورقة… ثبّت إيدك');
          else if (!result.stable && tentativeCorners) updateStatus('شايف الورقة — بنثبّت التحديد، ثبّت إيدك');
          else if (!result.stable && result.misses >= 6) {
            updateStatus('مش شايف حواف الورقة — قرّبها تملأ الإطار على خلفية مختلفة وزوّد الإضاءة');
          }
        } finally { detecting = false; }
      }, 250);
    } catch {
      status.textContent = 'الكاميرا الحية غير متاحة هنا — ارفع صورة أو استخدم كاميرا النظام';
      frame.replaceChildren(el('div', 'cam-empty', '📷'));
    }
  }

  function measureBlur(canvas) {
    const scale = Math.min(1, 640 / Math.max(canvas.width, canvas.height));
    const small = document.createElement('canvas');
    small.width = Math.max(3, Math.round(canvas.width * scale));
    small.height = Math.max(3, Math.round(canvas.height * scale));
    const ctx = small.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(canvas, 0, 0, small.width, small.height);
    return blurScoreFromImageData(ctx.getImageData(0, 0, small.width, small.height));
  }

  async function showEditor(canvas, file, presetCorners = null) {
    stopStream();
    sourceCanvas = canvas;
    originalFile = file;
    blurOverride = false;
    correctedCanvas = null;
    blurScore = measureBlur(canvas);
    corners = normalizeCorners(presetCorners || initialCorners, canvas.width, canvas.height);
    autoDetected = false;
    if (!initialCorners) {
      // إعادة كشف على الصورة الكاملة الملتقطة (أدق من معاينة 900px):
      // تُعتمد إن اتفقت مع تحديد المعاينة، وإلا يبقى ما رآه محمد
      const found = await detectOn(canvas, canvas.width, canvas.height,
        { maxProcessingDimension: 1600 });
      if (found) {
        const diag = Math.hypot(canvas.width, canvas.height) || 1;
        const shift = Math.max(...CORNER_KEYS.map((k) =>
          Math.hypot(found[k].x - corners[k].x, found[k].y - corners[k].y))) / diag;
        if (!presetCorners || shift <= 0.07) { corners = found; autoDetected = true; }
      }
    }
    const verdict = sharpnessVerdict(blurScore);
    updateStatus(autoDetected ? `${verdict.label} · اتكشفت الحواف تلقائيًا، راجع الزوايا` : verdict.label);

    const frame = el('div', 'cam-frame editor');
    frame.style.setProperty('--cam-ratio', String(canvas.width / canvas.height));
    frame.style.aspectRatio = `${canvas.width} / ${canvas.height}`;
    const img = el('img', 'cam-img');
    img.alt = 'معاينة الفاتورة قبل القص';
    img.src = trackUrl(URL.createObjectURL(file));
    frame.append(img);
    const handles = {};
    const redraw = () => {
      frame.querySelector('.cam-quad')?.remove();
      const quad = quadSvg(corners, canvas.width, canvas.height);
      quad.classList.add('stable');
      frame.append(quad);
      for (const key of CORNER_KEYS) {
        const handle = handles[key];
        handle.style.left = `${(corners[key].x / canvas.width) * 100}%`;
        handle.style.top = `${(corners[key].y / canvas.height) * 100}%`;
      }
    };
    for (const key of CORNER_KEYS) {
      const handle = button('cam-handle', '', () => {});
      handle.setAttribute('aria-label', 'سحب زاوية الفاتورة');
      handle.append(el('span', 'cam-handle-dot'));
      handle.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        handle.setPointerCapture(e.pointerId);
        const move = (ev) => {
          const rect = img.getBoundingClientRect();
          corners[key] = {
            x: clamp(((ev.clientX - rect.left) / rect.width) * canvas.width, 0, canvas.width),
            y: clamp(((ev.clientY - rect.top) / rect.height) * canvas.height, 0, canvas.height),
          };
          redraw();
        };
        const up = () => {
          handle.removeEventListener('pointermove', move);
          handle.removeEventListener('pointerup', up);
          handle.removeEventListener('pointercancel', up);
        };
        handle.addEventListener('pointermove', move);
        handle.addEventListener('pointerup', up);
        handle.addEventListener('pointercancel', up);
      });
      handles[key] = handle;
      frame.append(handle);
    }
    stage.replaceChildren(frame);
    redraw();

    const applyBtn = button('cam-btn gold', 'قص وتصحيح المنظور', async () => {
      if (verdict.level === 'blurry' && !blurOverride) {
        status.textContent = 'الصورة مهزوزة — صوّر تاني، أو اختار المتابعة رغم الضبابية';
        return;
      }
      applyBtn.disabled = true;
      try {
        const mod = scanic || await scanicPromise;
        if (mod?.extractDocument) {
          const result = await mod.extractDocument(canvas, corners, { output: 'canvas' });
          if (result?.success && result.output?.getContext) correctedCanvas = result.output;
        }
        if (!correctedCanvas) correctedCanvas = warpPerspective(canvas, corners);
        showPreview();
      } catch (e) {
        status.textContent = e.message || 'تعذر قص الصورة';
        applyBtn.disabled = false;
      }
    });
    const retakeBtn = button('cam-btn', 'إعادة تصوير', () => showLive());
    const uploadBtn = button('cam-btn', 'رفع صورة أخرى', () => uploadIn.click());
    const redetectBtn = button('cam-btn', 'إعادة تحديد الحواف', async () => {
      redetectBtn.disabled = true;
      const found = await detectOn(canvas, canvas.width, canvas.height,
        { maxProcessingDimension: 1600 });
      redetectBtn.disabled = false;
      if (found) { corners = found; autoDetected = true; redraw(); updateStatus('اتحددت الحواف — راجع الزوايا'); }
      else updateStatus('ما لقيناش حواف واضحة — حرّك الزوايا بإيدك');
    });
    actions.replaceChildren(applyBtn, redetectBtn, retakeBtn, uploadBtn);
    if (verdict.level === 'blurry') {
      const overrideBtn = button('cam-btn warn', 'المتابعة رغم الضبابية', () => {
        blurOverride = true;
        overrideBtn.remove();
        updateStatus('تمام، هنكمل بالصورة دي');
      });
      actions.append(overrideBtn);
    }
  }

  function showPreview() {
    updateStatus('راجع المصححة قبل الحفظ');
    const frame = el('div', 'cam-frame preview');
    const img = el('img', 'cam-img');
    img.alt = 'الفاتورة بعد القص وتصحيح المنظور';
    correctedCanvas.toBlob((blob) => { if (blob) img.src = trackUrl(URL.createObjectURL(blob)); }, 'image/webp', 0.86);
    frame.append(img);
    const meta = el('div', 'cam-meta',
      `المصححة ${correctedCanvas.width}×${correctedCanvas.height} · الأصل محفوظ كما هو`);
    stage.replaceChildren(frame, meta);
    const saveBtn = button('cam-btn gold', 'حفظ الأصل والمصححة', async () => {
      saveBtn.disabled = true;
      try {
        const correctedFile = await canvasToFile(correctedCanvas, 'فاتورة-مصححة.webp');
        await onSave?.({
          originalFile, correctedFile, corners: { ...corners },
          blurScore, sharpness: sharpnessVerdict(blurScore).level,
        });
        close();
      } catch (e) {
        status.textContent = e.message || 'تعذر الحفظ';
        saveBtn.disabled = false;
      }
    });
    const editBtn = button('cam-btn', 'تعديل الزوايا', () => showEditor(sourceCanvas, originalFile, corners));
    const retakeBtn = button('cam-btn', 'إعادة تصوير', () => showLive());
    actions.replaceChildren(saveBtn, editBtn, retakeBtn);
  }

  uploadIn.addEventListener('change', async () => {
    const file = uploadIn.files?.[0];
    uploadIn.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) { status.textContent = 'اختار صورة فاتورة'; return; }
    await loadFile(file);
  });

  async function loadFile(file) {
    const bitmap = await createImageBitmap(file).catch(() => null);
    const canvas = document.createElement('canvas');
    if (bitmap) {
      const scale = Math.min(1, 2400 / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.round(bitmap.width * scale);
      canvas.height = Math.round(bitmap.height * scale);
      canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      bitmap.close?.();
    } else {
      const img = new Image();
      img.src = trackUrl(URL.createObjectURL(file));
      await img.decode();
      const scale = Math.min(1, 2400 / Math.max(img.naturalWidth, img.naturalHeight));
      canvas.width = Math.round(img.naturalWidth * scale);
      canvas.height = Math.round(img.naturalHeight * scale);
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    }
    const preset = initialCorners && file === initialFile
      ? {
          topLeft: { x: initialCorners.topLeft.x * canvas.width, y: initialCorners.topLeft.y * canvas.height },
          topRight: { x: initialCorners.topRight.x * canvas.width, y: initialCorners.topRight.y * canvas.height },
          bottomRight: { x: initialCorners.bottomRight.x * canvas.width, y: initialCorners.bottomRight.y * canvas.height },
          bottomLeft: { x: initialCorners.bottomLeft.x * canvas.width, y: initialCorners.bottomLeft.y * canvas.height },
        }
      : null;
    await showEditor(canvas, file, preset);
  }

  sheet.tabIndex = -1;
  sheet.focus({ preventScroll: true });
  if (initialFile) await loadFile(initialFile);
  else await showLive();
  return { close };
}
