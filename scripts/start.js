import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const envFile = path.join(root, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);
const env = {
  ...process.env,
  HOST: process.env.HOST || '127.0.0.1',
  PORT: process.env.PORT || '8181',
};
env.APP_BASE_URL ||= 'http://localhost:' + env.PORT;
const options = { cwd: root, env, stdio: 'inherit' };
const args = ['-q', '-f', 'spring-backend/pom.xml', '-DskipTests', 'package'];
const build = spawnSync(process.platform === 'win32' ? 'mvn.cmd' : 'mvn', args, {
  ...options, shell: process.platform === 'win32'
});
if (build.error || build.status !== 0) {
  if (build.error) console.error(build.error.message);
  process.exit(build.status || 1);
}
const child = spawn('java', ['-jar', 'spring-backend/target/madman-backend-1.0.0-SNAPSHOT.jar'], options);
child.on('error', error => { console.error(error.message); process.exitCode = 1; });
child.on('exit', code => { process.exitCode = code ?? 1; });
