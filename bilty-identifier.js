// Bilty display text is an immutable public identifier. Existing generated values
// remain numeric for compatibility; old identifiers may contain padding/letters/dots.
const error=(status,message)=>Object.assign(new Error(message),{status});
export function validateBiltyIdentifier(value){
 if(typeof value==='number'){if(!Number.isSafeInteger(value)||value<1)throw error(400,'Invalid bilty number.');value=String(value);}
 if(typeof value!=='string'||! /^[A-Za-z0-9][A-Za-z0-9.]{0,31}$/.test(value)||/^0+$/.test(value))throw error(400,'Invalid bilty number.');
 return value;
}
export function resolveBilty(db,value){
 const display=validateBiltyIdentifier(value);
 const exact=db.prepare("SELECT id,bilty_no FROM consignments WHERE (CASE WHEN typeof(bilty_no) IN ('integer','real') THEN CAST(CAST(bilty_no AS INTEGER) AS TEXT) ELSE CAST(bilty_no AS TEXT) END)=?").get(display);
 if(exact)return exact;
 // Legacy numeric search accepted leading zero as convenience for generated numeric
 // rows only. Never coerce, rename or shadow an explicitly stored display identifier.
 if(/^0+\d+$/.test(display)){
  const n=Number(display);
  if(Number.isSafeInteger(n)&&n>0)return db.prepare("SELECT id,bilty_no FROM consignments WHERE typeof(bilty_no) IN ('integer','real') AND bilty_no=?").get(n)??null;
 }
 return null;
}
export function requireBilty(db,value){
 const found=resolveBilty(db,value);if(!found)throw error(404,'Bilty not found.');return found;
}
