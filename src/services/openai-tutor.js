import { config } from '../config/env.js';

export async function askLearningTutor(history,question){
  if(!config.aiEnabled)return {error:'AI_NOT_CONFIGURED',message:'Ask AI is unavailable until an administrator configures the OpenAI API key.'};
  const input=[...history,{role:'user',content:question}].map(message=>({
    role:message.role,content:[{type:'input_text',text:message.content}]
  }));
  let response;
  try{
    response=await fetch('https://api.openai.com/v1/responses',{
      method:'POST',headers:{Authorization:`Bearer ${config.OPENAI_API_KEY}`,'Content-Type':'application/json'},
      signal:AbortSignal.timeout(45000),
      body:JSON.stringify({model:config.OPENAI_MODEL,store:false,
        instructions:'You are a patient IT learning tutor. Explain Java, Python, SQL, Snowflake, Azure, AWS, data engineering and interview preparation clearly. Give safe educational code. Never request credentials, confidential employer information or production secrets.',
        input,max_output_tokens:1800})
    });
  }catch{return {error:'AI_CONNECTION_ERROR',message:'Could not connect to the AI service. Please try again.'}}
  const payload=await response.json().catch(()=>({}));
  if(!response.ok){
    if(response.status===401)return {error:'AI_KEY_INVALID',message:'The OpenAI API key was rejected. Ask an administrator to check it.'};
    if(response.status===429)return {error:'AI_LIMIT_REACHED',message:'OpenAI usage or rate limit reached. Ask an administrator to check API billing and limits.'};
    if(response.status===403||response.status===404)return {error:'AI_MODEL_UNAVAILABLE',message:'The configured OpenAI model is unavailable for this project. Ask an administrator to check model access.'};
    return {error:'AI_PROVIDER_ERROR',message:'The AI service could not answer right now. Please try again.'};
  }
  const answer=payload.output_text||payload.output?.flatMap(item=>item.content||[]).filter(item=>item.type==='output_text').map(item=>item.text).join('\n')||'';
  return answer?{answer}:{error:'AI_EMPTY',message:'The AI service returned no answer. Please try again.'};
}
