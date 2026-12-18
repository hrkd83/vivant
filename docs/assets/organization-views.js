// Share the workflow's status, evidence and meeting links between the three views.
(() => {
 const staff={
   pr:[
    {name:'森川',role:'調査',step:0,task:'原典3件を収集'},
    {name:'水野',role:'部門長',step:1,task:'候補3件を選定'},
    {name:'真田',role:'品質管理',step:2,task:'NEC原稿を保留'}
   ],
   sec:[
    {name:'戸田',role:'監視',step:0,task:'通知6件を確認'},
    {name:'高瀬',role:'部門長',step:2,task:'影響を確認中'},
    {name:'新井',role:'分析',step:1,task:'3案件に集約'}
   ]
 };
 function employee(team,seat,mode) {
   const roster=staff[team.id];
   const {name,role,step,task}=roster[seat];
   const [stage,status,,summary,caseId=team.target]=team.steps[step];
   const b=document.createElement('button');
   b.dataset.person=team.id+'-'+seat;
   b.setAttribute('aria-label',team.title+' '+role+' '+name+'、'+stage+'、'+status+'の詳細');
   const label='<b>'+name+'</b><span>'+role+'</span>';
   if(mode==='org'){
     b.className=seat===1?'person lead':'person';
     b.innerHTML=officeScene(team.id,seat)+'<div>'+label+'<small>'+task+'</small></div>';
   }else{
     b.className='seat';
     b.style.setProperty('--x',['18.8%','50%','81.2%'][seat]);
     b.style.setProperty('--y',seat===1?'.385':'.60');
     b.innerHTML='<span class="seat-hit" aria-hidden="true"></span><div class="seat-name">'+label+'<small>'+stage+'</small></div>';
   }
   b.onclick=()=>show(team.title+' ／ '+name+'　'+role,
     row('担当業務',team.subtitle)+row('担当工程',stage)+
     (seat===1?row('直属の担当AI',roster[0].name+'・'+roster[2].name):row('直属の部門長',roster[1].name))+
     '<div class="answer"><b>'+status+'</b><p>'+summary+'</p></div>'+gotoCase(caseId,team.action));
   return b;
 }
 function teamCard(team,mode) {
   const el=document.createElement('section');
   el.className='team '+team.id;
   el.innerHTML='<div class="between"><h3>'+icon(team.mark)+team.title+'</h3><a class="action" href="morning-brief.html#'+team.target+'">'+team.action+icon('next')+'</a></div>';
   if(mode==='org'){
     const tree=document.createElement('div');tree.className='tree';
     for(const seat of [1,0,2])tree.append(employee(team,seat,mode));
     el.append(tree);
   }else{
     const room=document.createElement('div');room.className='room';
     room.innerHTML=officeScene(team.id)+'<div class="seats"></div>';
     for(const seat of [0,1,2])room.lastElementChild.append(employee(team,seat,mode));
     el.append(room);
   }
   return el;
 }
 for(const mode of ['org','office']){
   const grid=document.createElement('div');grid.className='group-grid';
   for(const team of departments)grid.append(teamCard(team,mode));
   $('view-'+mode).append(grid);
 }
 $('view-org').insertAdjacentHTML('beforeend','<div class="ledger"><span>AI社員 6名　／　部門長 2名・担当 4名</span><em>原稿承認と調査担当の決定は人が行います</em></div>');
 $('view-office').insertAdjacentHTML('beforeend','<div class="ledger"><span>社員を選ぶと担当案件が開きます。点線は連携のデモです。</span><button id="motion" type="button">動きを止める</button></div>');
 const reduced=matchMedia('(prefers-reduced-motion: reduce)');
 function setMotion(paused){
   $('view-office').classList.toggle('paused',paused);
   $('motion').hidden=reduced.matches;
   $('motion').textContent=paused?'動きを再生':'動きを止める';
 }
 setMotion(reduced.matches);
 reduced.addEventListener('change',()=>setMotion(reduced.matches));
 $('motion').onclick=()=>setMotion(!$('view-office').classList.contains('paused'));
 const controls=Array.from($('viewSwitch').querySelectorAll('button'));
 function renderView(){
   const selected=controls.find(b=>location.hash==='#'+b.dataset.view)||controls[0];
   for(const b of controls){
     b.setAttribute('aria-pressed',String(b===selected));
     $(b.getAttribute('aria-controls')).hidden=b!==selected;
   }
 }
 for(const b of controls)b.onclick=()=>{location.hash=b.dataset.view;renderView()};
 window.addEventListener('hashchange',renderView);
 renderView();
})();
