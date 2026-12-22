import session from 'express-session';
import { db } from '../database/connection.js';

export class SQLiteSessionStore extends session.Store {
  constructor({ ttlMs }) { super(); this.ttlMs=ttlMs; this.getStatement=db.prepare('SELECT sess,expired FROM sessions WHERE sid=?'); this.setStatement=db.prepare('INSERT INTO sessions(sid,sess,expired) VALUES(?,?,?) ON CONFLICT(sid) DO UPDATE SET sess=excluded.sess,expired=excluded.expired'); this.destroyStatement=db.prepare('DELETE FROM sessions WHERE sid=?'); this.touchStatement=db.prepare('UPDATE sessions SET expired=? WHERE sid=?'); }
  get(sid, callback) { try { const row=this.getStatement.get(sid); if(!row)return callback(null,null); if(row.expired<Date.now()){this.destroyStatement.run(sid);return callback(null,null)} callback(null,JSON.parse(row.sess)); } catch(error){callback(error)} }
  set(sid,sess,callback=()=>{}) { try { const expiry=sess.cookie?.expires?new Date(sess.cookie.expires).getTime():Date.now()+this.ttlMs; this.setStatement.run(sid,JSON.stringify(sess),expiry); callback(null); } catch(error){callback(error)} }
  destroy(sid,callback=()=>{}) { try { this.destroyStatement.run(sid); callback(null); } catch(error){callback(error)} }
  touch(sid,sess,callback=()=>{}) { try { const expiry=sess.cookie?.expires?new Date(sess.cookie.expires).getTime():Date.now()+this.ttlMs; this.touchStatement.run(expiry,sid); callback(null); } catch(error){callback(error)} }
  cleanup() { db.prepare('DELETE FROM sessions WHERE expired < ?').run(Date.now()); }
}
