import { createAuthentication } from './management/authentication.js';
import { createEmployeeCabinet } from './employee/employee-screen.js';
import { createManagerCabinet } from './management/manager-cabinet.js';
import { bindReportDownloads } from './reports/report-measurements.js';
import { root } from './shared/cabinet-dom.js';
import { api } from './shared/session.js';
import { watchReportStock } from './employee/report-stock.js';
import { watchMobileMenu } from './management/sidebar.js';

const authentication = createAuthentication(
  () => employeeCabinet.loadEmployee(),
  (restoreRoute) => managerCabinet.load(restoreRoute),
);

const employeeCabinet = createEmployeeCabinet(
  authentication.loginView,
  authentication.logoutToLogin,
  (restoreRoute) => managerCabinet.load(restoreRoute),
);

const managerCabinet = createManagerCabinet(
  employeeCabinet.loadEmployee,
  authentication.noAccessView,
  authentication.endSession,
);

bindReportDownloads(root, api);
employeeCabinet.bindEmployeeNavigation();
watchReportStock();
employeeCabinet.watchCabinetRoute();
watchMobileMenu();
void authentication.restore();
