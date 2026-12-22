import fs from 'node:fs/promises';
import path from 'node:path';
import { S3Client,PutObjectCommand,GetObjectCommand,DeleteObjectCommand } from '@aws-sdk/client-s3';
import { config } from '../config/env.js';

let s3;
function client(){
  if(!config.s3Enabled)throw new Error('Private object storage is not configured.');
  if(!s3)s3=new S3Client({region:config.S3_REGION,endpoint:config.S3_ENDPOINT||undefined,forcePathStyle:Boolean(config.S3_ENDPOINT),credentials:{accessKeyId:config.S3_ACCESS_KEY_ID,secretAccessKey:config.S3_SECRET_ACCESS_KEY}});
  return s3;
}
export async function putPrivateObject(key,buffer,mime){
  if(config.s3Enabled){await client().send(new PutObjectCommand({Bucket:config.S3_BUCKET,Key:key,Body:buffer,ContentType:mime,ServerSideEncryption:'AES256'}));return}
  const target=path.resolve(config.uploadDir,key),root=path.resolve(config.uploadDir)+path.sep;
  if(!target.startsWith(root))throw new Error('Invalid storage key.');
  await fs.mkdir(path.dirname(target),{recursive:true});await fs.writeFile(target,buffer,{flag:'wx'});
}
export async function getPrivateObject(key){
  if(config.s3Enabled){const item=await client().send(new GetObjectCommand({Bucket:config.S3_BUCKET,Key:key}));return Buffer.from(await item.Body.transformToByteArray())}
  const target=path.resolve(config.uploadDir,key),root=path.resolve(config.uploadDir)+path.sep;
  if(!target.startsWith(root))throw new Error('Invalid storage key.');
  return fs.readFile(target);
}
export async function deletePrivateObject(key){
  if(config.s3Enabled){await client().send(new DeleteObjectCommand({Bucket:config.S3_BUCKET,Key:key}));return}
  const target=path.resolve(config.uploadDir,key),root=path.resolve(config.uploadDir)+path.sep;
  if(!target.startsWith(root))throw new Error('Invalid storage key.');
  await fs.rm(target,{force:true});
}
