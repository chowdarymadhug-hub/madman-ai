import { createApp } from './app.js';
import { config } from './config/env.js';
import { db } from './database/connection.js';
import { seedDatabase } from './services/seed.js';

seedDatabase();
const app=createApp();
const cleanup=setInterval(()=>db.prepare('DELETE FROM sessions WHERE expired < ?').run(Date.now()),60*60*1000);
cleanup.unref();
const server=app.listen(config.PORT,config.HOST,()=>console.log(`Madman AI Technologies listening at ${config.APP_BASE_URL}`));
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>{
  clearInterval(cleanup);
  const deadline=setTimeout(()=>process.exit(1),10000);deadline.unref();
  server.close(()=>{clearTimeout(deadline);db.close();process.exit(0)});
});
