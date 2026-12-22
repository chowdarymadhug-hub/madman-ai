import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const envPath=path.join(root,'.env');

function readSecret(){
  return new Promise((resolve,reject)=>{
    const input=process.stdin;
    if(!input.isTTY||!input.setRawMode)return reject(new Error('Run this command in an interactive terminal.'));
    let secret='';
    process.stdout.write('OpenAI API key (hidden) ');
    const finish=()=>{input.setRawMode(false);input.pause();input.removeListener('data',onData);process.stdout.write('\n')};
    const onData=chunk=>{
      for(const ch of chunk.toString('utf8')){
        if(ch==='\u0003'){finish();return reject(new Error('Cancelled.'))}
        if(ch==='\r'||ch==='\n'){finish();return resolve(secret.trim())}
        if(ch==='\u007f'||ch==='\b')secret=secret.slice(0,-1);
        else if(ch>=' ')secret+=ch;
      }
    };
    input.setRawMode(true);input.resume();input.on('data',onData);
  });
}

try{
  const key=await readSecret();
  if(!/^sk-[A-Za-z0-9_-]{20,}$/.test(key))throw new Error('Enter a valid OpenAI API key beginning with sk-.');
  let contents;
  try{contents=await fs.readFile(envPath,'utf8')}catch(error){
    if(error.code!=='ENOENT')throw error;
    contents=await fs.readFile(path.join(root,'.env.example'),'utf8');
  }
  const line='OPENAI_API_KEY='+key;
  contents=/^\s*OPENAI_API_KEY\s*=.*$/m.test(contents)
    ?contents.replace(/^\s*OPENAI_API_KEY\s*=.*$/m,line)
    :contents.replace(/\s*$/,'')+'\n'+line+'\n';
  await fs.writeFile(envPath,contents,{mode:0o600});
  console.log('Saved the key in the local .env file. Restart the website to enable Ask AI.');
  if(process.env.OPENAI_API_KEY)console.log('An OPENAI_API_KEY system environment variable is also set and may override .env.');
}catch(error){console.error(error.message);process.exitCode=1}
