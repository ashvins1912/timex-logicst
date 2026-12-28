import {mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
const source=fileURLToPath(new URL('.',import.meta.url));
const args=process.argv.slice(2);
const hostname='app.timexlogistics.in';
if(args.length!==1){console.error('Usage: npm run prepare-deployment -- <new-output-directory>');process.exit(1);}
const dest=resolve(args[0]);let created=false;
try{
 // No changes to live files, DNS, or hosting accounts; a new directory only.
 await mkdir(dest,{mode:0o700});created=true;
 const templates=[
  ['nginx-http-bootstrap.conf.example','nginx-http-bootstrap.conf'],
  ['nginx.conf.example','nginx.conf'],
  ['timex.env.example','timex.env.example'],
  ['timex.service','timex.service']
 ];
 for(const [from,to] of templates){
  const input=await readFile(join(source,from),'utf8');
  const output=input.replaceAll('timex.example.invalid',hostname);
  await writeFile(join(dest,to),output,{mode:to.endsWith('.env.example')?0o600:0o644,flag:'wx'});
 }
 console.log('Configuration prepared for '+hostname+' in '+dest+'.');
 console.log('No server or DNS changes made. Replace secret placeholders and verify domain ownership/TLS before installation.');
}catch(e){
 if(created)await rm(dest,{recursive:true,force:true});
 console.error('Preparation failed; choose a new directory with an existing writable parent. No live files changed.');
 process.exitCode=1;
}
