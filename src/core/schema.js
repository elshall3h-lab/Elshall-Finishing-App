// تعريفات ثابتة: أنواع الحركات، الحقول الظاهرة لكل نوع، وبنود التشطيب الافتراضية.
// details = تفاصيل اختيارية داخل البند (بيان + متر + سعر + إجمالي)، وبدونها يُدخل السعر فقط.
// discount = خصم اختياري من المورد/الصنايعي/المقاول: grossAmount قبل الخصم،
// وamount هو الصافي بعد الخصم دائمًا، فكل الحسابات القديمة تعمل على الصافي.
// سطر الخصم يظهر فقط لو الخصم أكبر من صفر، ولو صفر أو فاضي يختفي تمامًا.

// kind: cost = تدخل في تكلفة المشروع وحساب العميل
//       payment = دفعة لطرف (تخصم من رصيده ولا تدخل التكلفة مرة ثانية)
//       collection = تحصيل من العميل
//       adjustment = تسوية في حساب المورد فقط (فرق سعر) لا تظهر للعميل
export const TX_TYPES = {
  material:          { label: 'شراء خامات',          kind: 'cost',       fields: ['item', 'desc', 'details', 'amount', 'discount', 'party', 'pay'] },
  labor:             { label: 'مصنعيات',             kind: 'cost',       fields: ['item', 'desc', 'details', 'amount', 'discount', 'party', 'pay'] },
  supply_only:       { label: 'توريد فقط',           kind: 'cost',       fields: ['item', 'desc', 'details', 'amount', 'discount', 'party', 'pay'] },
  install_only:      { label: 'تركيب فقط',           kind: 'cost',       fields: ['item', 'desc', 'details', 'amount', 'discount', 'party', 'pay'] },
  supply_install:    { label: 'توريد وتركيب شامل',   kind: 'cost',       fields: ['item', 'desc', 'details', 'amount', 'discount', 'party', 'pay'] },
  lump_sum:          { label: 'مقطوعية',             kind: 'cost',       fields: ['item', 'desc', 'details', 'amount', 'discount', 'party', 'pay'] },
  petty:             { label: 'مصروفات ونثريات',     kind: 'cost',       fields: ['desc', 'amount'] },
  admin_other:       { label: 'مصروفات إدارية وأتعاب أخرى', kind: 'cost', fields: ['desc', 'amount', 'party', 'pay'] },
  contractor_payment:{ label: 'دفعة لمقاول أو مورد', kind: 'payment',    fields: ['desc', 'amount', 'party', 'method'] },
  client_collection: { label: 'تحصيل من العميل',     kind: 'collection', fields: ['desc', 'amount', 'method'] },
  supplier_adjustment:{ label: 'تسوية / فرق سعر في حساب المورد', kind: 'adjustment', fields: ['desc', 'amount', 'party'] },
};

export const PAYMENT_STATUS = { paid: 'مدفوع', credit: 'آجل' };
export const PAYMENT_METHODS = ['cash', 'transfer', 'cheque', 'wallet'];
export const PARTY_KINDS = ['supplier', 'craftsman', 'contractor', 'other'];
export const PROJECT_STATUS = ['active', 'paused', 'done', 'archived'];

export const DEFAULT_ITEMS = [
  'أعمال التكسير والإزالة', 'أعمال البناء والمحارة', 'العزل', 'السباكة والصرف',
  'الكهرباء والتأسيس', 'النجارة والأبواب', 'الألوميتال', 'الرخام والجرانيت',
  'السيراميك والبورسلين', 'الجبس والأسقف المعلقة', 'الدهانات', 'الأرضيات',
  'الزجاج والإكسسوارات', 'أعمال الحدادة', 'التكييف', 'النظافة والتسليم',
  'النثريات والمشتريات المتفرقة',
];

// مخازن قاعدة البيانات. كل مخزن: المفتاح الأساسي + الفهارس.
export const STORES = {
  projects:     { indexes: ['status'] },
  items:        { indexes: ['archived'] },
  parties:      { indexes: ['kind'] },
  // دفتر Elshall Office المستقل: أطرافه وقيوده اليدوية فقط،
  // لا يقرأ حركات المشروع ولا كشف العميل ولا بوابة الأطراف.
  officeParties:{ indexes: ['kind'] },
  officeEntries:{ indexes: ['officePartyId', 'date', 'kind'] },
  // تفاصيل شغل الطرف (شباك مطبخ مثلًا: عدد وسعر) في شاشة منفصلة،
  // لا تدخل قيود المستحق ولا الدفعات ولا تغيّر الباقي.
  officeWorkItems:{ indexes: ['officePartyId', 'date'] },
  transactions: { indexes: ['projectId', 'itemId', 'partyId', 'date'] },
  attachments:  { indexes: ['transactionId', 'projectId', 'officePartyId'] },
  estimates:    { indexes: ['projectId'] },
  feeSettings:  { indexes: ['projectId'] },
  statements:   { indexes: ['projectId'] },
  auditLog:     { indexes: ['storeName', 'recordId'] },
  meta:         { indexes: [] },
};

export const DB_VERSION = 3; // v37: مخزن تفاصيل شغل Elshall Office إضافي فقط، بلا تحويل بيانات قديمة
