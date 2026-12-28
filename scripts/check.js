import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
const root=path.resolve('.');
const ignored=new Set(['node_modules','node_modules_old','.git','storage','target']);
const files=[];
function walk(dir){for(const entry of fs.readdirSync(dir,{withFileTypes:true})){if(entry.isDirectory()){if(!ignored.has(entry.name))walk(path.join(dir,entry.name))}else if(entry.isFile()&&(/\.m?js$/.test(entry.name))){const f=path.join(dir,entry.name);if(f.includes(`${path.sep}assets${path.sep}`)||f.includes(`${path.sep}scripts${path.sep}`)||f.includes(`${path.sep}src${path.sep}`)||f.includes(`${path.sep}tests${path.sep}`))files.push(f)}}}
walk(root);
let failed=0;
for(const file of files){const r=spawnSync(process.execPath,['--check',file],{encoding:'utf8'});if(r.status!==0){failed++;process.stderr.write(`${path.relative(root,file)}\n${r.stderr||r.stdout}`)}}
console.log(`Syntax checked ${files.length} JavaScript files.`);if(failed)process.exit(1);
