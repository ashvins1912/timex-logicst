// Owner-configured operational location scope. Branch membership remains mandatory.
// A scope row with no matching current-branch locations is deny-by-default for delivery.
export const locationKey=value=>typeof value==='string'?value.normalize('NFKC').trim().replace(/\s+/gu,' ').toLowerCase():'';
export const restricted=a=>a.location_restricted===1;
export function locationPredicate(a,destination='c.destination'){
 if(!restricted(a))return {sql:'1=1',args:[]};
 return {sql:`EXISTS(SELECT 1 FROM employee_location_scopes ls JOIN employee_allowed_locations ll ON ll.employee_id=ls.employee_id WHERE ls.employee_id=? AND ls.branch_id=? AND ll.location_key=location_key(${destination}))`,args:[a.id,a.branch_id]};
}
export function outgoingPredicate(a,destination='c.destination'){
 if(!restricted(a))return {sql:'1=1',args:[]};
 const loc=locationPredicate(a,destination);
 return {sql:`(d.created_by=? OR ${loc.sql})`,args:[a.id,...loc.args]};
}
// Same visibility for shipment tracking and selected-location operational dashboard.
export function shipmentPredicate(a){
 if(a.role==='owner')return {sql:'1=1',args:[]};
 const outgoing=outgoingPredicate(a),incoming=locationPredicate(a);
 return {sql:`((c.branch_id=? AND ${outgoing.sql}) OR (m.destination_branch_id=? AND m.status IN('Dispatched','Received') AND ${incoming.sql}))`,args:[a.branch_id,...outgoing.args,a.branch_id,...incoming.args]};
}
export function mayViewOutgoing(db,a,r){
 if(!restricted(a))return true;
 return r.created_by===a.id||mayDeliverLocation(db,a,r.destination);
}
export function mayDeliverLocation(db,a,destination){
 if(!restricted(a))return true;
 return Boolean(db.prepare('SELECT 1 FROM employee_location_scopes s JOIN employee_allowed_locations l ON l.employee_id=s.employee_id WHERE s.employee_id=? AND s.branch_id=? AND l.location_key=?').get(a.id,a.branch_id,locationKey(destination)));
}
// Fail closed for modules not yet scoped to individual destinations. Own receipt ledger
// is explicitly allowed for staff, but not the branch-wide Manager ledger.
export function allowedRestrictedRoute(a,path,method){
 if(!restricted(a))return true;
 return (method==='GET'&&['/api/me','/api/booking-context','/api/bookings','/api/booking-edits','/api/dashboard','/api/reports/context','/api/reports','/api/reports/csv','/api/reports/pdf'].includes(path))||
 (method==='POST'&&['/api/logout','/api/account/password','/api/bookings'].includes(path))||
 (method==='POST'&&/^\/api\/bookings\/\d+\/edits$/.test(path))||
 (method==='GET'&&/^\/api\/bilties\/[A-Za-z0-9.]{1,32}\/pdf$/.test(path))||
 (['GET','POST'].includes(method)&&/^\/api\/bookings\/\d+\/customer-access$/.test(path))||
 /^\/api\/tracking(?:\/|$)/.test(path)||
 /^\/api\/hr(?:\/|$)/.test(path)||
 (method==='GET'&&path==='/api/manifest-context')||
 /^\/api\/manifests(?:\/|$)/.test(path)||
 (a.role==='staff'&&method==='GET'&&['/api/staff-cash','/api/staff-cash/context'].includes(path));
}
