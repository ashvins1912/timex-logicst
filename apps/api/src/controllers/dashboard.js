import {dashboard} from '../models/dashboard.js';
import {json} from '../views/http.js';

export function createDashboardController({db,auth,rate}) {
  return (req,res,url) => {
    const {employee}=auth(req);
    if (employee.must_change_password)
      throw Object.assign(Error('Change your temporary password first.'),{status:403});
    rate('dashboard:'+employee.id,120,60);
    return json(res,200,dashboard(db,employee,url.searchParams.get('branch')));
  };
}
