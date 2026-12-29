import {registerHooks} from 'node:module';
registerHooks({resolve(specifier,context,next){
 if(context.parentURL?.includes('/tests/')){
  if(specifier.endsWith('/packages/db/src/db.js'))return {url:new URL('./postgres-db.mjs',import.meta.url).href,shortCircuit:true};
  if(specifier.endsWith('/apps/api/src/server.js'))return {url:new URL('./postgres-server.mjs',import.meta.url).href,shortCircuit:true};
 }
 return next(specifier,context);
}});
