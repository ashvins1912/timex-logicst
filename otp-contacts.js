export function contactChannel(contact){
 if(typeof contact!=='string'||contact.length>150)return null;
 if(/^\+[1-9]\d{7,14}$/.test(contact))return 'sms';
 if(/^[A-Za-z0-9.!#$%&'*+\/=?^_\x60{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(contact))return 'email';
 return null;
}
export function validPair(primary,alternate=''){
 const p=contactChannel(primary),a=contactChannel(alternate);
 return !!p&&(!alternate||(!!a&&a!==p));
}
export function selectOtpContact(user,channel='auto'){
 const primary=user.otp_destination,alternate=user.otp_secondary;
 if(channel==='auto')return {destination:primary,channel:contactChannel(primary)};
 for(const destination of [primary,alternate])if(contactChannel(destination)===channel)return {destination,channel};
 return null;
}
