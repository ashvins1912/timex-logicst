import { report, reportsContext } from '../models/reports.js';
import { json, reportFile } from '../views/http.js';

export function createReportController({db, auth, rate, renderPdf}) {
  return async (req, res, url) => {
    const {employee} = auth(req);
    const path = url.pathname;
    if (path.endsWith('/context')) return json(res, 200, reportsContext(db, employee));
    rate('reports:'+employee.id, 90, 60);
    const result = report(db, employee, url);
    if (path.endsWith('/csv')) return reportFile(res, result);
    if (!path.endsWith('/pdf')) return json(res, 200, result);
    if (result.rows.length > 500)
      throw Object.assign(Error('PDF supports up to 500 report rows. Narrow the date range or use CSV.'), {status:422});
    rate('print:'+employee.id, 60, 60);
    const bytes = await renderPdf('report','a4',result);
    // Access can change while the renderer runs. Revalidate the data as well.
    const current = auth(req).employee;
    if (current.role !== employee.role || current.branch_id !== employee.branch_id ||
        current.must_change_password || JSON.stringify(report(db,current,url)) !== JSON.stringify(result))
      throw Object.assign(Error('Report access or data changed. Refresh.'), {status:403});
    return reportFile(res, result, bytes);
  };
}
