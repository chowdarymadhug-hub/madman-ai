import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV='test';
process.env.OPENAI_API_KEY='sk-test-synthetic-key-for-unit-tests';
process.env.OPENAI_MODEL='test-model';
const {askLearningTutor}=await import('../src/services/openai-tutor.js');

test('tutor sends server-side context and reads response output',async t=>{
  const fetch=t.mock.method(globalThis,'fetch',async(_url,options)=>{
    const body=JSON.parse(options.body);
    assert.equal(body.model,'test-model');assert.equal(body.store,false);
    assert.equal(body.input.at(-1).content[0].text,'Explain SQL');
    assert.match(body.instructions,/MADMAN AI Technologies/);
    assert.match(body.instructions,/AWS Data Engineering/);
    return Response.json({output:[{content:[{type:'output_text',text:'SQL queries data.'}]}]});
  });
  assert.deepEqual(await askLearningTutor([{role:'assistant',content:'Hello'}],'Explain SQL',[{name:'AWS Data Engineering',level:'Intermediate',duration:'8 weeks',description:'Cloud data pipelines.'}]),{answer:'SQL queries data.'});
  assert.equal(fetch.mock.callCount(),1);
});

test('tutor reports provider and connection failures',async t=>{
  const fetch=t.mock.method(globalThis,'fetch',async()=>Response.json({}, {status:401}));
  assert.equal((await askLearningTutor([],'Hello')).error,'AI_KEY_INVALID');
  fetch.mock.mockImplementation(async()=>Response.json({}, {status:429}));
  assert.equal((await askLearningTutor([],'Hello')).error,'AI_LIMIT_REACHED');
  fetch.mock.mockImplementation(async()=>{throw Error('offline')});
  assert.equal((await askLearningTutor([],'Hello')).error,'AI_CONNECTION_ERROR');
});
