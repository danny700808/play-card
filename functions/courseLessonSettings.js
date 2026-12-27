'use strict';
const { normalizeScheduleStatus } = require('./coursePortalUtils');
function lessonMatches(row, setting) {
  const date = String(row.date || row.startDate || '').slice(0, 10);
  if (date !== setting.date) return false;
  const ids = [row.id, row.__id, row.sourceId, row.sourceCourseId, row.courseId, row.fixedCourseId, row.seriesId, row.portalChangeId, row.portalBookingId].filter(Boolean);
  return ids.some(value => (setting.eventIds || []).includes(value)) && (!setting.teacherId || row.teacherId === setting.teacherId);
}
function applyLessonSettings(rows, settings) {
  return rows.map(row => {
    // Payment/attendance overrides cannot revive a deleted schedule occurrence.
    if (row.active === false || normalizeScheduleStatus(row.status) === 'cancelled') return row;
    const matching = settings.filter(setting => lessonMatches(row, setting));
    return Object.assign({}, row, ...matching.map(setting => {
      const fields = setting.fields || {};
      if (!fields.schoolSponsorStudentId) return fields;
      const ids = [...new Set([...(row.studentIds || []),row.studentId].filter(Boolean))];
      if (ids.length === 1 && ids[0] === fields.schoolSponsorStudentId &&
          row.subjectId === fields.schoolSponsorSubjectId && !row.specialLesson &&
          !['rental','trial','teacher_gift','room_rental'].includes(row.type) && row.portalAction !== 'teacher_gift') {
        return fields;
      }
      // A reused time slot or changed roster must not inherit a tuition waiver.
      const {schoolSponsored,schoolSponsoredPay,schoolSponsorStudentId,schoolSponsorSubjectId,...rest} = fields;
      return rest;
    }));
  });
}
module.exports = { lessonMatches, applyLessonSettings };
