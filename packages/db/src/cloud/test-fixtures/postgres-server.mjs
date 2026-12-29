import {makeServer as makeRawServer} from '../../../../../apps/api/src/server.js';
import {testDb} from './postgres-db.mjs';
export * from '../../../../../apps/api/src/server.js';
export function makeServer(options={}){
 if(!options.db?.[testDb])throw Error('Matrix requires isolated fixture database');
 return makeRawServer({...options,db:options.db[testDb]});
}
