// النسخ التلقائي على Google Drive — مشروعات التشطيب
// مجلد واحد باسم التطبيق الدقيق ومسار معروف مكتوب داخل التطبيق،
// صلاحية drive.file فقط، والتوكن في الذاكرة فقط (لا يُحفظ أبدًا).
// نفس نمط يومية الشال، وJSON اليدوي باقٍ خطة بديلة.

export const DEFAULT_CLIENT_ID = '446468740090-2jvm089jmoiqjtsjql597ls96d8g1go3.apps.googleusercontent.com';
export const SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const CFG_KEY = 'finishing-drive-config-v1';
export const FOLDER_NAME = 'مشروعات التشطيب - نسخ احتياطية';
export const INDEX_NAME = 'مشروعات-التشطيب-فهرس-النسخ.txt';
export const PATH_TEXT = 'Google Drive / ' + FOLDER_NAME + ' / elshall-finishing-backup-YYYY-MM-DD-HHmm.json';
export const INDEX_TEXT = [
  'مشروعات التشطيب - نسخ احتياطية', '',
  'المسار: ' + PATH_TEXT, '',
  'هذه الملفات نسخ احتياطية تلقائية من تطبيق مشروعات التشطيب (مكتب الشال للتشطيبات المعمارية).',
  'كل ملف elshall-finishing-backup-*.json نسخة كاملة: المشروعات والبنود والأطراف والحركات والكشوف وصور الفواتير.',
  'ملفات elshall-finishing-safety-before-restore-*.json نسخة أمان قبل أي استعادة.',
  'لا تعدّل هذه الملفات يدويًا. الاستعادة من داخل التطبيق: الإعدادات ← نسخ Drive والاستعادة.',
  'صلاحية التطبيق drive.file: يرى فقط الملفات التي أنشأها بنفسه، ولا يرى باقي ملفات Drive.',
].join('\n');

const pad = (n) => String(n).padStart(2, '0');
export const stamp = (d = new Date()) =>
  d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes());
export const dayKey = (d = new Date()) =>
  d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
export const fileName = (kind, d) => kind === 'safety'
  ? 'elshall-finishing-safety-before-restore-' + stamp(d) + '.json'
  : 'elshall-finishing-backup-' + stamp(d) + '.json';
export const validClientId = (v) => /^[0-9A-Za-z_-]+\.apps\.googleusercontent\.com$/.test(String(v || '').trim());

export async function hashText(text) {
  try {
    const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return 'sha256-' + [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('') + '-' + text.length;
  } catch {
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
    return 'fnv-' + (h >>> 0).toString(16).padStart(8, '0') + '-' + text.length;
  }
}

// مجدول يمنع التكرار: تغييرات متلاحقة تُدمج في نسخة واحدة،
// ولو النسخ شغال ينتظر دوره مرة واحدة بعد ما يخلص.
export function createScheduler(run, delay = 15000, setT = setTimeout, clearT = clearTimeout) {
  let timer = null, busy = false, queued = false;
  async function fire() {
    timer = null;
    if (busy) { queued = true; return; }
    busy = true;
    try { await run(); } catch { /* الخطأ يظهر في لوحة الإعدادات */ } finally {
      busy = false;
      if (queued) { queued = false; timer = setT(fire, delay); }
    }
  }
  return {
    schedule() { if (busy) { queued = true; return; } if (timer) clearT(timer); timer = setT(fire, delay); },
    now() { if (timer) { clearT(timer); timer = null; } return fire(); },
    get busy() { return busy; },
  };
}

// معاينة نسخة قبل الاستعادة: تحقق من أنها نسخة مشروعات التشطيب فعلًا،
// وعدّ محتواها ليعرض على المستخدم قبل أي استبدال.
export function previewSnapshot(snap) {
  if (!snap || snap.app !== 'finishing-app' || !snap.data ||
      !Array.isArray(snap.data.projects) || !Array.isArray(snap.data.transactions)) {
    throw new Error('الملف مش نسخة صالحة لمشروعات التشطيب');
  }
  const n = (k) => (Array.isArray(snap.data[k]) ? snap.data[k].length : 0);
  return {
    exportedAt: snap.exportedAt || '',
    projects: n('projects'), transactions: n('transactions'), parties: n('parties'),
    items: n('items'), statements: n('statements'), attachments: n('attachments'),
    officeParties: n('officeParties'), officeEntries: n('officeEntries'), officeWorkItems: n('officeWorkItems'),
  };
}

const qName = (name) => "name = '" + String(name).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";

export function createClient(deps) {
  async function api(url, opts = {}) {
    const token = await deps.getToken(!!opts.interactive);
    if (!token) { const e = Error('يلزم تسجيل دخول Google أولًا'); e.code = 'DRIVE_NO_TOKEN'; throw e; }
    let res;
    try {
      res = await deps.fetch(url, {
        method: opts.method || 'GET',
        headers: Object.assign({}, opts.headers || {}, { Authorization: 'Bearer ' + token }),
        body: opts.body,
      });
    } catch {
      const err = Error('لا يوجد اتصال بالإنترنت؛ بياناتك على الفون محفوظة وسيُعاد النسخ عند عودة الاتصال');
      err.code = 'DRIVE_OFFLINE'; throw err;
    }
    if (res.status === 401) {
      if (deps.onAuthError) deps.onAuthError();
      const e = Error('انتهت جلسة Google؛ سجّل الدخول من جديد لإكمال النسخ. بياناتك لم تتأثر');
      e.code = 'DRIVE_AUTH'; throw e;
    }
    if (!res.ok) {
      let detail = '';
      try { const j = await res.clone().json(); detail = (j.error && j.error.message) || ''; } catch { /* بلا تفاصيل */ }
      throw Error('رفض Google Drive الطلب (' + res.status + ')' + (detail ? ': ' + detail : ''));
    }
    return res;
  }
  const apiJson = async (url, opts) => (await api(url, opts)).json();

  async function findFolder(interactive) {
    const q = encodeURIComponent(qName(FOLDER_NAME) + " and mimeType = 'application/vnd.google-apps.folder' and trashed = false");
    const j = await apiJson('https://www.googleapis.com/drive/v3/files?q=' + q + '&fields=files(id,name)&pageSize=5', { interactive });
    return (j.files && j.files[0]) || null;
  }
  const createFolder = (interactive) => apiJson('https://www.googleapis.com/drive/v3/files?fields=id,name', {
    interactive, method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: FOLDER_NAME, mimeType: 'application/vnd.google-apps.folder',
      description: 'نسخ احتياطية تلقائية من تطبيق مشروعات التشطيب' }),
  });

  async function uploadText(folderId, name, text, mime, description, interactive) {
    const meta = { name, parents: [folderId], mimeType: mime, description: description || '' };
    const bytes = new TextEncoder().encode(text);
    if (bytes.length <= 4 * 1024 * 1024) {
      const boundary = 'finishing-' + Math.random().toString(36).slice(2) + Date.now().toString(36);
      const body = '--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + JSON.stringify(meta) +
        '\r\n--' + boundary + '\r\nContent-Type: ' + mime + '; charset=UTF-8\r\n\r\n' + text + '\r\n--' + boundary + '--';
      return apiJson('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,size,createdTime',
        { interactive, method: 'POST', headers: { 'Content-Type': 'multipart/related; boundary=' + boundary }, body });
    }
    // نسخة كبيرة (صور فواتير كتير): رفع مجزأ قابل للاستئناف.
    const start = await api('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,size,createdTime',
      { interactive, method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Upload-Content-Type': mime, 'X-Upload-Content-Length': String(bytes.length) },
        body: JSON.stringify(meta) });
    const session = start.headers && start.headers.get ? start.headers.get('Location') : null;
    if (!session) throw Error('لم يبدأ Google Drive جلسة الرفع الكبيرة');
    const CH = 4 * 1024 * 1024;
    let last = null;
    for (let off = 0; off < bytes.length; off += CH) {
      const part = bytes.subarray(off, Math.min(bytes.length, off + CH));
      const token = await deps.getToken(!!interactive);
      let res;
      try {
        res = await deps.fetch(session, { method: 'PUT',
          headers: { Authorization: 'Bearer ' + token, 'Content-Length': String(part.length),
            'Content-Range': 'bytes ' + off + '-' + (off + part.length - 1) + '/' + bytes.length }, body: part });
      } catch { const err = Error('انقطع الاتصال أثناء رفع النسخة؛ بياناتك محفوظة وسيُعاد النسخ لاحقًا'); err.code = 'DRIVE_OFFLINE'; throw err; }
      if (res.status === 401) { if (deps.onAuthError) deps.onAuthError(); const e = Error('انتهت جلسة Google أثناء الرفع'); e.code = 'DRIVE_AUTH'; throw e; }
      if (res.status === 308) continue;
      if (!res.ok) throw Error('فشل رفع النسخة إلى Google Drive (' + res.status + ')');
      last = await res.json();
    }
    if (!last) throw Error('لم يؤكد Google Drive اكتمال الرفع');
    return last;
  }

  async function ensureIndex(folderId, interactive) {
    const q = encodeURIComponent(qName(INDEX_NAME) + " and '" + folderId + "' in parents and trashed = false");
    const j = await apiJson('https://www.googleapis.com/drive/v3/files?q=' + q + '&fields=files(id,name)&pageSize=1', { interactive });
    if (j.files && j.files[0]) return j.files[0];
    return uploadText(folderId, INDEX_NAME, INDEX_TEXT, 'text/plain', 'فهرس ووصف نسخ مشروعات التشطيب', interactive);
  }

  async function listBackups(folderId, interactive) {
    const q = encodeURIComponent("'" + folderId + "' in parents and trashed = false and name contains 'elshall-finishing-'");
    const j = await apiJson('https://www.googleapis.com/drive/v3/files?q=' + q +
      '&fields=files(id,name,size,createdTime)&orderBy=createdTime desc&pageSize=30', { interactive });
    return (j.files || []).filter((f) => /^elshall-finishing-(backup|safety-before-restore)-.*\.json$/.test(f.name));
  }

  const downloadText = async (fileId, interactive) =>
    (await api('https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(fileId) + '?alt=media', { interactive })).text();

  return { api, apiJson, findFolder, createFolder, uploadText, ensureIndex, listBackups, downloadText };
}
