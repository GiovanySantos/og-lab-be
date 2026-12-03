import { COHORT_ROLE_ID, MENTORING_ROLE_ID } from '../../__tests__/support/live-class-fixtures.js';
import { canAccessLiveClass, isSelfAction } from '../access.js';
import { ADMIN_ROLE_ID } from '../students.js';

describe('canAccessLiveClass (criterion 30)', () => {
  it.each([
    { label: 'a class with no roles, an account with none', classRoles: [], userRoles: [], access: true },
    { label: 'a class with no roles, an account with one', classRoles: [], userRoles: [COHORT_ROLE_ID], access: true },
    { label: 'one shared role', classRoles: [COHORT_ROLE_ID], userRoles: [COHORT_ROLE_ID], access: true },
    {
      label: 'two roles, one held',
      classRoles: [COHORT_ROLE_ID, MENTORING_ROLE_ID],
      userRoles: [MENTORING_ROLE_ID],
      access: true,
    },
    { label: 'none held', classRoles: [COHORT_ROLE_ID], userRoles: [MENTORING_ROLE_ID], access: false },
    { label: 'none held, no roles at all', classRoles: [COHORT_ROLE_ID], userRoles: [], access: false },
    { label: 'admin alone on a restricted class', classRoles: [COHORT_ROLE_ID], userRoles: [ADMIN_ROLE_ID], access: false },
  ])('$label: $access', ({ classRoles, userRoles, access }) => {
    expect(canAccessLiveClass(classRoles, userRoles)).toBe(access);
  });
});

describe('isSelfAction', () => {
  it('is true only when the actor targets their own account', () => {
    expect(isSelfAction('a', 'a')).toBe(true);
    expect(isSelfAction('a', 'b')).toBe(false);
  });
});
