export const employee = {
  profile: null,
  day: null,
  catalog: { works: [], purposes: [] },
  plans: { items: [], schedule: [] },
  route: null,
  sites: [],
  arrivalPaused: false,
  deliveryDraft: null,
  loadVersion: 0,
};

export const employeeToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Vladivostok' });
