/* Shared training operations for trainers and administrators. */
window.MadmanTrainingWorkspace = ({user,get,post,put,request,openAdmin}) => {
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const accessEnabled=user.role==='admin'&&(user.isOwnerAdmin||['students.read','billing.read'].every(p=>user.permissions.includes(p)));
  const adminInbox=user.isLeadTrainer===true;
  const nav=['Overview',...(accessEnabled?['Learner access']:[]),...(adminInbox?['Learner inbox']:[]),'Batches',...(user.isLeadTrainer?['Courses']:[]),...(user.isLeadTrainer?['Registered students']:[]),'Students','Schedule','Assignments','Attendance','Materials','Assessments','Discussions','Profile'];
  const workspaceGroups=[
    ['Workspace',['Overview','Courses','Batches','Schedule']],
    ['Learners',['Registered students','Students','Learner access','Learner inbox','Attendance']],
    ['Teaching',['Assignments','Materials','Assessments','Discussions']],
    ['Account',['Profile']]
  ];
  const icons={
    Overview:'<path d="m3 10 9-7 9 7v11H3zM9 21v-8h6v8"/>',
    'Learner access':'<rect x="3" y="5" width="18" height="15" rx="2"/><circle cx="9" cy="11" r="2"/><path d="M5 17c1-4 7-4 8 0m2-7h4m-4 4h4"/>',
    Courses:'<path d="M3 5h7l2 2h9v13H3zM7 11h10M7 15h7"/>',
    Batches:'<path d="M3 7h18v13H3zM6 3h12v4M7 12h10"/>',
    'Registered students':'<circle cx="9" cy="8" r="3"/><path d="M3 20v-2a6 6 0 0 1 12 0v2M16 5a3 3 0 0 1 0 6m-2 3a5 5 0 0 1 6 5v1"/>',
    Students:'<circle cx="9" cy="8" r="3"/><path d="M3 20v-2a6 6 0 0 1 12 0v2M16 5a3 3 0 0 1 0 6m2 3a5 5 0 0 1 3 5v1"/>',
    Schedule:'<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 10h18"/>',
    Assignments:'<path d="M6 3h9l4 4v14H6zM14 3v5h5M9 12h7m-7 4h7"/>',
    Attendance:'<rect x="5" y="4" width="14" height="17" rx="2"/><path d="m8 13 3 3 5-7"/>',
    Materials:'<path d="M3 5h7l2 2 2-2h7v15h-7l-2 2-2-2H3zM12 7v15"/>',
    Assessments:'<path d="M5 3h14v18H5zM8 8h8m-8 5h8m-8 4h5"/>',
    Profile:'<circle cx="12" cy="12" r="9"/><circle cx="12" cy="9" r="3"/><path d="M6 19c1-5 11-5 12 0"/>',
    Discussions:'<path d="M3 4h18v13H9l-5 4v-4H3zM7 9h10m-10 4h7"/>',
    'Learner inbox':'<path d="M3 13l3-8h12l3 8v6H3zm0 0h5l2 3h4l2-3h5"/>',
    Administration:'<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="3"/>'
  };
  const icon=n=>`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[n]||''}</svg>`;
  let section='Overview',batchId='',theme='Dark',profile=null,generation=0,batches=[],accessWorkspace=null;
  const listeners=new AbortController();
  const side=document.querySelector('#dashSide'),content=document.querySelector('#dashContent');
  const base='/training';
  const btn=(label,attrs='')=>`<button type="button" class="btn secondary" ${attrs}>${label}</button>`;
  let fieldId=0;
  const field=(name,label,type='text',value='',required=true)=>{const id='training-field-'+(++fieldId);return `<div class="field"><label for="${id}">${label}</label><input id="${id}" name="${name}" type="${type}" value="${esc(value)}" ${required?'required':''}></div>`};
  const select=(name,label,items,key='id',caption='name')=>{const id='training-field-'+(++fieldId);return `<div class="field"><label for="${id}">${label}</label><select id="${id}" name="${name}" required><option value="">Choose</option>${items.map(i=>`<option value="${esc(i[key])}">${esc(i[caption])}</option>`).join('')}</select></div>`};
  const area=(name,label)=>{const id='training-field-'+(++fieldId);return `<div class="field"><label for="${id}">${label}</label><textarea id="${id}" name="${name}" required></textarea></div>`};
  const question=()=>`<fieldset class="training-question"><legend>Question</legend>${field('qPrompt','Prompt')}
    <div class="field"><label>Type</label><select name="qType"><option>MCQ</option><option>Coding</option></select></div>
    <div class="field"><label>Choices, one per line for MCQ</label><textarea name="qChoices"></textarea></div>
    ${field('qAnswer','Correct answer')}${field('qPoints','Points','number','1')}
    ${btn('Remove question','data-training-remove-question')}</fieldset>`;
  const form=(type,body,label)=>`<form class="training-form" data-training-form="${type}">${body}<button class="btn" type="submit">${label}</button><p class="training-message" role="status"></p></form>`;
  const panel=(title,body)=>`<section class="student-panel training-panel"><h3>${esc(title)}</h3>${body}</section>`;
  const empty=text=>`<p class="student-empty-note">${esc(text)}</p>`;
  const date=v=>v?new Date(v).toLocaleString([], {dateStyle:'medium',timeStyle:'short'}):'—';
  const list=(items,render,message='No records yet.')=>items.length?items.map(render).join(''):empty(message);
  const row=(title,sub,extra='')=>`<article class="training-row"><div><b>${esc(title)}</b><small>${esc(sub)}</small></div>${extra}</article>`;
  const details=data=>{
    const entries=Object.entries(data||{}).filter(([,v])=>v!==null&&v!==''&&v!==undefined);
    return entries.length?`<dl class="training-details">${entries.map(([k,v])=>`<div><dt>${esc(k.replace(/([A-Z])/g,' $1').replace(/^./,c=>c.toUpperCase()))}</dt><dd>${esc(typeof v==='object'?JSON.stringify(v):v)}</dd></div>`).join('')}</dl>`:empty('No details provided.');
  };
  let sidebarMounted=false;
  function shell(){
    document.body.classList.add('student-app','training-app');
    document.querySelector('#page-dashboard').dataset.portalTheme=theme.toLowerCase();
    document.querySelector('#dashTitle').textContent=section==='Overview'?'Training overview':section;
    document.querySelector('#dashSubtitle').textContent='Training workspace';
    document.querySelector('#page-dashboard').classList.add('has-slide-menu');
    if(!sidebarMounted){
      side.innerHTML=`<div class="student-sidebar-brand"><span class="student-brand-mark">M</span><span>MADMAN AI<small>TRAINING SPACE</small></span></div>
      ${user.role==='admin'?`<button type="button" class="workspace-return" data-training-admin><span aria-hidden="true">&larr;</span><span>Back to Administration</span></button>`:''}
      ${workspaceGroups.map(([label,entries])=>{
        const available=entries.filter(name=>nav.includes(name));
        if(!available.length)return '';
        return `<div class="workspace-group" role="group" aria-label="${label}">
          <p class="workspace-group-label" aria-hidden="true">${label}</p>
          ${available.map(name=>`<button type="button" class="student-nav-btn" data-training-nav="${esc(name)}"><span class="student-nav-icon">${icon(name)}</span><span>${esc(name)}</span></button>`).join('')}
        </div>`;
      }).join('')}
      ${user.role==='trainer'?'<a class="student-nav-btn" href="/assets/course-video.html#trainer"><span class="student-nav-icon" aria-hidden="true">&#9654;</span><span>Course videos preview</span></a>':''}
      <div class="student-sidebar-bottom"><button class="student-theme-switch" data-training-theme aria-label="Toggle light or dark theme" title="Toggle theme"></button>
      <div class="student-user-chip"><span>${esc((user.fullName||'T')[0].toUpperCase())}</span><button class="student-signout" data-training-logout aria-label="Sign out" title="Sign out">↪</button></div></div>`;
      sidebarMounted=true;
    }
    for(const item of side.querySelectorAll('[data-training-nav]')){
      const selected=item.dataset.trainingNav===section;
      item.classList.toggle('active',selected);
      if(selected)item.setAttribute('aria-current','page');
      else item.removeAttribute('aria-current');
    }

  }
  content.addEventListener('input',event=>{
    if(event.target.id!=='registeredSearch')return;
    const text=event.target.value.trim().toLowerCase();
    content.querySelectorAll('[data-registered-row]').forEach(row=>row.hidden=!row.dataset.search.includes(text));
  },{signal:listeners.signal});
  content.addEventListener('click',async event=>{
    const button=event.target.closest('[data-registered-student]');
    if(!button)return;
    const target=button.closest('[data-registered-row]').querySelector('[data-registered-profile]');
    button.disabled=true;
    try{
      const record=await get(base+'/registered-students/'+encodeURIComponent(button.dataset.registeredStudent));
      target.innerHTML=panel('Student profile',details(record.student)+list(record.items||[],item=>details(item))+panel('Course enrollments',list(record.enrollments||[],item=>row(item.course,item.status+' · '+item.progressPercent+'%'))));
    }catch(error){target.textContent=error.message}
    finally{button.disabled=false}
  },{signal:listeners.signal});
  function batchPicker(){
    return batches.length?`<div class="training-picker">${select('batchId','Batch',batches.map(b=>({id:b.id,name:b.name+' · '+b.course})))}</div>`:empty('No accessible batches yet.');
  }
  function batchCards(){
    return `<div class="workspace-card-grid">${list(batches,b=>`<article class="workspace-item"><span class="workspace-badge">${esc(b.status)}</span><h3>${esc(b.name)}</h3><p>${esc(b.course)} · ${esc(b.mode)}</p><p>${b.studentCount} students · ${esc(b.branch)}</p>${btn('Open batch',`data-training-batch="${esc(b.id)}"`)}</article>`)}</div>`;
  }
  async function view(){
    if(section==='Registered students'){
      const items=(await get(base+'/registered-students')).items||[];
      return panel('All registered students · '+items.length,
        '<p>Includes students who have registered without selecting a course or batch.</p><div class="field"><label for="registeredSearch">Search students</label><input id="registeredSearch" type="search" placeholder="Name, email, phone or city"></div>'+
        list(items,student=>`<details class="training-row" data-registered-row data-search="${esc([student.name,student.email,student.phone,student.city].join(' ').toLowerCase())}"><summary><b>${esc(student.name)}</b> · ${esc(student.status)}</summary><p>${esc(student.email)} · ${esc(student.phone||'No phone')}</p><small>${esc(student.branch||'No training centre')} · ${student.enrollments} enrollments · Registered ${date(student.registeredAt)}</small>${btn('View profile',`data-registered-student="${esc(student.id)}"`)}<div data-registered-profile></div></details>`,'No students have registered yet.'));
    }
    if(section==='Learner access')return '<div data-learner-access></div>';
    if(section==='Learner inbox'){
      const items=(await get(base+'/learner-inbox')).items||[];
      return panel('Student questions',list(items,t=>`<article class="training-row"><b>${esc(t.topic)}</b>
        <small>${esc(t.studentName)} · ${esc(t.studentEmail)} · ${esc(t.course||'General')}</small><p>${esc(t.message)}</p>
        ${(t.replies||[]).map(r=>`<p><b>${esc(r.authorName)}</b> · ${esc(r.message)}</p>`).join('')}
        <form data-training-form="inbox-reply" data-id="${esc(t.id)}">${area('message','Reply to student')}<button class="btn">Send reply</button><p class="training-message" role="status"></p></form></article>`,'No student questions yet.'));
    }
    if(section==='Profile'){
      return `<div class="profile-banner"><div class="profile-cover"></div><div class="profile-header"><span class="profile-avatar">${esc((profile.name||'T')[0])}</span><strong>${esc(profile.name)}</strong></div><div class="profile-tabs"><b>Professional profile</b></div></div>
        ${panel('About you',form('profile',`<div class="profile-fields">${field('name','Name','text',profile.name)}<div class="field"><label>Email</label><input type="email" value="${esc(profile.email)}" readonly></div>${field('phone','Phone','tel',profile.phone||'',false)}</div><p class="muted">This Trainer email is fixed.</p>
        <div class="field"><label>Professional bio</label><textarea name="bio">${esc(profile.bio)}</textarea></div>${field('expertise','Areas of expertise (comma separated)','text',profile.expertise.join(', '),false)}`,'Save profile'))}`;
    }
    batches=(await get(base+'/batches')).items;
    if(section==='Overview'){
      const total=batches.reduce((n,b)=>n+b.studentCount,0);
      return `<div class="student-welcome"><div><span class="student-eyebrow">TRAINING WORKSPACE</span><h2>Welcome back, ${esc(user.fullName.split(' ')[0])}</h2><p>Manage courses, batches and all registered learners.</p></div></div>
      <div class="student-stat-row"><article class="student-stat"><span>Active batches</span><b>${batches.filter(b=>b.status==='Active').length}</b></article><article class="student-stat"><span>Batch enrollments</span><b>${total}</b></article></div>
      `+(accessEnabled?panel('Student access',btn('Open student access dashboard','data-training-nav="Learner access"')):'')+panel('Your batches',batchCards());
    }
    if(section==='Courses'){
      const items=(await get(base+'/courses')).items||[];
      return panel('Courses',list(items,c=>row(c.name,c.level+' · '+c.status)))+
        panel('Create course',form('course',field('name','Course name')+field('slug','URL slug','text','')+
          area('shortDescription','Description')+'<div class="field"><label>Publication</label><select name="status"><option>Published</option><option>Draft</option></select></div>','Create course'));
    }
    if(section==='Batches'){
      let create='';
      try {
        const o=await get(base+'/batch-options');
        create=panel('Create batch',form('batch',field('name','Batch name')+select('courseId','Course',o.courses)+
          (user.isLeadTrainer?select('branchId','Training centre',o.branches):'')+
          `<div class="field"><label>Mode</label><select name="mode"><option>Online</option><option>Hybrid</option></select></div>`+
          field('capacity','Capacity','number','30')+field('startDate','Start date','date')+field('endDate','End date','date','',false)+
          (user.role==='admin'?select('trainerId','Trainer',o.trainers):''),'Create batch'));
      }catch{}
      return batchCards()+create;
    }
    if(!batches.length)return panel(section,empty('No accessible batches yet. Assign a trainer to an active batch to begin.'));
    if(!batches.some(b=>b.id===batchId))batchId=batches[0].id;
    const d=await get(base+'/batches/'+encodeURIComponent(batchId));
    const picker=`<div class="training-picker"><div class="field"><label>Batch</label><select data-training-picker>${batches.map(b=>`<option value="${esc(b.id)}" ${b.id===batchId?'selected':''}>${esc(b.name)} · ${esc(b.course)}</option>`).join('')}</select></div></div>`;
    let body='';
    if(section==='Students'){
      const options=(await get(base+'/batches/'+batchId+'/enrollment-options')).items;
      body=panel('Student roster',list(d.students,s=>`<details class="training-row"><summary><b>${esc(s.name)}</b> · ${esc(s.status)}</summary>
        <p>${esc(s.email)} · ${esc(s.phone||'No phone')}</p><p>${esc(s.qualification||'')} · ${esc(s.city||'')}</p>
        <p>Attendance records: ${s.attendanceCount} · Average assignment score: ${s.averageScore==null?'—':Number(s.averageScore).toFixed(1)}</p>
        ${btn('View full student record',`data-training-student="${esc(s.id)}"`)}<div data-student-detail="${esc(s.id)}"></div></details>`,'No students enrolled.'))+
        panel('Enroll student',form('enroll',select('studentId','Student from this branch',options),'Enroll student'));
    }
    if(section==='Schedule'){
      body=panel('Class schedule',list(d.classes,c=>row(c.topic,date(c.startsAt)+' – '+date(c.endsAt)+(c.roomName?' · '+c.roomName:''),`<div><span class="workspace-badge">${esc(c.status)}</span> ${c.meetingUrl&&/^https:\/\//i.test(c.meetingUrl)?`<a href="${esc(c.meetingUrl)}" target="_blank" rel="noopener noreferrer">Join</a>`:''}</div>`),'No classes scheduled.'))+
        panel('Schedule a class',form('class',field('topic','Topic')+field('startsAt','Starts','datetime-local')+field('endsAt','Ends','datetime-local')+
          field('meetingUrl','Meeting URL','url','',false)+field('roomName','Room','text','',false),'Schedule class'));
    }
    if(section==='Assignments'){
      body=panel('Assignments',list(d.assignments,a=>row(a.title,'Due '+date(a.dueAt),btn('Review submissions',`data-training-review="${esc(a.id)}"`)),'No assignments yet.'))+
        '<div data-training-submissions></div>'+panel('Create assignment',form('assignment',field('title','Title')+area('instructions','Instructions')+
          field('dueAt','Due date','datetime-local','',false)+'<label><input type="checkbox" name="allowResubmit"> Allow resubmission</label>','Publish assignment'))+
        (d.assignments.length?panel('Add assignment question',form('assignment-question',select('assignmentId','Assignment',d.assignments,'id','title')+
          area('prompt','Question')+'<div class="field"><label>Type</label><select name="questionType"><option>MCQ</option><option>Text</option></select></div>'+
          '<div class="field"><label>Choices, one per line for MCQ</label><textarea name="choices"></textarea></div>'+
          field('correctAnswer','Correct answer')+field('points','Marks','number','1'),'Add question')):'');
    }
    if(section==='Attendance'){
      const choices=d.classes.map(c=>({id:c.id,name:c.topic+' · '+date(c.startsAt)}));
      body=panel('Mark attendance',form('attendance',select('scheduleId','Class session',choices)+
        d.students.map(s=>`<div class="training-row"><span>${esc(s.name)}</span><select name="attendance:${esc(s.id)}"><option value="">Not marked</option>${['Present','Absent','Late','Excused'].map(x=>`<option>${x}</option>`).join('')}</select></div>`).join(''),'Save attendance'))+
        panel('Attendance history',list(d.attendance,a=>row(d.students.find(s=>s.id===a.studentId)?.name||'Student',(d.classes.find(c=>c.id===a.scheduleId)?.topic||'Class')+' · '+a.status),'No attendance recorded.'));
    }
    if(section==='Materials'){
      const lessons=(await get(base+'/batches/'+batchId+'/curriculum')).items;
      const modules=[...new Map(lessons.map(l=>[l.moduleId,{id:l.moduleId,name:l.moduleTitle}])).values()];
      body=panel('Course materials',list(d.materials,m=>row(m.title,m.type,
        m.fileId?`<a href="/api/v1/files/${encodeURIComponent(m.fileId)}">Download</a>`:
        m.url&&/^https:\/\//i.test(m.url)?`<a href="${esc(m.url)}" target="_blank" rel="noopener noreferrer">Open link</a>`:''
      ),'No materials yet.'))+
        panel('Publish a lesson',form('lesson',`<div class="field"><label>Module</label><select name="moduleId"><option value="">Create a new module</option>${modules.map(m=>`<option value="${esc(m.id)}">${esc(m.name)}</option>`).join('')}</select></div>`+
          field('moduleTitle','New module title','text','',false)+field('title','Lesson title')+field('durationMinutes','Duration in minutes','number','',false)+area('content','Lesson content')+
          '<small>Lessons and materials are shared across this course’s batches.</small>','Publish lesson'))+
          panel('Add material to course lesson',form('material',select('lessonId','Lesson',lessons,'id','title')+field('title','Title')+
          '<div class="field"><label>Type</label><select name="materialType"><option>pdf</option><option>video</option><option>link</option><option>code</option><option>other</option></select></div>'+
          field('externalUrl','HTTPS link','url','',false)+'<div class="field"><label>Or upload file</label><input type="file" name="file"></div>','Add material'));
    }
    if(section==='Assessments'){
      const items=(await get(base+'/batches/'+batchId+'/assessments')).items;
      const curriculum=(await get(base+'/batches/'+batchId+'/curriculum')).items;
      const modules=[...new Map(curriculum.map(l=>[l.moduleId,{id:l.moduleId,name:l.moduleTitle}])).values()];
      body=panel('Published assessments',list(items,a=>row(a.title,a.category+' · '+a.durationMinutes+' min'),'No assessments yet.'))+
        panel('Create assessment',form('assessment',field('title','Title')+
          `<div class="field"><label>Module</label><select name="moduleId"><option value="">General course test</option>${modules.map(m=>`<option value="${esc(m.id)}">${esc(m.name)}</option>`).join('')}</select></div>`+
          '<div class="field"><label>Category</label><select name="category"><option>Upcoming Test</option><option>Contest</option><option>Practice</option></select></div>'+
          field('durationMinutes','Duration in minutes','number','30')+`<div data-training-questions>${question()}</div>`+
          btn('Add question','data-training-add-question'),'Publish assessment'));
    }
    if(section==='Discussions'){
      const items=(await get(base+'/batches/'+batchId+'/discussions')).items;
      body=panel('Learner discussions',list(items,t=>`<article class="training-row"><div><b>${esc(t.topic)}</b><small>${esc(t.studentName)} · ${esc(date(t.createdAt))}</small></div>
        <p>${esc(t.message)}</p>${t.replies.map(r=>`<p><b>${esc(r.authorName)}</b> · ${esc(r.message)}</p>`).join('')}
        <form class="training-form" data-training-form="reply" data-id="${esc(t.id)}">${area('message','Reply')}<button class="btn">Send reply</button><p class="training-message" role="status"></p></form></article>`,'No discussions routed to this workspace.'));
    }
    return picker+body;
  }
  async function render(next='Overview'){
    accessWorkspace?.clear();accessWorkspace=null;
    section=nav.includes(next)?next:'Overview';
    const current=++generation;
    document.body.classList.add('student-app','training-app');
    if(!profile){
      try{profile=await get(base+'/profile');theme=profile.theme||'Dark'}
      catch(error){content.textContent=error.message;return}
    }
    if(current!==generation)return;
    shell();
    window.scrollTo({top:0,behavior:'instant'});
    content.innerHTML='<div class="student-panel" role="status">Loading workspace…</div>';
    try{const html=await view();if(current===generation){
      content.innerHTML=html;
      if(section==='Learner access')accessWorkspace=window.MadmanLearnerAccess({element:content.querySelector('[data-learner-access]'),get,post,put,user});
    }}
    catch(error){if(current===generation)content.innerHTML=panel('Unable to load workspace',empty(error.message))}
  }
  function message(form,text){const el=form.querySelector('.training-message');if(el)el.textContent=text}
  const root=document.querySelector('#page-dashboard');
  root.addEventListener('click',async event=>{
    if(!document.body.classList.contains('training-app'))return;
    const el=event.target.closest('button');if(!el)return;
    try{
      if(el.hasAttribute('data-training-nav')){
        return render(el.dataset.trainingNav);
      }
      if(el.hasAttribute('data-training-batch')){batchId=el.dataset.trainingBatch;return render('Students')}
      if(el.hasAttribute('data-training-admin')){
        event.preventDefault();
        event.stopPropagation();
        return openAdmin();
      }
      if(el.hasAttribute('data-training-logout'))return window.logout();
      if(el.hasAttribute('data-training-add-question')){el.parentElement.querySelector('[data-training-questions]').insertAdjacentHTML('beforeend',question());return}
      if(el.hasAttribute('data-training-remove-question')){const group=el.closest('[data-training-questions]');if(group.children.length>1)el.closest('fieldset').remove();return}
      if(el.hasAttribute('data-training-theme')){
        const previous=theme;theme=theme==='Dark'?'Light':'Dark';root.dataset.portalTheme=theme.toLowerCase();
        try{await put(base+'/profile',{theme,bio:profile.bio,expertise:profile.expertise});profile.theme=theme}
        catch(error){theme=previous;root.dataset.portalTheme=theme.toLowerCase();throw error}
      }
      if(el.dataset.trainingStudent){
        const target=el.parentElement.querySelector('[data-student-detail]');target.textContent='Loading…';
        const d=await get(base+'/batches/'+batchId+'/students/'+el.dataset.trainingStudent);
        target.innerHTML=panel('Personal details',row(d.student.name,d.student.email+' · '+(d.student.phone||'No phone'))+details(d.student.profile.personal))+
          panel('Education, projects and experience',list(d.items,i=>`<article class="training-record"><h4>${esc(i.section.replace(/^./,c=>c.toUpperCase()))}</h4>${details(i.data)}</article>`,'No profile records.'))+
          panel('Attendance',list(d.attendance,a=>row(a.topic,a.status+' · '+date(a.startsAt)),'No attendance records.'))+
          panel('Grades',list(d.grades,g=>row(g.title,g.status+' · '+(g.score??'—')+' · '+(g.feedback||'')),'No grades.'))+
          panel('Assessment results',list(d.assessments,a=>row(a.title,a.status+' · '+(a.score??'—')+'/'+(a.maxScore??'—')),'No assessment attempts.'))+
          panel('Certificates',list(d.certificates,c=>row(c.course,c.number+' · '+c.status),'No certificates.'))+
          panel('Invoice status',list(d.fees,i=>row(i.number,i.status),'No invoices.'))+
          panel('Training and placement feedback',list(d.feedback,f=>row(f.author+' · '+date(f.createdAt),f.notes),'No feedback recorded.')+
            (d.canGiveFeedback?`<form class="training-form" data-training-form="feedback" data-id="${esc(d.student.id)}">${area('notes','Feedback notes')}
            <button class="btn">Save feedback</button><p class="training-message" role="status"></p></form>`:''))+
          panel('Resumes',list(d.resumes,r=>`<a href="/api/v1/files/${encodeURIComponent(r.id)}">${esc(r.name)}</a>`,'No resumes.'));
      }
      if(el.dataset.trainingReview){
        const d=await get(base+'/assignments/'+el.dataset.trainingReview+'/submissions');
        const target=content.querySelector('[data-training-submissions]');
        target.innerHTML=panel('Review submissions',list(d.items,s=>`<article class="training-row"><b>${esc(s.studentName)}</b><p>${esc(s.answer||'')}</p>
          ${s.fileId?`<a href="/api/v1/files/${encodeURIComponent(s.fileId)}">Download submission</a>`:''}
          <form data-training-form="grade" data-id="${esc(s.id)}"><div class="field"><label>Status</label><select name="status">
          ${['Under Review','Needs Changes','Completed'].map(x=>`<option ${x===s.status?'selected':''}>${x}</option>`).join('')}</select></div>
          ${field('score','Score (0–100)','number',s.score??'',false)}<div class="field"><label>Feedback</label><textarea name="feedback">${esc(s.feedback||'')}</textarea></div>
          <button class="btn">Save grade</button><p class="training-message" role="status"></p></form></article>`,'No submissions yet.'));
      }
    }catch(error){window.alert(error.message)}
  },{signal:listeners.signal});
  root.addEventListener('change',event=>{
    if(!document.body.classList.contains('training-app'))return;
    if(event.target.matches('[data-training-picker]')){batchId=event.target.value;render(section)}
  },{signal:listeners.signal});
  root.addEventListener('submit',async event=>{
    const f=event.target.closest('[data-training-form]');
    if(!f||!document.body.classList.contains('training-app'))return;
    event.preventDefault();event.stopPropagation();
    const d=Object.fromEntries(new FormData(f)),type=f.dataset.trainingForm;
    const iso=value=>value?new Date(value).toISOString():'';
    const submit=f.querySelector('button[type=submit],button:not([type])');if(submit)submit.disabled=true;
    try{
      let path=base+'/batches/'+encodeURIComponent(batchId),body=d;
      if(type==='inbox-reply'){await post(base+'/learner-inbox/'+encodeURIComponent(f.dataset.id)+'/replies',{message:d.message});await render('Learner inbox');return}
      if(type==='assignment-question'){await post(base+'/assignments/'+encodeURIComponent(d.assignmentId)+'/questions',{...d,points:Number(d.points),choices:String(d.choices||'').split('\n').map(x=>x.trim()).filter(Boolean)});await render('Assignments');return}
      if(type==='profile'){await put(base+'/profile',{theme,name:d.name,phone:d.phone,bio:d.bio||'',expertise:String(d.expertise||'').split(',').map(x=>x.trim()).filter(Boolean)});profile=await get(base+'/profile');user.fullName=profile.name;message(f,'Profile saved.');return}
      if(type==='course'){path=base+'/courses';body=d}
      if(type==='batch'){path=base+'/batches';body={...d,capacity:Number(d.capacity),status:'Active'}}
      if(type==='class'){path+='/classes';body={...d,startsAt:iso(d.startsAt),endsAt:iso(d.endsAt)}}
      if(type==='assignment'){path+='/assignments';body={...d,dueAt:iso(d.dueAt),allowResubmit:f.elements.allowResubmit.checked}}
      if(type==='enroll')path+='/students';
      if(type==='attendance'){
        path+='/attendance';body={scheduleId:d.scheduleId,records:Object.entries(d).filter(([k,v])=>k.startsWith('attendance:')&&v)
          .map(([k,status])=>({studentId:k.slice(11),status}))};
      }
      if(type==='lesson')path+='/lessons';
      if(type==='feedback')path+='/students/'+encodeURIComponent(f.dataset.id)+'/feedback';
      if(type==='reply')path+='/discussions/'+encodeURIComponent(f.dataset.id)+'/replies';
      if(type==='assessment'){
        path+='/assessments';const fields=new FormData(f),all=name=>fields.getAll(name);
        body={title:d.title,category:d.category,moduleId:d.moduleId||null,durationMinutes:Number(d.durationMinutes),questions:all('qPrompt').map((prompt,i)=>({
          prompt,questionType:all('qType')[i],choices:String(all('qChoices')[i]||'').split('\n').map(x=>x.trim()).filter(Boolean),
          correctAnswer:all('qAnswer')[i],points:Number(all('qPoints')[i])}))};
      }
      if(type==='material'){
        path+='/materials';const file=f.elements.file.files[0];
        if(file){const upload=new FormData();upload.append('purpose','course_material');upload.append('file',file);
          body.fileId=(await request('/files',{method:'POST',body:upload})).file.id}
        delete body.file;
      }
      if(type==='grade'){await request(base+'/submissions/'+encodeURIComponent(f.dataset.id),{method:'PATCH',body:JSON.stringify({...d,score:d.score===''?null:Number(d.score)})});message(f,'Grade saved.');return}
      await post(path,body);
      if(type==='feedback'){f.insertAdjacentHTML('beforebegin',row(user.fullName+' · '+date(new Date().toISOString()),d.notes));f.reset();message(f,'Feedback saved.');return}
      await render(section);
    }catch(error){message(f,error.message)}finally{if(submit)submit.disabled=false}
  },{signal:listeners.signal});
  return {render,clear(){generation++;accessWorkspace?.clear();listeners.abort();profile=null;document.body.classList.remove('training-app')}};
};
