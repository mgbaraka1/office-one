/* Office ONE localization.
 *
 * English remains the source language used by the existing renderer. This
 * small runtime translates UI-only strings and observes feature renderers so
 * newly opened modals/cards are localized too. Records and input values are
 * not modified; managed catalog labels are selected from their stored English
 * and Arabic names by the renderer's lookup helpers.
 */
(function () {
  'use strict';

  const STORAGE_KEY = 'ct-language';
  const SUPPORTED = new Set(['en', 'ar']);
  const ar = {
    // The product name is a Latin brand shown identically in both languages;
    // the self-mapping keeps it out of the untranslated-string coverage gate.
    'Office ONE': 'Office ONE', 'Choose language': 'اختر اللغة',
    'Welcome back': 'مرحباً بعودتك', 'Log in to continue': 'سجّل الدخول للمتابعة',
    'Works offline. Your data stays on this device.': 'يعمل دون اتصال. تبقى بياناتك على هذا الجهاز.',
    'Remember my username': 'تذكّر اسم المستخدم', 'Passwords match': 'كلمتا المرور متطابقتان',
    // Login password-strength meter.
    'At least 8 characters': '8 أحرف على الأقل', 'Too short': 'قصيرة جداً',
    'Fair': 'مقبولة', 'Good': 'جيدة', 'Strong': 'قوية',
    'Create your account': 'أنشئ حسابك', 'This is the first account on this device': 'هذا أول حساب على هذا الجهاز',
    'Username': 'اسم المستخدم', 'Password': 'كلمة المرور', 'Confirm password': 'تأكيد كلمة المرور',
    'Log in': 'تسجيل الدخول', 'Create account': 'إنشاء حساب', 'Passwords do not match.': 'كلمتا المرور غير متطابقتين.',
    'Choose a new password': 'اختر كلمة مرور جديدة',
    'Your password was set by an administrator. Choose a new one to continue.': 'كلمة المرور الخاصة بك حدّدها المسؤول. اختر كلمة مرور جديدة للمتابعة.',
    'Change password': 'تغيير كلمة المرور', 'New password': 'كلمة المرور الجديدة',
    'Show password': 'إظهار كلمة المرور', 'Hide password': 'إخفاء كلمة المرور', 'Caps Lock is on': 'مفتاح الأحرف الكبيرة مفعّل',
    'Could not change password.': 'تعذّر تغيير كلمة المرور.', 'Must change password': 'يجب تغيير كلمة المرور',
    'Today': 'اليوم', 'Tasks': 'المهام', 'External': 'خارجي',
    'Work': 'العمل', 'Knowledge': 'المعرفة', 'No records yet': 'لا توجد سجلات بعد', 'Show all changes': 'عرض كل التغييرات',
    'No records for this day.': 'لا توجد سجلات لهذا اليوم.', 'No subscriptions yet.': 'لا توجد اشتراكات بعد.',
    'No company documents yet.': 'لا توجد مستندات شركة بعد.', 'No offers or CRs yet.': 'لا توجد عروض أو طلبات تغيير بعد.',
    'No resources yet.': 'لا توجد موارد بعد.', 'No clients yet.': 'لا يوجد عملاء بعد.',
    'No active clients. Turn on Show archived to see the rest.': 'لا يوجد عملاء نشطون. فعّل «إظهار المؤرشفة» لرؤية البقية.',
    'Sidebar': 'الشريط الجانبي', 'Match the page, or keep a dark rail.': 'بلون الصفحة، أو شريط داكن.',
    'Sidebar colour': 'لون الشريط الجانبي', 'Light': 'فاتح', 'Dark': 'داكن', 'Same colour as the page': 'بنفس لون الصفحة', 'A dark navigation rail': 'شريط تنقل داكن',
    'Clients': 'العملاء', 'Subscriptions': 'الاشتراكات', 'Company Docs': 'مستندات الشركة',
    'Company Documents': 'مستندات الشركة', 'Knowledge Hub': 'مركز المعرفة',
    'Overview': 'نظرة عامة', 'Workspace': 'مساحة العمل', 'Reports': 'التقارير', 'Administration': 'الإدارة', 'Settings': 'الإعدادات',
    'Quick Find': 'البحث السريع', 'View & Comfort': 'العرض والراحة',
    'Dark Mode': 'الوضع الداكن', 'Light Mode': 'الوضع الفاتح', 'Backup Data': 'نسخ البيانات احتياطياً',
    'Switch to Arabic': 'التبديل إلى العربية', 'Switch to English': 'التبديل إلى الإنجليزية',
    'Log Out': 'تسجيل الخروج', 'Signed-in account': 'الحساب المسجّل', 'Primary navigation': 'التنقل الرئيسي',
    'This Week': 'هذا الأسبوع', 'This Month': 'هذا الشهر', 'This Year': 'هذه السنة', 'Custom': 'مخصص',
    'Refresh': 'تحديث', 'Hours Logged': 'الساعات المسجلة', 'Daily Hours': 'الساعات اليومية',
    'Daily Over Time': 'الوقت الإضافي اليومي', 'Recurring Spend': 'الإنفاق المتكرر',
    'Upcoming Renewals': 'التجديدات القادمة', 'Needs Attention': 'تحتاج إلى انتباه',
    'Time Breakdown': 'توزيع الوقت', 'Hours by Company': 'الساعات حسب الشركة',
    'Hours by System': 'الساعات حسب النظام', 'Hours by Department': 'الساعات حسب القسم',
    'By Task': 'حسب المهمة', 'By Activity': 'حسب النشاط', 'More Breakdowns': 'تفاصيل إضافية',
    'No records yet — click': 'لا توجد سجلات بعد — انقر', 'to start': 'للبدء',
    'Timesheet': 'سجل الدوام', '+ Add Record': '+ إضافة سجل', 'Add Record': 'إضافة سجل',
    'Continue': 'متابعة',
    'Previous / next saved day (Timesheet)': 'اليوم السابق / التالي المحفوظ في سجل الدوام',
    'Employee Name': 'اسم الموظف', 'Time Tracking': 'تتبع الوقت', 'Record': 'السجل',
    'Date': 'التاريخ', 'Day': 'اليوم', 'Month': 'الشهر', 'Time': 'الوقت', 'Minutes': 'الدقائق',
    'Description': 'الوصف', 'Status': 'الحالة', 'Company': 'الشركة', 'System': 'النظام',
    'Project': 'المشروع', 'Department': 'القسم', 'Natural': 'طبيعة العمل', 'Time Type': 'نوع الوقت',
    'Work Time': 'وقت العمل', 'Over Time': 'وقت إضافي', 'Done': 'مكتمل', 'Open': 'مفتوح', 'Blocked': 'متوقف',
    'Add Task': 'إضافة مهمة', 'New Task': 'مهمة جديدة', 'Existing Task': 'مهمة موجودة',
    'Collapse all': 'طي الكل', 'Expand all': 'توسيع الكل',
    'Show the sessions of every task': 'إظهار جلسات كل المهام',
    'Hide the sessions of every task': 'إخفاء جلسات كل المهام',
    'Task Details': 'تفاصيل المهمة', 'New Task Details': 'تفاصيل المهمة الجديدة', 'Task Name': 'اسم المهمة',
    'Task History': 'سجل المهمة', 'View task history': 'عرض سجل المهمة',
    'Task Type': 'نوع المهمة', 'All Tasks': 'كل المهام', 'Internal': 'داخلي', 'INTERNAL': 'داخلي', 'Sources': 'المصادر',
    '+ Add Source': '+ إضافة مصدر', 'Advanced details': 'تفاصيل متقدمة',
    // Client/Internal domain separation (migration 053, 2026-08)
    'Client Tasks': 'مهام العملاء', 'Internal Work': 'العمل الداخلي',
    'By Department': 'حسب القسم', 'All Internal': 'كل الأعمال الداخلية',
    'Add Internal Task': 'إضافة مهمة داخلية', 'Edit Internal Task': 'تعديل مهمة داخلية',
    'Internal Task Details': 'تفاصيل المهمة الداخلية', 'Internal task created': 'تم إنشاء المهمة الداخلية',
    'Internal task updated': 'تم تحديث المهمة الداخلية', 'Could not save the internal task': 'تعذّر حفظ المهمة الداخلية',
    'Convert Task': 'تحويل المهمة', 'Convert': 'تحويل',
    'Convert to Internal Task': 'تحويل إلى مهمة داخلية', 'Convert to Client Task': 'تحويل إلى مهمة عميل',
    'Convert to internal task': 'تحويل إلى مهمة داخلية', 'Convert to client task': 'تحويل إلى مهمة عميل',
    'Converted to internal task': 'تم التحويل إلى مهمة داخلية', 'Converted to client task': 'تم التحويل إلى مهمة عميل',
    'Could not convert task': 'تعذّر تحويل المهمة',
    'Create client task': 'إنشاء مهمة عميل', 'Create internal task': 'إنشاء مهمة داخلية',
    'No internal tasks yet — use “New Task” to add one.': 'لا توجد مهام داخلية بعد — استخدم «مهمة جديدة» لإضافة واحدة.',
    'No internal tasks match these filters.': 'لا توجد مهام داخلية مطابقة لعوامل التصفية هذه.',
    'Search internal tasks…': 'البحث في المهام الداخلية…',
    'Organisation name': 'اسم المؤسسة', 'e.g. your company\'s own name': 'مثال: اسم مؤسستك',
    'Printed on Daily/Monthly report headers for internal (department) work and as the Internal Work page\'s subtitle — never a Company, so it can never appear on the Clients page or in a project\'s client list. Leave blank to print "Internal" instead.':
      'تُطبع في ترويسات تقارير العمل اليومي/الشهري للعمل الداخلي (القسم) وكعنوان فرعي لصفحة العمل الداخلي — وليست أبدًا شركة عميل، فلا يمكن أن تظهر في صفحة العملاء أو في قائمة عملاء أي مشروع. اتركه فارغًا لطباعة "داخلي" بدلاً من ذلك.',
    'Show client work, internal work, or both': 'إظهار عمل العملاء أو العمل الداخلي أو كليهما',
    'Session Details': 'تفاصيل الجلسة', 'New Session Details': 'تفاصيل الجلسة الجديدة', 'Edit Session': 'تعديل الجلسة',
    'Sessions': 'الجلسات', 'Last worked': 'آخر عمل', 'Log Work': 'تسجيل عمل', 'Log work': 'تسجيل عمل', 'Save': 'حفظ',
    'Save Changes': 'حفظ التغييرات', 'Cancel': 'إلغاء', 'Close': 'إغلاق', 'Delete': 'حذف',
    'Edit': 'تعديل', 'Undo': 'تراجع', 'Discard': 'تجاهل', 'Reset': 'إعادة ضبط', 'Preview': 'معاينة',
    'Print': 'طباعة', 'Save PDF': 'حفظ PDF', 'Save CSV': 'حفظ CSV', 'CSV saved': 'تم حفظ ملف CSV',
    'CSV failed: ': 'فشل حفظ CSV: ', 'This report has no table data to export': 'لا يحتوي هذا التقرير على بيانات جدول للتصدير',
    'Generate →': 'إنشاء ←', 'Clear filters': 'مسح عوامل التصفية',
    'Search': 'بحث', 'Browse': 'تصفح', 'Name': 'الاسم', 'Title': 'العنوان', 'Summary': 'الملخص',
    'Notes': 'ملاحظات', 'Type': 'النوع', 'Category': 'الفئة', 'Activity': 'النشاط', 'Hours': 'الساعات',
    'Cost': 'التكلفة', 'Currency': 'العملة', 'Billing Cycle': 'دورة الفوترة', 'End Date': 'تاريخ الانتهاء',
    'Renewal Date': 'تاريخ التجديد', 'Renews In': 'يتجدد خلال', '+ Add Subscription': '+ إضافة اشتراك',
    'Add Subscription': 'إضافة اشتراك', 'Subscription deleted': 'تم حذف الاشتراك',
    'Subscription renewed': 'تم تجديد الاشتراك', 'per year': 'سنوياً', 'of yearly spend': 'من الإنفاق السنوي', 'Mark as renewed': 'تعليم كمُجدَّد', 'Next Renewal': 'التجديد القادم',
    'Per Year': 'سنوياً', 'Per Month': 'شهرياً', 'Across all subscriptions': 'لجميع الاشتراكات',
    'Yearly cost spread over 12 months': 'التكلفة السنوية موزعة على 12 شهراً', 'Ends': 'ينتهي', 'Ended': 'منتهٍ',
    'No subscriptions yet — click': 'لا توجد اشتراكات بعد — انقر', 'to start tracking': 'لبدء التتبع',
    'Subscriptions Settings': 'إعدادات الاشتراكات', 'Default Currency': 'العملة الافتراضية',
    'Companies': 'الشركات', 'Systems': 'الأنظمة', 'Departments': 'الأقسام', 'Project Status': 'حالة المشروع',
    'Client Profile': 'ملف العميل', 'Add Client Profile': 'إضافة ملف عميل',
    'Company Code': 'رمز الشركة', 'English Name': 'الاسم بالإنجليزية', 'Arabic Name': 'الاسم بالعربية',
    'English Label': 'التسمية بالإنجليزية', 'Arabic Label': 'التسمية بالعربية', 'Add Entry': 'إضافة قيمة',
    'Enter both English and Arabic labels. The app displays the matching label for the selected interface language.': 'أدخل التسمية بالإنجليزية والعربية. يعرض التطبيق التسمية المطابقة للغة الواجهة المحددة.',
    'English company name': 'اسم الشركة بالإنجليزية', 'اسم الشركة بالعربية': 'اسم الشركة بالعربية',
    'Each client profile has a unique business code plus English and Arabic names. Tasks, projects, and infrastructure stay linked when these values change.': 'لكل ملف عميل رمز عمل فريد واسم بالإنجليزية واسم بالعربية. تظل المهام والمشاريع والبنية التحتية مرتبطة عند تغيير هذه القيم.',
    'Project Name': 'اسم المشروع', 'Create Project': 'إنشاء مشروع',
    'New Project': 'مشروع جديد', 'Project deleted': 'تم حذف المشروع',
    'Client / Project work': 'عمل العميل / المشروع', 'Open Client': 'فتح العميل', 'Add System': 'إضافة نظام',
    'Add Server': 'إضافة خادم', 'Add Internal System': 'إضافة نظام داخلي', 'Add Connection': 'إضافة اتصال',
    'Add Auth Connection': 'إضافة اتصال مصادقة', 'Connection Name': 'اسم الاتصال', 'Environment': 'البيئة',
    'Production': 'الإنتاج', 'UAT': 'اختبار القبول', 'Production + UAT': 'الإنتاج + اختبار القبول', 'IP Address': 'عنوان IP', 'Hostname': 'اسم المضيف',
    'Port': 'المنفذ', 'Operating System': 'نظام التشغيل', 'Role': 'الدور',
    'Endpoint / URL': 'نقطة الاتصال / الرابط', 'URL': 'الرابط', 'Expiry Date (optional)': 'تاريخ الانتهاء (اختياري)',
    'Credential Location (optional)': 'موقع بيانات الدخول (اختياري)', 'Secret Key (optional)': 'المفتاح السري (اختياري)',
    'Company Code (optional)': 'رمز الشركة (اختياري)',
    // The Clients empty state. Split around its <strong>, like every other
    // empty state — the observer translates each text node separately.
    'No clients yet — click': 'لا يوجد عملاء بعد — انقر',
    'No active clients — click': 'لا يوجد عملاء نشطون — انقر',
    'Knowledge item deleted': 'تم حذف عنصر المعرفة', 'New Knowledge Item': 'عنصر معرفة جديد',
    'Create Item': 'إنشاء عنصر', 'Write an article': 'كتابة مقال',
    'Search Knowledge Hub': 'البحث في مركز المعرفة', 'No knowledge found': 'لم يتم العثور على معرفة',
    'Ready': 'جاهز', 'Draft': 'مسودة', 'Archived': 'مؤرشف', 'Tags': 'الوسوم', 'Groups': 'المجموعات',
    'Group Name': 'اسم المجموعة', 'Create Group': 'إنشاء مجموعة', 'New Group': 'مجموعة جديدة',
    'Contents': 'المحتوى', 'History': 'السجل', 'Document Name': 'اسم المستند', 'Version': 'الإصدار',
    'Choose File': 'اختيار ملف', 'Upload a document': 'رفع مستند', 'Add Document': 'إضافة مستند',
    'New Document': 'مستند جديد', '+ New Document': '+ مستند جديد', 'Document deleted': 'تم حذف المستند',
    'Account & Preferences': 'الحساب والتفضيلات', 'Catalogs': 'الكتالوجات', 'Data & Recovery': 'البيانات والاستعادة',
    'General': 'عام', 'Language': 'اللغة', 'English': 'الإنجليزية', 'Application language': 'لغة التطبيق',
    'Choose the interface language. Arabic uses a right-to-left layout; your records stay unchanged and managed catalogs use their saved English or Arabic labels.': 'اختر لغة الواجهة. تستخدم العربية تخطيطاً من اليمين إلى اليسار؛ وتبقى سجلاتك دون تغيير بينما تستخدم الكتالوجات التسمية الإنجليزية أو العربية المحفوظة.',
    'Start on': 'البدء عند', 'Last page': 'آخر صفحة', 'Analytics': 'التحليلات',
    'Weekend days': 'أيام العطلة الأسبوعية',
    'Pick your weekend; the other days are work days. A new session dated on a weekend day starts as Over Time — you can still pick another time type.':
      'اختر أيام عطلتك الأسبوعية، وباقي الأيام أيام عمل. الجلسة الجديدة المؤرخة في يوم عطلة تبدأ كوقت إضافي — ويمكنك اختيار نوع وقت آخر.',
    'User Management': 'إدارة المستخدمين', 'Add User': 'إضافة مستخدم', 'Edit User': 'تعديل المستخدم',
    'Permissions': 'الصلاحيات', 'Account status': 'حالة الحساب', 'Active — can sign in': 'نشط — يمكنه تسجيل الدخول',
    'Current password': 'كلمة المرور الحالية', 'Save User': 'حفظ المستخدم',
    'Display name (English)': 'الاسم المعروض (إنجليزي)', 'Display name (Arabic)': 'الاسم المعروض (عربي)',
    'Shown as your greeting name in the app, in whichever language is active — falls back to your username if left blank.':
      'يُعرض كاسم الترحيب بك في التطبيق، بأي لغة كانت نشطة — ويعود إلى اسم المستخدم إذا تُرك فارغاً.',
    'e.g. Moustafa Baraka': 'مثال: Moustafa Baraka',
    'Monthly salary': 'الراتب الشهري', 'Over-time rate divisor': 'مقسوم معدل الوقت الإضافي',
    'Over-time rate multiplier': 'مضاعف معدل الوقت الإضافي',
    'Over-time hourly rate = (Monthly salary ÷ divisor) × multiplier — defaults to the common 240 / 1.5 rule, editable per user. Used to compute the Over-Time income shown in Overview for the searched period.':
      'معدل الأجر بالساعة للوقت الإضافي = (الراتب الشهري ÷ المقسوم) × المضاعف — القيمة الافتراضية هي القاعدة الشائعة 240 / 1.5، وقابلة للتعديل لكل مستخدم. تُستخدم لحساب دخل الوقت الإضافي الظاهر في نظرة عامة للفترة المحددة بالبحث.',
    'Standard User': 'مستخدم عادي', 'Administrator': 'مسؤول',
    'Standard User — own data and preferences': 'مستخدم عادي — بياناته وتفضيلاته فقط',
    'Administrator — full settings, backup and user access': 'مسؤول — وصول كامل إلى الإعدادات والنسخ الاحتياطي والمستخدمين',
    'Company Doc Categories': 'فئات مستندات الشركة', 'Knowledge Types': 'أنواع المعرفة',
    'Task Source Types': 'أنواع مصادر المهام', 'Server Roles': 'أدوار الخوادم', 'Offer Status': 'حالة العروض',
    // ── Project & Finance (Offers & CRs) ──
    'Project & Finance': 'المشاريع والمالية',
    'New CR': 'طلب تغيير جديد',
    'New Offer': 'عرض جديد',
    'Offers': 'العروض',
    'CRs': 'طلبات التغيير',
    'Offer': 'عرض',
    'CR': 'طلب تغيير',
    'Reference': 'المرجع',
    'Reference ID': 'رقم المرجع',
    'Current Fees': 'الرسوم الحالية', 'Done?': 'تم؟',
    'Person': 'الشخص',
    'Updated': 'آخر تحديث',
    'No offers or CRs yet — click': 'لا توجد عروض أو طلبات تغيير بعد — انقر',
    '+ New Offer': '+ عرض جديد',
    'Valid Until (optional)': 'صالح حتى (اختياري)',
    'Valid until': 'صالح حتى',
    'Who is preparing it? (optional)': 'من يُعدّه؟ (اختياري)',
    'Create': 'إنشاء',
    'Move to': 'نقل إلى',
    'Move': 'نقل',
    'Stage:': 'المرحلة:',
    'Save Stage': 'حفظ المرحلة',
    'Is this step done?': 'هل تمت هذه المرحلة؟', 'Done on': 'تاريخ الإنجاز',
    '✓ Done': '✓ تم', 'Not done yet': 'لم يتم بعد',
    'Note (optional)': 'ملاحظة (اختياري)',
    'Search offers and CRs…': 'ابحث في العروض وطلبات التغيير…',
    'Filter by status': 'التصفية حسب الحالة',
    'e.g. OFF-2026-001': 'مثال: OFF-2026-001',
    'What is this offer or CR about?': 'ما موضوع هذا العرض أو طلب التغيير؟',
    'Type a name': 'اكتب اسماً',
    'Anything worth remembering about this step': 'أي شيء يستحق التذكر عن هذه الخطوة',
    'All clients': 'كل العملاء',
    'Nothing matches these filters': 'لا شيء يطابق عوامل التصفية هذه',
    'Choose a client…': 'اختر عميلاً…',
    'Change status…': 'تغيير الحالة…',
    'Change status': 'تغيير الحالة',
    'Edit this stage': 'تعديل هذه المرحلة',
    'Edit Offer / CR': 'تعديل العرض / طلب التغيير',
    'Stages': 'المراحل',
    'Client Contact': 'جهة اتصال العميل',
    'Channel': 'القناة', 'Jira': 'جيرا', 'Jira URL': 'رابط جيرا', 'Open link': 'فتح الرابط',
    'Choose Email or Jira': 'اختر البريد الإلكتروني أو جيرا',
    'The channel reference is too long': 'مرجع القناة طويل جداً',
    'The Jira URL must start with http:// or https://': 'يجب أن يبدأ رابط جيرا بـ http:// أو https://',
    'No changes recorded yet': 'لا توجد تغييرات مسجلة بعد',
    'Offer / CR deleted': 'تم حذف العرض / طلب التغيير',
    'Offer created': 'تم إنشاء العرض',
    'CR created': 'تم إنشاء طلب التغيير',
    'Changes saved': 'تم حفظ التغييرات',
    'Status changed': 'تم تغيير الحالة',
    'Stage saved': 'تم حفظ المرحلة',
    'Unarchived': 'أُلغيت الأرشفة',
    'Unarchive': 'إلغاء الأرشفة',
    'Restored': 'تمت الاستعادة',
    'This offer or CR no longer exists': 'لم يعد هذا العرض أو طلب التغيير موجوداً',
    'Could not load offers and CRs': 'تعذّر تحميل العروض وطلبات التغيير',
    'Could not save the offer or CR': 'تعذّر حفظ العرض أو طلب التغيير',
    'Could not open this offer or CR': 'تعذّر فتح هذا العرض أو طلب التغيير',
    'Could not load the history': 'تعذّر تحميل السجل',
    'Could not save the stage': 'تعذّر حفظ المرحلة',
    'Could not update the offer or CR': 'تعذّر تحديث العرض أو طلب التغيير',
    'Could not delete the offer or CR': 'تعذّر حذف العرض أو طلب التغيير',
    'Could not restore the offer or CR': 'تعذّر استعادة العرض أو طلب التغيير',
    'A Reference ID is required': 'رقم المرجع مطلوب',
    'The Reference ID is too long': 'رقم المرجع طويل جداً',
    'This Reference ID is already used by another Offer or CR': 'رقم المرجع هذا مستخدم بالفعل في عرض أو طلب تغيير آخر',
    'This Reference ID is already used by an archived Offer or CR': 'رقم المرجع هذا مستخدم بالفعل في عرض أو طلب تغيير مؤرشف',
    'A title is required': 'العنوان مطلوب',
    'Choose a client': 'اختر عميلاً',
    'Choose Offer or CR': 'اختر عرضاً أو طلب تغيير',
    'Unknown status': 'حالة غير معروفة',
    'Offer or CR not found': 'لم يُعثر على العرض أو طلب التغيير',
    'Valid until must be a valid date': 'يجب أن يكون تاريخ الصلاحية تاريخاً صحيحاً',
    'Date must be a valid date': 'يجب أن يكون التاريخ صحيحاً',
    'Add at least one Offer Status in Settings first': 'أضف حالة عرض واحدة على الأقل في الإعدادات أولاً',
    // Versions + files
    'Versions': 'الإصدارات',
    'New Version': 'إصدار جديد',
    'Edit Version': 'تعديل الإصدار',
    'Add Version': 'إضافة إصدار',
    'Version ID': 'رقم الإصدار',
    'e.g. v1': 'مثال: v1',
    'Fees': 'الرسوم',
    'e.g. 12500.00': 'مثال: 12500.00',
    'Notes (optional)': 'ملاحظات (اختياري)',
    'What changed in this version?': 'ما الذي تغيّر في هذا الإصدار؟',
    'Current': 'الحالي',
    'No fees': 'بلا رسوم',
    'Edit version': 'تعديل الإصدار',
    'Delete version': 'حذف الإصدار',
    'Add files': 'إضافة ملفات',
    'Remove?': 'إزالة؟',
    'Open with default app': 'فتح بالتطبيق الافتراضي',
    'No versions yet — add one to record the fees and files.': 'لا توجد إصدارات بعد — أضف إصداراً لتسجيل الرسوم والملفات.',
    '1 file added': 'تمت إضافة ملف واحد',
    'No files were added': 'لم تُضف أي ملفات',
    'File restored': 'تمت استعادة الملف',
    'Version added': 'تمت إضافة الإصدار',
    'Version saved': 'تم حفظ الإصدار',
    'Version deleted': 'تم حذف الإصدار',
    'Version restored': 'تمت استعادة الإصدار',
    'Enter the fees as a number, e.g. 12500.00': 'أدخل الرسوم رقماً، مثال: 12500.00',
    'Could not open file': 'تعذّر فتح الملف',
    'Could not add files': 'تعذّرت إضافة الملفات',
    'Could not remove file': 'تعذّرت إزالة الملف',
    'Could not restore the file': 'تعذّرت استعادة الملف',
    'Could not save the version': 'تعذّر حفظ الإصدار',
    'Could not delete the version': 'تعذّر حذف الإصدار',
    'Could not restore the version': 'تعذّرت استعادة الإصدار',
    'A version ID is required': 'رقم الإصدار مطلوب',
    'The version ID is too long': 'رقم الإصدار طويل جداً',
    'This version ID is already used on this Offer or CR': 'رقم الإصدار هذا مستخدم بالفعل في هذا العرض أو طلب التغيير',
    'Fees must be a positive amount': 'يجب أن تكون الرسوم مبلغاً موجباً',
    'Unknown currency': 'عملة غير معروفة',
    'Version date must be a valid date': 'يجب أن يكون تاريخ الإصدار تاريخاً صحيحاً',
    'Version not found': 'لم يُعثر على الإصدار',
    'File not found': 'لم يُعثر على الملف',
    // Client tab, Quick Find, Attention, Excel export
    'Offers & CRs': 'العروض وطلبات التغيير',
    'No offers or CRs for this client yet.': 'لا توجد عروض أو طلبات تغيير لهذا العميل بعد.',
    'No offers or CRs match your search.': 'لا توجد عروض أو طلبات تغيير تطابق بحثك.',
    // Delivery flow + project link (migration 074)
    'Project (optional)': 'المشروع (اختياري)',
    'Choose a project of this client': 'اختر مشروعاً لهذا العميل',
    'The linked project is not for this client — choose another project or none': 'المشروع المرتبط ليس لهذا العميل — اختر مشروعاً آخر أو بلا مشروع',
    'No offers or CRs linked to this project yet.': 'لا توجد عروض أو طلبات تغيير مرتبطة بهذا المشروع بعد.',
    'Add files to this stage': 'إضافة ملفات إلى هذه المرحلة',
    'PO / Approval': 'أمر الشراء / الاعتماد',
    'An accepted Offer or CR cannot be rejected': 'لا يمكن رفض عرض أو طلب تغيير مقبول',
    'This Offer or CR is rejected — move it back to Sent first': 'هذا العرض أو طلب التغيير مرفوض — أعِده إلى مرحلة الإرسال أولاً',
    'New offer': 'عرض جديد',
    'Open offer / CR': 'فتح العرض / طلب التغيير',
    'Sent, no answer — follow up': 'أُرسل دون رد — تابِع',
    'Validity ends': 'تنتهي الصلاحية',
    'Excel': 'Excel',
    'Nothing to export': 'لا يوجد ما يُصدَّر',
    'Including archived': 'بما في ذلك المؤرشف',
    'Filters': 'عوامل التصفية',
    // Prefix of the fee-change tooltip "Change from v1" (the full text is a dynamic rule).
    'Change from ': 'التغيير مقارنة بـ ',
    'Email': 'البريد الإلكتروني',
    'Phone': 'الهاتف', 'Maintenance': 'الصيانة',
    'Save Catalog Changes': 'حفظ تغييرات الكتالوج', 'Discard Changes': 'تجاهل التغييرات',
    'Changes discarded': 'تم تجاهل التغييرات',
    'Discard your unsaved catalog changes?': 'هل تريد تجاهل تغييرات الكتالوج غير المحفوظة؟',
    'You have unsaved Settings catalog changes that will be lost. Continue anyway?':
      'لديك تغييرات غير محفوظة في كتالوج الإعدادات ستُفقد. هل تريد المتابعة؟',
    'Full Backup': 'نسخة احتياطية كاملة',
    'Back Up Everything to Desktop': 'نسخ كل شيء إلى سطح المكتب', 'Restore Everything…': 'استعادة كل شيء…',
    'Recovery Readiness': 'جاهزية الاستعادة', 'Run Audit': 'تشغيل التدقيق', 'Backups': 'النسخ الاحتياطية',
    'Run Check': 'تشغيل الفحص', 'Integrity Check': 'فحص السلامة', 'Orphan File Sweep': 'تنظيف الملفات غير المرتبطة',
    'Lookup Duplicates': 'تكرارات الكتالوج', 'Scan': 'فحص', 'Merge': 'دمج',
    'Workspace View': 'عرض مساحة العمل', 'Appearance': 'المظهر', 'Density': 'الكثافة', 'Comfort': 'الراحة', 'Compact': 'مدمج',
    'Balanced': 'متوازن', 'Spacious': 'واسع', 'Motion': 'الحركة', 'Gentle': 'لطيفة', 'Static': 'ثابتة',
    'Focus Mode': 'وضع التركيز', 'Enter Focus': 'بدء التركيز', 'Exit Focus': 'إنهاء التركيز',
    'Keyboard Shortcuts': 'اختصارات لوحة المفاتيح', 'Find Anything': 'البحث عن أي شيء',
    'Quick actions': 'إجراءات سريعة', 'Recently updated': 'تم تحديثها مؤخراً',
    'Recently created': 'تم إنشاؤها مؤخراً', 'No matches': 'لا توجد نتائج', 'No results': 'لا توجد نتائج',
    'How This App Thinks': 'كيف يعمل هذا التطبيق', 'Three ideas explain almost everything else in this app.': 'ثلاث أفكار تشرح تقريباً كل ما في هذا التطبيق.',
    'A Task': 'المهمة', 'A Session': 'الجلسة', 'Close the open modal / palette / menu': 'إغلاق النافذة أو لوحة الأوامر أو القائمة المفتوحة',
    'Save the open Add/Edit modal': 'حفظ نافذة الإضافة / التعديل المفتوحة', 'Something went wrong. Please try again.': 'حدث خطأ. يرجى المحاولة مرة أخرى.',
    'Login failed.': 'فشل تسجيل الدخول.', 'Could not log out.': 'تعذر تسجيل الخروج.', 'Settings saved': 'تم حفظ الإعدادات',
    'Something went wrong — your last action may not have saved.': 'حدث خطأ ما — ربما لم يتم حفظ آخر إجراء قمت به.',
    'Signed in as {username}, {role}': 'تم تسجيل الدخول باسم {username}، {role}',
    'Show fewer': 'عرض أقل', 'Show all {n}': 'عرض الكل ({n})',
    'Full backup saved to {path}': 'تم حفظ النسخة الاحتياطية الكاملة في {path}', 'Open folder': 'فتح المجلد',
    'No records match the current filters': 'لا توجد سجلات مطابقة للمرشحات الحالية',
    'No records for this {noun}': 'لا توجد سجلات لهذا {noun}',
    'worked {date}': 'تم العمل في {date}', '{n} session': '{n} جلسة', '{n} sessions': '{n} جلسات',
    // "المهام: {n}" reads right for any number; Arabic counts would otherwise
    // need different plural forms for 1, 2, 3-10 and 11+.
    '{n} task': 'المهام: {n}', '{n} tasks': 'المهام: {n}',
    'Created {date}': 'تم الإنشاء في {date}', 'Active': 'نشط', 'Inactive': 'غير نشط',
    'Skip to main content': 'تخطي إلى المحتوى الرئيسي',
    'Monday': 'الاثنين', 'Tuesday': 'الثلاثاء', 'Wednesday': 'الأربعاء', 'Thursday': 'الخميس',
    'Friday': 'الجمعة', 'Saturday': 'السبت', 'Sunday': 'الأحد', 'Mon': 'الاثنين', 'Tue': 'الثلاثاء',
    'Wed': 'الأربعاء', 'Thu': 'الخميس', 'Fri': 'الجمعة', 'Sat': 'السبت', 'Sun': 'الأحد',
    'Daily Timesheet PDF': 'تقرير سجل الدوام اليومي', 'Monthly Over-Time PDF': 'تقرير الوقت الإضافي الشهري',
    'Subscriptions PDF': 'تقرير الاشتراكات', 'Stop': 'إيقاف',
    'Less': 'أقل', 'More': 'المزيد', 'Task': 'المهمة', 'Project / Dept': 'المشروع / القسم',
    '‹ Prev': '‹ السابق', 'Next ›': 'التالي ›', 'Row deleted': 'تم حذف السجل',
    'Create guidance, steps, or troubleshooting notes': 'إنشاء إرشادات أو خطوات أو ملاحظات لاستكشاف الأخطاء',
    'Create an item and attach its first version': 'إنشاء عنصر وإرفاق إصداره الأول',
    'Sort knowledge items': 'ترتيب عناصر المعرفة', 'Most documents': 'الأكثر مستندات',
    'An unsaved draft is available for this item.': 'تتوفر مسودة غير محفوظة لهذا العنصر.',
    'Recover': 'استعادة', 'Link': 'ربط', 'Include Knowledge Items': 'تضمين عناصر المعرفة',
    'Reuse an existing document name when uploading a newer version.': 'أعد استخدام اسم مستند موجود عند رفع إصدار أحدث.',
    'After continuing, choose the document file from your computer.': 'بعد المتابعة، اختر ملف المستند من جهازك.',
    'No company documents yet — click': 'لا توجد مستندات شركة بعد — انقر', 'to add one': 'لإضافة مستند',
    'System (optional)': 'النظام (اختياري)', 'Integration and advanced details': 'تفاصيل التكامل والتفاصيل المتقدمة',
    'Role / Purpose (optional)': 'الدور / الغرض (اختياري)',
    'Sub-Services (optional) — sibling endpoints of this one service': 'الخدمات الفرعية (اختياري) — نقاط اتصال تابعة لهذه الخدمة',
    '+ Add Sub-Service': '+ إضافة خدمة فرعية', 'Rename System Group': 'إعادة تسمية مجموعة النظام',
    'Move these servers to system': 'نقل هذه الخوادم إلى النظام', 'Include Records': 'تضمين السجلات',
    'Confirm Changes': 'تأكيد التغييرات', 'Confirm & Save': 'تأكيد وحفظ',
    'You\'re changing the following field(s) on this existing record:': 'أنت تغيّر الحقول التالية في هذا السجل:',
    'Link an Existing Task': 'ربط مهمة موجودة', 'Merge Task': 'دمج المهمة',
    'Move every session from': 'نقل جميع الجلسات من', 'Merge into': 'الدمج في',
    'Find a setting': 'البحث عن إعداد', 'Required only when changing your own password.': 'مطلوبة فقط عند تغيير كلمة مرورك.',
    'Required when changing your own password, or when changing another account.':
      'مطلوبة عند تغيير كلمة مرورك، أو عند تغيير حساب آخر.',
    'Moving to another PC or Windows account?': 'هل تنتقل إلى جهاز أو حساب Windows آخر؟',
    'Choose how much information fits on screen.': 'اختر مقدار المعلومات التي تظهر على الشاشة.',
    'Scan more at once': 'عرض المزيد في وقت واحد', 'Everyday comfort': 'راحة يومية', 'More breathing room': 'مساحة أوسع',
    'Canvas': 'الخلفية', 'Control the amount of background structure.': 'تحكم في مقدار تفاصيل الخلفية.',
    'Calm': 'هادئ', 'Clean, quiet surfaces': 'أسطح نظيفة وهادئة', 'Structured': 'منظم',
    'Subtle alignment grid': 'شبكة محاذاة خفيفة', 'Reduce movement when concentration matters.': 'قلل الحركة عند الحاجة إلى التركيز.',
    'Soft interface feedback': 'استجابة مرئية لطيفة', 'No decorative movement': 'دون حركة زخرفية',
    'Scale': 'الحجم', 'Zoom the whole window out to fit more, or in to read easier.': 'صغّر النافذة كلها لعرض المزيد، أو كبّرها لقراءة أسهل.',
    'Fit the most': 'أكبر قدر من المحتوى', 'A little smaller': 'أصغر قليلاً', 'Standard size': 'الحجم القياسي', 'A little larger': 'أكبر قليلاً',
    'Create task': 'إنشاء مهمة', 'Plan project, department, or unlinked work': 'خطط لعمل مشروع أو قسم أو عمل غير مرتبط',
    'Open the command palette': 'فتح لوحة الأوامر',
    'Enter or exit Focus Mode': 'الدخول إلى وضع التركيز أو الخروج منه', 'Show this shortcuts list': 'عرض قائمة الاختصارات',
    'Cycle focus within the open modal': 'التنقل بين عناصر النافذة المفتوحة',
    'the job to be done': 'العمل المطلوب', 'time logged on dates': 'الوقت المسجل في التواريخ',
    'client/system work': 'عمل العميل / النظام', 'internal work': 'عمل داخلي', 'optional,': 'اختياري،', 'never both': 'وليس كليهما',
    'A Task\'s container is optional and exclusive': 'حاوية المهمة اختيارية وحصرية',
    'Continue something you worked on recently': 'متابعة عمل اشتغلت عليه مؤخراً',
    'Start brand-new client/system work': 'بدء عمل جديد لعميل / نظام', 'Wrap up something you finished': 'إنهاء عمل أكملته',
    'The full daily work report for a single day — every record with its hours and the Work / Over-Time split. Add a To date to get one PDF per day (up to 65 days) in a single ZIP file.': 'تقرير العمل اليومي الكامل ليوم واحد، ويشمل كل سجل وساعاته وتقسيم وقت العمل والوقت الإضافي. أضف تاريخ «إلى» للحصول على ملف PDF لكل يوم (حتى 65 يوماً) في ملف ZIP واحد.',
    'The To date is before the From date': 'تاريخ «إلى» يسبق تاريخ «من»',
    'Pick a range of 65 days or less': 'اختر فترة لا تزيد على 65 يوماً',
    'Export cancelled': 'تم إلغاء التصدير',
    'Weekly / Monthly Timesheet PDF': 'تقرير سجل الدوام الأسبوعي / الشهري PDF',
    'The same detailed task and session report across a full week or month, grouped by day with period-wide Work / Over-Time totals.': 'نفس تقرير المهام والجلسات المفصل لأسبوع أو شهر كامل، مجمعاً حسب اليوم مع إجمالي وقت العمل والوقت الإضافي للفترة.',
    'Every Over-Time entry logged in the chosen month, with the total hours — formatted as an Over-Time Request to share with management for approval.': 'كل إدخال وقت إضافي في الشهر المحدد مع إجمالي الساعات، منسقاً كطلب وقت إضافي لمشاركته مع الإدارة واعتماده.',
    'The full list of recurring subscriptions — cost, billing cycle, end & renewal dates and how soon each renews, with monthly / yearly spend totals per currency.': 'القائمة الكاملة للاشتراكات المتكررة، بما فيها التكلفة ودورة الفوترة وتواريخ الانتهاء والتجديد وموعد كل تجديد، مع إجماليات الإنفاق الشهرية والسنوية لكل عملة.',
    'Only a session (date, time, natural, description, minutes) is added — the task itself is never changed.': 'تُضاف جلسة فقط (التاريخ والوقت وطبيعة العمل والوصف والدقائق)، ولا تتغير المهمة نفسها.',
    'Create a manual, integration guide, procedure, or troubleshooting note.': 'أنشئ دليلاً أو دليل تكامل أو إجراءً أو ملاحظة لاستكشاف الأخطاء.',
    'Ready means finalized for your personal library; it is not shared with other accounts.': 'تعني «جاهز» أن العنصر مكتمل في مكتبتك الشخصية؛ ولا تتم مشاركته مع الحسابات الأخرى.',
    'Do not store passwords or secret keys here.': 'لا تخزّن كلمات المرور أو المفاتيح السرية هنا.',
    'To rename the system itself, edit it in Settings → Systems — that relabels it everywhere at once.': 'لإعادة تسمية النظام، عدّله من الإعدادات ← الأنظمة، وسيتغير اسمه في كل الأماكن.',
    'Which page the app opens on next launch. "Last page" also restores that page\'s filters and — for Clients/Internal Tasks — the last-open record.': 'حدد الصفحة التي يفتحها التطبيق في التشغيل التالي. يعيد خيار «آخر صفحة» أيضاً عوامل التصفية وآخر سجل مفتوح للعملاء / المهام الداخلية.',
    'A one-page explainer of the Task → Sessions → optional Project/Department model, plus the quickest path for each everyday journey.': 'شرح من صفحة واحدة لنموذج المهمة ← الجلسات ← المشروع / القسم الاختياري، مع أسرع مسار لكل إجراء يومي.',
    'Manage account details and access. Administrators can manage every account; standard users can edit only their own profile and password.': 'إدارة تفاصيل الحسابات والوصول. يمكن للمسؤولين إدارة جميع الحسابات، بينما يمكن للمستخدم العادي تعديل ملفه وكلمة مروره فقط.',
    'Checks the live database, every rotating snapshot, referenced document files, search index, disk headroom, schema version, and credential portability. Read-only and safe to run.': 'يفحص قاعدة البيانات الحية وكل نسخة دورية وملفات المستندات المشار إليها وفهرس البحث ومساحة القرص وإصدار المخطط وقابلية نقل بيانات الدخول. الفحص للقراءة فقط وآمن.',
    'Auto-rotated snapshots taken on launch (newest 5 kept). Restoring replaces the live database and restarts the app — a safety copy of the current data is always taken first.': 'نسخ دورية تُنشأ عند التشغيل (يُحتفظ بأحدث خمس). تستبدل الاستعادة قاعدة البيانات الحية وتعيد تشغيل التطبيق، وتُنشأ دائماً نسخة أمان أولاً.',
    'Read-only — checks the database file for structural corruption and dangling foreign keys. Safe to run any time.': 'للقراءة فقط — يفحص ملف قاعدة البيانات بحثاً عن تلف بنيوي ومفاتيح خارجية غير مرتبطة. آمن للتشغيل في أي وقت.',
    'Tune the visual rhythm for your eyes and your task. These preferences follow your account and never change your records.': 'اضبط مظهر الواجهة بما يلائم عينيك وعملك. تتبع هذه التفضيلات حسابك ولا تغيّر سجلاتك.',
    'Choose the overall light level of the interface.': 'اختر مستوى الإضاءة العام للواجهة.',
    'Bright, high-contrast surfaces': 'أسطح ساطعة عالية التباين', 'Dimmed surfaces for low light': 'أسطح خافتة للإضاءة المنخفضة',
    'Writes just the SQLite file wherever you choose. Quick, but it carries none of the uploaded project, company document, or Knowledge Hub files — use Full Backup for a complete recovery point.': 'يحفظ ملف SQLite فقط في المكان الذي تختاره. سريع، لكنه لا يحمل أياً من ملفات المشاريع أو مستندات الشركة أو مركز المعرفة المرفوعة — استخدم النسخة الاحتياطية الكاملة للحصول على نقطة استعادة كاملة.',
    'Temporarily hide navigation and give the active workspace the full window.': 'أخفِ التنقل مؤقتاً وامنح مساحة العمل النشطة كامل النافذة.',
    'is one stretch of time on one date, logged against a task — a task can have many, across many days.': 'هي فترة عمل في تاريخ واحد مسجلة على مهمة؛ ويمكن للمهمة أن تحتوي جلسات عديدة عبر أيام مختلفة.',
    '— a Project (client/system work), a Department (internal work), or neither. Never both.': '— إما مشروع (عمل عميل / نظام)، أو قسم (عمل داخلي)، أو لا شيء منهما؛ وليس كليهما أبداً.',
    'Daily Work Report': 'تقرير العمل اليومي', 'Total Hours': 'إجمالي الساعات', 'Total Minutes': 'إجمالي الدقائق',
    'Weekly Work Report': 'تقرير العمل الأسبوعي', 'Monthly Work Report': 'تقرير العمل الشهري',
    'Period': 'الفترة', 'Week': 'الأسبوع', 'Active Days': 'أيام العمل',
    'Description / Source': 'الوصف / المصدر', 'sessions grouped by task': 'الجلسات مجمعة حسب المهمة',
    'Min': 'دقيقة', 'Hrs': 'ساعة', 'Total': 'الإجمالي', 'Source': 'المصدر',
    'No work recorded on this day.': 'لا يوجد عمل مسجل في هذا اليوم.', 'Printed {date}': 'طُبع في {date}',
    'Over-Time Request': 'طلب وقت إضافي', 'Total Over-Time': 'إجمالي الوقت الإضافي', 'Over-Time Hours': 'ساعات الوقت الإضافي', 'Entries': 'الإدخالات',
    'Days': 'الأيام', 'Employee': 'الموظف', 'Approved by': 'اعتمد بواسطة',
    'No Over-Time recorded in {month}.': 'لا يوجد وقت إضافي مسجل في {month}.',
    'Kindly find below the Over-Time hours logged during {month}, submitted for your review and approval.': 'يرجى الاطلاع أدناه على ساعات الوقت الإضافي المسجلة خلال {month} والمقدمة لمراجعتكم واعتمادكم.',
    'The total Over-Time for the period is {hours} across {dayPhrase}.': 'إجمالي الوقت الإضافي للفترة هو {hours} موزعة على {dayPhrase}.',
    'At {rate} per hour, the Over-Time amount is {amount}.': 'وبسعر {rate} للساعة، يبلغ مبلغ الوقت الإضافي {amount}.',
    'Over-Time Amount': 'مبلغ الوقت الإضافي',
    'Subscriptions Report': 'تقرير الاشتراكات', 'Renewing ≤30d': 'تتجدد خلال ≤30 يوماً', 'Overdue': 'متأخرة',
    'No subscriptions recorded.': 'لا توجد اشتراكات مسجلة.', 'Recurring Spend by Currency': 'الإنفاق المتكرر حسب العملة',
    'Monthly': 'شهري', 'Yearly': 'سنوي', 'Biggest costs': 'الأعلى تكلفة', 'Previous month': 'الشهر السابق', 'Next month': 'الشهر التالي', 'From month': 'من شهر', 'To month': 'إلى شهر', 'No subscription costs recorded.': 'لا توجد تكاليف اشتراكات مسجلة.',
    'Report': 'تقرير', 'PDF saved': 'تم حفظ ملف PDF', 'Printing failed': 'فشلت الطباعة',
    'Save Excel': 'حفظ Excel', 'Excel saved': 'تم حفظ ملف Excel', 'Excel failed: ': 'فشل حفظ Excel: ',
    'Client / Organisation': 'العميل / المؤسسة', 'System / Department': 'النظام / القسم',
    'Activity Type': 'نوع النشاط',
    'No records on that day — showing an empty report': 'لا توجد سجلات في ذلك اليوم — سيُعرض تقرير فارغ',
    'No records in that period — showing an empty report': 'لا توجد سجلات في تلك الفترة — سيُعرض تقرير فارغ',
    'No work recorded in this period.': 'لا يوجد عمل مسجل في هذه الفترة.',
    'No subscriptions yet — showing an empty report': 'لا توجد اشتراكات بعد — سيُعرض تقرير فارغ',
    'Could not load subscriptions': 'تعذر تحميل الاشتراكات',
    'Analytics — {label}': 'التحليلات — {label}', 'generated {date}': 'أُنشئ في {date}',
    'in {days} days': 'خلال {days} يوم', 'Overdue by {days} days': 'متأخر منذ {days} يوم',
    'minutes': 'دقائق', 'on the selected day': 'في اليوم المحدد',
    '— defaults to the description': '— يستخدم الوصف افتراضياً',
    '— optional, link this task to a project': '— اختياري، اربط هذه المهمة بمشروع',
    '— optional, e.g. Jira tickets, email threads': '— اختياري، مثل تذاكر Jira ومحادثات البريد',
    '— the day this session was worked': '— اليوم الذي نُفذت فيه هذه الجلسة',
    '/30 tags. Existing tags are suggested automatically.': '/30 وسم. تُقترح الوسوم الموجودة تلقائياً.',
    '— optional': '— اختياري',
    '— expiry, credential location, notes': '— انتهاء الصلاحية وموقع بيانات الدخول والملاحظات',
    '— secret, expiry, endpoints, notes': '— المفتاح السري والانتهاء ونقاط الاتصال والملاحظات',
    '— search and click to add': '— ابحث وانقر للإضافة', '— a project can span several': '— يمكن أن يشمل المشروع عدة أنظمة',
    'onto another task, then delete this one. Only sessions move — the target task\'s own Company/System/Status/Project fields are never changed.': 'إلى مهمة أخرى، ثم حذف هذه المهمة. تُنقل الجلسات فقط، ولا تتغير حقول الشركة أو النظام أو الحالة أو المشروع في المهمة المستهدفة.',
    'Secure credential storage (Windows DPAPI) is unavailable. Saving a client password or secret key is blocked until secure storage becomes available; existing encrypted credentials remain protected.': 'التخزين الآمن لبيانات الدخول (Windows DPAPI) غير متاح. يُمنع حفظ كلمة مرور عميل أو مفتاح سري حتى يتوفر التخزين الآمن؛ وتبقى بيانات الدخول المشفرة الحالية محمية.',
    'Captures the database, uploaded project files, company document files, Knowledge Hub documents, and the rotating backup snapshots into one new timestamped folder on your Desktop — the most complete recovery point the app can produce. Full Restore validates checksums, the database, and every referenced attachment before replacing anything, and first creates a complete safety backup of the current data. Client secrets use Windows DPAPI and remain decryptable only under the Windows account that encrypted them.': 'يجمع قاعدة البيانات وملفات المشاريع المرفوعة ومستندات الشركة ومستندات مركز المعرفة والنسخ الدورية في مجلد جديد مؤرخ على سطح المكتب، وهو أشمل نقطة استعادة يمكن للتطبيق إنشاؤها. تتحقق الاستعادة الكاملة من البصمات وقاعدة البيانات وكل مرفق مشار إليه قبل استبدال أي شيء، وتنشئ أولاً نسخة أمان كاملة للبيانات الحالية. تستخدم أسرار العملاء Windows DPAPI ولا يمكن فكها إلا بحساب Windows الذي شفّرها.',
    'The full bundle carries all ordinary data and documents. Client passwords and secret keys are protected by Windows DPAPI, so for full credential recovery restore under the same Windows account. Otherwise, plan to re-enter those secrets.': 'تحتوي الحزمة الكاملة جميع البيانات والمستندات العادية. كلمات مرور العملاء والمفاتيح السرية محمية بواسطة Windows DPAPI؛ لذا استعدها تحت حساب Windows نفسه لاستعادة بيانات الدخول كاملة، وإلا فستحتاج إلى إعادة إدخالها.',
    'Case-insensitive label collisions (e.g. "Acme" / "ACME") within Companies, Systems, or Natural — the same class of duplicate a past migration cleaned up once already. Merging moves every reference onto the kept code and removes the duplicate.': 'تعارضات الأسماء دون اعتبار حالة الأحرف (مثل Acme وACME) داخل الشركات أو الأنظمة أو طبيعة العمل. ينقل الدمج كل المراجع إلى الرمز المحتفظ به ويزيل التكرار.',
    'Runs automatically on every launch — removes leftover file folders for projects/documents that no longer exist. Shown below is what the most recent launch found.': 'يعمل تلقائياً عند كل تشغيل، ويزيل مجلدات الملفات المتبقية للمشاريع أو المستندات التي لم تعد موجودة. تظهر أدناه نتيجة آخر تشغيل.',
    'Focus shortcut: Ctrl + Shift + F': 'اختصار التركيز: Ctrl + Shift + F',
    'navigate': 'تنقل', 'Enter': 'إدخال', 'select': 'تحديد', 'close': 'إغلاق',
    'Type a date like 2026-07-01': 'اكتب تاريخاً مثل 2026-07-01',
    'Add new (context-dependent: Timesheet record, task, project, subscription, document, or knowledge item)': 'إضافة جديد (حسب السياق: سجل دوام أو مهمة أو مشروع أو اشتراك أو مستند أو عنصر معرفة)',
    'is the durable thing — its name, company/system, and status.': 'هي العمل الدائم بحد ذاته: اسمه وشركته / نظامه وحالته.',
    'Press': 'اضغط',
    ', type the task\'s name and pick it → fill in Time Type, Work Nature, Minutes → Save. Or': '، اكتب اسم المهمة واخترها ← أدخل نوع الوقت وطبيعة العمل والدقائق ← حفظ. أو',
    'or': 'أو', 'Optional — never both': 'اختياري، ولا يجتمعان أبداً',
    'Task, then sessions, then an optional container': 'المهمة، ثم الجلسات، ثم حاوية اختيارية',
    'Everyday moves': 'خطوات يومية', 'Where everything lives': 'أين تجد كل شيء',
    'Log today\'s sessions and see the day\'s total.': 'سجّل جلسات اليوم واطّلع على مجموع اليوم.',
    'Hours and trends across clients, systems and departments.': 'الساعات والاتجاهات عبر العملاء والأنظمة والأقسام.',
    'Timesheets to print or export for any date range.': 'سجلات الدوام للطباعة أو التصدير لأي فترة.',
    'Tasks for your own departments, not for a client.': 'مهام أقسامك الداخلية، لا لعميل.',
    'Every client and system task in one list.': 'كل مهام العملاء والأنظمة في قائمة واحدة.',
    'Each client\'s access, servers, databases and systems.': 'وصول كل عميل وخوادمه وقواعد بياناته وأنظمته.',
    'Guides and documents, linked to clients and systems.': 'أدلة ومستندات مرتبطة بالعملاء والأنظمة.',
    'Offers and change requests, followed step by step.': 'العروض وطلبات التغيير، خطوة بخطوة.',
    'Outsourced people, their rates and their logged time.': 'الموارد الخارجية وأسعارها والوقت المسجل لها.',
    'The company\'s own documents and when they renew.': 'مستندات الشركة ومواعيد تجديدها.',
    'Paid services and their renewal dates.': 'الخدمات المدفوعة ومواعيد تجديدها.',
    // Settings -> General: What's New (the notes themselves stay in English).
    'What\'s New': 'ما الجديد', 'Installed version:': 'الإصدار المثبت:',
    'New feature': 'ميزة جديدة', 'Fix': 'إصلاح', 'Improvement': 'تحسين', 'Technical details': 'تفاصيل تقنية',
    'No release notes are bundled with this build.': 'لا توجد ملاحظات إصدار مضمّنة في هذا الإصدار.',
    'This build is newer than the last release. Latest release notes:': 'هذا الإصدار أحدث من آخر إصدار منشور. ملاحظات آخر إصدار:',
    'Made with love from Darsh': 'صنع بحب من درش',
    'Lost?': 'تائه؟', 'finds any task, project, client record or page by name.': 'يجد أي مهمة أو مشروع أو سجل عميل أو صفحة بالاسم.',
    '→ Company, System, Project, Status, Description → Save. Sources are optional.': '← الشركة والنظام والمشروع والحالة والوصف ← حفظ. المصادر اختيارية.',
    'Click the': 'انقر زر',
    'button on its row or card — no dropdown, no modal. Sets it Done immediately (undoable).': 'في صفه أو بطاقته، دون قائمة أو نافذة. سيُضبط كمكتمل فوراً مع إمكانية التراجع.'
  };

  // Secondary UI copy: tooltips, placeholders, empty states, validation and
  // operation feedback. Record and catalog values remain excluded below.
  Object.assign(ar, {
    'OFFICE': 'OFFICE', 'ONE': 'ONE', 'PDF': 'PDF', 'June 2026': 'يونيو ٢٠٢٦',
    '• List': '• قائمة', '1. List': '1. قائمة',
    'Collapse navigation': 'طي شريط التنقل', 'Quick Find (Ctrl+K)': 'البحث السريع (Ctrl+K)',
    'Add client': 'إضافة عميل',
    'Rename this client on the Clients page': 'أعد تسمية هذا العميل من صفحة العملاء',
    'Theme, workspace view, and eye comfort': 'السمة وعرض مساحة العمل وراحة العين',
    'Log out of this session': 'تسجيل الخروج من هذه الجلسة', 'Application version': 'إصدار التطبيق',
    'Save this analytics view as PDF': 'حفظ عرض التحليلات بصيغة PDF', 'Start a workflow': 'بدء إجراء',
    'Pause / resume': 'إيقاف مؤقت / استئناف', 'Month overview': 'نظرة عامة على الشهر',
    'Your name': 'اسمك', 'Filter rows…': 'تصفية الصفوف…', 'Clear filter': 'مسح عامل التصفية',
    'How the day\'s sessions are laid out': 'طريقة عرض جلسات اليوم', 'Quick duration': 'مدة سريعة',
    'What did you do?': 'ماذا أنجزت؟', 'Search subscriptions…': 'البحث في الاشتراكات…',
    'Search companies…': 'البحث في الشركات…', 'Search systems…': 'البحث في الأنظمة…',
    'Search work natures…': 'البحث في طبيعة العمل…',
    'Task workspace': 'مساحة عمل المهام', 'Search departments…': 'البحث في الأقسام…',
    'Search titles, content, documents, or tags…': 'البحث في العناوين أو المحتوى أو المستندات أو الوسوم…',
    'Active filters': 'عوامل التصفية النشطة', 'A clear, searchable title': 'عنوان واضح وقابل للبحث',
    'What this item helps someone understand or do': 'ما الذي يساعد هذا العنصر على فهمه أو تنفيذه',
    'Formatting tools': 'أدوات التنسيق', 'Heading': 'عنوان', 'Bulleted list': 'قائمة نقطية',
    'Numbered list': 'قائمة مرقمة', 'Code block': 'كتلة برمجية',
    // Code Notes (migration 078): Markdown notes with copyable code blocks.
    // Language names are the same in both languages.
    'SQL': 'SQL', 'PowerShell': 'PowerShell', 'Bash': 'Bash', 'JavaScript': 'JavaScript', 'Python': 'Python', 'JSON': 'JSON', 'XML': 'XML',
    'Plain text': 'نص عادي', 'Import .md': 'استيراد Markdown', 'Add many Markdown notes at once': 'أضف عدة ملاحظات Markdown دفعة واحدة',
    'Markdown tools': 'أدوات Markdown', 'Code block language': 'لغة الكتلة البرمجية', 'Insert a code block': 'إدراج كتلة برمجية',
    'Bold, or a label for the code block below it': 'خط عريض، أو عنوان للكتلة البرمجية التي تحته', 'Separator line': 'خط فاصل',
    'Turn the selected value into a blank you fill in when you copy': 'حوّل القيمة المحددة إلى فراغ تملؤه عند النسخ',
    'Make blank': 'اجعلها فراغاً', 'Note (Markdown)': 'الملاحظة (Markdown)',
    'Markdown. Every code block gets a Copy button, and a bold line right above a block becomes its label. Write {{name}} for a blank you fill in when copying, or {{name:default}}. Do not store passwords or secret keys here.':
      'بتنسيق Markdown. لكل كتلة برمجية زر نسخ، والسطر العريض فوق الكتلة مباشرة يصبح عنوانها. اكتب {{name}} لفراغ تملؤه عند النسخ، أو {{name:default}}. لا تحفظ كلمات المرور أو المفاتيح السرية هنا.',
    'Copy': 'نسخ', 'Fill & copy': 'املأ وانسخ', 'Copy this block': 'نسخ هذه الكتلة', 'Fill in the blanks, then copy': 'املأ الفراغات ثم انسخ',
    'Blanks you fill in when you copy': 'فراغات تملؤها عند النسخ', 'Code copied': 'تم نسخ الكود',
    'Could not copy to clipboard': 'تعذّر النسخ إلى الحافظة', 'Fill in the blanks': 'املأ الفراغات', 'What gets copied': 'ما سيُنسخ',
    'Fill in this blank.': 'املأ هذا الفراغ.', 'Filled in and copied': 'تم الملء والنسخ',
    'No item has this title yet': 'لا يوجد عنصر بهذا العنوان بعد', 'This file is not attached to the item': 'هذا الملف غير مرفق بالعنصر',
    'Select a value first, such as a database name': 'حدّد قيمة أولاً، مثل اسم قاعدة بيانات', 'Made 1 blank': 'تم إنشاء فراغ واحد',
    'Export .md': 'تصدير Markdown', 'Note saved as a .md file': 'تم حفظ الملاحظة كملف Markdown', 'Could not export the note': 'تعذّر تصدير الملاحظة',
    'Import Markdown notes': 'استيراد ملاحظات Markdown', 'Link every note to': 'ربط كل الملاحظات بـ',
'Drop .md files here, with any files they embed, or': 'أسقط ملفات Markdown هنا مع أي ملفات تتضمنها، أو',
    'Choose files…': 'اختر ملفات…',
    'Each .md file becomes one Code Note, titled with its file name. A file a note embeds, like ![[Checklist.xlsx]], is attached to it when you include that file too. Your files are only read, never changed.':
      'كل ملف Markdown يصبح ملاحظة برمجية واحدة بعنوان اسم الملف. الملف الذي تتضمنه الملاحظة، مثل ![[Checklist.xlsx]]، يُرفق بها إذا أضفت ذلك الملف أيضاً. ملفاتك تُقرأ فقط ولا تُغيَّر أبداً.',
    'No .md files chosen yet.': 'لم يتم اختيار ملفات Markdown بعد.', 'Import': 'استيراد', 'Import this file': 'استيراد هذا الملف',
    'attached': 'مرفق', 'not in this selection': 'غير موجود في هذا الاختيار', 'Could not read': 'تعذّرت القراءة',
    'Over 200,000 characters': 'أكثر من 200,000 حرف', 'Already in the Hub': 'موجود في المركز',
    'What to do with the item that has this title': 'ما العمل بالعنصر الذي يحمل هذا العنوان', 'Skip': 'تخطٍّ',
    'Replace its note': 'استبدال ملاحظته', 'New': 'جديد', 'That is too much at once. Import fewer files.': 'هذا كثير دفعة واحدة. استورد ملفات أقل.',
    'Could not import the notes': 'تعذّر استيراد الملاحظات', 'Import 1 note': 'استيراد ملاحظة واحدة', 'Imported 1 note': 'تم استيراد ملاحظة واحدة',
    'Import undone': 'تم التراجع عن الاستيراد', 'Could not undo the import': 'تعذّر التراجع عن الاستيراد',
    'This import can no longer be undone': 'لم يعد بالإمكان التراجع عن هذا الاستيراد', 'No notes to import': 'لا توجد ملاحظات للاستيراد',
    'Every note needs a title': 'كل ملاحظة تحتاج إلى عنوان', 'A note chosen for replacing no longer exists': 'الملاحظة المختارة للاستبدال لم تعد موجودة',
    'Write prerequisites, steps, notes, and troubleshooting guidance…': 'اكتب المتطلبات والخطوات والملاحظات وإرشادات استكشاف الأخطاء…',
    'Add a tag and press Enter': 'أضف وسماً واضغط Enter', 'Filter groups…': 'تصفية المجموعات…',
    'What belongs in this group': 'ما الذي ينتمي إلى هذه المجموعة', 'Filter knowledge items…': 'تصفية عناصر المعرفة…',
    'Search documents…': 'البحث في المستندات…', 'Anything worth remembering about this document': 'أي ملاحظات مهمة حول هذا المستند',
    'Search all client records… e.g. “VPN” or “Acme Travel”': 'البحث في جميع سجلات العميل… مثل “VPN” أو “Acme Travel”',
    'VPN login password': 'كلمة مرور اتصال VPN', 'Reference notes only': 'ملاحظات مرجعية فقط',
    'Login password': 'كلمة مرور الدخول', 'Anything worth remembering about this server': 'أي ملاحظات مهمة حول هذا الخادم',
    'Integration secret key': 'المفتاح السري للتكامل', 'What is this engagement about?': 'ما موضوع هذا المشروع؟',
    'Search tasks…': 'البحث في المهام…', 'Find a setting…': 'البحث عن إعداد…', 'What needs to be done?': 'ما المطلوب إنجازه؟',
    'Workspace appearance': 'مظهر مساحة العمل',
    'Workspace density': 'كثافة مساحة العمل', 'Workspace canvas': 'خلفية مساحة العمل', 'Workspace motion': 'حركة مساحة العمل', 'Workspace scale': 'حجم مساحة العمل',
    'Exit Focus Mode (Ctrl+Shift+F)': 'إنهاء وضع التركيز (Ctrl+Shift+F)',
    'Jump to a page, task, project or date…': 'انتقل إلى صفحة أو مهمة أو مشروع أو تاريخ…',
    'Search pages, actions, and workspace data': 'البحث في الصفحات والإجراءات وبيانات مساحة العمل',
    'e.g. Q3 billing integration': 'مثال: تكامل فواتير الربع الثالث', 'e.g. 45': 'مثال: 45',
    'e.g. Employee Onboarding': 'مثال: تهيئة الموظفين الجدد', 'e.g. Installation Manual': 'مثال: دليل التثبيت',
    'e.g. 1.0, 2026.07, Rev B': 'مثال: 1.0 أو 2026.07 أو Rev B', 'e.g. VAT Certificate': 'مثال: شهادة ضريبة القيمة المضافة',
    'e.g. HQ Site-to-Site': 'مثال: اتصال المقر الرئيسي', 'e.g. VPN, PAM, WireGuard, IPSec': 'مثال: VPN أو PAM أو WireGuard أو IPSec',
    'e.g. vpn.example.com': 'مثال: vpn.example.com', 'e.g. 65000': 'مثال: 65000', 'e.g. jane.doe': 'مثال: jane.doe',
    'e.g. Bitwarden — IT-Ops vault': 'مثال: Bitwarden — خزنة عمليات تقنية المعلومات', 'e.g. 10.0.0.5': 'مثال: 10.0.0.5',
    'e.g. ACME-Rabbit': 'مثال: ACME-Rabbit', 'e.g. Ubuntu Server': 'مثال: Ubuntu Server', 'e.g. admin': 'مثال: admin',
    'e.g. Queue Console - Production': 'مثال: وحدة تحكم الطابور - الإنتاج',
    'e.g. RabbitMQ — groups with a matching server': 'مثال: RabbitMQ — يُجمع مع خادم مطابق',
    'e.g. http://10.0.0.20:15672/': 'مثال: http://10.0.0.20:15672/', 'e.g. 105': 'مثال: 105',
    'e.g. Message queue admin console': 'مثال: لوحة إدارة قائمة الرسائل', 'e.g. Booking Hub': 'مثال: تغطية السفر',
    'e.g. Acme Payroll Rollout': 'مثال: إطلاق نظام الرواتب', 'e.g. Adobe Creative Cloud': 'مثال: Adobe Creative Cloud', 'e.g. 49.99': 'مثال: 49.99',

    'Close dialog': 'إغلاق النافذة', 'All types': 'كل الأنواع', 'Open this day in the Timesheet': 'فتح هذا اليوم في سجل الدوام',
    'Click to rename this task': 'انقر لإعادة تسمية المهمة', 'Click to change status': 'انقر لتغيير الحالة',
    'Click to change time type': 'انقر لتغيير نوع الوقت', 'Click to change natural': 'انقر لتغيير طبيعة العمل',
    'Click to edit minutes': 'انقر لتعديل الدقائق', 'Click to copy': 'انقر للنسخ', 'Mark done': 'تحديد كمكتمل',
    'View task details': 'عرض تفاصيل المهمة', 'Log another session on this task': 'تسجيل جلسة أخرى على هذه المهمة',
    'Log a new session against this task': 'تسجيل جلسة جديدة على هذه المهمة',
    'Start timer': 'بدء المؤقت', 'Stop timer': 'إيقاف المؤقت', 'Pause': 'إيقاف مؤقت', 'Resume': 'استئناف',
    'Move to another day': 'نقل إلى يوم آخر', 'Move record to this day': 'نقل السجل إلى هذا اليوم',
    'Yes': 'نعم', 'No': 'لا', '— select —': '— اختر —',
    'No department': 'بلا قسم', 'Select type…': 'اختر النوع…', 'Remove source': 'إزالة المصدر',
    'Show/hide password': 'إظهار/إخفاء كلمة المرور', 'Show/hide secret key': 'إظهار/إخفاء المفتاح السري',
    'View history': 'عرض السجل', 'More actions': 'إجراءات إضافية', 'Edit selected group': 'تعديل المجموعة المحددة',
    'Create a new task already linked to this project': 'إنشاء مهمة جديدة مرتبطة بهذا المشروع',
    'Create a new task already linked to this department': 'إنشاء مهمة جديدة مرتبطة بهذا القسم',
    'Create a new internal task already linked to this department': 'إنشاء مهمة داخلية جديدة مرتبطة بهذا القسم',
    'Edit session': 'تعديل الجلسة', 'Delete session': 'حذف الجلسة', 'Edit task': 'تعديل المهمة', 'Delete task': 'حذف المهمة',
    'Group existing servers under a new (or existing) System name': 'تجميع الخوادم الموجودة تحت اسم نظام جديد أو موجود',
    'Group existing internal systems under a new (or existing) System name': 'تجميع الأنظمة الداخلية الموجودة تحت اسم نظام جديد أو موجود',
    'With the IP, these identify the server and must be unique for this client.': 'تُعرّف هذه الحقول مع عنوان IP الخادم ويجب أن تكون فريدة لهذا العميل.',
    'Label (e.g. Bookings)': 'التسمية (مثال: Bookings)',

    'Could not load data — some views may be empty': 'تعذر تحميل البيانات — قد تكون بعض العروض فارغة',
    'Could not save — your changes are still on screen. Retrying on next edit.': 'تعذر الحفظ — ما زالت تغييراتك ظاهرة وستتم إعادة المحاولة عند التعديل التالي.',
    'Saving…': 'جارٍ الحفظ…', 'Not saved': 'لم يتم الحفظ', 'Saved': 'تم الحفظ',
    'Saved — reopen the app to refresh': 'تم الحفظ — أعد فتح التطبيق للتحديث',
    'Settings saved; reopen the app to refresh catalogs': 'تم حفظ الإعدادات؛ أعد فتح التطبيق لتحديث الكتالوجات',
    'Backing up…': 'جارٍ النسخ الاحتياطي…', 'Validating…': 'جارٍ التحقق…', 'Creating safety backup…': 'جارٍ إنشاء نسخة أمان…',
    'Restore Everything Now': 'استعادة كل شيء الآن', 'Restoring all data and restarting…': 'جارٍ استعادة جميع البيانات وإعادة التشغيل…',
    'Restoring…': 'جارٍ الاستعادة…', 'Restore Now': 'استعادة الآن', 'Restore failed': 'فشلت الاستعادة',
    'Restoring and restarting…': 'جارٍ الاستعادة وإعادة التشغيل…', 'Merge…': 'دمج…', 'Merging…': 'جارٍ الدمج…',
    'Merge Now': 'دمج الآن', 'Merge failed': 'فشل الدمج', 'Merged': 'تم الدمج',
    'Merge not supported for this category': 'الدمج غير مدعوم لهذه الفئة', 'Username is required.': 'اسم المستخدم مطلوب.',
    'A temporary password is required.': 'كلمة مرور مؤقتة مطلوبة.', 'Searching your workspace…': 'جارٍ البحث في مساحة العمل…',
    'Workspace search unavailable': 'بحث مساحة العمل غير متاح', 'Client not found': 'لم يتم العثور على العميل',
    'Task not found': 'لم يتم العثور على المهمة', 'Project not found': 'لم يتم العثور على المشروع',
    'Loading knowledge item…': 'جارٍ تحميل عنصر المعرفة…', 'Select at least one record to include': 'اختر سجلاً واحداً على الأقل لتضمينه',
    'No records match your search': 'لا توجد سجلات تطابق بحثك', 'No documents match your search': 'لا توجد مستندات تطابق بحثك',
    // Company Documents: renewal readiness, reference number, drop upload.
    'All categories': 'كل الفئات', 'Expired': 'منتهية', 'Renews soon': 'يتجدد قريباً', 'No renewal date': 'بلا تاريخ تجديد',
    'Valid': 'سارية', 'Delete document': 'حذف المستند', 'Add renewal date': 'إضافة تاريخ التجديد',
    'Copy number': 'نسخ الرقم', 'Number copied': 'تم نسخ الرقم', 'No file — drop one here': 'لا يوجد ملف — أفلته هنا',
    'Remove the file (keeps the document)': 'إزالة الملف (يبقى المستند)',
    'Only the first file was added — a document holds one file': 'أُضيف الملف الأول فقط — يحمل المستند ملفاً واحداً',
    'No documents match this filter': 'لا توجد مستندات تطابق هذه التصفية', 'today': 'اليوم',
    'Document Number': 'رقم المستند', 'e.g. 1010123456': 'مثال: 1010123456',
    'Search name, number or notes…': 'ابحث بالاسم أو الرقم أو الملاحظات…', 'Search (Ctrl+F)': 'بحث (Ctrl+F)',
    'Drop a file saved on this computer': 'أفلت ملفاً محفوظاً على هذا الجهاز', 'Renewal status': 'حالة التجديد',
    'No file uploaded': 'لم يتم رفع ملف', 'File missing from disk': 'الملف مفقود من القرص', 'Not uploaded': 'غير مرفوع',
    'No auth connections match your search.': 'لا توجد اتصالات مصادقة تطابق بحثك.', 'No auth connections recorded yet.': 'لم تُسجل اتصالات مصادقة بعد.',
    'No internal systems match your search.': 'لا توجد أنظمة داخلية تطابق بحثك.', 'No internal systems recorded yet.': 'لم تُسجل أنظمة داخلية بعد.',
    'No projects for this client yet.': 'لا توجد مشاريع لهذا العميل بعد.', 'No projects match your search.': 'لا توجد مشاريع تطابق بحثك.',
    'No servers match your search.': 'لا توجد خوادم تطابق بحثك.', 'No servers recorded yet.': 'لم تُسجل خوادم بعد.',
    'No documents yet — add the first versioned file.': 'لا توجد مستندات بعد — أضف أول ملف ذي إصدار.',
    'No groups or tags yet.': 'لا توجد مجموعات أو وسوم بعد.', 'No sources added yet.': 'لم تُضف مصادر بعد.',
    'No sessions yet': 'لا توجد جلسات بعد', 'No sessions yet — this task hasn\'t been worked on.': 'لا توجد جلسات بعد — لم يبدأ العمل على هذه المهمة.',
    'No sessions logged on this project yet.': 'لم تُسجل جلسات على هذا المشروع بعد.',
    'No tasks yet — use “New Task” to add one.': 'لا توجد مهام بعد — استخدم «مهمة جديدة» لإضافة واحدة.',
    'Choose a project': 'اختر مشروعاً', 'A client task must belong to a project': 'يجب أن تنتمي مهمة العميل إلى مشروع',
    'Move or delete this project\'s tasks first': 'انقل مهام هذا المشروع أو احذفها أولاً',
    'No unlinked tasks available.': 'لا توجد مهام غير مرتبطة متاحة.',
    'Create knowledge items first, or create an empty group now.': 'أنشئ عناصر معرفة أولاً، أو أنشئ مجموعة فارغة الآن.',
    'Your formatted preview will appear here.': 'ستظهر المعاينة المنسقة هنا.',
    'Attachment saved': 'تم حفظ المرفق', 'Document added': 'تمت إضافة المستند', 'Document created': 'تم إنشاء المستند',
    'Document saved': 'تم حفظ المستند', 'Document removed': 'تمت إزالة المستند', 'Document restored': 'تمت استعادة المستند',
    'File saved': 'تم حفظ الملف', 'File replaced': 'تم استبدال الملف', 'File removed': 'تمت إزالة الملف',
    'Project created': 'تم إنشاء المشروع', 'Project saved': 'تم حفظ المشروع', 'Session added': 'تمت إضافة الجلسة',
    'Sources updated': 'تم تحديث المصادر', 'Task linked': 'تم ربط المهمة', 'Task unlinked': 'تم إلغاء ربط المهمة',
    'Task merged': 'تم دمج المهمة', 'Merge undone': 'تم التراجع عن الدمج', 'Task and session restored': 'تمت استعادة المهمة والجلسة',
    'Group created': 'تم إنشاء المجموعة', 'Group deleted': 'تم حذف المجموعة', 'Group restored': 'تمت استعادة المجموعة',
    'VPN connection saved': 'تم حفظ اتصال VPN', 'Server saved': 'تم حفظ الخادم', 'Internal system saved': 'تم حفظ النظام الداخلي',
    'Unsaved draft recovered': 'تمت استعادة المسودة غير المحفوظة',
    'Draft copy created with the same tags and groups': 'تم إنشاء نسخة مسودة بالوسوم والمجموعات نفسها',
    'Knowledge item restored': 'تمت استعادة عنصر المعرفة', 'Organization': 'التنظيم', 'Written guidance': 'إرشادات مكتوبة',
    'Sub-Services': 'الخدمات الفرعية', 'Save Sources': 'حفظ المصادر', 'Add new…': 'إضافة جديد…', '+ Add': '+ إضافة',
    'Filter groups or tags…': 'تصفية المجموعات أو الوسوم…', 'Merge into another task…': 'الدمج في مهمة أخرى…',
    'Remove': 'إزالة', 'Restore…': 'استعادة…', 'Saving… try again in a moment': 'جارٍ الحفظ… حاول مجدداً بعد لحظة',
    '— No category —': '— بلا فئة —', '← Knowledge Hub': 'مركز المعرفة →',
    // Company Infrastructure (migration 082).
    'Infrastructure': 'البنية التحتية', 'Company Infrastructure': 'البنية التحتية للشركة',
    'Infrastructure Types': 'أنواع البنية التحتية',
    'VPNs, servers and consoles the company runs — passwords are encrypted': 'الشبكات الافتراضية والخوادم ولوحات التحكم الخاصة بالشركة — كلمات المرور مشفّرة',
    'The company\'s own VPNs, servers and consoles, with encrypted passwords.': 'الشبكات الافتراضية والخوادم ولوحات التحكم الخاصة بالشركة، بكلمات مرور مشفّرة.',
    'Search infrastructure…': 'البحث في البنية التحتية…', 'New Entry': 'إدخال جديد', '+ New Entry': '+ إدخال جديد',
    'Edit Entry': 'تعديل الإدخال', 'Save Entry': 'حفظ الإدخال', 'Entry added': 'تمت إضافة الإدخال',
    'No entries yet — click': 'لا توجد إدخالات بعد — انقر', 'to save an access detail': 'لحفظ بيانات وصول',
    'No entries match your search': 'لا توجد إدخالات تطابق بحثك',
    'Could not load infrastructure entries': 'تعذّر تحميل إدخالات البنية التحتية',
    'e.g. Jump Server': 'مثال: خادم العبور', 'Address': 'العنوان', 'Hostname, IP or URL': 'اسم المضيف أو IP أو رابط',
    'What it is for, how to connect': 'الغرض منه وطريقة الاتصال', 'Show or hide the password': 'إظهار كلمة المرور أو إخفاؤها',
    '— No type —': '— بلا نوع —', 'Username:': 'اسم المستخدم:',
    'Not set': 'غير محددة', 'Add password': 'إضافة كلمة المرور', 'Copy address': 'نسخ العنوان', 'Copy username': 'نسخ اسم المستخدم',
    'Address copied to clipboard': 'تم نسخ العنوان إلى الحافظة', 'Username copied to clipboard': 'تم نسخ اسم المستخدم إلى الحافظة',
    'Could not copy password': 'تعذّر نسخ كلمة المرور',
    'This password was saved by a different Windows account or on a different computer. The stored value is intact — restore the backup with its passphrase, or type a new one to replace it.':
      'حُفظت كلمة المرور هذه بحساب Windows آخر أو على جهاز آخر. القيمة المخزنة سليمة — استعد النسخة الاحتياطية بعبارة المرور، أو اكتب كلمة جديدة لاستبدالها.', 'Choose a type from the list': 'اختر نوعًا من القائمة',
    'Cannot be read on this device — type a new one to replace it': 'لا يمكن قراءتها على هذا الجهاز — اكتب كلمة جديدة لاستبدالها',
    // Templates (Company Document cards of kind TEMPLATE).
    'Templates': 'القوالب', 'Template Categories': 'فئات القوالب', 'New Template': 'قالب جديد',
    '+ New Template': '+ قالب جديد', 'Edit Template': 'تعديل القالب', 'Add Template': 'إضافة قالب',
    'Search templates…': 'البحث في القوالب…', 'e.g. Service Agreement': 'مثال: اتفاقية خدمة',
    'When to use this template, what to fill in': 'متى يُستخدم هذا القالب وما الذي يجب تعبئته',
    'No templates yet — click': 'لا توجد قوالب بعد — انقر', 'to add a template': 'لإضافة قالب', 'No templates match your search': 'لا توجد قوالب تطابق بحثك',
    'Untitled template': 'قالب بلا اسم', 'Template created': 'تم إنشاء القالب', 'Template saved': 'تم حفظ القالب',
    'Template deleted': 'تم حذف القالب', 'Template restored': 'تمت استعادة القالب', 'Template updated': 'تم تحديث القالب',
    'Open Templates': 'فتح القوالب', 'Reusable files to start new work from': 'ملفات قابلة لإعادة الاستخدام لبدء عمل جديد',
    'Reusable files to start new work from.': 'ملفات قابلة لإعادة الاستخدام لبدء عمل جديد.'
  });

  // Dashboard, analytics, and dropdown labels generated at runtime by the
  // feature renderers. The observer translates the resulting text nodes and
  // <option> elements against these keys.
  Object.assign(ar, {
    'Avg / Day': 'المعدل / يوم', 'Completion': 'نسبة الإنجاز', 'Total Hours': 'إجمالي الساعات',
    'Over-Time Income': 'دخل الوقت الإضافي',
    'All clear — nothing due in the next 30 days.': 'كل شيء على ما يرام — لا يوجد استحقاق خلال 30 يوماً.',
    'no previous activity': 'لا يوجد نشاط سابق', 'No active days': 'لا توجد أيام نشطة',
    'No over-time hours in this period.': 'لا توجد ساعات إضافية في هذه الفترة.',
    'No tracked time in this period.': 'لا يوجد وقت مُسجَّل في هذه الفترة.',
    'View active-day data': 'عرض بيانات الأيام النشطة', 'No tasks yet.': 'لا توجد مهام بعد.',
    'All': 'الكل', 'Project tasks': 'مهام المشاريع', 'Unassigned': 'غير مُعيَّنة',
    'All companies': 'كل الشركات', 'All systems': 'كل الأنظمة', 'All projects': 'كل المشاريع',
    'All departments': 'كل الأقسام', 'All knowledge': 'كل المعرفة',
    'Unlinked': 'غير مرتبط', 'No department': 'بلا قسم', 'No type': 'بلا نوع',
    'Database Only': 'قاعدة البيانات فقط', 'Save a Copy of the Database…': 'حفظ نسخة من قاعدة البيانات…',
    'Database backed up': 'تم نسخ قاعدة البيانات احتياطياً',
    'Jan': 'يناير', 'Feb': 'فبراير', 'Mar': 'مارس', 'Apr': 'أبريل', 'May': 'مايو', 'Jun': 'يونيو',
    'Jul': 'يوليو', 'Aug': 'أغسطس', 'Sep': 'سبتمبر', 'Oct': 'أكتوبر', 'Nov': 'نوفمبر', 'Dec': 'ديسمبر',
    'No knowledge yet': 'لا توجد معرفة بعد', 'No search results': 'لا توجد نتائج بحث',
    'Nothing in this view': 'لا يوجد شيء في هذا العرض',
    'Try fewer words, a document version, or a different tag.': 'جرّب كلمات أقل، أو إصدار مستند، أو وسماً مختلفاً.',
    'Remove a filter to broaden this view.': 'أزل عامل تصفية لتوسيع هذا العرض.',
    'Create an item, then add written guidance or versioned documents.': 'أنشئ عنصراً، ثم أضف إرشادات مكتوبة أو مستندات مُصدَّرة.',
    // Client detail view.
    'Servers': 'الخوادم', 'Projects': 'المشاريع', 'Access': 'الوصول',
    'Access records': 'سجلات الوصول', 'Internal systems': 'الأنظمة الداخلية',
    'Add Access': 'إضافة وصول', 'Recent activity': 'آخر النشاطات', 'Edit code and names': 'تعديل الرمز والأسماء', 'Next 30 days': 'خلال 30 يوماً', 'Compared with the previous period': 'مقارنة بالفترة السابقة', 'Back to overview': 'العودة إلى النظرة العامة', 'Back': 'رجوع', 'Previous day': 'اليوم السابق', 'Next day': 'اليوم التالي', 'Yesterday': 'أمس', 'Earlier': 'أقدم',
    'All clear. Nothing needs attention.': 'كل شيء على ما يرام. لا شيء يحتاج إلى انتباه.', 'Expires today': 'تنتهي اليوم',
    'Internal system': 'نظام داخلي', 'Untitled': 'بدون عنوان', 'Nothing has changed yet.': 'لا توجد تغييرات بعد.',
    'Nothing recorded for this client yet': 'لا توجد سجلات لهذا العميل بعد',
    'Open a section above to add its first record. Everything you add shows up here.': 'افتح أحد الأقسام أعلاه لإضافة أول سجل فيه. كل ما تضيفه يظهر هنا.',
    "Search this client's records…": 'ابحث في سجلات هذا العميل…',
    // Client roster management (create / rename / archive / arrange). Several of
    // these are built in template literals or set as .title/.textContent from
    // clients.js — i18n.js's two known blind spots — so they are registered
    // here explicitly rather than left to the DOM observer.
    // 'Archive', 'Company Code', 'English Name', 'Arabic Name', 'Move up' and
    // 'Move down' are already in the dictionary from other pages and are
    // deliberately not repeated here.
    'New Client': 'عميل جديد', '+ New Client': '+ عميل جديد',
    'Create Client': 'إنشاء عميل',
    'Show archived': 'إظهار المؤرشفة', 'Arrange': 'ترتيب',
    'A–Z': 'أ–ي', 'Z–A': 'ي–أ',
    'Order the cards by name — the saved order stays as it is': 'ترتيب البطاقات حسب الاسم — يبقى الترتيب المحفوظ كما هو',
    'Archived': 'مؤرشف', 'Restore': 'استعادة',
    'Archive Client': 'أرشفة العميل', 'Restore Client': 'استعادة العميل',
    'Archive this client?': 'أرشفة هذا العميل؟',
    'Client created': 'تم إنشاء العميل',
    'Client archived': 'تمت أرشفة العميل', 'Client restored': 'تمت استعادة العميل',
    'Must be unique. You can change it later from the client’s Overview tab.':
      'يجب أن يكون فريدًا. يمكنك تغييره لاحقًا من تبويب نظرة عامة الخاص بالعميل.',
    'Change company code': 'تغيير رمز الشركة',
    'Change company code?': 'تغيير رمز الشركة؟',
    'Company code changed': 'تم تغيير رمز الشركة',
    'Could not change the company code': 'تعذّر تغيير رمز الشركة',
    'Must be unique. Links stay intact; files already exported keep the old code.':
      'يجب أن يكون فريدًا. تبقى الروابط سليمة؛ والملفات المصدّرة سابقًا تحتفظ بالرمز القديم.',
    'Hide this client from the roster and from company dropdowns. Nothing is deleted.':
      'إخفاء هذا العميل من القائمة ومن قوائم الشركات المنسدلة. لا يُحذف أي شيء.',
    'Delete Client': 'حذف العميل', 'Delete this client?': 'حذف هذا العميل؟',
    'Client deleted': 'تم حذف العميل',
    'Could not delete this client': 'تعذّر حذف هذا العميل',
    'Could not restore this client': 'تعذّرت استعادة هذا العميل',
    'Checking for linked records…': 'جارٍ التحقق من السجلات المرتبطة…',
    'This client is still linked to other records. Archive it instead.':
      'هذا العميل لا يزال مرتبطًا بسجلات أخرى. قم بأرشفته بدلًا من ذلك.',
    'Nothing is linked to this client, so it can be deleted.':
      'لا يوجد شيء مرتبط بهذا العميل، لذا يمكن حذفه.',
    'This client is still linked to other records': 'هذا العميل لا يزال مرتبطًا بسجلات أخرى',
    'A client needs a company code': 'العميل يحتاج إلى رمز شركة',
    'A client needs an English name': 'العميل يحتاج إلى اسم بالإنجليزية',
    'Could not create the client': 'تعذّر إنشاء العميل',
    'Could not save the client name': 'تعذّر حفظ اسم العميل',
    'Could not update this client': 'تعذّر تحديث هذا العميل',
    'Could not save the new order': 'تعذّر حفظ الترتيب الجديد',
    'Saved — reopen the app to refresh company lists': 'تم الحفظ — أعد فتح التطبيق لتحديث قوائم الشركات',
  });

  // Knowledge Hub detail-view overflow menu, command palette (Ctrl+K), and
  // Settings → Maintenance diagnostics — found untranslated 2026-08-08
  // because their labels/hints are built with wording or casing that didn't
  // exactly match any existing dictionary key (dictionary lookup is exact,
  // case-sensitive text after whitespace-collapse).
  Object.assign(ar, {
    'Dialog': 'حوار', '— None —': '— بلا —', 'Keep:': 'الاحتفاظ بـ:',
    'Client workspace': 'مساحة عمل العميل', 'Go to': 'الانتقال إلى', 'Action': 'إجراء',
    'Workspace view & comfort': 'عرض مساحة العمل والراحة',
    'Add record — log work': 'إضافة سجل — تسجيل عمل', 'New project': 'مشروع جديد',
    'New knowledge item': 'عنصر معرفة جديد', 'Go to today': 'الانتقال إلى اليوم',
    'Toggle dark / light theme': 'التبديل بين الوضع الداكن والفاتح',
    'Back up the database': 'نسخ قاعدة البيانات احتياطياً', 'Actions': 'الإجراءات',
    'Browse — Companies': 'تصفح — الشركات', 'Browse — Systems': 'تصفح — الأنظمة',
    'Browse — Work Nature': 'تصفح — طبيعة العمل', 'Work Nature': 'طبيعة العمل',
    'Company / System': 'الشركة / النظام', 'System / Natural': 'النظام / طبيعة العمل',
    'Company / Natural': 'الشركة / طبيعة العمل', 'Search sessions…': 'البحث في الجلسات…',
    'Dates': 'التواريخ', 'Previous session': 'الجلسة السابقة', 'Next session': 'الجلسة التالية',
    'Tasks — All': 'المهام — الكل', 'Tasks — Departments': 'المهام — الأقسام',
    'Jump to date': 'الانتقال إلى تاريخ', 'Log a session': 'تسجيل جلسة',
    'Open project': 'فتح المشروع', 'Open Knowledge Hub': 'فتح مركز المعرفة',
    'Open Company Docs': 'فتح مستندات الشركة', 'Open Subscriptions': 'فتح الاشتراكات',
    'Open client access': 'فتح وصول العميل', 'Open client server': 'فتح خادم العميل',
    'Open client system': 'فتح نظام العميل', '(untitled)': '(بلا عنوان)', 'Workspace': 'مساحة العمل',
    'No matches — try a page name, task, project, or a date like 2026-07-01':
      'لا توجد نتائج — جرّب اسم صفحة أو مهمة أو مشروع أو تاريخاً مثل 2026-07-01',
    'Focus on this item': 'التركيز على هذا العنصر', 'Back to split view': 'العودة إلى العرض المقسّم',
    'Add document': 'إضافة مستند', 'Duplicate as draft': 'تكرار كمسودة',
    'Mark as ready': 'التحديد كجاهز', 'Move back to draft': 'الإعادة إلى مسودة',
    'Archive': 'أرشفة', 'Restore as draft': 'استعادة كمسودة', 'Delete item': 'حذف العنصر',
    'Edit organization': 'تعديل التنظيم', 'New version': 'إصدار جديد',
    'Download latest': 'تنزيل الأحدث', 'Remove latest version': 'إزالة أحدث إصدار',
    'Download': 'تنزيل', 'Remove version': 'إزالة الإصدار', 'Delete Group': 'حذف المجموعة',
    'Filter Knowledge Hub groups and tags': 'تصفية مجموعات ووسوم مركز المعرفة',
    'Could not undo': 'تعذر التراجع', 'This week': 'هذا الأسبوع',
    'No task changes recorded yet.': 'لم تُسجَّل تغييرات على المهمة بعد.',
    'Close the editor? Your changes are saved as a recoverable draft.':
      'إغلاق المحرر؟ حُفظت تغييراتك كمسودة قابلة للاستعادة.',
    'Loading users…': 'جارٍ تحميل المستخدمين…', 'No users found.': 'لم يُعثر على مستخدمين.',
    'Auditing recovery readiness…': 'جارٍ تدقيق جاهزية الاستعادة…',
    'Could not run diagnostics.': 'تعذر تشغيل التشخيص.', 'Invalid backups:': 'نسخ احتياطية غير صالحة:',
    'Missing files:': 'ملفات مفقودة:', 'Loading…': 'جارٍ التحميل…', 'Checking…': 'جارٍ الفحص…',
    'Could not run the check.': 'تعذر تشغيل الفحص.', 'Scanning…': 'جارٍ الفحص…',
    'Could not scan.': 'تعذر الفحص.', 'No duplicates found.': 'لم يُعثر على تكرارات.',
    'No sweep has run yet this session.': 'لم يتم تشغيل أي تنظيف في هذه الجلسة بعد.',
    'Client': 'العميل', 'Details': 'التفاصيل', 'This record no longer exists.': 'لم يعد هذا السجل موجوداً.',
    'What was done': 'ما تم إنجازه', 'Select a department to view its tasks': 'اختر قسماً لعرض مهامه',
    'View data table': 'عرض جدول البيانات', 'TOTAL': 'الإجمالي', 'No data.': 'لا توجد بيانات.',
    'Status:': 'الحالة:', 'Application / schema:': 'التطبيق / المخطط:', 'SQLite:': 'SQLite:',
    'Database:': 'قاعدة البيانات:', 'Disk free:': 'المساحة الحرة:',
    'Accounts / search rows:': 'الحسابات / صفوف البحث:', 'Referenced files:': 'الملفات المُشار إليها:',
    'Rotating backups:': 'النسخ الاحتياطية الدورية:', 'Credential encryption:': 'تشفير بيانات الدخول:',
    'Data folder:': 'مجلد البيانات:', 'Needs attention': 'يحتاج إلى انتباه', 'Unavailable': 'غير متاح',
    'Available on this Windows account': 'متاح على حساب Windows هذا',
    'Recovery checks passed.': 'اجتازت فحوصات الاستعادة.',
    'One or more recovery checks need attention.': 'يحتاج فحص واحد أو أكثر من فحوصات الاستعادة إلى انتباه.',
    'No backups yet — one is taken automatically on the next launch of an existing database.':
      'لا توجد نسخ احتياطية بعد — تُؤخذ نسخة تلقائياً عند التشغيل التالي لقاعدة بيانات موجودة.',
    'OK — no corruption or dangling references found.': 'سليم — لم يُعثر على تلف أو مراجع معلّقة.',
    'Problems found:': 'مشكلات تم العثور عليها:', 'Pages and actions ready': 'الصفحات والإجراءات جاهزة',
    'new entry': 'قيد جديد', 'English label': 'التسمية بالإنجليزية', 'Re-enable': 'إعادة التفعيل',
    'Move up': 'نقل لأعلى', 'Move down': 'نقل لأسفل',
    'Delete permanently': 'حذف نهائي', 'In use — cannot be deleted': 'مستخدم — لا يمكن حذفه',
    'Undo delete': 'تراجع عن الحذف',
    'Deleted on save': 'يُحذف عند الحفظ',
    'Disable (hide from dropdowns)': 'تعطيل (إخفاء من القوائم المنسدلة)', 'e.g. ACME or 105': 'مثال: ACME أو 105',
    'No documents or written content yet': 'لا توجد مستندات أو محتوى مكتوب بعد',
    'Written knowledge item': 'عنصر معرفة مكتوب', 'Session': 'جلسة', 'Types': 'الأنواع',
    'Delete?': 'حذف؟', 'Remove file?': 'إزالة الملف؟', 'Delete group?': 'حذف المجموعة؟',
    'Delete last session? This also deletes the task.': 'حذف الجلسة الأخيرة؟ سيؤدي هذا أيضاً إلى حذف المهمة.',
  });

  // Shared renderer copy that is built at runtime in core.js — task-source
  // field labels, picker chrome, Settings save feedback and User Management.
  // None of it is static markup, so the coverage smoke test never saw it.
  Object.assign(ar, {
    'Email Title / Subject': 'عنوان / موضوع البريد', 'e.g. Renewal quote issue': 'مثال: مشكلة عرض سعر التجديد',
    'Meeting Title': 'عنوان الاجتماع', 'e.g. Sprint planning': 'مثال: تخطيط السبرنت',
    'Caller Name': 'اسم المتصل', 'e.g. John Smith': 'مثال: محمد أحمد',
    // Salary currency picker (User Management editor).
    '— No currency —': '— بلا عملة —',
    'Search…': 'بحث…', '(untitled task)': '(مهمة بلا اسم)',
    'Recent': 'الأخيرة', 'All tasks': 'كل المهام',
    'Hide completed': 'إخفاء المكتملة', 'Show completed': 'إظهار المكتملة',
    'missing an English label': 'ينقصه تسمية بالإنجليزية',
    'duplicates another entry’s label': 'يكرر تسمية قيد آخر',
    'could not be saved (not accessible)': 'تعذّر حفظه (غير متاح)',
    // Re-authentication before acting on another account. With roles retired
    // this is an identity check, not an administrator check — the copy says so.
    'Your password': 'كلمة مرورك',
    'Required to reset this user’s password or change their active status.':
      'مطلوبة لإعادة تعيين كلمة مرور هذا المستخدم أو تغيير حالة تفعيله.',
    'Temporary password': 'كلمة مرور مؤقتة', 'New password (optional)': 'كلمة مرور جديدة (اختياري)',
    'Create User': 'إنشاء مستخدم',
    'Username may only contain letters, numbers, and . _ -':
      'يمكن أن يحتوي اسم المستخدم على حروف وأرقام والرموز . _ - فقط',
    'User created': 'تم إنشاء المستخدم', 'User updated': 'تم تحديث المستخدم',
  });

  // Clients page: infrastructure field labels (shared by the record cards and
  // the history diff), group management, and the runtime-built empty states.
  Object.assign(ar, {
    'to add one, or': 'لإضافة واحد، أو', 'View': 'عرض', '(empty)': '(فارغ)',
    'Endpoint': 'نقطة الاتصال', 'Expiry Date': 'تاريخ الانتهاء',
    'Credential Location': 'موقع بيانات الدخول', 'Host (IP)': 'المضيف (IP)', 'Host': 'المضيف',
    'System Name': 'اسم النظام', 'Secret Key': 'المفتاح السري', 'Engine': 'المحرك',
    'Identity:': 'الهوية:',
    'Search this client\'s records…': 'البحث في سجلات هذا العميل…',
    'Move group to another system': 'نقل المجموعة إلى نظام آخر', 'Rename group': 'إعادة تسمية المجموعة',
    'Move System Group': 'نقل مجموعة النظام',
    'Select a system…': 'اختر نظاماً…', 'Select a role…': 'اختر دوراً…',
    'Group moved': 'تم نقل المجموعة', 'Group renamed': 'تمت إعادة تسمية المجموعة',
    'New Server Group': 'مجموعة خوادم جديدة', 'New System Group': 'مجموعة أنظمة جديدة',
    'No servers recorded yet — add a server first, then group it here.':
      'لا توجد خوادم مسجّلة بعد — أضف خادماً أولاً ثم جمّعه هنا.',
    'No internal systems recorded yet — add one first, then group it here.':
      'لا توجد أنظمة داخلية مسجّلة بعد — أضف واحداً أولاً ثم جمّعه هنا.',
    'No changes recorded yet.': 'لم تُسجَّل تغييرات بعد.',
    'record': 'سجل',
    '(unnamed connection)': '(اتصال بلا اسم)', '(unnamed system)': '(نظام بلا اسم)',
    '(no system)': '(بلا نظام)', '(no role)': '(بلا دور)', '(no environment)': '(بلا بيئة)',
    'Edit Auth Connection': 'تعديل اتصال المصادقة', 'Edit Server': 'تعديل الخادم',
    'Edit Internal System': 'تعديل النظام الداخلي',
    // Databases hosted on a server (migration 071).
    'Databases': 'قواعد البيانات', 'Database': 'قاعدة بيانات',
    'Add Database': 'إضافة قاعدة بيانات', 'Edit Database': 'تعديل قاعدة البيانات',
    'Server': 'الخادم', 'Select a server…': 'اختر خادمًا…', 'Add a server first': 'أضف خادمًا أولًا',
    'Pick the server this database is on.': 'اختر الخادم الذي توجد عليه قاعدة البيانات هذه.', '(deleted server)': '(خادم محذوف)',
    'Database / SID / Service Name': 'اسم قاعدة البيانات / SID / الخدمة',
    'Connection String': 'سلسلة الاتصال', 'Connection string': 'سلسلة الاتصال', 'Connection string:': 'سلسلة الاتصال:',
    'Database saved': 'تم حفظ قاعدة البيانات', 'Database deleted': 'تم حذف قاعدة البيانات',
    'Could not save database': 'تعذر حفظ قاعدة البيانات', 'Could not delete database': 'تعذر حذف قاعدة البيانات',
    'Could not restore database': 'تعذر استعادة قاعدة البيانات', 'A database needs a name.': 'قاعدة البيانات تحتاج إلى اسم.',
    'Delete with its {n} database(s)?': 'حذف مع قواعد بياناته ({n})؟',
    'Server restored, but {n} database(s) could not be': 'تمت استعادة الخادم، لكن تعذرت استعادة {n} من قواعد البيانات',
    'Open client database': 'فتح قاعدة بيانات العميل',
    // Server access method (migration 072); RDP and PAM stay as they are.
    'RDP': 'RDP', 'PAM': 'PAM', 'Via PAM': 'عبر PAM',
    // Server status and lists (migration 076).
    'Not Active': 'غير نشط', 'Is this server in use?': 'هل هذا الخادم قيد الاستخدام؟',
    'Linked Servers': 'الخوادم المرتبطة', 'Workloads': 'أعباء العمل', 'External Parties': 'الجهات الخارجية',
    'IP or hostname': 'عنوان IP أو اسم المضيف', 'Workload name': 'اسم عبء العمل',
    'Show less': 'عرض أقل', '+{n} more': '+{n} أخرى',
    // Server wheel (Client → Servers → Wheel).
    'No system': 'بدون نظام', 'Other hosts': 'مضيفون آخرون', 'External party': 'جهة خارجية',
    "Host not among this client's servers": 'مضيف ليس من خوادم هذا العميل',
    'Hover a server to trace its links. Click one to open it.': 'مرّر فوق خادم لتتبع روابطه. انقر عليه لفتحه.',
    'Server wheel: servers, the hosts they link to and the external parties they talk to': 'عجلة الخوادم: الخوادم والمضيفون المرتبطون بها والجهات الخارجية التي تتصل بها',
    'No linked servers or external parties yet:': 'لا توجد خوادم مرتبطة أو جهات خارجية بعد:',
    '1 linked server': 'خادم مرتبط واحد', '{n} linked servers': '{n} خوادم مرتبطة',
    '1 external party': 'جهة خارجية واحدة', '{n} external parties': '{n} جهات خارجية',
    '1 server': 'خادم واحد', '{n} servers': '{n} خوادم',
    'Party name, e.g. Payment Service': 'اسم الجهة، مثل خدمة الدفع',
    // Systems web: which client uses which system.
    'Cards': 'بطاقات', 'Systems web': 'شبكة الأنظمة', 'Show clients as': 'عرض العملاء كـ',
    'Linked through': 'مرتبط عبر', 'Most shared': 'الأكثر مشاركة', 'Open client': 'فتح العميل',
    'Click to keep it highlighted': 'انقر لإبقائه مميزًا', 'Could not load the systems web': 'تعذر تحميل شبكة الأنظمة',
    'No client is linked to a system yet.': 'لا يوجد عميل مرتبط بنظام بعد.',
    'Thicker line = more linked records': 'خط أسمك = سجلات مرتبطة أكثر',
    'Darker system = used by more clients': 'نظام أغمق = يستخدمه عملاء أكثر',
    'Not linked to any system yet:': 'غير مرتبط بأي نظام بعد:',
    'Systems wheel': 'عجلة الأنظمة',
    'Hover a name to trace its links. Click a client to open it.': 'مرّر فوق اسم لتتبع روابطه. انقر على عميل لفتحه.',
    'Systems wheel: clients and the systems they use': 'عجلة الأنظمة: العملاء والأنظمة التي يستخدمونها',
    '{n} clients': '{n} عملاء', '{n} systems': '{n} أنظمة', '1 client': 'عميل واحد', '1 system': 'نظام واحد',
    '{n} server(s)': '{n} خادم', '{n} project(s)': '{n} مشروع', '{n} task(s)': '{n} مهمة',
    '{n} Knowledge Hub item(s)': '{n} عنصر في مركز المعرفة',
    // Catalog map (Settings → Catalog Map): entries sized by use.
    'Catalog Map': 'خريطة القوائم', 'Draw Map': 'رسم الخريطة',
    'Every catalog entry as a tile, sized by how many records use it. Dashed tiles are unused; linked tiles look alike and may be the same thing typed twice. Read-only — nothing changes until you pick an action.':
      'كل عنصر في القوائم يظهر كمربع حجمه بقدر عدد السجلات التي تستخدمه. المربعات المتقطعة غير مستخدمة، والمربعات المرتبطة متشابهة وقد تكون الشيء نفسه مكتوبًا مرتين. للعرض فقط — لا يتغير شيء حتى تختار إجراءً.',
    'Counting…': 'جارٍ العد…', 'Could not read the catalog.': 'تعذرت قراءة القوائم.',
    'Unused': 'غير مستخدم', 'Look-alikes': 'متشابهات', 'Look-alike pairs': 'أزواج متشابهة', 'Show entries': 'عرض العناصر',
    'Size = how many records use it': 'الحجم = عدد السجلات التي تستخدمه',
    'Unused — can be deleted in Settings': 'غير مستخدم — يمكن حذفه من الإعدادات',
    'Looks like another entry': 'يشبه عنصرًا آخر', 'Hidden from dropdowns': 'مخفي من القوائم المنسدلة',
    'Open Clients': 'فتح العملاء', 'Open in Settings': 'فتح في الإعدادات',
    'Look-alikes worth a look': 'متشابهات تستحق المراجعة',
    'Same name once spacing and punctuation are ignored': 'الاسم نفسه بعد تجاهل المسافات وعلامات الترقيم',
    'Names differ by a letter or two': 'الاسمان يختلفان بحرف أو حرفين',
    'Not a duplicate': 'ليس تكرارًا', 'Stop showing this pair': 'إيقاف عرض هذا الزوج', 'Pair hidden': 'تم إخفاء الزوج',
    'Every entry is in use.': 'كل العناصر مستخدمة.', 'No look-alike names found.': 'لا توجد أسماء متشابهة.',
    'Clients are archived, not deleted': 'العملاء يُؤرشفون ولا يُحذفون', 'Can be deleted in Settings': 'يمكن حذفه من الإعدادات',
    'Looks like': 'يشبه', '1 use': 'استخدام واحد', '{n} uses': '{n} استخدامات',
    '{n} entries': '{n} عناصر', '{n} unused': '{n} غير مستخدمة', '{n} look-alike': '{n} متشابهة',
    // Knowledge wheel: articles linked to clients and systems.
    'Wheel': 'عجلة', 'Show knowledge as': 'عرض المعرفة كـ',
    'Hover a name to trace its links. Click an article to open it.': 'مرّر فوق اسم لتتبّع روابطه. انقر مقالة لفتحها.',
    'Knowledge wheel: articles and the clients and systems they are linked to': 'عجلة المعرفة: المقالات والعملاء والأنظمة المرتبطة بها',
    'Client or system': 'عميل أو نظام', 'Not linked to a client or system': 'غير مرتبط بعميل أو نظام',
    'Not linked to a client or system yet:': 'غير مرتبط بعميل أو نظام بعد:',
    'Not linked to a client or system yet': 'غير مرتبط بعميل أو نظام بعد',
    // The wheel draws tags as hubs too (2026-10-20).
    'Client, system or tag': 'عميل أو نظام أو وسم', 'No client, system or tag': 'بلا عميل أو نظام أو وسم',
    'No client, system or tag yet:': 'بلا عميل أو نظام أو وسم بعد:', 'No client, system or tag yet': 'بلا عميل أو نظام أو وسم بعد',
    '1 tag': 'وسم واحد', '{n} tags': '{n} وسوم',
    'Knowledge wheel: articles and the clients, systems and tags they are linked to': 'عجلة المعرفة: المقالات والعملاء والأنظمة والوسوم المرتبطة بها',
    '1 article': 'مقالة واحدة', '{n} articles': '{n} مقالات',
    // Wheel legend toggles and the hub readout (2026-10-21).
    '1 type': 'نوع واحد', '{n} types': '{n} أنواع',
    'Click to hide or show this type': 'انقر لإخفاء هذا النوع أو إظهاره', 'Show all types': 'إظهار كل الأنواع',
    // Knowledge map: the force-laid network view (2026-10-27).
    'Scroll to zoom, drag to move. Click an article to open it.': 'مرّر للتكبير، واسحب للتحريك. انقر مقالة لفتحها.',
    'Knowledge map: articles and the clients, systems, tags and projects they are linked to': 'خريطة المعرفة: المقالات والعملاء والأنظمة والوسوم والمشاريع المرتبطة بها',
    'Not linked to anything shown yet:': 'غير مرتبطة بأي شيء معروض بعد:', 'Not linked to anything shown yet': 'غير مرتبطة بأي شيء معروض بعد',
    'Not linked to anything shown': 'غير مرتبطة بأي شيء معروض', 'Tag': 'وسم',
    'Click to hide or show these on the map': 'انقر لإخفائها أو إظهارها على الخريطة',
    'Map settings': 'إعدادات الخريطة', 'Labels': 'التسميات', 'Hubs': 'المحاور', 'Zoomed in': 'عند التكبير',
    'Repel force': 'قوة التنافر', 'Link distance': 'طول الروابط', 'Pull to centre': 'الجذب نحو المركز',
    'Wheel settings': 'إعدادات العجلة', 'Hubs only': 'المحاور فقط', 'Link bundling': 'تجميع الروابط',
    'Link visibility': 'وضوح الروابط', 'Wheel size': 'حجم العجلة', 'Click to hide or show these on the wheel': 'انقر لإخفائها أو إظهارها على العجلة',
    'Re-run layout': 'إعادة ترتيب الخريطة', 'Zoom in': 'تكبير', 'Zoom out': 'تصغير', 'Fit to view': 'ملاءمة العرض',
    // Map side list, drill-down trail and hover card (2026-10-29).
    'Scroll to zoom, drag to move. Click an article to open it; double-click a group to zoom into it.': 'مرّر للتكبير، واسحب للتحريك. انقر مقالة لفتحها، وانقر مرتين على مجموعة للتعمق فيها.',
    'Find on the map': 'ابحث في الخريطة', 'Map drill-down': 'مسار التعمق في الخريطة', 'Whole map': 'الخريطة كاملة',
    '1 match': 'نتيجة واحدة', '{n} matches': '{n} نتائج', 'No matches on this map': 'لا نتائج في هذه الخريطة',
    '1 group, by size': 'مجموعة واحدة، حسب الحجم', '{n} groups, by size': '{n} مجموعات، حسب الحجم', 'No groups on this map': 'لا مجموعات في هذه الخريطة',
    'Click to zoom into this group': 'انقر للتعمق في هذه المجموعة', 'Click to find it on the map': 'انقر لإيجادها في الخريطة',
    'Find a name on the wheel': 'ابحث عن اسم في العجلة', 'No names match': 'لا أسماء مطابقة',
    '1 document': 'مستند واحد', '{n} documents': '{n} مستندات', '1 connection': 'رابط واحد', '{n} connections': '{n} روابط',
    // Server map: the Servers section drawn as a tree.
    'List': 'قائمة', 'Map': 'خريطة', 'Show servers as': 'عرض الخوادم كـ',
    'Environment differs from its server': 'البيئة تختلف عن بيئة الخادم',
    'Is this a production or UAT database?': 'هل قاعدة البيانات هذه للإنتاج أم لاختبار القبول؟', 'How is this server accessed?': 'كيف يتم الوصول إلى هذا الخادم؟',
    'Anything worth remembering about this database': 'أي ملاحظات مهمة حول قاعدة البيانات هذه',
    'e.g. APPDB_PRD': 'مثال: APPDB_PRD', 'e.g. Oracle': 'مثال: Oracle', 'e.g. 19c': 'مثال: 19c',
    'e.g. 1521': 'مثال: 1521', 'e.g. app_user': 'مثال: app_user',
    'e.g. jdbc:oracle:thin:@//10.0.0.5:1521/APPDB': 'مثال: jdbc:oracle:thin:@//10.0.0.5:1521/APPDB',
    'VPN connection deleted': 'تم حذف اتصال VPN', 'Server deleted': 'تم حذف الخادم',
    'Internal system deleted': 'تم حذف النظام الداخلي',
    'That System / Role / Environment and IP is already taken.': 'هذا النظام / الدور / البيئة وعنوان IP مستخدم بالفعل.',
    'A server with this System / Role / Environment and IP already exists for this client.': 'يوجد بالفعل خادم بهذا النظام / الدور / البيئة وعنوان IP لهذا العميل.',
    'Password:': 'كلمة المرور:', 'Secret Key:': 'المفتاح السري:',
    'User:': 'المستخدم:', 'URL:': 'الرابط:', 'Company Code:': 'رمز الشركة:', 'Credential location:': 'موقع بيانات الدخول:',
    // Shell: command palette, close/logout guards, and the account chip.
    'Save failed': 'فشل الحفظ', 'Account': 'حساب',
    'Close cancelled — your unsaved changes are still open.':
      'أُلغي الإغلاق — تغييراتك غير المحفوظة ما زالت مفتوحة.',
    'Logout cancelled — your unsaved changes are still open.':
      'أُلغي تسجيل الخروج — تغييراتك غير المحفوظة ما زالت مفتوحة.',
  });

  // Tasks, sessions, projects and project documents — all built at runtime.
  Object.assign(ar, {
    'Add Session': 'إضافة جلسة', 'Edit sources': 'تعديل المصادر', 'Add Source': 'إضافة مصدر',
    // Offers & CRs pipeline view.
    'Table': 'جدول', 'Pipeline': 'مسار المراحل', 'Show offers as': 'عرض العروض كـ',
    'Open value': 'القيمة المفتوحة', 'Nothing here': 'لا شيء هنا',
    'Won value': 'القيمة المكتسبة', 'Needs a look': 'تحتاج متابعة',
    '{n} in play': '{n} قيد المتابعة', '{n} won': '{n} مكتسب',
    '{n} without fees': '{n} بلا رسوم', 'No update for {n} days': 'بلا تحديث منذ {n} يومًا',
    'Drag to another stage to move it': 'اسحبه إلى مرحلة أخرى لنقله',
    'Change project': 'تغيير المشروع', 'Project changed': 'تم تغيير المشروع',
    'Could not change the project': 'تعذر تغيير المشروع', 'Could not restore the project': 'تعذرت استعادة المشروع',
    'Enter a whole number from 1 to 1440.': 'أدخل عدداً صحيحاً من 1 إلى 1440.',
    'Session moved to a different task': 'تم نقل الجلسة إلى مهمة أخرى', 'Session updated': 'تم تحديث الجلسة',
    'Session deleted': 'تم حذف الجلسة', 'Session deleted (task removed)': 'تم حذف الجلسة (وأُزيلت المهمة)',
    'session': 'جلسة', 'Created': 'تاريخ الإنشاء',
    'Untitled project': 'مشروع بلا اسم', 'Profile': 'الملف', 'Documents': 'المستندات',
    'Link Task': 'ربط مهمة', 'Unlink': 'إلغاء الربط', 'Unlink from this project': 'إلغاء الربط بهذا المشروع',
    'Marked done': 'تم التحديد كمكتمل',
    '(file)': '(ملف)', 'Upload': 'رفع', 'Upload a file': 'رفع ملف', 'Save a copy': 'حفظ نسخة',
    'Replace': 'استبدال', 'Replace with another file': 'استبدال بملف آخر', 'Remove this file': 'إزالة هذا الملف',
    'Previous file restored': 'تمت استعادة الملف السابق',
    'Edit Project': 'تعديل المشروع', 'Project restored': 'تمت استعادة المشروع',
    'Task deleted': 'تم حذف المهمة',
    'No tasks match these filters.': 'لا توجد مهام مطابقة لعوامل التصفية هذه.',
    'No internal tasks yet.': 'لا توجد مهام داخلية بعد.',
    'No departments yet — add one from Settings': 'لا توجد أقسام بعد — أضف قسماً من الإعدادات',
  });

  // Timesheet, month view, record/task modals, and Company Documents.
  Object.assign(ar, {
    // Month-view column initials.
    'Choose a date': 'اختر تاريخاً', 'Choose a month': 'اختر شهراً', 'Clear': 'مسح', 'This month': 'هذا الشهر',
    // Browse quick ranges and month dividers.
    'All time': 'كل الأوقات', 'Last 30 days': 'آخر 30 يوماً', 'Last 3 months': 'آخر 3 أشهر', 'This year': 'هذا العام',
    'Quick range': 'نطاق سريع', '{h} h': '{h} س', '{n} min': '{n} د',
    'Previous year': 'السنة السابقة', 'Next year': 'السنة التالية',
    'Su': 'أحد', 'Mo': 'إثن', 'Tu': 'ثلا', 'We': 'أرب', 'Th': 'خمي', 'Fr': 'جمع', 'Sa': 'سبت',
    'Search your tasks…': 'ابحث في مهامك…', 'No project': 'بلا مشروع',
    'Edit Record': 'تعديل السجل', 'Edit Task': 'تعديل المهمة', 'New Project Task': 'مهمة مشروع جديدة',
    'Task created': 'تم إنشاء المهمة', 'Task updated': 'تم تحديث المهمة',
    'Could not change the project link': 'تعذّر تغيير رابط المشروع',
    'Please complete this field.': 'يرجى إكمال هذا الحقل.',
    'Untitled document': 'مستند بلا اسم', 'Remove file': 'إزالة الملف', 'Replace file': 'استبدال الملف', 'No category': 'بدون فئة', 'Edit Document': 'تعديل المستند',
  });

  // Knowledge Hub — facets, document version history, and the group editor.
  Object.assign(ar, {
    'Drafts': 'المسودات', 'Group': 'مجموعة', '(document)': '(مستند)',
    'Hide previous versions': 'إخفاء الإصدارات السابقة',
    'No groups match.': 'لا توجد مجموعات مطابقة.', 'No groups yet.': 'لا توجد مجموعات بعد.',
    'Edit Knowledge Item': 'تعديل عنصر المعرفة', 'New Document Item': 'عنصر مستند جديد',
    'Create & Choose File': 'إنشاء واختيار ملف',
    'Knowledge item saved': 'تم حفظ عنصر المعرفة', 'Knowledge item created': 'تم إنشاء عنصر المعرفة',
    'Knowledge item archived': 'تمت أرشفة عنصر المعرفة',
    'Knowledge item marked ready': 'تم تحديد عنصر المعرفة كجاهز',
    'Knowledge item moved to draft': 'تم نقل عنصر المعرفة إلى المسودات',
    'Add New Version': 'إضافة إصدار جديد',
    'Edit Group': 'تعديل المجموعة', 'Save Group': 'حفظ المجموعة', 'Group saved': 'تم حفظ المجموعة',
    // Clients / systems links (migration 068).
    'Document kind': 'نوع المستند', 'No kind': 'بلا نوع', 'Archived items': 'العناصر المؤرشفة',
    'Search titles, clients, systems, documents, or tags…': 'ابحث في العناوين والعملاء والأنظمة والمستندات والوسوم…',
    'Filter clients, projects, systems, or tags…': 'تصفية العملاء أو المشاريع أو الأنظمة أو الوسوم…', 'Find a filter…': 'ابحث في عوامل التصفية…',
    'Filter Knowledge Hub clients, projects, systems, and tags': 'تصفية عملاء ومشاريع وأنظمة ووسوم مركز المعرفة',
    'Search clients…': 'البحث في العملاء…', 'Duplicate': 'نسخ العنصر', 'Restore from archive': 'استعادة من الأرشيف',
    'Copy created with the same clients, systems, and tags': 'تم إنشاء نسخة بنفس العملاء والأنظمة والوسوم',
    // Document shelf, drag and drop, side panel, plain notes (Phase 2).
    'New item': 'عنصر جديد', 'Edit item': 'تعديل العنصر', 'File': 'الملف', 'Add': 'إضافة',
    'Choose file…': 'اختيار ملف…', 'Drop a file here, or': 'أفلت ملفاً هنا، أو',
    'Open file': 'فتح الملف', 'Open file ▾': 'فتح الملف ▾', 'Knowledge item': 'عنصر معرفة',
    'Export ▾': 'تصدير ▾', 'Excel only': 'Excel فقط', 'Excel + latest files (ZIP)': 'Excel + أحدث الملفات (ZIP)',
    'Export what the filters show': 'تصدير ما تعرضه عوامل التصفية',
    'Export files': 'تصدير الملفات', 'Save every uploaded document as one ZIP': 'حفظ كل المستندات المرفوعة في ملف ZIP واحد',
    'The documents are over 1 GB together': 'حجم المستندات معًا يتجاوز 1 جيجابايت',
    'Download ZIP ▾': 'تنزيل ZIP ▾', 'Latest versions': 'أحدث الإصدارات', 'All versions': 'كل الإصدارات',
    'No documents to download': 'لا توجد مستندات للتنزيل',
    // Knowledge Hub, simpler list (2026-12).
    'Search anything: title, client, system, file name or text…': 'ابحث عن أي شيء: العنوان أو العميل أو النظام أو اسم الملف أو النص…',
    'Back to list': 'العودة إلى القائمة', 'More ▾': 'المزيد ▾', 'Show as wheel': 'عرض كعجلة', 'Show as map': 'عرض كخريطة', 'Show as list': 'عرض كقائمة',
    'Download ZIP: latest versions': 'تنزيل ZIP: أحدث الإصدارات', 'Download ZIP: all versions': 'تنزيل ZIP: كل الإصدارات',
    'More filters': 'عوامل تصفية أخرى', 'Fewer filters': 'عوامل تصفية أقل', 'Remove the project, tag or kind filter first': 'أزل أولاً عامل تصفية المشروع أو الوسم أو النوع',
    'Every title here starts with': 'كل العناوين هنا تبدأ بـ', '+{n} more': '+{n} أخرى',
    // Company Documents "Download as ZIP" pop-up.
    'Choose documents and download them as one ZIP': 'اختر المستندات ونزّلها في ملف ZIP واحد',
    'Download as ZIP': 'تنزيل كملف ZIP', 'Select all': 'تحديد الكل', 'ZIP': 'ZIP',
    'The documents are over 1 GB together — select fewer': 'حجم المستندات معاً يتجاوز 1 جيجابايت — حدّد عدداً أقل',
    'The documents are over 1 GB together — narrow the filter': 'حجم المستندات معاً يتجاوز 1 جيجابايت — ضيّق التصفية',
    'The documents are missing from disk': 'المستندات غير موجودة على القرص',
    'Export was cancelled': 'تم إلغاء التصدير', 'Too many reports': 'عدد التقارير كبير جداً', 'Nothing to save': 'لا يوجد ما يُحفظ',
    'Optional. You can add files and new versions later.': 'اختياري. يمكنك إضافة ملفات وإصدارات جديدة لاحقاً.',
    'Anything worth remembering: steps, contacts, gotchas…': 'أي شيء يستحق التذكر: خطوات، جهات اتصال، ملاحظات مهمة…',
    'Plain text. Links starting with https:// open in your browser. Do not store passwords or secret keys here.':
      'نص عادي. الروابط التي تبدأ بـ https:// تُفتح في المتصفح. لا تحفظ كلمات المرور أو المفاتيح السرية هنا.',
    'One line shown under the title in the list': 'سطر واحد يظهر تحت العنوان في القائمة',
    'Drop to add this file': 'أفلت لإضافة هذا الملف',
    'Drop to add this file to the open item': 'أفلت لإضافة هذا الملف إلى العنصر المفتوح',
    // "What changed" note on each document version (Phase 3).
    'Note': 'ملاحظة', 'What changed': 'ما الذي تغيّر', 'Optional': 'اختياري',
    'Edit note': 'تعديل الملاحظة', 'Add note': 'إضافة ملاحظة', 'Note saved': 'تم حفظ الملاحظة',
    'Could not save note': 'تعذّر حفظ الملاحظة',
    'Note restored': 'تمت استعادة الملاحظة', 'Could not restore note': 'تعذّرت استعادة الملاحظة',
    // Knowledge Hub tags retired.
    'Search titles, clients, systems, or documents…': 'ابحث في العناوين أو العملاء أو الأنظمة أو المستندات…',
    'Filter clients or systems…': 'تصفية العملاء أو الأنظمة…',
    'Filter Knowledge Hub clients and systems': 'تصفية عملاء وأنظمة مركز المعرفة',
    'Try fewer words, a document version, or a client or system name.': 'جرّب كلمات أقل، أو إصدار مستند، أو اسم عميل أو نظام.',
    'Copy created with the same clients and systems': 'تم إنشاء نسخة بنفس العملاء والأنظمة',
    // Knowledge Hub tags are back (2026-10-19): an item with no client or system needs one.
    'Any word to file it by. Needed when no client or system is linked.': 'أي كلمة تُصنّفه بها. مطلوب عند عدم ربط عميل أو نظام.',
    'Link a client or a system, or add a tag': 'اربط عميلاً أو نظاماً، أو أضف وسماً',
    'Try fewer words, a document version, a client or system name, or a #tag.': 'جرّب كلمات أقل، أو إصدار مستند، أو اسم عميل أو نظام، أو #وسماً.',
    'Remove tag': 'إزالة الوسم', 'Tag every note': 'وسم كل الملاحظات',
    'Filled in from the folder name when the files share one folder. Needed when the notes link to no client or system.': 'يُملأ من اسم المجلد عندما تكون الملفات في مجلد واحد. مطلوب عند عدم ربط الملاحظات بعميل أو نظام.',
    'Add a tag, or link the notes to systems or clients': 'أضف وسماً، أو اربط الملاحظات بأنظمة أو عملاء',
    // One optional project per item, from the chosen clients (migration 081).
    'No client': 'بلا عميل', 'A project belongs to one client': 'المشروع يتبع عميلاً واحداً',
    'Choose a client first': 'اختر عميلاً أولاً', 'No projects for these clients': 'لا توجد مشاريع لهؤلاء العملاء',
    'Optional. Only projects of the chosen clients.': 'اختياري. مشاريع العملاء المختارين فقط.',
    'Choose a project of one of the linked clients': 'اختر مشروعاً لأحد العملاء المرتبطين',
    // Knowledge Hub on client pages (Phase 4).
    'Show in Knowledge Hub': 'عرض في مركز المعرفة', 'New Knowledge item': 'عنصر معرفة جديد',
    'No Knowledge Hub items for this client yet.': 'لا توجد عناصر في مركز المعرفة لهذا العميل بعد.',
    'No Knowledge Hub items linked to this project yet.': 'لا توجد عناصر في مركز المعرفة مرتبطة بهذا المشروع بعد.',
    'Link a client or system to see its Knowledge Hub items here.': 'اربط عميلاً أو نظاماً لعرض عناصره في مركز المعرفة هنا.',
    'No Knowledge Hub items match your search.': 'لا توجد عناصر في مركز المعرفة تطابق بحثك.',
    'Drop a file here: a matching name becomes its next version, anything else starts a new item linked here.':
      'أفلت ملفاً هنا: الاسم المطابق يصبح إصداره التالي، وغير ذلك يبدأ عنصراً جديداً مرتبطاً هنا.',
    'Drop a file on this panel to add it. A matching name becomes the next version.':
      'أفلت ملفاً على هذه اللوحة لإضافته. الاسم المطابق يصبح الإصدار التالي.',
    'No documents yet. Drop a file on this panel, or use Add document.':
      'لا توجد مستندات بعد. أفلت ملفاً على هذه اللوحة، أو استخدم إضافة مستند.',
    'Added the first file. Drop the others one at a time.': 'تمت إضافة الملف الأول. أفلت الملفات الأخرى واحداً تلو الآخر.',
    'Drop or choose a file.': 'أفلت ملفاً أو اختره.',
    'The item was saved, but the file could not be added': 'تم حفظ العنصر، لكن تعذّرت إضافة الملف',
    'Drop or choose a file saved on this computer': 'أفلت أو اختر ملفاً محفوظاً على هذا الجهاز',
    'Copy the file to this computer first, then add it': 'انسخ الملف إلى هذا الجهاز أولاً، ثم أضفه',
    'Only single files can be added': 'يمكن إضافة ملفات مفردة فقط',
    'Drop a file here, or click New item.': 'أفلت ملفاً هنا، أو انقر عنصر جديد.',
    'Add your first item, or drop a file here.': 'أضف أول عنصر، أو أفلت ملفاً هنا.',
  });

  // Overview / Browse / Subscriptions / Full Backup — the workspace surfaces.
  Object.assign(ar, {
    'company': 'شركة', 'system': 'نظام', 'work nature': 'طبيعة عمل',
    'No {noun} data yet': 'لا توجد بيانات {noun} بعد',
    'No file yet': 'لا يوجد ملف بعد',
    'client': 'عميل', 'System / Work Nature': 'النظام / طبيعة العمل', 'Client / Work Nature': 'العميل / طبيعة العمل',
    'avg {h}h': 'المتوسط {h} س', '{h}h': '{h} س', '{h} hour': '{h} ساعة', '{h} hours': '{h} ساعات',
    'From': 'من', 'To': 'إلى', 'Other': 'أخرى',
    'Expand navigation': 'توسيع التنقل',
    'Good morning': 'صباح الخير', 'Good afternoon': 'مساء الخير', 'Good evening': 'مساء الخير',
    // Page-header subtitles (the muted line under each page title).
    'Your day at a glance': 'يومك في لمحة',
    'Ready-to-share PDFs — a preview opens first': 'ملفات PDF جاهزة للمشاركة — تُفتح المعاينة أولاً',
    'Capture today’s work': 'سجّل عمل اليوم',
    'Costs, renewals and commitments': 'التكاليف والتجديدات والالتزامات',
    'Explore work across every dimension': 'استكشف العمل من كل الجوانب',
    'Plan, track and continue client work': 'خطّط لمهام العملاء وتابعها',
    'Your organisation’s own work': 'أعمال جهتك الداخلية',
    'Your searchable work memory': 'ذاكرة عملك القابلة للبحث',
    'Company records and renewals': 'سجلات الشركة وتجديداتها',
    'Reusable files to start new work': 'ملفات جاهزة لبدء عمل جديد',
    'Offers, approvals and payments': 'العروض والموافقات والمدفوعات',
    'External resources, hours and statements': 'الموارد الخارجية وساعاتها وكشوفاتها',
    'Projects, access, infrastructure and systems': 'المشاريع والوصول والبنية التحتية والأنظمة',
    'Workspace behaviour and catalogs': 'سلوك مساحة العمل والقوائم',
    // "Needs Attention" row kinds.
    'Renews': 'يتجدد', 'Auth expires': 'تنتهي صلاحية المصادقة',
    'Internal System expires': 'تنتهي صلاحية النظام الداخلي',
    'The backup folder could not be validated.': 'تعذّر التحقق من مجلد النسخة الاحتياطية.',
    'That folder is not a valid full backup.': 'هذا المجلد ليس نسخة احتياطية كاملة صالحة.',
    'Full restore failed': 'فشلت الاستعادة الكاملة',
    'Backed up': 'تم النسخ الاحتياطي', 'Failed': 'فشل',
    'Edit Subscription': 'تعديل الاشتراك',
  });

  // ── Main-process error messages ────────────────────────────────────────────
  // auth.js / db.js / main.js return these as `{ ok:false,
  // error }` and the renderer drops them straight into the DOM, so the observer
  // translates them like any other UI string — but the coverage smoke test only
  // reads renderer sources, so nothing here was ever flagged.

  // auth.js — the login screen and User Management.
  Object.assign(ar, {
    'An account already exists. Please log in.': 'يوجد حساب بالفعل. يرجى تسجيل الدخول.',
    'That username is already taken.': 'اسم المستخدم هذا مستخدم بالفعل.',
    'Incorrect username or password.': 'اسم المستخدم أو كلمة المرور غير صحيحة.',
    'Account not found.': 'لم يُعثر على الحساب.',
    'You cannot deactivate your current account.': 'لا يمكنك إلغاء تفعيل حسابك الحالي.',
    'At least one active account is required.': 'يلزم وجود حساب نشط واحد على الأقل.',
    'Your current password is required to make this change.': 'كلمة مرورك الحالية مطلوبة لإجراء هذا التغيير.',
    'Current password is incorrect.': 'كلمة المرور الحالية غير صحيحة.',
    'Not authenticated': 'غير مُصادق عليه',
    'Login failed.': 'فشل تسجيل الدخول.',
    'Something went wrong. Please try again.': 'حدث خطأ ما. يرجى المحاولة مرة أخرى.',
    'Could not save the user.': 'تعذّر حفظ المستخدم.',
  });

  // db.js — shared attachment/upload validation error messages (Knowledge,
  // Company Documents, Project Documents).
  Object.assign(ar, {
    'Not found': 'غير موجود',
    'Attachment not found': 'لم يُعثر على المرفق',
    'Invalid stored file path': 'مسار الملف المخزَّن غير صالح',
    'The file is no longer available to restore': 'لم يعد الملف متاحاً للاستعادة',
    'Could not read the selected file': 'تعذّرت قراءة الملف المحدد',
    'File must be between 1 byte and 100 MB': 'يجب أن يكون حجم الملف بين 1 بايت و100 ميجابايت',
    'The file contents do not match its extension': 'محتوى الملف لا يطابق امتداده',
    'Could not validate the selected file': 'تعذّر التحقق من الملف المحدد',
    'Resolved path is outside the allowed data directory': 'المسار خارج مجلد البيانات المسموح به',
  });

  // db.js and main.js. Internal guard rails that only fire on a tampered or
  // corrupt call ("Untrusted IPC sender", "database not open") are deliberately
  // left in English — they are diagnostics, not user copy.
  Object.assign(ar, {
    // Documents and project/company files.
    'Unknown or unsafe document type': 'نوع مستند غير معروف أو غير آمن',
    'No file for this document': 'لا يوجد ملف لهذا المستند',
    'Stored file path is invalid': 'مسار الملف المخزَّن غير صالح',
    'The previous file is no longer available': 'لم يعد الملف السابق متاحاً',
    'File is still in use': 'الملف قيد الاستخدام',
    'The file is missing from disk': 'الملف مفقود من القرص',
    'The attachment is missing from disk': 'المرفق مفقود من القرص',
    'Document not found': 'لم يُعثر على المستند',
    'Invalid restore request': 'طلب استعادة غير صالح',
    'Not authorized to purge this project': 'غير مصرّح بإزالة هذا المشروع نهائياً',
    'Not authorized to restore this project': 'غير مصرّح باستعادة هذا المشروع',
    'Not authorized to purge this document': 'غير مصرّح بإزالة هذا المستند نهائياً',
    'Not authorized to restore this document': 'غير مصرّح باستعادة هذا المستند',
    'Not authorized to purge this item': 'غير مصرّح بإزالة هذا العنصر نهائياً',
    'Not authorized to restore this item': 'غير مصرّح باستعادة هذا العنصر',
    // Knowledge Hub.
    'Knowledge title is required': 'عنوان عنصر المعرفة مطلوب',
    'Knowledge item not found': 'لم يُعثر على عنصر المعرفة',
    'This document version already exists': 'هذا الإصدار من المستند موجود بالفعل',
    'Group name is required': 'اسم المجموعة مطلوب',
    'Group not found': 'لم يُعثر على المجموعة',
    // Tasks, sessions and the task/project link rules.
    'project not found': 'لم يُعثر على المشروع', 'task not found': 'لم يُعثر على المهمة',
    'work log not found': 'لم يُعثر على سجل العمل',
    'source task not found': 'لم يُعثر على المهمة المصدر',
    'target task not found': 'لم يُعثر على المهمة الهدف',
    'cannot merge a task into itself': 'لا يمكن دمج مهمة في نفسها',
    'cannot merge a client task with an internal task': 'لا يمكن دمج مهمة عميل مع مهمة داخلية',
    'task is already linked to a Department': 'المهمة مرتبطة بالفعل بقسم',
    'A task cannot be linked to more than one of Project, Department, or Support Year':
      'لا يمكن ربط المهمة بأكثر من واحد من: المشروع أو القسم أو سنة الدعم',
    'An internal task requires a Department': 'المهمة الداخلية تتطلب قسماً',
    'already an internal task': 'مهمة داخلية بالفعل', 'already a client task': 'مهمة عميل بالفعل',
    'a Department is required': 'القسم مطلوب', 'a Company is required': 'الشركة مطلوبة',
    'a System is required': 'النظام مطلوب',
    'A valid work-log date is required': 'مطلوب تاريخ صالح لسجل العمل',
    'Minutes must be a whole number from 1 to 1440': 'يجب أن تكون الدقائق عدداً صحيحاً من 1 إلى 1440',
    // Clients, subscriptions and the shared catalog.
    'Unknown client': 'عميل غير معروف', 'Invalid client order': 'ترتيب العملاء غير صالح',
    'A company code must start with a letter or digit and use only letters, digits, _ and -':
      'يجب أن يبدأ رمز الشركة بحرف أو رقم وأن يستخدم الحروف والأرقام والرمزين _ و- فقط',
    'Invalid subscription id': 'معرّف اشتراك غير صالح',
    'Subscription id belongs to another account': 'معرّف الاشتراك يخص حساباً آخر',
    'Merging is only supported for Companies, Systems, and Natural':
      'الدمج مدعوم فقط للشركات والأنظمة وطبيعة العمل',
    'cannot merge a code into itself': 'لا يمكن دمج رمز في نفسه',
    'code not found in this category': 'لم يُعثر على الرمز في هذه الفئة',
    'Secure credential storage is unavailable; the secret was not saved':
      'التخزين الآمن لبيانات الدخول غير متاح؛ لم يتم حفظ السر.',
    // Backup and restore.
    'backup not found': 'لم يُعثر على النسخة الاحتياطية',
    'Backup failed SQLite integrity_check': 'لم تجتز النسخة الاحتياطية فحص سلامة SQLite',
    'Backup contains dangling foreign-key references': 'تحتوي النسخة الاحتياطية على مراجع مفاتيح خارجية معلّقة',
    'Backup schema is not compatible with this app version': 'مخطط النسخة الاحتياطية غير متوافق مع هذا الإصدار من التطبيق',
    'Selected backup is not a folder': 'النسخة الاحتياطية المحددة ليست مجلداً',
    'Selected backup folder does not exist': 'مجلد النسخة الاحتياطية المحدد غير موجود',
    'Selected folder is not an Office ONE full backup': 'المجلد المحدد ليس نسخة احتياطية كاملة من Office ONE',
    'Full backup is missing its manifest or database': 'تفتقد النسخة الاحتياطية الكاملة بيان المحتويات أو قاعدة البيانات',
    'Backup manifest is unexpectedly large': 'بيان المحتويات أكبر من المتوقع',
    'Backup manifest contains an invalid file inventory': 'يحتوي بيان المحتويات على جرد ملفات غير صالح',
    'Backup manifest contains an unsafe file path': 'يحتوي بيان المحتويات على مسار ملف غير آمن',
    'Backup manifest does not cover the database file': 'لا يغطي بيان المحتويات ملف قاعدة البيانات',
    'Backup manifest schema version does not match its database': 'إصدار مخطط بيان المحتويات لا يطابق قاعدة بياناته',
    'No validated full backup is selected': 'لم يتم اختيار نسخة احتياطية كاملة تم التحقق منها',
    // Export size guards (main.js).
    'Report content is empty or too large': 'محتوى التقرير فارغ أو كبير جداً',
    'CSV content is empty or too large': 'محتوى CSV فارغ أو كبير جداً',
    'Excel report content is empty or too large': 'محتوى تقرير Excel فارغ أو كبير جداً',
    'Invalid secret value': 'قيمة سرية غير صالحة',
  });


  // Portable credentials — the Full Backup passphrase dialog, the restore
  // prompt, and the "this device holds the wrong key" state on a client record.
  // See db.js's PORTABLE_MARKER block for what these actually describe.
  Object.assign(ar, {
    'Back Up Everything': 'نسخ كل البيانات احتياطياً',
    'Back Up': 'نسخ احتياطي',
    'Back Up (portable)': 'نسخ احتياطي (قابل للنقل)',
    'Back Up (this computer only)': 'نسخ احتياطي (هذا الجهاز فقط)',
    'Passphrase': 'عبارة المرور',
    '(optional)': '(اختياري)',
    'Confirm passphrase': 'تأكيد عبارة المرور',
    'Backup passphrase (optional)': 'عبارة مرور النسخة الاحتياطية (اختياري)',
    'Leave empty for a this-computer-only backup': 'اتركها فارغة لنسخة احتياطية خاصة بهذا الجهاز فقط',
    'The two passphrases do not match.': 'عبارتا المرور غير متطابقتين.',
    'That passphrase does not match this backup.': 'عبارة المرور لا تطابق هذه النسخة الاحتياطية.',
    'Cannot be read on this device': 'يتعذّر قراءتها على هذا الجهاز',
    'Client passwords and secret keys are encrypted with a key that belongs to this Windows account on this computer. A plain backup restores them only here. Set a passphrase to make them portable, and this backup can be restored on another computer or under another Windows account.':
      'تُشفَّر كلمات مرور العملاء والمفاتيح السرية بمفتاح يخص حساب Windows هذا على هذا الجهاز، فالنسخة العادية تستعيدها هنا فقط. عيّن عبارة مرور لجعلها قابلة للنقل، فتصبح هذه النسخة قابلة للاستعادة على جهاز آخر أو تحت حساب Windows آخر.',
    'There is no way to recover a forgotten passphrase. The backup\'s other data still restores without it — only the credentials stay locked.':
      'لا توجد أي طريقة لاستعادة عبارة مرور منسية. تبقى بقية بيانات النسخة الاحتياطية قابلة للاستعادة بدونها — وتظل بيانات الاعتماد وحدها مقفلة.',
    'This backup\'s credentials are passphrase-protected. Enter it to restore them to this computer; leave it empty to restore everything else and re-enter the credentials later.':
      'بيانات اعتماد هذه النسخة محمية بعبارة مرور. أدخلها لاستعادتها إلى هذا الجهاز، أو اتركها فارغة لاستعادة كل ما عداها وإدخال بيانات الاعتماد لاحقاً.',
    'This credential was saved by a different Windows account or on a different computer, so its key is not available here. The stored value is intact — restore the backup with its passphrase, or re-enter the credential to replace it.':
      'حُفظت بيانات الاعتماد هذه بحساب Windows آخر أو على جهاز آخر، لذا مفتاحها غير متوفر هنا. القيمة المخزّنة سليمة — استعد النسخة الاحتياطية بعبارة مرورها، أو أعد إدخال بيانات الاعتماد لاستبدالها.',
  });

  // Settings → Pages: switching off pages an account does not use.
  Object.assign(ar, {
    'Pages': 'الصفحات', 'Show all pages': 'إظهار كل الصفحات',
    'Turn off the pages you don\'t use. A hidden page leaves the menu, and its parts on other pages, Quick Find and the Overview go with it. Nothing is deleted: turn the page back on and everything is there.':
      'أوقف الصفحات التي لا تستخدمها. تختفي الصفحة المخفية من القائمة، وتختفي معها أجزاؤها في الصفحات الأخرى وفي البحث السريع والنظرة العامة. لا يُحذف شيء: أعد تشغيل الصفحة وستجد كل شيء كما هو.',
    'Overview and Settings are always shown.': 'النظرة العامة والإعدادات ظاهرتان دائماً.',
    'Also hides the time charts on the Overview and a project\'s time tracking.': 'يخفي أيضاً رسوم الوقت في النظرة العامة وتتبّع الوقت في المشروع.',
    'Also hides Hours by Department on the Overview.': 'يخفي أيضاً الساعات حسب القسم في النظرة العامة.',
    'Also hides their renewals and Recurring Spend on the Overview.': 'يخفي أيضاً تجديداتها والإنفاق المتكرر في النظرة العامة.',
    'Also hides their renewals on the Overview.': 'يخفي أيضاً تجديداتها في النظرة العامة.',
    'Also hides the Knowledge Hub section on client and project pages.': 'يخفي أيضاً قسم مركز المعرفة في صفحات العملاء والمشاريع.',
    'Also hides client projects and access expiry reminders on the Overview.': 'يخفي أيضاً مشاريع العملاء وتذكيرات انتهاء الوصول في النظرة العامة.',
    'Also hides the task list on project pages.': 'يخفي أيضاً قائمة المهام في صفحات المشاريع.',
    'Also hides Offers & CRs on client and project pages, and their reminders on the Overview.': 'يخفي أيضاً العروض وطلبات التغيير في صفحات العملاء والمشاريع، وتذكيراتها في النظرة العامة.',
    'Also hides the Owed to Outsource tile on the Overview.': 'يخفي أيضاً بطاقة المستحق للتعهيد الخارجي في النظرة العامة.',
  });

  // Outsource — external resources, their hourly rates and (later phases) their
  // hours and statements. "Resource" is مورد throughout; the module is التعهيد الخارجي.
  Object.assign(ar, {
    'Outsource': 'التعهيد الخارجي', 'Show inactive': 'إظهار غير النشطين', 'New Resource': 'مورد جديد',
    '+ New Resource': '+ مورد جديد', 'No resources yet. Click': 'لا توجد موارد بعد. انقر',
    'to add the first one.': 'لإضافة أول مورد.', 'Search resources…': 'ابحث في الموارد…',
    'Rate / Hour': 'السعر / ساعة', 'Hours This Month': 'ساعات هذا الشهر', 'Unbilled Hours': 'ساعات غير مفوترة',
    'Unpaid': 'غير مدفوع', 'Last Entry': 'آخر إدخال', 'Edit Resource': 'تعديل المورد',
    'Who are you paying?': 'لمن تدفع؟', 'Rate per Hour (optional)': 'السعر بالساعة (اختياري)',
    'Rate per Hour': 'السعر بالساعة', 'Effective From': 'ساري من', 'e.g. 250.00': 'مثال: 250.00',
    'Email (optional)': 'البريد الإلكتروني (اختياري)', 'Phone (optional)': 'الهاتف (اختياري)',
    'Anything worth remembering about this resource': 'أي شيء يستحق التذكر عن هذا المورد',
    'New Rate': 'سعر جديد', 'Edit Rate': 'تعديل السعر', 'Add Rate': 'إضافة سعر',
    'Work dated on or after this day is priced at this rate, until the next rate starts.':
      'يُسعَّر العمل المؤرخ في هذا اليوم أو بعده بهذا السعر، حتى يبدأ السعر التالي.',
    'Every resource is inactive — click Show inactive to see them': 'كل الموارد غير نشطة — انقر إظهار غير النشطين لرؤيتها',
    'Some entries have no rate yet': 'بعض الإدخالات ليس لها سعر بعد', 'No rate': 'لا يوجد سعر',
    'No rate yet — add one so the hours can be priced.': 'لا يوجد سعر بعد — أضف سعراً ليتسنى تسعير ساعات هذا المورد.',
    'Current Rate': 'السعر الحالي', 'Hourly Rates': 'أسعار الساعة', 'Upcoming': 'قادم',
    'Edit rate': 'تعديل السعر', 'Delete rate': 'حذف السعر',
    'Deactivate': 'إيقاف التنشيط', 'Activate': 'تنشيط',
    'Resource activated': 'تم تنشيط المورد', 'Resource deactivated': 'تم إيقاف تنشيط المورد',
    'Resource created': 'تم إنشاء المورد', 'Resource deleted': 'تم حذف المورد',
    'This resource no longer exists': 'هذا المورد لم يعد موجوداً',
    'Rate added': 'تمت إضافة السعر', 'Rate saved': 'تم حفظ السعر', 'Rate deleted': 'تم حذف السعر',
    'Rate restored': 'تمت استعادة السعر',
    'Enter the rate as a number, e.g. 250.00': 'أدخل السعر كرقم، مثال: 250.00',
    'Resource created, but the rate was not saved: ': 'تم إنشاء المورد، لكن لم يُحفظ السعر: ',
    'Could not load resources': 'تعذّر تحميل الموارد', 'Could not save the resource': 'تعذّر حفظ المورد',
    'Could not open this resource': 'تعذّر فتح هذا المورد', 'Could not update the resource': 'تعذّر تحديث المورد',
    'Could not delete the resource': 'تعذّر حذف المورد', 'Could not restore the resource': 'تعذّر استعادة المورد',
    'Could not save the rate': 'تعذّر حفظ السعر', 'Could not delete the rate': 'تعذّر حذف السعر',
    'Could not restore the rate': 'تعذّر استعادة السعر',
    'Open resource': 'فتح المورد', 'New outsource resource': 'مورد تعهيد خارجي جديد',
    // Server refusals (db.js) shown as-is in toasts and field errors.
    'A name is required': 'الاسم مطلوب', 'The name is too long': 'الاسم طويل جداً',
    'The email address is not valid': 'البريد الإلكتروني غير صالح', 'The phone number is too long': 'رقم الهاتف طويل جداً',
    'The notes are too long': 'الملاحظات طويلة جداً', 'Choose a currency': 'اختر عملة',
    'Another resource already has this name': 'يوجد مورد آخر بهذا الاسم', 'Resource not found': 'المورد غير موجود',
    'This resource has issued statements — deactivate it instead': 'لهذا المورد كشوف صادرة — أوقف تنشيطه بدلاً من حذفه',
    'A rate is required': 'السعر مطلوب', 'The rate must be zero or more': 'يجب أن يكون السعر صفراً أو أكثر',
    'Effective from is required': 'تاريخ السريان مطلوب', 'Effective from must be a valid date': 'يجب أن يكون تاريخ السريان تاريخاً صالحاً',
    'A rate already starts on this date': 'يوجد سعر يبدأ في هذا التاريخ بالفعل', 'Rate not found': 'السعر غير موجود',
    // Phase 3 — the entries grid (runtime-built, so the coverage test sees
    // only part of it; every string is listed here by hand).
    'Resource sections': 'أقسام المورد', 'Rates': 'الأسعار', 'All Dates': 'كل التواريخ', 'Last Month': 'الشهر الماضي',
    'Not on a statement': 'غير مدرج في كشف', 'Fee': 'الأتعاب', 'Amount': 'المبلغ', '(no project)': '(بدون مشروع)',
    'By Project & Rate': 'حسب المشروع والسعر',
    'Some entries are dated before the first rate — they stay unpriced until a rate covers their date.':
      'بعض الإدخالات مؤرخة قبل أول سعر — تبقى دون تسعير حتى يغطي سعرٌ تاريخها.',
    'No entries match these filters yet.': 'لا توجد إدخالات تطابق عوامل التصفية هذه بعد.',
    'No entries yet — type the first one in the row below.': 'لا توجد إدخالات بعد — اكتب أول إدخال في الصف أدناه.',
    'Time: 90, 1:30 or 1.5h. Enter saves and opens the next row; Esc clears it.':
      'الوقت: 90 أو 1:30 أو 1.5h. زر Enter يحفظ ويفتح الصف التالي، وزر Esc يمسحه.',
    'No rate for this date': 'لا يوجد سعر لهذا التاريخ', 'On an issued statement — locked': 'مدرج في كشف صادر — مقفل',
    'Edit entry': 'تعديل الإدخال', 'Delete entry': 'حذف الإدخال', 'Save entry': 'حفظ الإدخال', 'Add entry': 'إضافة إدخال',
    'Cancel edit': 'إلغاء التعديل', '90 · 1:30 · 1.5h': '90 · 1:30 · 1.5h', 'What was done?': 'ما الذي تم إنجازه؟',
    'Project name': 'اسم المشروع', 'Enter the time, e.g. 90, 1:30 or 1.5h': 'أدخل الوقت، مثال: 90 أو 1:30 أو 1.5h',
    'Entry saved': 'تم حفظ الإدخال', 'Entry deleted': 'تم حذف الإدخال', 'Entry restored': 'تمت استعادة الإدخال',
    'Saved — the current filters hide it': 'تم الحفظ — عوامل التصفية الحالية تخفيه',
    'Could not load entries': 'تعذّر تحميل الإدخالات', 'Could not save the entry': 'تعذّر حفظ الإدخال',
    'Could not delete the entry': 'تعذّر حذف الإدخال', 'Could not restore the entry': 'تعذّر استعادة الإدخال',
    'Enter the time as minutes (90), h:mm (1:30) or hours (1.5h)': 'أدخل الوقت بالدقائق (90) أو س:د (1:30) أو بالساعات (1.5h)',
    'The time must be more than zero': 'يجب أن يكون الوقت أكبر من صفر', 'One entry can be at most 24 hours': 'لا يتجاوز الإدخال الواحد 24 ساعة',
    'Date is required': 'التاريخ مطلوب', 'Date must be a valid date': 'يجب أن يكون التاريخ صالحاً',
    'The description is too long': 'الوصف طويل جداً', 'The project name is too long': 'اسم المشروع طويل جداً',
    'Entry not found': 'الإدخال غير موجود',
    'This entry is on an issued statement and can no longer be changed': 'هذا الإدخال مدرج في كشف صادر ولم يعد قابلاً للتغيير',
    'The filter dates must be valid dates': 'يجب أن تكون تواريخ التصفية صالحة',
    // Projects inside a person (067), statements (Phase 4) and their export.
    'Statements': 'الكشوف', 'Issued': 'صادر', 'Paid': 'مدفوع', 'Cancelled': 'ملغى', 'Number': 'الرقم',
    'Statement': 'كشف', 'Resource': 'المورد', 'Subtotal': 'المجموع الفرعي', 'Total Fee': 'إجمالي الأتعاب',
    'Add Project': 'إضافة مشروع', 'New Project': 'مشروع جديد', 'Edit Project': 'تعديل المشروع', 'Project Name': 'اسم المشروع',
    'What is this person working on?': 'على ماذا يعمل هذا الشخص؟',
    'Anything worth remembering about this project': 'أي شيء يستحق التذكر عن هذا المشروع',
    'Every project is inactive — click Show inactive to see them.': 'كل المشاريع غير نشطة — انقر إظهار غير النشطين لرؤيتها.',
    'No projects yet — add one, then write its hours inside it.': 'لا توجد مشاريع بعد — أضف مشروعاً ثم سجّل ساعاته داخله.',
    'Unbilled Fee': 'أتعاب غير مفوترة', 'Total Hours': 'إجمالي الساعات', 'By Rate': 'حسب السعر',
    'This project is inactive — activate it to add hours.': 'هذا المشروع غير نشط — نشّطه لإضافة ساعات.',
    'Project added': 'تمت إضافة المشروع', 'Project saved': 'تم حفظ المشروع', 'Project activated': 'تم تنشيط المشروع',
    'Project deactivated': 'تم إيقاف تنشيط المشروع', 'Project deleted': 'تم حذف المشروع', 'Project restored': 'تمت استعادة المشروع',
    'Could not load projects': 'تعذّر تحميل المشاريع', 'Could not save the project': 'تعذّر حفظ المشروع',
    'Could not open this project': 'تعذّر فتح هذا المشروع', 'This project no longer exists': 'هذا المشروع لم يعد موجوداً',
    'Could not update the project': 'تعذّر تحديث المشروع', 'Could not delete the project': 'تعذّر حذف المشروع',
    'Could not restore the project': 'تعذّر استعادة المشروع', 'Open entry': 'فتح الإدخال',
    'New Statement': 'كشف جديد', 'Edit Statement': 'تعديل الكشف', 'Create Draft': 'إنشاء مسودة',
    'Period From': 'الفترة من', 'Period To': 'الفترة إلى', 'Statement Number': 'رقم الكشف',
    'Only a draft can change its period.': 'المسودة وحدها يمكن تغيير فترتها.',
    'Leave empty for the next number (ST-001…)': 'اتركه فارغاً للرقم التالي (ST-001…)',
    'Anything worth remembering about this statement': 'أي شيء يستحق التذكر عن هذا الكشف',
    'No statements yet — create one for a period to see what is owed, then issue it.':
      'لا توجد كشوف بعد — أنشئ كشفاً لفترة لترى المستحق، ثم أصدره.',
    'Issue': 'إصدار', 'Mark Paid': 'تحديد كمدفوع', 'Mark Unpaid': 'تحديد كغير مدفوع', 'Mark unpaid?': 'تحديد كغير مدفوع؟',
    'Cancel Statement': 'إلغاء الكشف', 'Cancel it?': 'إلغاؤه؟', 'Issued On': 'تاريخ الإصدار', 'Paid On': 'تاريخ الدفع',
    'e.g. bank transfer reference': 'مثال: مرجع التحويل البنكي',
    'A draft is a live preview: it shows the unbilled hours in this period at today\'s rates. Issuing locks those entries and keeps these numbers.':
      'المسودة معاينة حية: تعرض الساعات غير المفوترة في هذه الفترة بأسعار اليوم. الإصدار يقفل تلك الإدخالات ويثبّت هذه الأرقام.',
    'There are unbilled entries dated before this period — widen the period to include them.':
      'توجد إدخالات غير مفوترة مؤرخة قبل هذه الفترة — وسّع الفترة لتشملها.',
    'This statement was cancelled; its entries are free again. The lines below are what had been issued.':
      'أُلغي هذا الكشف وأصبحت إدخالاته حرة مجدداً. البنود أدناه هي ما كان قد صدر.',
    'Preview by Project & Rate': 'معاينة حسب المشروع والسعر',
    'Statement saved': 'تم حفظ الكشف', 'Draft statement created': 'تم إنشاء مسودة الكشف',
    'Statement issued — its entries are now locked': 'صدر الكشف — إدخالاته مقفلة الآن',
    'Statement cancelled — its entries are unlocked': 'أُلغي الكشف — فُتح قفل إدخالاته',
    'Statement deleted': 'تم حذف الكشف', 'Statement restored': 'تمت استعادة الكشف',
    'Marked paid': 'تم التحديد كمدفوع', 'Marked unpaid': 'تم التحديد كغير مدفوع',
    'Could not load statements': 'تعذّر تحميل الكشوف', 'Could not save the statement': 'تعذّر حفظ الكشف',
    'Could not open this statement': 'تعذّر فتح هذا الكشف', 'This statement no longer exists': 'هذا الكشف لم يعد موجوداً',
    'Could not issue the statement': 'تعذّر إصدار الكشف', 'Could not update the statement': 'تعذّر تحديث الكشف',
    'Could not cancel the statement': 'تعذّر إلغاء الكشف', 'Could not delete the statement': 'تعذّر حذف الكشف',
    'Could not restore the statement': 'تعذّر استعادة الكشف',
    'Rate added — open draft statements will use it': 'تمت إضافة السعر — ستستخدمه مسودات الكشوف المفتوحة',
    'Rate saved — open draft statements will use it': 'تم حفظ السعر — ستستخدمه مسودات الكشوف المفتوحة',
    'Rate deleted — open draft statements will use it': 'تم حذف السعر — ستتأثر به مسودات الكشوف المفتوحة',
    // Server refusals for projects and statements.
    'A project name is required': 'اسم المشروع مطلوب', 'This person already has a project with this name': 'لدى هذا الشخص مشروع بهذا الاسم بالفعل',
    'Project not found': 'المشروع غير موجود',
    'This project has entries on an issued statement — deactivate it instead': 'لهذا المشروع إدخالات في كشف صادر — أوقف تنشيطه بدلاً من حذفه',
    'Statement not found': 'الكشف غير موجود', 'This statement number is already used': 'رقم الكشف هذا مستخدم بالفعل',
    'Choose the statement period': 'اختر فترة الكشف', 'The start date must be on or before the end date': 'يجب أن يكون تاريخ البداية في تاريخ النهاية أو قبله',
    'The start date is required': 'تاريخ البداية مطلوب', 'The start date must be a valid date': 'يجب أن يكون تاريخ البداية صالحاً',
    'The end date is required': 'تاريخ النهاية مطلوب', 'The end date must be a valid date': 'يجب أن يكون تاريخ النهاية صالحاً',
    'A statement number is required': 'رقم الكشف مطلوب', 'The statement number is too long': 'رقم الكشف طويل جداً',
    'Only a draft statement can change its period': 'المسودة وحدها يمكن تغيير فترتها', 'Only a draft statement can be issued': 'المسودة وحدها يمكن إصدارها',
    'There are no unbilled entries in this period': 'لا توجد إدخالات غير مفوترة في هذه الفترة',
    'Some entries in this period have no rate — add a rate that covers them first': 'بعض الإدخالات في هذه الفترة بلا سعر — أضف أولاً سعراً يغطيها',
    'Only an issued statement can be marked paid': 'الكشف الصادر وحده يمكن تحديده كمدفوع',
    'The payment date is required': 'تاريخ الدفع مطلوب', 'The payment date must be a valid date': 'يجب أن يكون تاريخ الدفع صالحاً',
    'The note is too long': 'الملاحظة طويلة جداً', 'This statement is not marked paid': 'هذا الكشف غير محدد كمدفوع',
    'A paid statement cannot be cancelled — mark it unpaid first': 'لا يمكن إلغاء كشف مدفوع — حدّده كغير مدفوع أولاً',
    'Only a draft or cancelled statement can be deleted': 'لا يُحذف إلا كشف مسودة أو ملغى',
    'Owed to Outsource': 'المستحق للتعهيد الخارجي', 'Unbilled hours + issued statements': 'ساعات غير مفوترة + كشوف صادرة',
  });

  const uiNounsAr = {
    clients: 'العملاء', companies: 'الشركات', systems: 'الأنظمة',
    'company documents': 'مستندات الشركة', department: 'القسم', departments: 'الأقسام',
    'Knowledge Hub': 'مركز المعرفة', 'knowledge item': 'عنصر المعرفة', projects: 'المشاريع', records: 'السجلات',
    task: 'المهمة', tasks: 'المهام', document: 'المستند', file: 'الملف', group: 'المجموعة',
    'internal system': 'النظام الداخلي', item: 'العنصر', project: 'المشروع', server: 'الخادم',
    meeting: 'الاجتماع', meetings: 'الاجتماعات', 'action item': 'بند العمل',
    // Lowercased secret labels, shared by the reveal/copy tooltips and the
    // "Could not copy …" failure toast.
    password: 'كلمة المرور', 'secret key': 'المفتاح السري', 'connection string': 'سلسلة الاتصال',
    session: 'الجلسة', settings: 'الإعدادات', sources: 'المصادر', subscriptions: 'الاشتراكات',
    'the record': 'السجل', 'the session': 'الجلسة', 'the task': 'المهمة', 'VPN connection': 'اتصال VPN',
    merge: 'الدمج', templates: 'القوالب', template: 'القالب'
  };
  // Module ids as they appear in the Needs Attention meta line ("Renews ·
  // subscriptions"), which the renderer emits raw alongside the row kind.
  const attentionModuleAr = {
    subscriptions: 'الاشتراكات', companydocs: 'مستندات الشركة', clients: 'العملاء',
    knowledge: 'مركز المعرفة', timesheet: 'سجل الدوام', pfm: 'المشاريع والمالية'
  };
  // Indefinite accusative forms, for the "pick a real <kind>" placeholder hint
  // only — kept out of uiNounsAr, whose entries are definite ("تعذر تحميل …").
  const pickKindNounAr = { system: 'نظاماً', role: 'دوراً', environment: 'بيئة' };
  const orphanFolderNounAr = {
    'project folder': 'مجلد مشروع', 'company document folder': 'مجلد مستند شركة',
    'Knowledge Hub folder': 'مجلد مركز معرفة'
  };
  const arGreet = { morning: 'صباح الخير', afternoon: 'مساء الخير', evening: 'مساء الخير' };
  const arWeekdays = {
    Sunday: 'الأحد', Monday: 'الاثنين', Tuesday: 'الثلاثاء', Wednesday: 'الأربعاء',
    Thursday: 'الخميس', Friday: 'الجمعة', Saturday: 'السبت'
  };
  const arMonths = {
    January: 'يناير', February: 'فبراير', March: 'مارس', April: 'أبريل', May: 'مايو', June: 'يونيو',
    July: 'يوليو', August: 'أغسطس', September: 'سبتمبر', October: 'أكتوبر', November: 'نوفمبر', December: 'ديسمبر'
  };
  const arMonthsShort = {
    Jan: 'يناير', Feb: 'فبراير', Mar: 'مارس', Apr: 'أبريل', May: 'مايو', Jun: 'يونيو',
    Jul: 'يوليو', Aug: 'أغسطس', Sep: 'سبتمبر', Oct: 'أكتوبر', Nov: 'نوفمبر', Dec: 'ديسمبر'
  };
  const MONTH = 'January|February|March|April|May|June|July|August|September|October|November|December';
  const MON = 'Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec';
  // Arabic "hour" agrees in number: 1 → ساعة (singular), anything else → ساعات.
  // (Classical Arabic also has a dual form for exactly 2, but every other
  // count in this app already collapses to a singular/plural pair, so the
  // simplification stays consistent with the rest of the dictionary.)
  const arHourWord = numStr => parseFloat(numStr) === 1 ? 'ساعة' : 'ساعات';
  // Arabic counted months/years: 1 and 2 have their own forms, 3–10 take the
  // plural, 11+ the singular accusative. Used by the Subscriptions countdown.
  const arMonthCount = n => n === 1 ? 'شهر' : n === 2 ? 'شهرين' : n <= 10 ? `${n} أشهر` : `${n} شهراً`;
  const arYearCount = n => n === 1 ? 'سنة' : n === 2 ? 'سنتين' : n <= 10 ? `${n} سنوات` : `${n} سنة`;
  const dynamicArabicRules = [
    // Time-of-day greeting — translate the salutation, keep the person's name.
    [/^Good (morning|afternoon|evening), (.+)$/s, m => `${arGreet[m[1]]}، ${m[2]}`],
    // Full weekday date: "Wednesday, August 5, 2026"
    [new RegExp(`^(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday), (${MONTH}) (\\d+), (\\d{4})$`, 's'),
      m => `${arWeekdays[m[1]]}، ${m[3]} ${arMonths[m[2]]} ${m[4]}`],
    // Month + year: "August 2026"
    [new RegExp(`^(${MONTH}) (\\d{4})$`, 's'), m => `${arMonths[m[1]]} ${m[2]}`],
    // Short month range: "Jan – Dec 2026"
    [new RegExp(`^(${MON}) – (${MON}) (\\d{4})$`, 's'), m => `${arMonthsShort[m[1]]} – ${arMonthsShort[m[2]]} ${m[3]}`],
    // Short month + day chart label: "Aug 1"
    [new RegExp(`^(${MON}) (\\d{1,2})$`, 's'), m => `${arMonthsShort[m[1]]} ${m[2]}`],
    // Dashboard / analytics count footers.
    [/^(\d+) records? · no previous activity$/s, m => `${m[1]} سجل · لا يوجد نشاط سابق`],
    [/^(\d+) records? · ([+-]?\d+)% vs previous period$/s, m => `${m[1]} سجل · ${m[2]}٪ مقارنة بالفترة السابقة`],
    [/^(\d+) records?$/s, m => `${m[1]} سجل`],
    [/^(\d+) days? logged$/s, m => `${m[1]} يوم مُسجَّل`],
    [/^(\d+) subscriptions?$/s, m => `${m[1]} اشتراك`],
    [/^(\d+) items? · (\d+) documents?$/s, m => `${m[1]} عنصر · ${m[2]} مستند`],
    [/^(\d+) items?$/s, m => `${m[1]} عنصر`],
    [/^(-?\d+)% of total$/s, m => `${m[1]}٪ من الإجمالي`],
    [/^(\d+) active days?$/s, m => `${m[1]} يوم نشط`],
    // Month view: the summary line's tail after a <b>hours</b> node, and each
    // day cell's record count.
    [/^across (\d+) active days?$/s, m => `موزعة على ${m[1]} يوم نشط`],
    [/^(\d+) rec$/s, m => `${m[1]} سجل`],
    // Timesheet filter counter.
    [/^(\d+) of (\d+) shown$/s, m => `معروض ${m[1]} من ${m[2]}`],
    // Upload validation (db.js).
    [/^Unsupported file type \((\..*?|\.\?)\)\. Allowed: (.+)$/s,
      m => `نوع الملف غير مدعوم (${m[1]}). المسموح: ${m[2]}`],
    [/^Unsupported file type \((.+)\)$/s, m => `نوع الملف غير مدعوم (${m[1]})`],
    [/^Could not record the file: (.+)$/s, m => `تعذّر تسجيل الملف: ${m[1]}`],
    // Backup/restore failures that append the underlying cause (db.js).
    [/^Backup could not be validated: (.+)$/s, m => `تعذّر التحقق من النسخة الاحتياطية: ${m[1]}`],
    [/^Backup manifest could not be read: (.+)$/s, m => `تعذّرت قراءة بيان المحتويات: ${m[1]}`],
    [/^Backup is missing required table: (.+)$/s, m => `تفتقد النسخة الاحتياطية جدولاً مطلوباً: ${m[1]}`],
    [/^Backup file is missing: (.+)$/s, m => `ملف النسخة الاحتياطية مفقود: ${m[1]}`],
    [/^Backup file failed checksum validation: (.+)$/s, m => `فشل التحقق من بصمة ملف النسخة الاحتياطية: ${m[1]}`],
    [/^Backup attachment references could not be validated: (.+)$/s,
      m => `تعذّر التحقق من مراجع مرفقات النسخة الاحتياطية: ${m[1]}`],
    [/^Full restore could not be staged: (.+)$/s, m => `تعذّر تجهيز الاستعادة الكاملة: ${m[1]}`],
    [/^Full restore failed and the previous data was put back: (.+)$/s,
      m => `فشلت الاستعادة الكاملة وأُعيدت البيانات السابقة: ${m[1]}`],
    [/^Company code (.+) is already in use$/s, m => `رمز الشركة ${m[1]} مستخدم بالفعل`],
    [/^Backup database contains an unsafe file path in (.+)$/s,
      m => `تحتوي قاعدة بيانات النسخة الاحتياطية على مسار ملف غير آمن في ${m[1]}`],
    [/^Backup is missing a file referenced by (.+): (.+)$/s,
      m => `تفتقد النسخة الاحتياطية ملفاً يشير إليه ${m[1]}: ${m[2]}`],
    [/^Invalid lookup code for (.+)$/s, m => `رمز قائمة غير صالح للفئة ${m[1]}`],
    // Login throttling (auth.js). Lockout is 30 s, but the message counts down.
    [/^Too many attempts\. Try again in (\d+) seconds\.$/s,
      m => `محاولات كثيرة جداً. أعد المحاولة خلال ${m[1]} ثانية.`],
    // Needs Attention meta line: "<row kind> · <module id>". Both halves are
    // application wording, so translate them together.
    [new RegExp(`^(.+) · (${Object.keys(attentionModuleAr).join('|')})$`, 's'),
      m => `${arabicTranslation(m[1])} · ${attentionModuleAr[m[2]]}`],
    // Overview stat-tile footers and chart subtitles.
    [/^(\d+) types$/s, m => `${m[1]} نوع`],
    [/^(\d+) files$/s, m => `${m[1]} ملف`],
    [/^(\d+)d overdue$/s, m => `متأخر ${m[1]} يوم`],
    // The Attention badge's future side (renewLabel): "in 3d".
    [/^in (\d+)d$/s, m => `خلال ${m[1]} يوم`],
    // Subscriptions countdown beyond a month: "in 8 months", "in 1 year 11 months".
    [/^in (\d+) years? (\d+) months?$/s, m => `خلال ${arYearCount(Number(m[1]))} و${arMonthCount(Number(m[2]))}`],
    [/^in (\d+) years?$/s, m => `خلال ${arYearCount(Number(m[1]))}`],
    [/^in (\d+) months?$/s, m => `خلال ${arMonthCount(Number(m[1]))}`],
    [/^Time breakdown, ([\d.]+) total hours?$/s, m => `توزيع الوقت، ${m[1]} ${arHourWord(m[1])} إجمالاً`],
    // Chart point/heat-cell tooltips: "Aug 1 · 3.5 hours", "2026-08-25 · 1 hour".
    [/^(.+) · ([\d.]+) hours?$/s, m => `${arabicTranslation(m[1])} · ${m[2]} ${arHourWord(m[2])}`],
    // Bare hour counts: bar-chart values, hidden data-table cells ("3.5 hours"),
    // and the legend's "N hours · P%" combined line.
    [/^([\d.]+) hours? · (-?\d+)%$/s, m => `${m[1]} ${arHourWord(m[1])} · ${m[2]}٪`],
    [/^([\d.]+) hours?$/s, m => `${m[1]} ${arHourWord(m[1])}`],
    // Browse placeholder and the analytics bar-row deep links.
    // Neutral phrasing: the captured noun's gender varies, so avoid a
    // possessive suffix that would have to agree with it.
    [/^Select a (.+) to view its records$/s, m => `اختر ${arabicTranslation(m[1])} لعرض السجلات`],
    [/^Open Internal Work filtered to (.+)$/s, m => `فتح العمل الداخلي مُصفّى على ${m[1]}`],
    // Knowledge Hub document history.
    [/^Show (\d+) previous versions?$/s, m => `عرض ${m[1]} إصدار سابق`],
    [/^Latest (.+) · (.+) · (.+)$/s, m => `الأحدث ${m[1]} · ${m[2]} · ${m[3]}`],
    [/^(.+) · (.+) · Added (.+)$/s, m => `${m[1]} · ${m[2]} · أُضيف ${m[3]}`],
    [/^(.+) \(Archived\)$/s, m => `${m[1]} (مؤرشف)`],
    [/^Show everything for (.+)$/s, m => `عرض كل ما يخص ${m[1]}`],
    [/^Show everything tagged (.+)$/s, m => `عرض كل ما يحمل الوسم ${m[1]}`],
    [/^New version of (.+) \(latest (.+)\)$/s, m => `إصدار جديد من ${m[1]} (الأحدث ${m[2]})`],
    [/^(\d+) of (\d+) done$/s, m => `${m[1]} من ${m[2]} مكتمل`],
    // Daily Timesheet range → ZIP export progress and result toasts.
    [/^Exporting (\d+) of (\d+)…$/s, m => `جارٍ تصدير ${m[1]} من ${m[2]}…`],
    [/^Saved (\d+) daily reports$/s, m => `تم حفظ التقارير اليومية: ${m[1]}`],
    [/^ZIP export failed: (.+)$/s, m => `فشل تصدير ZIP: ${arabicTranslation(m[1])}`],
    // Company Documents ZIP pop-up button ("Download 3").
    [/^Download (\d+)$/s, m => `تنزيل ${m[1]}`],
    // Knowledge Hub "Download ZIP" result toasts.
    [/^Saved (\d+) documents · (\d+) missing skipped$/s, m => `تم حفظ المستندات: ${m[1]} · المستندات المفقودة التي تم تخطيها: ${m[2]}`],
    [/^Saved Excel \+ (\d+) files · (\d+) missing skipped$/s, m => `تم حفظ Excel + الملفات: ${m[1]} · الملفات المفقودة التي تم تخطيها: ${m[2]}`],
    [/^Saved Excel \+ (\d+) files$/s, m => `تم حفظ Excel + الملفات: ${m[1]}`],
    [/^Saved (\d+) documents$/s, m => `تم حفظ المستندات: ${m[1]}`],
    // Project & Finance "Add files" toast (1 has its own dictionary entry).
    [/^(\d+) files added$/s, m => {
      const n = Number(m[1]);
      if (n === 2) return 'تمت إضافة ملفين';
      return `تمت إضافة ${n} ${n >= 3 && n <= 10 ? 'ملفات' : 'ملفاً'}`;
    }],
    // Analytics trend-chart aria-label carries a "; peak N hours, average N
    // hours" suffix the greedy plain-title rule below would otherwise leave
    // untranslated inside its own captured group — must be tried first.
    [/^Daily hours trend from (.+) to (.+); peak (.+) hours?, average (.+) hours?$/s,
      m => `اتجاه الساعات اليومية من ${m[1]} إلى ${m[2]}؛ الذروة ${m[3]} ${arHourWord(m[3])}، المتوسط ${m[4]} ${arHourWord(m[4])}`],
    [/^Daily hours trend from (.+) to (.+)$/s, m => `اتجاه الساعات اليومية من ${m[1]} إلى ${m[2]}`],
    [/^Office ONE version (.+)$/s, m => `Office ONE\nالإصدار ${m[1]}`],
    // Client-detail tab labels and section headers ("<name> (N)").
    [/^Projects \((\d+)\)$/s, m => `المشاريع (${m[1]})`],
    [/^Offers & CRs \((\d+)\)$/s, m => `العروض وطلبات التغيير (${m[1]})`],
    // Project & Finance fee-change pill tooltip: "Change from v1".
    [/^Change from (.+)$/s, m => `التغيير مقارنة بـ ${m[1]}`],
    [/^Access \((\d+)\)$/s, m => `الوصول (${m[1]})`],
    [/^Servers \((\d+)\)$/s, m => `الخوادم (${m[1]})`],
    [/^Systems \((\d+)\)$/s, m => `الأنظمة (${m[1]})`],
    [/^Auth \((\d+)\)$/s, m => `المصادقة (${m[1]})`],
    [/^Server Information \((\d+)\)$/s, m => `معلومات الخوادم (${m[1]})`],
    [/^Internal Systems \((\d+)\)$/s, m => `الأنظمة الداخلية (${m[1]})`],
    [/^Could not (load|save|delete|restore|open|remove|download|upload|create|add|update|link|unlink|merge|copy|mark|undo|duplicate) (.+)$/s, m => {
      const verbs = { load: 'تحميل', save: 'حفظ', delete: 'حذف', restore: 'استعادة', open: 'فتح', remove: 'إزالة', download: 'تنزيل', upload: 'رفع', create: 'إنشاء', add: 'إضافة', update: 'تحديث', link: 'ربط', unlink: 'إلغاء ربط', merge: 'دمج', copy: 'نسخ', mark: 'تحديد', undo: 'التراجع عن', duplicate: 'تكرار' };
      return `تعذر ${verbs[m[1]]} ${uiNounsAr[m[2]] || m[2]}`;
    }],
    // Suffixes appended to a record's own name — translate the suffix, keep
    // the name. A disabled lookup still selected on a record reads "(removed)";
    // the signed-in account's own card reads "(you)".
    [/^(.+) \(removed\)$/s, m => `${m[1]} (محذوف)`],
    [/^(.+) \(you\)$/s, m => `${m[1]} (أنت)`],
    // Settings save feedback: the skip reasons inside the parentheses are
    // themselves dictionary keys, so translate each one in place.
    [/^Saved — (\d+) not saved$/s, m => `تم الحفظ — لم يُحفظ ${m[1]}`],
    [/^Settings saved — (\d+) (?:entry was|entries were) not saved: (.+)$/s,
      m => `تم حفظ الإعدادات — لم يُحفظ ${m[1]} قيد: ${m[2].replace(/\(([^()]+)\)/g, (_, reason) => `(${arabicTranslation(reason)})`)}`],
    // Client-side account validation, mirroring auth.js's own bounds.
    [/^Username must be (\d+)–(\d+) characters\.$/s, m => `يجب أن يكون اسم المستخدم من ${m[1]} إلى ${m[2]} حرفاً.`],
    [/^Password must be at least (\d+) characters\.$/s, m => `يجب ألا تقل كلمة المرور عن ${m[1]} حروف.`],
    [/^Password must be at most (\d+) UTF-8 bytes\.$/s, m => `يجب ألا تزيد كلمة المرور عن ${m[1]} بايت UTF-8.`],
    // Settings → Maintenance diagnostics values.
    [/^(\d+) checked · (\d+) missing$/s, m => `${m[1]} تم فحصه · ${m[2]} مفقود`],
    [/^(\d+) valid of (\d+)$/s, m => `${m[1]} صالحة من ${m[2]}`],
    // The history modal falls back to the literal "record"/"session" when a row
    // has no title, so translate the captured subject too.
    [/^History — (.+)$/s, m => `السجل — ${uiNounsAr[m[1]] || arabicTranslation(m[1])}`],
    // Task-domain conversion confirmations and the merge warning — the task's
    // own name is the leading quoted part.
    [/^"(.*)" will become internal work: its Company, System, and Project link \(if any\) will be cleared\.$/s,
      m => `«${arabicTranslation(m[1])}» ستصبح عملاً داخلياً: ستُمسح الشركة والنظام ورابط المشروع (إن وُجد).`],
    [/^"(.*)" will become client work in the project you choose: its Department link will be cleared\.$/s,
      m => `«${arabicTranslation(m[1])}» ستصبح عمل عميل في المشروع الذي تختاره: سيُمسح رابط القسم.`],
    [/^(.+) will be deleted once its sessions move\.$/s,
      m => `${arabicTranslation(m[1])} ستُحذف بمجرد نقل جلساتها.`],
    [/^Merged into (.+)$/s, m => `تم الدمج في ${arabicTranslation(m[1])}`],
    // Code Notes: counts in the editor, the import dialog and its toast.
    [/^Made (\d+) blanks$/, m => `تم إنشاء ${m[1]} فراغات`],
    [/^Import (\d+) notes$/, m => `استيراد ${m[1]} ملاحظات`],
    [/^(\d+) of (\d+) notes will be imported(?: · (\d+) other files)?$/,
      m => `سيتم استيراد ${m[1]} من ${m[2]} ملاحظات` + (m[3] ? ` · ${m[3]} ملفات أخرى` : '')],
    [/^Imported (\d+) notes?(?: · (\d+) files? attached)?(?: · (\d+) files? not added)?$/,
      m => `تم استيراد ${m[1]} ${m[1] === '1' ? 'ملاحظة' : 'ملاحظات'}` + (m[2] ? ` · أُرفق ${m[2]} ${m[2] === '1' ? 'ملف' : 'ملفات'}` : '')
        + (m[3] ? ` · لم يُضف ${m[3]} ${m[3] === '1' ? 'ملف' : 'ملفات'}` : '')],
    [/^Project restored, but couldn't relink: (.+)$/s, m => `تمت استعادة المشروع، لكن تعذّرت إعادة الربط: ${m[1]}`],
    // Task-card footer: "Acme · Billing  ·  3 sessions  ·  90 min (1.50 h)".
    // lookupKey() collapses the double spaces before matching, so accept any run.
    [/^(?:(.+?) +· +)?(\d+) sessions?(?: +· +(\d+) min \(([\d.]+) h\))?$/s, m => {
      const parts = [];
      if (m[1]) parts.push(m[1]);
      parts.push(`${m[2]} جلسة`);
      if (m[3]) parts.push(`${m[3]} دقيقة (${m[4]} ساعة)`);
      return parts.join('  ·  ');
    }],
    // Link-task picker row: "3 sessions · Acme · Billing".
    [/^(\d+) sessions? · (.+)$/s, m => `${m[1]} جلسة · ${m[2]}`],
    [/^Browse all work for (.+)$/s, m => `تصفح كل العمل الخاص بـ ${m[1]}`],
    // Credential reveal/copy controls on the Clients page.
    [/^Show (.+) for 15 seconds$/s, m => `إظهار ${uiNounsAr[m[1]] || m[1]} لمدة 15 ثانية`],
    [/^Copy (.+) \(clipboard clears in 30 seconds\)$/s,
      m => `نسخ ${uiNounsAr[m[1]] || m[1]} (تُمسح الحافظة خلال 30 ثانية)`],
    [/^(.+) copied — clipboard clears in 30 seconds$/s,
      m => `تم نسخ ${arabicTranslation(m[1])} — تُمسح الحافظة خلال 30 ثانية`],
    // A record still pointing at a disabled lookup keeps its value as a
    // placeholder <option> until someone picks a live one.
    [/^(.+) — placeholder, pick a real (.+)$/s,
      m => `${m[1]} — قيمة مؤقتة، اختر ${pickKindNounAr[m[2]] || m[2]} من القائمة`],
    [/^Open project: (.+)$/s, m => `فتح المشروع: ${m[1]}`], [/^Open department: (.+)$/s, m => `فتح القسم: ${m[1]}`],
    // Must precede the catch-all Open rule, which would otherwise swallow the
    // trailing English into its captured group.
    [/^Open (.+) in the Timesheet$/s, m => `فتح ${m[1]} في سجل الدوام`],
    [/^Open (.+)$/s, m => `فتح ${m[1]}`], [/^Remove filter (.+)$/s, m => `إزالة عامل التصفية ${m[1]}`],
    [/^Remove tag (.+)$/s, m => `إزالة الوسم ${m[1]}`], [/^Moved to (.+)$/s, m => `تم النقل إلى ${m[1]}`],
    [/^Session logged to (.+)$/s, m => `تم تسجيل الجلسة في ${m[1]}`], [/^Role: (.+)$/s, m => `الدور: ${m[1]}`],
    [/^Credential location: (.+)$/s, m => `موقع بيانات الدخول: ${m[1]}`], [/^Type "(.+)" to confirm$/s, m => `اكتب "${m[1]}" للتأكيد`],
    [/^Tasks \((.+)\)$/s, m => `المهام (${m[1].replace(' of ', ' من ')})`], [/^Sessions \((.+)\)$/s, m => `الجلسات (${m[1]})`],
    [/^Client Tasks \((.+)\)$/s, m => `مهام العملاء (${m[1].replace(' of ', ' من ')})`],
    [/^Internal Tasks \((.+)\)$/s, m => `المهام الداخلية (${m[1].replace(' of ', ' من ')})`],
    [/^Documents \((.+)\)$/s, m => `المستندات (${m[1]})`], [/^PDF failed: (.+)$/s, m => `فشل PDF: ${m[1]}`],
    [/^Resource created, but the rate was not saved: (.+)$/s, m => `تم إنشاء المورد، لكن لم يُحفظ السعر: ${ar[m[1]] || m[1]}`],
    [/^(\d+) documents?( · .+)?$/s, m => `${m[1]} مستند${m[2] || ''}`], [/^Updated today$/s, () => 'تم التحديث اليوم'],
    [/^(\d+) within 7 days$/s, m => `${m[1]} خلال 7 أيام`],
    [/^Expired (\d+) days? ago$/s, m =>`انتهت منذ ${m[1]} يوم`], [/^Expires in (\d+) days?$/s, m => `تنتهي خلال ${m[1]} يوم`],
    [/^\+(\d+) more$/s, m => `+${m[1]} أخرى`],
    [/^Updated yesterday$/s, () => 'تم التحديث أمس'], [/^Updated (\d+) days? ago$/s, m => `تم التحديث منذ ${m[1]} يوم`],
    [/^Updated (\d+) weeks? ago$/s, m => `تم التحديث منذ ${m[1]} أسبوع`], [/^Updated (.+)$/s, m => `تم التحديث ${m[1]}`],
    [/^Expired — (.+)$/s, m => `منتهية — ${m[1]}`],
    [/^in (\d+) days?$/s, m => `خلال ${m[1]} يوم`], [/^(\d+) days? ago$/s, m => `منذ ${m[1]} يوم`],
    [/^Overdue — (.+)$/s, m => `متأخر — ${m[1]}`], [/^Renews soon — (.+)$/s, m => `يتجدد قريباً — ${m[1]}`],
    [/^Renews (.+)$/s, m => `يتجدد ${m[1]}`], [/^Expires soon — (.+)$/s, m => `تنتهي الصلاحية قريباً — ${m[1]}`],
    [/^Expires (.+)$/s, m => `تنتهي الصلاحية ${m[1]}`], [/^in “(.+)”$/s, m => `ضمن «${m[1]}»`],
    [/^Full backup failed: (.+)$/s, m => `فشل النسخ الاحتياطي الكامل: ${m[1]}`],
    [/^Backup failed: (.+)$/s, m => `فشل النسخ الاحتياطي: ${m[1]}`],
    [/^Full restore stopped: (.+)$/s, m => `توقفت الاستعادة الكاملة: ${m[1]}`],
    // Settings → Maintenance panel: merge-picker label, palette settings-tab
    // items, and the orphan-file-sweep footer (Milestone 6 tooling).
    [/^User: (.+)$/s, m => `المستخدم: ${m[1]}`], [/^Company Code: (.+)$/s, m => `رمز الشركة: ${m[1]}`],
    [/^code: (.+)$/s, m => `رمز: ${m[1]}`],
    [/^(\d+) min · ([\d.]+) h$/s, m => `${m[1]} دقيقة · ${m[2]} ساعة`],
    // Knowledge Hub facet-section and task-sessions collapse/expand toggles.
    [/^(Expand|Collapse) (Types|Status|Groups|Tags|sessions|Clients|Projects|Systems|Document kind|Archived items)$/s, m => {
      const nounAr = {
        Types: 'الأنواع', Status: 'الحالة', Groups: 'المجموعات', Tags: 'الوسوم', sessions: 'الجلسات',
        Clients: 'العملاء', Projects: 'المشاريع', Systems: 'الأنظمة', 'Document kind': 'نوع المستند', 'Archived items': 'العناصر المؤرشفة',
      }[m[2]];
      return `${m[1] === 'Expand' ? 'توسيع' : 'طي'} ${nounAr}`;
    }],
    [/^Settings — (.+)$/s, m => `الإعدادات — ${m[1]}`],
    [/^(\d+) colliding codes$/s, m => `${m[1]} رمز متعارض`],
    [/^Nothing to clean up as of the last launch \((.+)\)\.$/s, m => `لا يوجد ما يُنظَّف حتى آخر تشغيل (${m[1]}).`],
    [/^(\d+) workspace results?$/s, m => `${m[1]} نتيجة من مساحة العمل`],
    [/^Last launch \((.+)\) removed (.+)\.$/s, m => {
      const parts = m[2].split(' and ').map(seg => {
        const mm = seg.match(/^(\d+) orphaned (project folder|company document folder|Knowledge Hub folder)s?$/);
        return mm ? `${mm[1]} ${orphanFolderNounAr[mm[2]]} غير مرتبط` : seg;
      });
      return `آخر تشغيل (${m[1]}) أزال ${parts.join(' و')}.`;
    }],
    // Last-resort "<label> (N)" — the shape every tab strip and section header
    // uses. Must stay at the END of this array so the specific rules above keep
    // their own wording. The label is resolved through the dictionary, so a
    // record's own name passes through untouched while a new tab is covered
    // automatically, without a hand-written rule.
    [/^(.+) \((\d+)\)$/s, m => `${arabicTranslation(m[1])} (${m[2]})`]
  ];

  let language = readLanguage();
  // The login selector is the sole language authority. It starts with the last
  // login-page choice and is fixed for the authenticated session.
  let loginLanguageChoice = language;
  const translatedTextNodes = new Set();
  const translatedElements = new Set();
  const originals = new WeakMap();
  const attrOriginals = new WeakMap();
  let observer;

  function readLanguage() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (SUPPORTED.has(saved)) return saved;
    } catch (_) {}
    return 'en';
  }

  function arabicTranslation(key) {
    if (ar[key]) return ar[key];
    for (const [pattern, format] of dynamicArabicRules) {
      const match = String(key).match(pattern);
      if (match) return format(match);
    }
    return key;
  }

  function t(key, vars) {
    let value = language === 'ar' ? arabicTranslation(key) : key;
    if (vars) Object.keys(vars).forEach(name => { value = value.replaceAll('{' + name + '}', String(vars[name])); });
    return value;
  }

  function isUiTextNode(node) {
    const el = node.parentElement;
    if (!el || el.closest('script,style,[data-i18n-ignore]')) return false;
    if (el.closest('input,textarea,[contenteditable="true"]')) return false;
    // <option> values owned by the user (company/system/catalog names) carry a
    // [data-user-content] marker and are excluded below; fixed UI options built
    // at runtime (All companies, sort orders, month names…) fall through so the
    // dictionary can translate them. Unknown strings are returned unchanged, so
    // an unmarked user value that isn't a dictionary key is still left intact.
    // Values inside these containers are records or user-managed lookup names.
    if (el.closest([
      '[data-user-content]', '.knowledge-content-rendered', '.md-preview', '.task-source-ref',
      '.desc-text', '.source-link', '.sidebar-username', '#td-title', '#merge-source-name',
      '#client-record-info-title', '[id$="-record-name"]', '[id$="-item-name"]',
      '[class*="task-name"]', '[class*="client-name"]', '[class*="project-name"]',
      '[class*="document-name"]', '[class*="knowledge-title"]', '[class*="record-title"]'
    ].join(','))) return false;
    return true;
  }

  // Static markup often wraps a sentence across lines, so a text node's inner
  // whitespace (newlines + indentation) differs from the single-spaced
  // dictionary key. Collapse runs of whitespace for the lookup while keeping
  // the node's leading/trailing whitespace for a faithful English restore.
  function lookupKey(value) {
    return String(value).trim().replace(/\s+/g, ' ');
  }

  function translatedValue(value) {
    const match = String(value).match(/^(\s*)([\s\S]*?)(\s*)$/);
    if (!match || !match[2]) return value;
    const key = lookupKey(match[2]);
    const result = t(key);
    return result === key ? value : match[1] + result + match[3];
  }

  function translateTextNode(node) {
    if (!isUiTextNode(node)) return;
    if (!originals.has(node)) {
      const source = lookupKey(node.nodeValue);
      if (arabicTranslation(source) === source) return;
      originals.set(node, node.nodeValue);
      translatedTextNodes.add(node);
    }
    node.nodeValue = language === 'ar' ? translatedValue(originals.get(node)) : originals.get(node);
  }

  function translateAttributes(el) {
    if (!(el instanceof Element) || el.closest('[data-i18n-ignore]')) return;
    const attrs = ['title', 'placeholder', 'aria-label'];
    let saved = attrOriginals.get(el);
    attrs.forEach(attr => {
      if (!el.hasAttribute(attr)) return;
      const current = el.getAttribute(attr);
      const translatedCurrent = arabicTranslation(current);
      if (!saved && translatedCurrent !== current) saved = {};
      if (!saved) return;
      if (saved[attr]) {
        const oldSource = saved[attr];
        const oldTranslated = arabicTranslation(oldSource);
        if (current !== oldSource && current !== oldTranslated && translatedCurrent !== current) saved[attr] = current;
      } else {
        if (translatedCurrent === current) return;
        saved[attr] = current;
      }
      const desired = language === 'ar' ? t(saved[attr]) : saved[attr];
      if (current !== desired) el.setAttribute(attr, desired);
    });
    if (saved) { attrOriginals.set(el, saved); translatedElements.add(el); }
  }

  function translateTree(root) {
    if (!root) return;
    if (root.nodeType === Node.TEXT_NODE) { translateTextNode(root); return; }
    if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_NODE) return;
    if (root.nodeType === Node.ELEMENT_NODE) translateAttributes(root);
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (node.nodeType === Node.TEXT_NODE) translateTextNode(node); else translateAttributes(node);
    }
  }

  function refreshLanguageControls() {
    document.querySelectorAll('[data-language]').forEach(btn => {
      const active = btn.dataset.language === language;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  function applyDocumentLanguage() {
    document.documentElement.lang = language;
    document.documentElement.dir = language === 'ar' ? 'rtl' : 'ltr';
    document.documentElement.dataset.language = language;
    if (document.body) document.body.classList.toggle('rtl', language === 'ar');
  }

  function setLanguage(next, options) {
    if (!SUPPORTED.has(next)) return;
    language = next;
    if (!options || options.persist !== false) {
      try { localStorage.setItem(STORAGE_KEY, language); } catch (_) {}
    }
    applyDocumentLanguage();
    translatedTextNodes.forEach(node => { if (node.isConnected) translateTextNode(node); });
    translatedElements.forEach(el => { if (el.isConnected) translateAttributes(el); });
    translateTree(document.body);
    refreshLanguageControls();
    document.dispatchEvent(new CustomEvent('ct:languagechange', { detail: { language } }));
  }

  function init() {
    applyDocumentLanguage();
    translateTree(document.body);
    refreshLanguageControls();
    observer = new MutationObserver(records => {
      observer.disconnect();
      records.forEach(record => {
        record.addedNodes.forEach(translateTree);
        if (record.type === 'characterData') translateTextNode(record.target);
        if (record.type === 'attributes') translateAttributes(record.target);
      });
      observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true,
        attributeFilter: ['title', 'placeholder', 'aria-label'] });
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true,
      attributeFilter: ['title', 'placeholder', 'aria-label'] });
  }

  window.ctI18n = {
    t, getLanguage: () => language,
    getLoginLanguageChoice: () => loginLanguageChoice,
    translateTree
  };
  window.chooseLoginLanguage = function (next) {
    if (typeof _appBooted !== 'undefined' && _appBooted) return;
    loginLanguageChoice = next;
    setLanguage(next);
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
