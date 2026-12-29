const error=(status,message)=>Object.assign(new Error(message),{status});
const integer=(v,label,min=1,max=1000000000)=>{if(!Number.isSafeInteger(v)||v<min||v>max)throw error(400,'Invalid '+label+'.');return v;};
function decimal(value,places,label,max){
 if(typeof value!=='string'||!new RegExp('^\\d{1,10}(?:\\.\\d{1,'+places+'})?$').test(value))throw error(400,'Invalid '+label+'.');
 const [whole,fraction='']=value.split('.');return integer(Number(whole)*10**places+Number(fraction.padEnd(places,'0')),label,0,max);
}
export function calculateBooking(data){
 const nag=integer(data.nag,'NAG',1,1000000),grams=decimal(data.weightKg,3,'weight in kg',1000000000);
 const rate=decimal(data.rate,2,'rate',1000000000),other=decimal(data.otherCharges??'0',2,'other charges',1000000000);
 const mode=data.rateMode;if(!['NAG','WEIGHT','FIXED'].includes(mode))throw error(400,'Select a rate mode.');
 if(mode==='WEIGHT'&&grams===0)throw error(400,'Weight must be greater than zero for weight-rate bookings.');
 // Exact integer arithmetic; round weight-based freight to nearest paisa, half up.
 let f=mode==='NAG'?BigInt(nag)*BigInt(rate):mode==='WEIGHT'?(BigInt(grams)*BigInt(rate)+500n)/1000n:BigInt(rate);
 const total=f+BigInt(other);if(total>100000000000n)throw error(400,'Booking total exceeds the supported limit.');
 return {nag,grams,rate,other,freight:Number(f),total:Number(total),mode};
}
