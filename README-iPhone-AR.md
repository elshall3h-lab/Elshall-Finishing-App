# مشروعات التشطيب — نسخة iPhone

هذه الحزمة تطبيق ويب تقدمي PWA قابل للإضافة إلى الشاشة الرئيسية في iPhone عبر Safari بعد نشره على استضافة HTTPS مثل GitHub Pages. ليست ملف IPA ولا تطبيقاً موقعاً من Apple.

## النشر على GitHub Pages
1. فك ضغط الملف.
2. ارفع **محتويات مجلد finishing-app** إلى جذر مستودع GitHub، بحيث يكون index.html في الجذر مباشرة.
3. افتح Settings ثم Pages.
4. اختر Deploy from a branch، ثم main و /(root)، ثم Save.
5. انتظر رابط HTTPS الذي ينتهي بـ github.io وافتحه في Safari على iPhone.
6. اضغط زر المشاركة ثم Add to Home Screen ثم Add.

## بيانات الهاتف
- قاعدة البيانات محلية على الجهاز عبر IndexedDB.
- النسخ التلقائي على Google Drive من الإعدادات (اختياري، والتطبيق مفتوح):
  المسار المعروف `Google Drive / مشروعات التشطيب - نسخ احتياطية / elshall-finishing-backup-YYYY-MM-DD-HHmm.json`
  وآخر نسخة ناجحة ظاهرة في الإعدادات، والاستعادة بمعاينة قبل الاستبدال.
- لا تمسح بيانات Safari/الموقع قبل تصدير نسخة احتياطية من شاشة الإعدادات.
- نسخة JSON اليدوية خطة بديلة؛ احتفظ بها في تطبيق الملفات أو iCloud Drive.
- اختيار المرفق يدعم الصور وPDF، وقد يتيح التقاط صورة بالكاميرا الخلفية حسب سلوك iOS/Safari.

## ملاحظة
يجب استخدام HTTPS لتفعيل Service Worker وميزات PWA. لبناء IPA أصلي أو النشر في App Store يلزم Xcode وتوقيع Apple.
