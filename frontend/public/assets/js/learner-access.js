/* Admin workspace for student purchases and portal access. */
window.MadmanLearnerAccess=({element,get,post,put,user})=>{
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const base='/learner-access',controller=new AbortController();
  let students=[],catalog={courses:[],plans:[],features:[]},selected='',detail=null,tab='Access',query='',filter='All',serial=0;
  const money=(n,c='INR')=>new Intl.NumberFormat('en-IN',{style:'currency',currency:c}).format((n||0)/100);
  const date=v=>v?new Date(v).toLocaleDateString():'—';
  const button=(label,attrs='')=>`<button type="button" class="btn secondary" ${attrs}>${esc(label)}</button>`;
  const select=(name,label,items)=>`<label class="la-field">${esc(label)}<select name="${name}" required><option value="">Choose</option>${items.map(i=>`<option value="${esc(i.id)}">${esc(i.name)}</option>`).join('')}</select></label>`;
  const panel=(title,html)=>`<section class="student-panel training-panel la-panel"><h3>${esc(title)}</h3>${html}</section>`;
  const empty=t=>`<p class="student-empty-note">${esc(t)}</p>`;
  const list=(items,fn,none)=>items.length?items.map(fn).join(''):empty(none);
  const row=(title,sub,action='')=>`<article class="la-row"><div><b>${esc(title)}</b><small>${esc(sub)}</small></div>${action}</article>`;
  const form=(type,html,label,id='')=>`<form class="la-form" data-la-form="${type}" data-id="${esc(id)}">${html}<button class="btn" type="submit">${esc(label)}</button><p class="la-message" role="status"></p></form>`;
  const courseName=id=>catalog.courses.find(c=>c.id===id)?.name||id;
  const featureNames={courses:'My courses',schedule:'Schedule and attendance',assignments:'Assignments',tests:'Tests',discussions:'Learner discussions',ai:'AI tutor',applications:'Career applications',certificates:'Certificates',billing:'Invoices and payments'};
  const canPlan=user.isOwnerAdmin||user.permissions.includes('courses.manage');
  function shell(){
    element.innerHTML=`<div class="la-intro"><div><span class="student-eyebrow">ADMINISTRATION</span><h2>Student access dashboard</h2>
      <p>Review registrations, verify purchases and control each learner’s portal.</p></div>${canPlan?button('Subscription plans','data-la-plans'):''}</div>
      <div class="la-stats"></div><div class="la-layout"><aside class="la-directory"><h3>Students</h3>
      <label class="la-field">Search<input data-la-search placeholder="Name or email" value="${esc(query)}"></label>
      <label class="la-field">Purchase filter<select data-la-filter>${['All','Paid','Subscription','No paid invoice'].map(x=>`<option ${filter===x?'selected':''}>${x}</option>`).join('')}</select></label>
      <div data-la-list></div></aside><main class="la-detail" data-la-detail></main></div>`;
    directory();showDetail();
  }
  function directory(){
    const stats=element.querySelector('.la-stats');
    stats.innerHTML=[['Registered students',students.length],['Students with paid invoices',students.filter(s=>s.paidInvoices>0).length],
      ['Active subscriptions',students.reduce((n,s)=>n+s.activeSubscriptions,0)]].map(([k,v])=>`<article class="student-stat"><span>${esc(k)}</span><b>${v}</b></article>`).join('');
    const items=students.filter(s=>(s.name+' '+s.email).toLowerCase().includes(query.toLowerCase())&&
      (filter==='All'||filter==='Paid'&&s.paidInvoices>0||filter==='Subscription'&&s.activeSubscriptions>0||filter==='No paid invoice'&&!s.paidInvoices));
    element.querySelector('[data-la-list]').innerHTML=list(items,s=>`<button type="button" class="la-student ${s.id===selected?'selected':''}" data-la-student="${esc(s.id)}">
      <span class="la-avatar">${esc(s.name[0]||'S')}</span><span><b>${esc(s.name)}</b><small>${esc(s.email)}</small>
      <small>${s.accessibleCourses} ${s.accessibleCourses===1?'course':'courses'} · ${s.paidInvoices} paid invoices</small></span></button>`,'No matching students.');
  }
  function showDetail(){
    const target=element.querySelector('[data-la-detail]');
    if(!detail){target.innerHTML=empty(selected?'Loading student…':'Select a student to review access.');return}
    const d=detail,s=d.student,paid=d.invoices.filter(i=>i.status==='Paid'&&i.paymentStatus==='Paid'&&(i.courseId||i.planId)&&
      !d.grants.some(g=>g.invoiceId===i.id)&&!d.subscriptions.some(p=>p.invoiceId===i.id));
    let body='';
    if(tab==='Access'){
      body=panel('Course access',list(d.effective,id=>row(courseName(id),'Access active',d.canManage?button('Revoke',`data-la-revoke="${esc(id)}"`):''),'No courses currently accessible.'))+
        (d.blocked.length?panel('Revoked course access',list(d.blocked,id=>row(courseName(id),'Access blocked',d.canManage?button('Restore',`data-la-restore="${esc(id)}"`):''),'') ):'')+
        (d.canManage&&d.batches.some(b=>d.effective.includes(b.courseId))?panel('Assign a batch',form('batch',select('batchId','Available batch',
          d.batches.filter(b=>d.effective.includes(b.courseId)).map(b=>({id:b.id,name:b.name+' · '+courseName(b.courseId)}))),'Assign batch')):'')+
        panel('Subscriptions',list(d.subscriptions,p=>row(p.name,p.status+' · '+date(p.startsAt)+' – '+date(p.endsAt)+' · '+
          (catalog.plans.find(x=>x.id===p.planId)?.courseIds||[]).map(courseName).join(', '),
          d.canManage&&p.status==='Active'?button('Revoke',`data-la-revoke-sub="${esc(p.id)}"`):''),'No subscriptions.'))+
        (d.canManage?panel('Activate a paid purchase',paid.length?form('grant-paid',select('invoiceId','Verified paid invoice',paid.map(i=>({id:i.id,name:i.number+' · '+i.description+' · '+money(i.amountMinor,i.currency)}))),'Activate access'):empty('No unused linked paid invoices. Issue or verify an invoice in Purchases.')):'')+
        (d.canManage?panel('Complimentary course access',form('grant-free',select('courseId','Course',catalog.courses)+
          '<label class="la-field">Reason<textarea name="notes" required maxlength="4000"></textarea></label><label><input type="checkbox" name="confirm" required> I approve complimentary access without payment</label>','Grant complimentary access')):'')+
        panel('Grant history',list(d.grants,g=>row(g.course,g.source+' · '+g.status+(g.notes?' · '+g.notes:'')),'No grants recorded.')+
          (d.grants.some(g=>g.source==='Legacy')?'<p class="student-empty-note">Legacy access was carried forward from existing enrollments and may need payment review.</p>':''));
    }
    if(tab==='Purchases'){
      const items=[...catalog.courses.filter(c=>c.feeMinor>0).map(c=>({id:'course:'+c.id,name:c.name+' · '+money(c.feeMinor,c.currency)})),
        ...catalog.plans.filter(p=>p.active).map(p=>({id:'plan:'+p.id,name:p.name+' · '+money(p.feeMinor,p.currency)}))];
      const matching=i=>[...catalog.courses.filter(c=>c.feeMinor===i.amountMinor&&c.currency===i.currency).map(c=>({id:'course:'+c.id,name:c.name})),
        ...catalog.plans.filter(p=>p.feeMinor===i.amountMinor&&p.currency===i.currency).map(p=>({id:'plan:'+p.id,name:p.name}))];
      body=panel('Invoices and payments',list(d.invoices,i=>`<article class="la-row"><div><b>${esc(i.number)}</b><small>${esc(i.description)} · ${esc(money(i.amountMinor,i.currency))}</small>
        <small>Invoice: ${esc(i.status)} · Payment: ${esc(i.paymentStatus||'Unlinked')}</small></div></article>
        ${d.canBill&&i.status==='Issued'&&i.paymentStatus==='Pending'&&i.paymentMethod==='manual'&&(i.courseId||i.planId)?form('record-payment',
          '<label class="la-field">Verified bank or receipt reference<input name="reference" required minlength="3" maxlength="180"></label><label><input type="checkbox" required> I verified the offline payment</label>','Record payment',i.id):''}
        ${d.canBill&&!i.courseId&&!i.planId&&matching(i).length?form('link-invoice',select('item','Link existing invoice to purchase',matching(i)),'Link purchase',i.id):''}`,'No invoices.'))+
        (d.canBill?panel('Issue a course or subscription invoice',form('invoice',select('item','Purchase',items),'Issue invoice')):'')+
        panel('Registration requests',list(d.applications,a=>row(a.courseName||'Course enquiry',a.reference+' · '+a.status+' · '+date(a.createdAt)),'No registration requests.'));
    }
    if(tab==='Visibility'){
      const checks=catalog.features.map(k=>`<label class="la-check"><input type="checkbox" name="${esc(k)}" ${d.features[k]?'checked':''} ${d.canManage?'':'disabled'}> ${esc(featureNames[k]||k)}</label>`).join('');
      body=panel('Student portal sections',d.canManage?form('features',checks,'Save visibility'):checks);
    }
    if(tab==='Profile'){
      const personal=s.profile?.personal||{};
      const fields=Object.entries(personal).filter(([,v])=>v!=null&&v!=='').map(([k,v])=>row(k.replace(/([A-Z])/g,' $1'),String(v))).join('');
      body=panel('Personal information',fields||empty('No additional personal details.'))+
        panel('Education and experience',list(d.profileItems,i=>row(i.section,Object.entries(i.data).map(([k,v])=>k+': '+String(v)).join(' · ')),'No profile records.'))+
        panel('Resumes',list(d.resumes,r=>`<p><a href="/api/v1/files/${encodeURIComponent(r.id)}">${esc(r.name)}</a></p>`,'No resumes uploaded.'));
    }
    target.innerHTML=`<header class="la-person"><span class="la-avatar">${esc(s.name[0]||'S')}</span><div><h2>${esc(s.name)}</h2><p>${esc(s.email)} · ${esc(s.phone||'No phone')}</p>
      <small>${esc(s.status)} · ${esc(s.qualification||'Qualification not provided')} · ${esc(s.city||'')}</small></div></header>
      <nav class="la-tabs">${['Profile','Access','Purchases','Visibility'].map(t=>button(t,`data-la-tab="${t}" aria-current="${tab===t?'page':'false'}"`)).join('')}</nav>${body}`;
  }
  async function load(id=selected){
    const n=++serial;selected=id;detail=null;
    if(element.querySelector('[data-la-list]')){directory();showDetail()}
    const [a,c]=await Promise.all([get(base+'/students'),get(base+'/catalog')]);if(n!==serial)return;
    students=a.items;catalog=c;if(!students.some(s=>s.id===selected))selected=students[0]?.id||'';
    detail=selected?await get(base+'/students/'+encodeURIComponent(selected)):null;if(n!==serial)return;
    if(!element.querySelector('[data-la-list]'))shell();else{directory();showDetail()}
  }
  function plans(){
    const target=element.querySelector('[data-la-detail]');
    target.innerHTML=panel('Subscription plans',list(catalog.plans,p=>row(p.name,money(p.feeMinor,p.currency)+' · '+p.durationDays+' days · '+p.courseIds.map(courseName).join(', ')),'No plans created.'))+
      (canPlan?panel('Create subscription plan',form('plan',
        '<label class="la-field">Plan name<input name="name" required minlength="2" maxlength="120"></label><label class="la-field">Fee in INR<input name="fee" type="number" required min="1" step="0.01"></label><label class="la-field">Duration in days<input name="durationDays" type="number" min="1" max="3650" required></label>'+
        '<b>Included courses</b>'+catalog.courses.map(c=>`<label class="la-check"><input type="checkbox" name="courseIds" value="${esc(c.id)}"> ${esc(c.name)}</label>`).join(''),'Create plan')):'')+button('Back to student','data-la-back');
  }
  element.addEventListener('input',e=>{if(e.target.matches('[data-la-search]')){query=e.target.value;directory()}},{signal:controller.signal});
  element.addEventListener('change',e=>{if(e.target.matches('[data-la-filter]')){filter=e.target.value;directory()}},{signal:controller.signal});
  element.addEventListener('click',async e=>{
    const b=e.target.closest('button');if(!b)return;
    try{
      if(b.dataset.laStudent){tab='Access';await load(b.dataset.laStudent)}
      if(b.dataset.laTab){tab=b.dataset.laTab;showDetail()}
      if(b.hasAttribute('data-la-plans'))plans();
      if(b.hasAttribute('data-la-back'))showDetail();
      if(b.dataset.laRevoke&&confirm('Revoke access to this course, including subscription access?')){
        await put(base+'/students/'+selected+'/courses/'+encodeURIComponent(b.dataset.laRevoke),{action:'revoke'});await load();
      }
      if(b.dataset.laRestore&&confirm('Restore access using the current grant or paid subscription?')){
        await put(base+'/students/'+selected+'/courses/'+encodeURIComponent(b.dataset.laRestore),{action:'restore'});await load();
      }
      if(b.dataset.laRevokeSub&&confirm('Revoke this subscription?')){
        await put(base+'/students/'+selected+'/subscriptions/'+encodeURIComponent(b.dataset.laRevokeSub),{});await load();
      }
    }catch(err){alert(err.message)}
  },{signal:controller.signal});
  element.addEventListener('submit',async e=>{
    const f=e.target.closest('[data-la-form]');if(!f)return;e.preventDefault();e.stopPropagation();
    const data=new FormData(f),d=Object.fromEntries(data),type=f.dataset.laForm,path=base+'/students/'+encodeURIComponent(selected);
    const msg=f.querySelector('.la-message'),submit=f.querySelector('button[type=submit]');submit.disabled=true;
    try{
      if(type==='grant-paid')await post(path+'/grants',{invoiceId:d.invoiceId});
      if(type==='grant-free')await post(path+'/grants',{courseId:d.courseId,notes:d.notes,complimentary:true});
      if(type==='batch')await post(path+'/batches',{batchId:d.batchId});
      if(type==='invoice'){const [kind,id]=d.item.split(':');await post(path+'/invoices',{[kind==='course'?'courseId':'planId']:id})}
      if(type==='record-payment')await post(path+'/invoices/'+encodeURIComponent(f.dataset.id)+'/record-payment',{reference:d.reference});
      if(type==='link-invoice'){const [kind,id]=d.item.split(':');await put(path+'/invoices/'+encodeURIComponent(f.dataset.id)+'/item',{[kind==='course'?'courseId':'planId']:id})}
      if(type==='features')await put(path+'/features',{features:Object.fromEntries(catalog.features.map(k=>[k,data.has(k)]))});
      if(type==='plan'){await post(base+'/plans',{name:d.name,feeMinor:Math.round(Number(d.fee)*100),durationDays:Number(d.durationDays),courseIds:data.getAll('courseIds')});await load();plans();return}
      await load();const notice=element.querySelector('[data-la-detail]');notice.insertAdjacentHTML('afterbegin','<p class="la-success" role="status">Changes saved.</p>');
    }catch(err){msg.textContent=err.message}finally{submit.disabled=false}
  },{signal:controller.signal});
  element.innerHTML=empty('Loading student access…');
  load().catch(err=>{element.innerHTML=empty(err.message)});
  return {clear(){serial++;controller.abort()}};
};
