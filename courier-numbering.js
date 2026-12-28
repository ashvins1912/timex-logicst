// Courier lanes are assigned by Owner, never inferred from a staff name or accepted from a booking payload.
export const courierFamilies=Object.freeze({'BLUE DART':81,'BLUE DART RTO':82,DTDC:83,'DTDC RTO':84});
const error=(status,message)=>Object.assign(new Error(message),{status});
export function validCourierFamily(name){return typeof name==='string'&&Object.hasOwn(courierFamilies,name);}
export function setCourierLane(db,employeeId,lane){
 if(typeof employeeId!=='string'||!employeeId||!Number.isInteger(lane)||lane<1||lane>99)throw error(400,'Invalid courier lane.');
 if(!db.prepare('SELECT 1 FROM employees WHERE id=? AND active=1').get(employeeId))throw error(409,'Select an active employee.');
 const existing=db.prepare('SELECT lane FROM courier_lanes WHERE employee_id=?').get(employeeId);
 if(existing){if(existing.lane!==lane)throw error(409,'Courier lane is permanent; contact Owner for migration.');return existing;}
 if(db.prepare('SELECT 1 FROM courier_lanes WHERE lane=?').get(lane))throw error(409,'Courier lane already assigned.');
 db.prepare('INSERT INTO courier_lanes(employee_id,lane) VALUES(?,?)').run(employeeId,lane);
 return {lane};
}
// Must execute inside the same BEGIN IMMEDIATE transaction as creating the booking.
export function nextCourierBilty(db,employeeId,family){
 if(!validCourierFamily(family))throw error(400,'Select a courier family.');
 const lane=db.prepare('SELECT lane FROM courier_lanes WHERE employee_id=?').get(employeeId)?.lane;
 if(!lane)throw error(409,'Owner must configure your courier serial lane before booking.');
 const prefix=courierFamilies[family]*100+lane,base=prefix*100000;
 db.prepare('INSERT OR IGNORE INTO courier_sequences(prefix,last_number) VALUES(?,0)').run(prefix);
 const max=db.prepare("SELECT COALESCE(MAX(CAST(bilty_no AS INTEGER)),?) n FROM consignments WHERE (typeof(bilty_no) IN ('integer','real') OR CAST(bilty_no AS TEXT) NOT GLOB '*[^0-9]*') AND CAST(bilty_no AS INTEGER) BETWEEN ? AND ?").get(base,base,base+99999).n-base;
 const prev=db.prepare('SELECT last_number FROM courier_sequences WHERE prefix=?').get(prefix).last_number;
 const next=Math.max(prev,max)+1;
 if(next>99999)throw error(409,'Courier sequence exhausted; contact Owner.');
 db.prepare('UPDATE courier_sequences SET last_number=? WHERE prefix=?').run(next,prefix);
 return base+next;
}
export function nextRegularBilty(db){
 const prev=db.prepare('SELECT last_number FROM bilty_sequence WHERE id=1').get().last_number;
 // The four courier families are reserved; migrated courier numbers must not move the regular sequence.
 const max=db.prepare("SELECT COALESCE(MAX(CAST(bilty_no AS INTEGER)),0) n FROM consignments WHERE (typeof(bilty_no) IN ('integer','real') OR CAST(bilty_no AS TEXT) NOT GLOB '*[^0-9]*') AND CAST(bilty_no AS INTEGER) BETWEEN 1 AND 809999999").get().n;
 const next=Math.max(prev,max)+1;
 if(next>=810000000)throw error(409,'Regular sequence requires Owner reconciliation.');
 db.prepare('UPDATE bilty_sequence SET last_number=? WHERE id=1').run(next);
 return next;
}
