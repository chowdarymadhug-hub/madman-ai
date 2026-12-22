/* Student profile layout and section navigation. */
window.MadmanStudentUI = (() => {
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const sections = {personal:'Personal info',education:'Education',projects:'Projects',experience:'Experiences',certificates:'Certificates'};
  const fields = {
    personal:['name','gender','email','phone','whatsapp','dateOfBirth','linkedin','address','city','state','pinCode'],
    education:['qualification','college','degree','specialization','startYear','endYear','cgpa'],
    projects:['title','description','technologies','githubUrl','liveUrl'],
    experience:['company','jobTitle','employmentType','startDate','endDate','description'],
    certificates:['name','organization','certificateId','issueDate']
  };
  const labels = {name:'Name',email:'Email',phone:'Mobile',whatsapp:'WhatsApp',dateOfBirth:'Date of birth',linkedin:'LinkedIn link',pinCode:'PIN code',githubUrl:'GitHub link',liveUrl:'Project link',cgpa:'CGPA'};
  const label = key => labels[key] || key.replace(/([A-Z])/g,' $1').replace(/^./,c=>c.toUpperCase());
  const paths = {
    'Overview':'<path d="m3 10 9-7 9 7v10H3z"/><path d="M9 20v-7h6v7"/>',
    'My Courses':'<path d="M3 5h7l2 2 2-2h7v14h-7l-2 2-2-2H3z"/><path d="M12 7v14"/>',
    'Tests':'<rect x="5" y="5" width="14" height="16" rx="2"/><path d="M9 5V3h6v2m-6 9 2 2 4-5"/>',
    'Assignments':'<path d="M6 3h9l4 4v14H6zM14 3v5h5M9 12h7m-7 4h7"/>',
    'Learner Chat':'<path d="M3 4h18v13H9l-5 4v-4H3zM7 9h10m-10 4h7"/>',
    'Pay & Invoices':'<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 10h18m-14 5h5"/>',
    'Certificates':'<circle cx="12" cy="9" r="6"/><path d="m8 14-2 8 6-3 6 3-2-8"/>',
    'Schedule':'<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 10h18"/>',
    'Ask AI':'<path d="m12 2 2.5 7.5L22 12l-7.5 2.5L12 22l-2.5-7.5L2 12l7.5-2.5z"/>',
    'Profile':'<circle cx="12" cy="12" r="9"/><circle cx="12" cy="9" r="3"/><path d="M6 19c1-5 11-5 12 0"/>',
    'Notifications':'<path d="M5 17h14l-2-3V9a5 5 0 0 0-10 0v5zM10 20h4"/>'
  };
  function icon(name) { return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]||paths.Overview}</svg>`; }
  function inputs(keys, data={}) {
    return keys.map(key => `<div class="field"><label for="profile-${key}">${label(key)}</label>${key==='description'
      ? `<textarea id="profile-${key}" name="${key}">${escape(data[key])}</textarea>`
      : `<input id="profile-${key}" name="${key}" value="${escape(data[key])}">`}</div>`).join('');
  }
  function profile(data, user, resumePanel) {
    const personalFields=['name','email','phone','gender','dateOfBirth','address','city','state','pinCode'];
    const completed=personalFields.filter(key=>data.personal[key]).length+
      ['education','projects','experience','certificates'].filter(key=>data.items.some(item=>item.section===key)).length+
      Number(data.resumes.length>0);
    const percent=Math.round(completed/(personalFields.length+5)*100);
    const tabs = Object.entries(sections).map(([key,title])=>`<button type="button" data-profile-tab="${key}" aria-selected="${key==='personal'}" role="tab">${title}</button>`).join('');
    const personal = `<section data-profile-pane="personal"><form id="studentProfileSave"><h3>About you</h3><div class="profile-fields">${inputs(fields.personal,data.personal)}</div><div class="profile-actions"><button class="btn">Save changes</button></div><p data-backend-message></p></form></section>`;
    const records = Object.keys(sections).filter(k=>k!=='personal').map(key=>`<section data-profile-pane="${key}" hidden><h3>${sections[key]}</h3>
      ${data.items.filter(item=>item.section===key).map(item=>`<form class="profile-record" id="studentProfileItemSave" data-profile-item-id="${escape(item.id)}"><div class="profile-fields">${inputs(fields[key],item.data)}</div><div class="profile-actions"><button class="btn">Save changes</button><button type="button" class="btn secondary" data-profile-item-delete="${escape(item.id)}">Delete</button></div><p data-backend-message></p></form>`).join('')}
      <form class="profile-record" id="studentProfileItemAdd" data-profile-section="${key}"><h4>Add ${sections[key].toLowerCase()}</h4><div class="profile-fields">${inputs(fields[key])}</div><div class="profile-actions"><button class="btn">Add record</button></div><p data-backend-message></p></form></section>`).join('');
    return `<div class="profile-banner"><div class="profile-cover"></div><div class="profile-header"><span class="profile-avatar">${escape((data.personal.name||user.fullName||'S').slice(0,1).toUpperCase())}</span><strong>${escape(data.personal.name||user.fullName)}</strong></div><div class="profile-tabs" role="tablist">${tabs}</div></div>
      <div class="profile-layout"><aside class="profile-aside"><div class="student-panel"><h3>Documents</h3><span class="workspace-badge">${percent===100?'Complete':'Profile incomplete'}</span><p class="muted">Upload your resume to fill available profile details. Review the extracted information for accuracy.</p></div>
      <div class="student-panel profile-completion"><span class="profile-ring" style="--progress:${percent}%"><b>${percent}%</b></span><div><b>Profile completion</b><small>${completed} of ${personalFields.length+5} fields and sections</small></div></div>${resumePanel}</aside><div class="profile-content">${personal}${records}</div></div>`;
  }
  function assignments(rows) {
    const done=rows.filter(x=>x.submissionId).length, total=rows.length, percent=total?Math.round(done*100/total):0;
    return `<div class="workspace-summary"><div><small>Overall progress</small><strong>${percent}%</strong><div class="student-progress-track"><span style="width:${percent}%"></span></div></div><div><small>Assignments done</small><strong>${done} / ${total}</strong></div><div><small>In progress</small><strong>${total-done}</strong></div></div>
      <div class="workspace-tools"><div class="workspace-filters">${['All','In progress','Completed'].map((x,i)=>`<button type="button" data-work-filter="${x}" aria-pressed="${i===0}">${x}</button>`).join('')}</div><input data-work-search placeholder="Search assignments" aria-label="Search assignments"></div>
      <div class="workspace-card-grid">${rows.map(a=>`<article class="workspace-item" data-work-status="${a.submissionId?'Completed':'In progress'}" data-work-text="${escape([a.title,a.course,a.batchName].join(' '))}">
        <span class="workspace-item-icon">▧</span><h3>${escape(a.title)}</h3><span class="workspace-badge">${a.submissionId?'Completed':'In progress'}</span>
        <p>${escape(a.course||'Course assignment')} · ${escape(a.batchName||'')}</p><p>Due ${escape(a.dueAt||'—')}</p>
        <details><summary>View assignment</summary><p>${escape(a.instructions)}</p>${a.feedback?`<p>${escape(a.feedback)}</p>`:''}
        ${!a.submissionId||a.allowResubmit?`<form id="studentAssignmentSubmission" data-assignment-id="${escape(a.id)}"><div class="field"><label>Your answer</label><textarea name="answerText" required maxlength="12000"></textarea></div><button class="btn">${a.submissionId?'Resubmit':'Submit assignment'}</button></form>`:'<p>Submission closed.</p>'}</details></article>`).join('')}</div>
      ${total?'':'<div class="student-empty-card">No assignments have been published for your active batches yet.</div>'}<p class="workspace-no-results" hidden>No matching assignments.</p>`;
  }
  function tests(data,completion) {
    const rows=data.items||[],history=data.history||[];
    return `<div class="workspace-alert"><div><b>Complete your profile</b><small>${Number(completion)||0}% complete · Review your personal and education details.</small></div><button class="btn" data-ui-action="section" data-ui-section="Profile">Complete now</button></div>
      <div class="workspace-tools"><div class="workspace-filters">${['Upcoming','Contests','History'].map((x,i)=>`<button type="button" data-test-tab="${x}" aria-pressed="${i===0}">${x}</button>`).join('')}</div><input data-test-search placeholder="Search tests" aria-label="Search tests"></div>
      ${['Upcoming','Contests','History'].map((tab,i)=>{const list=tab==='History'?history:rows.filter(t=>tab==='Contests'?/contest/i.test(t.category):!/contest/i.test(t.category));return `<section data-test-pane="${tab}" ${i?'hidden':''}>
        ${list.length?`<div class="workspace-card-grid">${list.map(t=>`<article class="workspace-item" data-test-text="${escape(t.title)}"><span class="workspace-badge">${escape(t.category)}</span><h3>${escape(t.title)}</h3><p>${tab==='History'?escape(t.status)+' · '+escape(t.score??'—')+' / '+escape(t.maxScore):escape(t.course||'Practice')+' · '+escape(t.durationMinutes)+' minutes'}</p>${tab!=='History'?`<button class="btn" data-test-start="${escape(t.id)}">Start test</button>`:''}</article>`).join('')}</div>`:`<div class="workspace-empty"><span class="workspace-item-icon">✓</span><div><b>No ${tab.toLowerCase()} tests right now</b><p>Published assessments will appear here.</p></div></div>`}</section>`}).join('')}
      <section class="student-panel"><h3>Practice on your own</h3><p class="muted">Choose an available assessment from the tabs above.</p></section>`;
  }
  document.addEventListener('click', event=>{
    const filter=event.target.closest('[data-work-filter],[data-test-tab]');
    if(filter){
      const root=filter.closest('#dashContent');
      const attr=filter.hasAttribute('data-work-filter')?'data-work-filter':'data-test-tab';
      root.querySelectorAll('['+attr+']').forEach(b=>b.setAttribute('aria-pressed',String(b===filter)));
      if(attr==='data-test-tab')root.querySelectorAll('[data-test-pane]').forEach(p=>p.hidden=p.dataset.testPane!==filter.dataset.testTab);
      else filterWork(root);
      return;
    }
    const tab=event.target.closest('[data-profile-tab]');
    if(!tab)return;
    const root=tab.closest('#dashContent');
    root.querySelectorAll('[data-profile-tab]').forEach(t=>t.setAttribute('aria-selected',String(t===tab)));
    root.querySelectorAll('[data-profile-pane]').forEach(p=>p.hidden=p.dataset.profilePane!==tab.dataset.profileTab);
  });
  function filterWork(root){
    const selected=root.querySelector('[data-work-filter][aria-pressed=true]')?.dataset.workFilter||'All';
    const query=(root.querySelector('[data-work-search]')?.value||'').toLowerCase();
    let count=0;
    root.querySelectorAll('[data-work-status]').forEach(card=>{
      card.hidden=!(selected==='All'||card.dataset.workStatus===selected)||!card.dataset.workText.toLowerCase().includes(query);
      if(!card.hidden)count++;
    });
    const empty=root.querySelector('.workspace-no-results');
    if(empty)empty.hidden=count>0||!root.querySelector('[data-work-status]');
  }
  document.addEventListener('input',event=>{
    const root=event.target.closest('#dashContent');
    if(!root)return;
    if(event.target.matches('[data-work-search]'))filterWork(root);
    if(event.target.matches('[data-test-search]')){
      const query=event.target.value.toLowerCase();
      root.querySelectorAll('[data-test-text]').forEach(card=>card.hidden=!card.dataset.testText.toLowerCase().includes(query));
    }
  });
  return {profile,icon,assignments,tests};
})();
