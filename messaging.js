import {contactChannel} from './otp-contacts.js';
export function webhookConfig(url,token){
 if(typeof url!=='string'||typeof token!=='string'||!token.trim()||token==='REPLACE_ME'||/[\r\n]/.test(token))return null;
 try{const endpoint=new URL(url);if(endpoint.protocol!=='https:'||endpoint.username||endpoint.password||endpoint.hash)return null;return {endpoint,token};}catch{return null;}
}
const secret=v=>typeof v==='string'&&v.length>=8&&v.length<=512&&!/[^\x21-\x7e]/.test(v)&&v!=='REPLACE_ME';
const directVars=['TIMEX_RESEND_API_KEY','TIMEX_RESEND_FROM','TIMEX_MSG91_AUTHKEY','TIMEX_MSG91_TEMPLATE_ID','TIMEX_MSG91_OTP_VARIABLE','TIMEX_OTP_CHANNELS'];
export function otpConfiguration(env=process.env){
 const gatewayRequested=Boolean(env.TIMEX_OTP_WEBHOOK||env.TIMEX_OTP_WEBHOOK_TOKEN),directRequested=directVars.some(key=>Boolean(env[key]));
 if(gatewayRequested){
  if(directRequested)return null;
  const c=webhookConfig(env.TIMEX_OTP_WEBHOOK,env.TIMEX_OTP_WEBHOOK_TOKEN);
  return c?{kind:'gateway',channels:['email','sms'],gateway:c}:null;
 }
 if(!directRequested)return null;
 // Full production defaults to BOTH. Email-only must be an explicit operator pilot choice.
 const channels=env.TIMEX_OTP_CHANNELS==='email'?['email']:env.TIMEX_OTP_CHANNELS===undefined||env.TIMEX_OTP_CHANNELS==='email,sms'?['email','sms']:null;
 if(!channels||!secret(env.TIMEX_RESEND_API_KEY)||contactChannel(env.TIMEX_RESEND_FROM)!=='email')return null;
 const email={endpoint:new URL('https://api.resend.com/emails'),token:env.TIMEX_RESEND_API_KEY,from:env.TIMEX_RESEND_FROM};
 let sms=null;
 const smsRequested=['TIMEX_MSG91_AUTHKEY','TIMEX_MSG91_TEMPLATE_ID','TIMEX_MSG91_OTP_VARIABLE'].some(k=>Boolean(env[k]));
 if(channels.includes('sms')){
  const key=env.TIMEX_MSG91_AUTHKEY,template=env.TIMEX_MSG91_TEMPLATE_ID,variable=env.TIMEX_MSG91_OTP_VARIABLE;
  if(!secret(key)||typeof template!=='string'||!/^\w{8,80}$/.test(template)||typeof variable!=='string'||! /^[A-Za-z][A-Za-z0-9_]{0,29}$/.test(variable)||['mobiles','constructor','prototype'].includes(variable.toLowerCase()))return null;
  sms={endpoint:new URL('https://control.msg91.com/api/v5/flow'),headers:{authkey:key,Accept:'application/json'},template,variable};
 }else if(smsRequested)return null;
 return {kind:'direct',channels,email,sms};
}
async function send(config,payload,timeout,headers={},fetchImpl=fetch){
 const response=await fetchImpl(config.endpoint,{method:'POST',headers:{'Content-Type':'application/json',...(config.token?{Authorization:'Bearer '+config.token}:{}),...config.headers,...headers},body:JSON.stringify(payload),signal:AbortSignal.timeout(timeout),redirect:'error'});
 if(!response.ok){await response.body?.cancel().catch(()=>{});throw Error('Message provider rejected request');}
 // Cap the response; never expose provider response bodies or secrets.
 const reader=response.body?.getReader();if(!reader)throw Error('No provider acknowledgement');
 const chunks=[];let size=0;
 try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>16384)throw Error('Provider response too large');chunks.push(value);}}finally{await reader.cancel().catch(()=>{});}
 return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
export function buildMessaging({env=process.env,secure=false,fetchImpl=fetch}={}){
 const otp=otpConfiguration(env);
 const wa=webhookConfig(env.TIMEX_WHATSAPP_WEBHOOK,env.TIMEX_WHATSAPP_WEBHOOK_TOKEN);
 const dev=!secure&&env.TIMEX_DEV_OTP==='1'&&!env.TIMEX_OTP_WEBHOOK&&!env.TIMEX_OTP_WEBHOOK_TOKEN&&!directVars.some(k=>Boolean(env[k]));
 return {
  status:{otp:otp?(otp.channels.length===1?'configured-email-only':'configured'):dev?'development-only':'not-configured',whatsapp:wa?'configured':'not-configured'},
  deliverOtp:async(destination,code,channel=contactChannel(destination))=>{
   if(otp){
    if(!channel||contactChannel(destination)!==channel||!/^\d{6}$/.test(code))throw Error('Invalid registered OTP contact or code');
    if(!otp.channels.includes(channel))throw Error('OTP channel is unavailable');
    if(otp.kind==='gateway'){
     const result=await send(otp.gateway,{destination,channel,code,expiresInSeconds:300},8000,{},fetchImpl);
     if(result?.accepted!==true)throw Error('OTP provider acceptance not confirmed');
    }else if(channel==='email'){
     const result=await send(otp.email,{from:'TimeX Logistics <'+otp.email.from+'>',to:[destination],subject:'TimeX Logistics sign-in code',text:'Your TimeX Logistics sign-in code is '+code+'. It expires in 5 minutes. Do not share this code with anyone.'},8000,{},fetchImpl);
     if(typeof result?.id!=='string'||!result.id.trim()||result.id.length>250)throw Error('OTP provider acceptance not confirmed');
    }else{
     // India SMS template is explicitly configured and approved by the operator.
     if(!/^\+91[6-9]\d{9}$/.test(destination))throw Error('Invalid registered India SMS contact');
     const result=await send(otp.sms,{template_id:otp.sms.template,short_url:'0',recipients:[{mobiles:destination.slice(1),[otp.sms.variable]:code}]},8000,{},fetchImpl);
     if(result?.type!=='success'||typeof result.message!=='string'||!result.message.trim()||result.message.length>250)throw Error('OTP provider acceptance not confirmed');
    }
   }else if(dev)console.log('LOCAL DEVELOPMENT OTP:',code);
   else throw Error('OTP provider not configured');
  },
  deliverSalaryWhatsApp:wa?async payload=>{
   const result=await send(wa,payload,12000,{'Idempotency-Key':payload.idempotencyKey},fetchImpl);
   if(typeof result?.messageId!=='string'||!result.messageId.trim()||result.messageId.length>250)throw Error('Provider acceptance not confirmed');
   return {messageId:result.messageId};
  }:null
 };
}
