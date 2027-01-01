// أي السيرفيات يراها هذا المستخدم: النشطة غير المخفية عنه ولا عن مكتبه (السوبر أدمن ← السيرفي
// ← «من يراه»). الإخفاء عن المكتب كان يُقرأ من req.user.officeId، وهو غير موجود في التوكن، فلم
// يكن يعمل أصلاً. كل استعلام عن masterSurvey باسم مستخدم يستعمل هذا الشرط.
export const visibleSurveys = (userId) => ({
  isActive: true,
  hiddenUsers: { none: { userId } },
  hiddenOffices: { none: { office: { users: { some: { id: userId } } } } },
});
/** الشرط نفسه حين لا نعرف إلا سجل المندوب العلمي. */
export const visibleSurveysOfRep = (linkedRepId) => ({
  isActive: true,
  hiddenOffices: { none: { office: { users: { some: { linkedRepId } } } } },
});
