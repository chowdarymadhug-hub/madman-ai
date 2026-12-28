window.MadmanLearning=(()=>{
 const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const s={course:'',lesson:'',testCourse:'',testModule:'',testCategory:'',tab:'Upcoming',assignmentCourse:'',assignment:''};
 const pct=n=>Math.max(0,Math.min(100,Number(n)||0));
 const bar=n=>`<div class="learn-bar"><span style="width:${pct(n)}%"></span></div>`;
 const empty=t=>`<div class="learn-empty">${esc(t)}</div>`;
 const btn=(a,id,t,cls='learn-button')=>`<button type="button" class="${cls}" data-learn="${a}" data-id="${esc(id)}">${esc(t)}</button>`;
 const nav=(section,t)=>`<button type="button" class="learn-link" data-ui-action="section" data-ui-section="${esc(section)}">${esc(t)} →</button>`;
 const group=(rows,key)=>{const m=new Map();rows.forEach(r=>{const k=key(r);if(!m.has(k))m.set(k,[]);m.get(k).push(r)});return [...m.entries()]};
 const date=d=>d&&!Number.isNaN(Date.parse(d))?new Date(d).toLocaleDateString():'—';
 const icon=name=>{const n=String(name).toLowerCase(),tech=['python','java','snowflake','aws','azure','databricks','airflow','sql'].find(x=>n.includes(x))||'dataengineering';return `<span class="learn-tech"><img src="/assets/images/course-logos/${tech}.svg" alt=""></span>`};
 function whatsapp(){
   const root=document.querySelector('#page-dashboard');if(!root||root.querySelector('.learning-whatsapp'))return;
   const a=document.createElement('a');a.className='learning-whatsapp';a.hidden=true;a.target='_blank';a.rel='noopener noreferrer';a.setAttribute('aria-label','Chat with us on WhatsApp');a.title='Chat with us on WhatsApp';
   a.innerHTML='<svg viewBox="0 0 32 32" aria-hidden="true"><path fill="currentColor" d="M16 3a12.6 12.6 0 0 0-10.8 19L3 29l7.2-2a12.7 12.7 0 1 0 5.8-24zm0 22.7a10.3 10.3 0 0 1-5.3-1.4l-.4-.2-4.2 1.1 1.2-4.1-.3-.4a10.2 10.2 0 1 1 9 5zm5.7-7.2c-.3-.2-1.9-1-2.2-1.1-.3-.1-.5-.2-.7.2l-1 1.3c-.2.2-.4.3-.7.1a8.2 8.2 0 0 1-4.2-3.7c-.3-.5.3-.5.8-1.6.1-.2.1-.4 0-.6l-1-2.4c-.3-.6-.6-.5-.9-.5h-.6c-.3 0-.6.1-.9.4-.3.4-1.2 1.2-1.2 2.9s1.2 3.3 1.4 3.5c.2.4 2.4 3.7 5.9 5.1 2.2.9 3.1 1 4.2.8 1.3-.2 1.9-1.1 2.2-1.8.2-.6.2-1.2.1-1.4z"/></svg>';
   root.append(a);window.MadmanPortal.api.get('/public/config').then(d=>{const phone=String(d.institute?.whatsapp||'').replace(/\D/g,'');if(phone){a.href=`https://wa.me/${phone}?text=${encodeURIComponent('Hello, I need help with the student portal.')}`;a.hidden=false}}).catch(()=>a.remove());
 }
 function dashboard(d,cs,as,ts,f){
   whatsapp();const m=d.metrics||{},items=ts.items||[],history=ts.history||[];
   const avg=cs.length?Math.round(cs.reduce((n,c)=>n+pct(c.progressPercent),0)/cs.length):0;
   const total=as.reduce((n,a)=>n+(a.questionCount||1),0),solved=as.reduce((n,a)=>n+(a.questionCount?a.solvedCount:a.submissionId?1:0),0);
   const finished=new Set(history.filter(h=>h.submittedAt).map(h=>h.assessmentId)).size;
   const metrics=[...(f.courses?[['Courses',avg]]:[]),...(f.assignments?[['Assignments',total?Math.round(solved*100/total):0]]:[]),...(f.tests?[['Tests',items.length?Math.round(finished*100/items.length):0]]:[])];
   const days=new Set(d.activity||[]),today=new Date().toISOString().slice(0,10),cursor=new Date(today+'T00:00:00Z');let streak=0;
   if(!days.has(today))cursor.setUTCDate(cursor.getUTCDate()-1);
   while(days.has(cursor.toISOString().slice(0,10))){streak++;cursor.setUTCDate(cursor.getUTCDate()-1)}
   let longest=0,run=0,prev=0;[...days].sort().forEach(day=>{const t=Date.parse(day);run=t-prev===86400000?run+1:1;longest=Math.max(longest,run);prev=t});
   const year=new Date().getUTCFullYear(),cells=[];
   for(let dt=new Date(Date.UTC(year,0,1));dt.getUTCFullYear()===year;dt.setUTCDate(dt.getUTCDate()+1)){const day=dt.toISOString().slice(0,10);cells.push(`<span class="${days.has(day)?'active':''}" title="${day}"></span>`)}
   const resume=cs.find(c=>pct(c.progressPercent)<100)||cs[0];
   return `<div class="learn-workspace"><header class="learn-heading"><div><small>YOUR LEARNING SPACE</small><h2>Welcome back, ${esc(d.student.fullName.split(' ')[0])}</h2></div>${nav('Profile','Profile')}</header>
   ${m.profileCompletion<100?`<div class="learn-notice">Complete your profile · ${pct(m.profileCompletion)}% ${nav('Profile','Complete now')}</div>`:''}
   <section class="learn-panel"><div class="learn-panel-head"><h3>My Learning</h3><small>Pick up where you left off</small></div>
   <div class="learn-metrics">${metrics.map(([name,n])=>`<div><small>${name} · ${n}%</small>${bar(n)}</div>`).join('')}</div>
   ${resume?`<article class="learn-resume">${icon(resume.name)}<div><b>${esc(resume.name)}</b><small>${pct(resume.progressPercent)}% complete</small></div>${btn('course',resume.id,'Resume')}</article>`:empty('Your enrolled courses will appear here.')}</section>
   <section class="learn-panel"><div class="learn-panel-head"><h3>Practice Streak</h3><small>${year}</small></div><div class="learn-stats"><div><strong>${streak}</strong><small>Current streak</small></div><div><strong>${longest}</strong><small>Longest streak</small></div><div><strong>${days.size}</strong><small>Active days</small></div></div>
   <div class="learn-heat">${cells.join('')}</div><small>Completed lessons, assignments and tests count toward activity.</small></section>
   <section class="learn-panel"><h3>Quick access</h3><div class="learn-quick">${f.courses?nav('My Courses','Courses'):''}${f.assignments?nav('Assignments','Assignments'):''}${f.tests?nav('Tests','Tests'):''}${f.discussions?nav('Learner Chat','Learner Chat'):''}</div></section></div>`;
 }
 function safeUrl(v){try{const u=new URL(v);return u.protocol==='https:'?u.href:''}catch{return ''}}
 function video(m){
   if(m.fileId)return `<video class="learn-video" controls preload="metadata" src="/api/v1/files/${encodeURIComponent(m.fileId)}/stream"></video>`;
   const url=safeUrl(m.url);if(!url)return '';
   const u=new URL(url),host=u.hostname.toLowerCase().replace(/^www\./,'');let id='';
   if(host==='youtu.be')id=u.pathname.split('/')[1];
   else if(['youtube.com','m.youtube.com','youtube-nocookie.com'].includes(host))id=u.searchParams.get('v')||(/^\/(?:embed|shorts)\/([^/]+)/.exec(u.pathname)||[])[1];
   if(id&&/^[\w-]{11}$/.test(id))return `<iframe class="learn-video" title="${esc(m.title)}" src="https://www.youtube-nocookie.com/embed/${id}" allow="fullscreen; picture-in-picture" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>`;
   if(['vimeo.com','player.vimeo.com'].includes(host)){const match=/^\/(?:video\/)?(\d+)(?:\/|$)/.exec(u.pathname);if(match)return `<iframe class="learn-video" title="${esc(m.title)}" src="https://player.vimeo.com/video/${match[1]}" allow="fullscreen; picture-in-picture" allowfullscreen></iframe>`}
   if(/\.(mp4|webm|ogg)$/i.test(u.pathname))return `<video class="learn-video" controls preload="metadata" src="${esc(url)}"></video>`;
   return `<p><a href="${esc(url)}" target="_blank" rel="noopener noreferrer">Open recording ↗</a></p>`;
 }
 function availableCourses(items, enrolled){
   const enrolledIds=new Set(enrolled.map(course=>course.id));
   const available=items.filter(course=>!enrolledIds.has(course.id));
   return `<section aria-labelledby="available-courses-title"><header class="learn-heading"><div><h3 id="available-courses-title">Available Courses</h3><p>Explore published courses and contact admissions to enroll.</p></div><small>${available.length} courses</small></header>
     <div class="learn-grid">${available.map(course=>`<article class="learn-card"><div class="learn-cover">${icon(course.name)}</div><div class="learn-card-body"><small>${esc(course.category||'Training')} · ${esc(course.level||'All levels')}</small><h3>${esc(course.name)}</h3><small>${esc(course.duration||'Self paced')} · ${esc(course.moduleCount||0)} modules</small><p>${esc(course.description)}</p><p>${course.feeMinor==null?'Contact for fees':esc(new Intl.NumberFormat('en-IN',{style:'currency',currency:course.currency||'INR'}).format(course.feeMinor/100))}</p><a class="learn-button" href="mailto:chowdary.madhu.g@gmail.com?subject=${encodeURIComponent('Course enrollment: '+course.name)}">Enquire about enrollment</a></div></article>`).join('')}</div>
     ${available.length?'':empty('No additional published courses are available.')}</section>`;
 }
 function courses(items, catalogue=[]){
   const c=items.find(x=>x.id===s.course);
   if(!c){s.course='';s.lesson='';return `<div class="learn-workspace"><section aria-labelledby="enrolled-courses-title"><header class="learn-heading"><h3 id="enrolled-courses-title">My Courses</h3><small>${items.length} enrolled</small></header><div class="learn-grid">${items.map(c=>`<article class="learn-card"><div class="learn-cover">${icon(c.name)}</div><div class="learn-card-body"><h3>${esc(c.name)}</h3><small>${new Set(c.modules.map(m=>m.id)).size} modules · ${esc(c.duration||'Self paced')}</small><p>${pct(c.progressPercent)}% complete</p>${bar(c.progressPercent)}${btn('course',c.id,'Open course →')}</div></article>`).join('')}</div>${items.length?'':empty('You have no enrolled courses yet. Explore the available courses below.')}</section>${availableCourses(catalogue,items)}</div>`}
   const lessons=c.modules.filter(m=>m.lessonId),l=lessons.find(m=>m.lessonId===s.lesson)||lessons.find(m=>!m.completedAt)||lessons[0];if(l)s.lesson=l.lessonId;
   const recording=l?.materials?.find(m=>m.type==='video'),modules=group(c.modules,m=>m.id);
   return `<div class="learn-workspace">${btn('courses-back','','‹ All courses','learn-link')}<header class="learn-heading"><h2>${esc(c.name)}</h2><small>${pct(c.progressPercent)}% complete</small></header>
   <div class="learn-split"><main class="learn-panel">${l?`${recording?video(recording):empty('No recording has been added to this lesson yet.')}<h3>${esc(l.lessonTitle)}</h3><small>${esc(c.trainerName||'Madman AI Technologies')} · ${esc(l.durationMinutes||0)} min</small>
   <div class="learn-description"><h4>Overview</h4><p>${esc(l.lessonContent||'No lesson description yet.')}</p>${(l.materials||[]).filter(m=>m!==recording).map(m=>{const url=m.fileId?'/api/v1/files/'+encodeURIComponent(m.fileId):safeUrl(m.url);return url?`<p><a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(m.title)} ↗</a></p>`:''}).join('')}</div>
   ${l.completedAt?'<span class="learn-badge">Completed</span>':`<button class="learn-button" data-lesson-complete="${esc(l.lessonId)}">Mark complete</button>`}`:empty('Lessons have not been published yet.')}</main>
   <aside class="learn-panel learn-sidebar"><h3>Course content</h3>${bar(c.progressPercent)}${modules.map(([id,rows],i)=>`<section><h4>${i+1}. ${esc(rows[0].title)}</h4>${rows.filter(m=>m.lessonId).map(m=>`<button type="button" class="learn-row ${m.lessonId===s.lesson?'selected':''}" data-learn="lesson" data-id="${esc(m.lessonId)}"><span>${esc(m.lessonTitle)}</span><small>${m.completedAt?'Done':esc(m.durationMinutes||0)+' min'}</small></button>`).join('')||'<small>No published lessons</small>'}</section>`).join('')}</aside></div></div>`;
 }
 function tests(d){
   const items=d.items||[],history=d.history||[],course=items.find(t=>(t.courseId||'general')===s.testCourse&&t.category===s.testCategory);
   if(course){
     const rows=items.filter(t=>(t.courseId||'general')===s.testCourse&&t.category===s.testCategory),modules=group(rows,t=>t.moduleId||t.id),sel=modules.find(([id])=>id===s.testModule)||modules[0];s.testModule=sel[0];
     return `<div class="learn-workspace">${btn('tests-back','','‹ All tests','learn-link')}<header class="learn-heading"><h2>${esc(course.course||'General practice')}</h2></header><div class="learn-split">
     <aside class="learn-panel learn-sidebar"><h3>Modules</h3>${modules.map(([id,ts],i)=>`<button type="button" class="learn-row ${id===s.testModule?'selected':''}" data-learn="test-module" data-id="${esc(id)}"><span>${i+1}. ${esc(ts[0].moduleTitle||ts[0].title)}</span><small>›</small></button>`).join('')}</aside>
     <main class="learn-panel">${sel[1].map(t=>`<article class="learn-detail"><h3>${esc(t.title)}</h3><p>${esc(t.questionCount)} questions · ${esc(t.durationMinutes)} min</p><button type="button" class="learn-button" data-test-start="${esc(t.id)}">${history.some(h=>h.assessmentId===t.id&&h.submittedAt)?'Retake test':'Start test'}</button>
     <h4>Attempt history</h4>${history.filter(h=>h.assessmentId===t.id).map(h=>`<div class="learn-row"><span>${date(h.submittedAt||h.startedAt)} · ${esc(h.status)}</span>${btn('history',h.id,'Result','learn-link')}</div>`).join('')||'<small>No attempts yet.</small>'}</article>`).join('')}</main></div></div>`;
   }
   const filtered=items.filter(t=>s.tab==='Contests'?t.category==='Contest':t.category==='Upcoming Test'),practice=items.filter(t=>t.category==='Practice');
   const rows=ts=>group(ts,t=>t.courseId||'general').map(([id,list])=>`<button type="button" class="learn-row" data-learn="test-course" data-id="${esc(id)}" data-category="${esc(list[0].category)}"><span>${esc(list[0].course||'General practice')}</span><small>${list.length} tests ›</small></button>`).join('');
   return `<div class="learn-workspace"><header class="learn-heading"><h2>Tests</h2></header><div class="learn-tabs">${['Upcoming','Contests','History'].map(t=>btn('test-tab',t,t,s.tab===t?'selected':'')).join('')}</div>
   ${s.tab==='History'?`<section class="learn-panel"><h3>Attempt history</h3>${history.map(h=>`<div class="learn-row"><span>${esc(h.title)} · ${date(h.submittedAt||h.startedAt)}</span>${btn('history',h.id,'Result','learn-link')}</div>`).join('')||empty('No attempts yet.')}</section>`:filtered.length?`<section class="learn-panel">${rows(filtered)}</section>`:empty('No tests scheduled right now.')}
   <section class="learn-panel"><small>SELF-PACED PRACTICE</small><h3>Practice on your own</h3><p>Choose a subject and start a practice test.</p>${rows(practice)||empty('No practice tests published yet.')}</section></div>`;
 }
 async function assignments(rows){
   const cs=group(rows,a=>a.courseId),course=cs.find(([id])=>id===s.assignmentCourse);
   const count=as=>({total:as.reduce((n,a)=>n+(a.questionCount||1),0),solved:as.reduce((n,a)=>n+(a.questionCount?a.solvedCount:a.submissionId?1:0),0),attempted:as.reduce((n,a)=>n+(a.questionCount?a.attemptedCount:a.submissionId?1:0),0),marks:as.reduce((n,a)=>n+(a.earnedMarks||0),0),max:as.reduce((n,a)=>n+(a.totalMarks||1),0)});
   const stats=c=>`<div class="learn-stats"><div><strong>${c.solved}/${c.total}</strong><small>Solved</small></div><div><strong>${c.attempted}</strong><small>Attempted</small></div><div><strong>${c.marks}/${c.max}</strong><small>Marks</small></div></div>`;
   if(!course){s.assignmentCourse='';s.assignment='';const c=count(rows),p=c.total?Math.round(c.solved*100/c.total):0;
     return `<div class="learn-workspace"><header class="learn-heading"><h2>Assignments</h2></header><section class="learn-panel"><h3>Overall progress · ${p}%</h3>${bar(p)}${stats(c)}</section><div class="learn-grid">${cs.map(([id,as])=>{const v=count(as),p=v.total?Math.round(v.solved*100/v.total):0;return `<article class="learn-card"><div class="learn-card-body">${icon(as[0].course)}<h3>${esc(as[0].course)}</h3><small>${as.length} assignments · ${v.total} questions</small>${stats(v)}<p>Progress ${p}%</p>${bar(p)}${btn('assignment-course',id,'Open assignments →')}</div></article>`}).join('')}</div>${rows.length?'':empty('No assignments published yet.')}</div>`}
   const a=course[1].find(x=>x.id===s.assignment)||course[1][0];s.assignment=a.id;
   const detail=await window.MadmanPortal.api.get(`/student/assignments/${encodeURIComponent(a.id)}/questions`);
   return `<div class="learn-workspace">${btn('assignments-back','','‹ All assignments','learn-link')}<header class="learn-heading"><h2>${esc(a.course)}</h2></header><section class="learn-panel">${stats(count(course[1]))}</section>
   <div class="learn-split"><aside class="learn-panel learn-sidebar"><h3>Assignments</h3>${course[1].map((x,i)=>`<button type="button" class="learn-row ${x.id===a.id?'selected':''}" data-learn="assignment" data-id="${esc(x.id)}"><span>${i+1}. ${esc(x.title)}</span><small>${x.questionCount?`${x.solvedCount}/${x.questionCount}`:x.submissionId?'Submitted':'Open'}</small></button>`).join('')}</aside>
   <main class="learn-panel"><h3>${esc(a.title)}</h3><p>${esc(a.instructions)}</p><small>Due ${date(a.dueAt)}</small>
   ${detail.questions.length?detail.questions.map((q,i)=>`<article class="learn-detail"><b>${i+1}. ${esc(q.prompt)}</b><small>${q.points} marks ${q.isCorrect===null?'':q.isCorrect?' · Correct':' · Incorrect'}</small>
   <form data-learn-answer="${esc(q.id)}" data-assignment-id="${esc(a.id)}">${q.questionType==='MCQ'?`<select name="answer" required><option value="">Choose answer</option>${q.choices.map(c=>`<option ${q.answer===c?'selected':''} value="${esc(c)}">${esc(c)}</option>`).join('')}</select>`:`<textarea name="answer" maxlength="12000" required>${esc(q.answer||'')}</textarea>`}
   ${q.answer&&!a.allowResubmit?'<small>Answer submitted</small>':'<button class="learn-button" type="submit">Submit answer</button>'}<p data-answer-message role="status"></p></form></article>`).join(''):window.MadmanStudentUI.assignments([a])}</main></div></div>`;
 }
function chat(courses,threads){
   const active=courses.filter(c=>['Active','Completed'].includes(c.enrollmentStatus));
   return `<div class="learn-workspace"><header class="learn-heading"><h2>Learner Chat</h2></header><div class="learn-chat-grid">
   <section class="learn-panel"><h3>Ask a question</h3><p>Your questions go to your Trainer.</p>
   <form id="portalLearnerChat"><div class="field"><label>Question type</label><select name="questionType" id="learnerQuestionType">
   <option value="course" ${active.length?'':'disabled'}>About a course</option><option value="other" ${active.length?'':'selected'}>General question</option></select></div>
   <div class="field" id="learnerCourseField"><label>Course</label><select name="courseId" ${active.length?'required':''}>${active.map(c=>`<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('')}</select></div>
   <div class="field"><label>Topic</label><input name="topic" required minlength="2" maxlength="180"></div>
   <div class="field"><label>Message</label><textarea name="message" required minlength="2" maxlength="3000"></textarea></div>
   <button class="learn-button">Send question</button><p data-backend-message role="status"></p></form></section>
   <section class="learn-panel"><div class="learn-panel-head"><h3>Your conversations</h3>${btn('chat-refresh','','Refresh','learn-link')}</div>
   <div data-learning-threads>${threadHtml(threads)}</div></section></div></div>`;
 }
 function threadHtml(threads){
   return threads.map(t=>`<article class="learn-detail"><b>${esc(t.topic)}</b><p>${esc(t.message)}</p><small>${esc(t.course||'General')} · ${date(t.createdAt)}</small>
   ${(t.replies||[]).map(r=>`<div class="learn-reply"><b>${esc(r.authorName)}</b><p>${esc(r.message)}</p></div>`).join('')}
   <form id="portalChatReply" data-thread-id="${esc(t.id)}"><label>Reply<textarea name="message" required maxlength="3000"></textarea></label><button class="learn-button">Send reply</button><p data-backend-message></p></form></article>`).join('')||empty('Your questions and replies will appear here.');
 }
 let threadFingerprint='';
 async function refreshChat(){
   const target=document.querySelector('[data-learning-threads]');
   if(!target||document.hidden||!target.getClientRects().length)return;
   if([...target.querySelectorAll('textarea')].some(x=>x.value||document.activeElement===x))return;
   try{
     const data=await window.MadmanPortal.api.get('/student/discussions');
     const fingerprint=JSON.stringify(data.items||[]);
     if(!target.isConnected)return;
     if(fingerprint!==threadFingerprint){target.innerHTML=threadHtml(data.items||[]);threadFingerprint=fingerprint}
   }catch{}
 }
 setInterval(refreshChat,20000);
 const render=section=>window.MadmanPortal.render(section);
 document.addEventListener('click',e=>{const b=e.target.closest('[data-learn]');if(!b)return;const id=b.dataset.id;
   switch(b.dataset.learn){
    case 'course':s.course=id;s.lesson='';return render('My Courses');
    case 'lesson':s.lesson=id;return render('My Courses');
    case 'courses-back':s.course='';s.lesson='';return render('My Courses');
    case 'test-course':s.testCourse=id;s.testCategory=b.dataset.category;s.testModule='';return render('Tests');
    case 'test-module':s.testModule=id;return render('Tests');
    case 'test-tab':s.tab=id;s.testCourse='';return render('Tests');
    case 'tests-back':s.testCourse='';s.testModule='';return render('Tests');
    case 'history':return window.MadmanPortal.showTest(id);
    case 'chat-refresh':threadFingerprint='';return refreshChat();
    case 'assignment-course':s.assignmentCourse=id;s.assignment='';return render('Assignments');
    case 'assignment':s.assignment=id;return render('Assignments');
    case 'assignments-back':s.assignmentCourse='';s.assignment='';return render('Assignments');
   }
 });
 document.addEventListener('submit',async e=>{const f=e.target.closest('[data-learn-answer]');if(!f)return;e.preventDefault();const b=f.querySelector('button[type=submit]'),msg=f.querySelector('[data-answer-message]');if(b)b.disabled=true;
   try{await window.MadmanPortal.api.post(`/student/assignments/${encodeURIComponent(f.dataset.assignmentId)}/questions/${encodeURIComponent(f.dataset.learnAnswer)}/answer`,{answer:new FormData(f).get('answer')});render('Assignments')}
   catch(error){msg.textContent=error.message;if(b)b.disabled=false}
 });
 return {dashboard,courses,tests,assignments,chat};
})();
