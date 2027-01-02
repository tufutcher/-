import {isDrawclubAdmin} from "../api/admin_security.js";
import {getChallengeXpForDate,getReflectionDates,DEFAULT_CHALLENGE_XP} from "./xp_rules.js";
import {clone,dateRange,blankItem,hasActivity,setActivity,rangeCells,itemKey,downloadDraft,cellText,parseGridPaste} from "../api/weekly_workspace.js";
import {dayKey,dailyReport,dailyPayload,loadDailyWorkspace,loadNoteReflectionDays,commitDailyWorkspace,readDailyDraft,writeDailyDraft,clearDailyDraft,listOldWeeklyDrafts,listDailyDrafts} from "../api/daily_activity.js";
import {annualDay,annualWeek,addAnnualDays} from "./annual_recap_data.js";
import {memberInitial,sortMembers,indexLetters,allowsIndexKey} from "./member_index.js";

const esc=v=>String(v??"").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;").replaceAll("'","&#039;");
const toast=(message,type="error")=>window.showToast?.(message,type==="error"?"未完成":"完成",type);
const confirmAction=(title,message)=>window.showConfirm?.({title,message,confirmText:"确认",cancelText:"取消"})??Promise.resolve(window.confirm(message));
const shortDay=d=>d.slice(5);
const weekdays=["日","一","二","三","四","五","六"];
const weekDay=d=>weekdays[new Date(d+"T00:00:00Z").getUTCDay()];

export function currentRange(mode="week",today=annualDay(new Date())){
  if(mode==="month"){const start=today.slice(0,7)+"-01",d=new Date(start+"T00:00:00Z");d.setUTCMonth(d.getUTCMonth()+1);return [start,addAnnualDays(d.toISOString().slice(0,10),-1)]}
  const start=annualWeek(today);return [start,addAnnualDays(start,6)];
}
export function shiftedRange(start,end,mode,step){
  if(mode==="month"){
    const d=new Date(start+"T00:00:00Z");d.setUTCDate(1);d.setUTCMonth(d.getUTCMonth()+step);
    return currentRange("month",d.toISOString().slice(0,10));
  }
  const n=mode==="week"?7:dateRange(start,end).length;
  return [addAnnualDays(start,n*step),addAnnualDays(end,n*step)];
}
export async function openDailyWorkspace(host,start,end,mode="week"){
  if(!isDrawclubAdmin())return toast("需要管理员权限");
  if(!start||!end)[start,end]=currentRange(mode);
  if(!dateRange(start,end).length)return toast("请选择有效日期范围（最长366天）");
  host.dailyCleanup?.();
  const sb=window.__sb,userId=window.state?.user?.id||"";
  if(!userId)return toast("请重新登录");
  const reportId=dayKey(start,end),loadId=crypto.randomUUID();host.dataset.dailyLoad=loadId;
  host.innerHTML='<div class="dc-pagehead"><h2>创作数据录入</h2></div><p data-loading>正在读取 '+esc(start)+' — '+esc(end)+'…</p>';
  let snapshot,noteRows=[],noteError="";
  try{[snapshot,noteRows]=await Promise.all([loadDailyWorkspace(sb,start,end),loadNoteReflectionDays(sb,start,end).catch(e=>{noteError=e.message;return []})])}catch(e){if(host.dataset.dailyLoad===loadId&&host.querySelector("[data-loading]"))host.querySelector("[data-loading]").textContent=e.message;return}
  if(!host.isConnected||host.dataset.dailyLoad!==loadId||!host.querySelector("[data-loading]"))return;
  let report=dailyReport(snapshot),version=snapshot.version,baseRows=snapshot.rows,pending=null,dirty=false,busy=false,anchor=null,undo=[],view=innerWidth<700||dateRange(start,end).length>31?"member":"table",query="",selected="",conflict=false;
  const saved=readDailyDraft(userId,start,end);
  if(saved){report=clone(saved.report);version=saved.version;baseRows=saved.baseRows||snapshot.rows;pending=saved.pending||null;dirty=true;conflict=version!==snapshot.version&&!pending}
  function addRoster(){
    // Only actual members appear in the editable grid. Preserve older orphan records in statistics separately.
    const existing=new Map((report.weekly_report_items||[]).map(i=>[i.member_id,i]));
    report.weekly_report_items=(snapshot.members||[]).map((m,i)=>({...blankItem(m,i),...(existing.get(m.id)||{}),display_name:m.display_name}));
  }
  addRoster();
  const period=()=>dateRange(report.start_date,report.end_date);
  const getItems=()=>report.weekly_report_items;
  const accountName=item=>(window.state?.profiles||[]).filter(p=>p.member_id===item.member_id).map(p=>p.username).filter(n=>n!==item.display_name).join(" / ");
  const aliasMarkup=item=>accountName(item)?'<small class="identity-alias">'+esc(accountName(item))+'</small>':'';
  const filtered=()=>sortMembers(getItems().filter(item=>(String(item.display_name||"")+" "+accountName(item)).toLowerCase().includes(query.toLowerCase())));
  const byKey=key=>getItems().find(i=>itemKey(i)===key);
  const stateData=()=>({report,version,baseRows,pending});
  function persist(){dirty=true;const ok=writeDailyDraft(userId,start,end,stateData());status(ok?(pending?"本机草稿已保存 · 待确认提交":"本机草稿已保存"):"浏览器存储不可用，请立即导出草稿",!ok);return ok}
  function status(text,warning=false){const e=host.querySelector("[data-status]");if(e){e.textContent=text;e.classList.toggle("dc-warning",warning)}}
  function recordUndo(){undo.push(clone(report));if(undo.length>30)undo.shift()}
  function canEdit(){return !busy&&!pending&&!conflict}
  function mutate(fn){if(!canEdit())return;recordUndo();fn();persist();renderGrid();host.tabIndex=-1;host.focus({preventScroll:true})}
  function undoLast(){if(!canEdit()||!undo.length)return;report=undo.pop();anchor=null;persist();renderGrid()}
  const autoNotes=new Set(noteRows.filter(r=>r.member_id).map(r=>r.member_id+"|"+r.day));
  const autoReflect=(item,day)=>autoNotes.has(item.member_id+"|"+day);
  function summary(item){const p=new Set(period()),draw=(item.checkin_dates||[]).filter(d=>p.has(d)).length,reflect=[...p].filter(d=>autoReflect(item,d)||hasActivity(item,d,"reflect")).length,challenge=(item.challenge_dates||[]).filter(d=>p.has(d));
    return {draw,reflect,challenge:challenge.length,xp:draw*10+reflect*10+challenge.reduce((sum,d)=>sum+getChallengeXpForDate(item,d,report),0)}}
  let websiteDays=new Set();
  function dateCell(item,date){
    const key=esc(itemKey(item)),d=esc(date),draw=hasActivity(item,date,"draw"),ref=hasActivity(item,date,"reflect"),ch=hasActivity(item,date,"challenge");
    const real=websiteDays.has(item.member_id+"|"+date),auto=autoReflect(item,date);
    return '<div class="dc-day'+(real?' dc-website':'')+'" title="'+(real?'网站已有正式打卡':'')+'"><button type="button" data-cell="'+key+'" data-date="'+d+'" data-kind="draw" aria-pressed="'+draw+'" class="dc-draw '+(draw?'on':'')+'" title="'+d+' 绘画打卡"><span>'+shortDay(date)+'</span><b>'+(draw?'✓':'·')+'</b></button><div class="dc-subcell"><button type="button" data-cell="'+key+'" data-date="'+d+'" data-kind="reflect" aria-pressed="'+ref+'" class="dc-ref '+(ref||auto?'on':'')+(auto?' dc-auto-ref':'')+'" title="'+d+(auto?' 网站感想已自动计分；点击仅切换管理员手动记录':' 有效反思')+'">'+(auto?(ref?'反+':'网反'):'反')+'</button><button type="button" data-cell="'+key+'" data-date="'+d+'" data-kind="challenge" aria-pressed="'+ch+'" class="dc-ch '+(ch?'on':'')+'" title="'+d+' 主题挑战">挑</button></div>'+(ch?'<label class="dc-xp-edit">+<input type="number" min="0" max="1000" step="1" data-points="'+key+'" data-date="'+d+'" value="'+getChallengeXpForDate(item,date,report)+'" aria-label="'+d+' 挑战经验值"></label>':'')+'</div>';
  }
  function renderGrid(){
    const root=host.querySelector("[data-grid]");if(!root)return;
    websiteDays=new Set((snapshot.website_days||[]).map(x=>x.member_id+"|"+x.day));
    const rows=filtered(),days=period(),prev=root.querySelector(".dc-grid-scroll"),scrollLeft=prev?.scrollLeft||0,scrollTop=prev?.scrollTop||0;
    const activeLetters=new Set(rows.map(i=>memberInitial(i.display_name)));
    const index=host.querySelector("[data-index]");
    index.innerHTML=indexLetters.map(l=>'<button type="button" data-letter="'+l+'" '+(!activeLetters.has(l)?'disabled':'')+'>'+l+'</button>').join("");
    const totals=rows.reduce((a,i)=>{const s=summary(i);return {draw:a.draw+s.draw,reflect:a.reflect+s.reflect,challenge:a.challenge+s.challenge,xp:a.xp+s.xp}},{draw:0,reflect:0,challenge:0,xp:0});
    const importButton=host.querySelector("[data-import-web]");
    if(importButton)importButton.textContent="合并网站打卡 ("+(snapshot.website_days||[]).filter(d=>getItems().some(i=>i.member_id===d.member_id&&!hasActivity(i,d.day,"draw"))).length+")";
    host.querySelector("[data-totals]").textContent=rows.length+" 人 · 打卡 "+totals.draw+" · 反思 "+totals.reflect+" · 挑战 "+totals.challenge+" · "+totals.xp+" XP";
    if(view==="table"){
      root.innerHTML='<div class="dc-grid-scroll"><table class="dc-grid"><thead><tr><th class="dc-sticky">成员</th>'+days.map(d=>'<th><span>'+shortDay(d)+'</span><small>周'+weekDay(d)+'</small></th>').join("")+'<th>打卡 / 反思 / 挑战</th><th>XP</th></tr></thead><tbody>'+rows.map(item=>{const s=summary(item);return '<tr class="'+(s.draw||s.reflect||s.challenge?'':'dc-inactive')+'" data-initial="'+memberInitial(item.display_name)+'"><th class="dc-sticky"><button class="dc-member-link" data-person="'+esc(itemKey(item))+'"><small class="dc-initial">'+memberInitial(item.display_name)+'</small>'+esc(item.display_name)+aliasMarkup(item)+'</button></th>'+days.map(d=>'<td>'+dateCell(item,d)+'</td>').join("")+'<td class="dc-count">'+s.draw+' / '+s.reflect+' / '+s.challenge+'</td><td class="dc-xp-total">'+s.xp+'</td></tr>'}).join("")+'</tbody></table></div>';
      const box=root.querySelector(".dc-grid-scroll");box.scrollLeft=scrollLeft;box.scrollTop=scrollTop;
    }else{
      if(!rows.some(i=>itemKey(i)===selected))selected=rows[0]?itemKey(rows[0]):"";
      const item=byKey(selected),s=item?summary(item):null;
      root.innerHTML='<div class="dc-person-head '+(s&&!s.draw&&!s.reflect&&!s.challenge?'dc-person-inactive':'')+'"><label>成员 <select data-person-select>'+rows.map(i=>'<option value="'+esc(itemKey(i))+'" '+(itemKey(i)===selected?'selected':'')+'>'+esc(i.display_name+(accountName(i)?' · '+accountName(i):''))+'</option>').join("")+'</select></label>'+(s?'<strong>'+s.xp+' XP · '+s.draw+' 打卡 / '+s.reflect+' 反思 / '+s.challenge+' 挑战</strong>':'')+'</div><div class="dc-person-days">'+(item?days.map(d=>dateCell(item,d)).join(""):"暂无成员")+'</div>';
    }
    if(!days.length)root.innerHTML='<p class="dc-empty">日期范围无效或超过366天。</p>';
    host.querySelector("[data-undo]").disabled=!undo.length||!canEdit();
    host.querySelector("[data-save]").disabled=busy||conflict;
    for(const el of host.querySelectorAll("[data-cell],[data-points],[data-import-web],[data-apply-paste]"))el.disabled=!canEdit();
    host.querySelector("[data-save]").textContent=busy?"提交中…":pending?"重试同一次提交":"保存全部";
    host.querySelector("[data-view]").textContent=view==="table"?"成员视图":"表格视图";
    for(const el of host.querySelectorAll("[data-period],[data-date-step],[data-range-apply],[data-draft-jump]"))el.disabled=busy;
  }
  async function navigate(a,b,nextMode){
    if(busy)return;
    if(!dateRange(a,b).length)return toast("日期范围无效，最长366天");
    if(dirty&&!persist()){if(!await confirmAction("草稿未写入本机","请先导出草稿。仍然切换日期？"))return}
    openDailyWorkspace(host,a,b,nextMode);
  }
  function jumpInitial(letter){
    const row=filtered().find(i=>memberInitial(i.display_name)===letter);if(!row)return;
    anchor=null;
    if(view==="member"){selected=itemKey(row);renderGrid()}
    else{
      const box=host.querySelector(".dc-grid-scroll"),tr=[...host.querySelectorAll("tr[data-initial]")].find(t=>t.dataset.initial===letter);
      if(box&&tr)box.scrollTop+=tr.getBoundingClientRect().top-box.getBoundingClientRect().top-(box.querySelector("thead")?.getBoundingClientRect().height||0);
    }
    host.tabIndex=-1;host.focus({preventScroll:true});
  }
  function render(){
    const oldDrafts=listOldWeeklyDrafts(userId),otherDrafts=listDailyDrafts(userId).filter(d=>d.report.id!==reportId);
    const legacyCount=(snapshot.rows||[]).filter(r=>!r.member_id&&(r.draw||r.reflect||r.challenge_xp!==null)).length;
    host.innerHTML='<div class="dc-pagehead"><div><h2>创作数据录入</h2><p>同一成员同一天只有一份活动记录</p></div></div>'+
      '<div class="dc-period-toolbar"><div class="dc-period-tabs"><button data-period="week" class="'+(mode==="week"?'active':'')+'">本周</button><button data-period="month" class="'+(mode==="month"?'active':'')+'">本月</button><button data-period="custom" class="'+(mode==="custom"?'active':'')+'">自定义</button></div><div class="dc-period-dates"><button data-date-step="-1" aria-label="上一时间段">‹</button><strong>'+esc(start)+' — '+esc(end)+'</strong><button data-date-step="1" aria-label="下一时间段">›</button></div></div>'+
      '<div class="dc-new-report" data-custom '+(mode==="custom"?'':'hidden')+'><label>开始 <input type="date" data-start value="'+esc(start)+'"></label><label>结束 <input type="date" data-end value="'+esc(end)+'"></label><button data-range-apply>读取日期范围</button></div>'+
      (otherDrafts.length?'<div class="dc-draft-list"><label>其他本机草稿 <select data-draft-select>'+otherDrafts.map(d=>'<option value="'+esc(d.report.start_date+'|'+d.report.end_date)+'">'+esc(d.report.start_date)+' — '+esc(d.report.end_date)+'</option>').join("")+'</select></label><button data-draft-jump>继续草稿</button></div>':'')+
      (oldDrafts.length?'<p class="dc-help dc-warning">发现 '+oldDrafts.length+' 份旧周报本机草稿，未自动迁移未提交的编辑。<button data-old-export>导出旧草稿</button> 可在历史海报档案查看，再将需要的日期复制到这里。</p>':'')+
      (legacyCount?'<p class="dc-help">本期另有 '+legacyCount+' 条未绑定名册的历史日期记录，仍保留在统计中，暂不在录入表中编辑。</p>':'')+
      '<div class="dc-toolbar"><input type="search" data-search placeholder="搜索成员" value="'+esc(query)+'"><button data-view>成员视图</button><button data-import-web>合并网站打卡</button><button data-paste>粘贴表格 / 复制数据</button><button data-undo>撤销 ⌘Z</button><button data-export>导出草稿</button><button data-reload>放弃草稿 / 刷新</button></div><div class="dc-alpha-index" data-index aria-label="成员首字母索引"></div><p class="dc-help">点击日期、反、挑分别切换；Shift 连选，英文键 A–Z 跳转姓名首字母。灰色行仍可录入，带描边为网站已有正式打卡；网反＝网站感想自动计分，反+＝同时有手动记录（只算一次）。</p>'+(noteError?'<p class="dc-help dc-warning">'+esc(noteError)+'，本站反思暂不显示。</p>':'')+'<div class="dc-import" data-import hidden><p>首行：成员 + 日期列（YYYY-MM-DD）。使用 D（打卡）、R（反思）、C:5（挑战），组合 D+R+C:5；- 清空本格，空白保留。须与现有成员名称完全匹配。</p><button data-copy-template>复制当前表格</button><textarea data-paste-input rows="5" placeholder="在这里粘贴 Excel / 腾讯文档的制表符表格"></textarea><button data-apply-paste>检查并应用</button><button data-cancel-paste>取消</button></div><div data-totals class="dc-totals"></div><div data-grid></div><div class="dc-savebar"><span data-status role="status"></span><button class="dc-primary" data-save>保存全部</button></div>';
    host.querySelectorAll("[data-period]").forEach(btn=>btn.onclick=()=>{
      const type=btn.dataset.period;
      if(type==="custom"){host.querySelector("[data-custom]").hidden=false;return}
      const [a,b]=currentRange(type);navigate(a,b,type)
    });
    host.querySelectorAll("[data-date-step]").forEach(btn=>btn.onclick=()=>{const [a,b]=shiftedRange(start,end,mode,Number(btn.dataset.dateStep));navigate(a,b,mode)});
    host.querySelector("[data-range-apply]").onclick=()=>navigate(host.querySelector("[data-start]").value,host.querySelector("[data-end]").value,"custom");
    host.querySelector("[data-draft-jump]")?.addEventListener("click",()=>{const [a,b]=host.querySelector("[data-draft-select]").value.split("|");navigate(a,b,"custom")});
    host.querySelector("[data-old-export]")?.addEventListener("click",()=>downloadDraft(oldDrafts,"old-weekly-drafts.json"));
    host.querySelector("[data-index]").onclick=e=>{const btn=e.target.closest("[data-letter]");if(btn)jumpInitial(btn.dataset.letter)};
    renderGrid();
    status(conflict?"云端版本已变化，本机草稿已保留。导出草稿后刷新核对。":pending?"上次提交尚未收到确认，原样重试可防止重复提交。":dirty?"已恢复本机草稿":"云端数据已加载",conflict);
    host.querySelector("[data-search]").oninput=e=>{query=e.target.value;anchor=null;renderGrid()};
    host.querySelector("[data-view]").onclick=()=>{view=view==="table"?"member":"table";anchor=null;renderGrid()};
    host.querySelector("[data-undo]").onclick=undoLast;
    host.querySelector("[data-export]").onclick=()=>downloadDraft(stateData(),"daily-"+start+"-"+end+".json");
    host.querySelector("[data-reload]").onclick=async()=>{if(busy)return;if(!await confirmAction("重新读取云端？","将丢弃本机未提交草稿，请先导出备份。"))return;clearDailyDraft(userId,start,end);openDailyWorkspace(host,start,end,mode)};
    host.querySelector("[data-import-web]").onclick=async()=>{
      if(!canEdit())return;
      const additions=(snapshot.website_days||[]).filter(d=>getItems().some(i=>i.member_id===d.member_id&&!hasActivity(i,d.day,"draw")));
      if(!additions.length)return toast("没有未合并的网站正式打卡","success");
      if(!await confirmAction("合并网站打卡","补充 "+additions.length+" 条未勾选的绘画打卡，不会取消已有日期或修改其他活动。"))return;
      mutate(()=>{for(const d of additions)for(const i of getItems())if(i.member_id===d.member_id)setActivity(i,d.day,"draw",true)});
    };
    host.querySelector("[data-paste]").onclick=()=>{host.querySelector("[data-import]").hidden=false};
    host.querySelector("[data-cancel-paste]").onclick=()=>{host.querySelector("[data-import]").hidden=true};
    host.querySelector("[data-copy-template]").onclick=async()=>{
      const tsv=[["成员",...period()],...filtered().map(i=>[i.display_name,...period().map(d=>cellText(i,d,report))])].map(r=>r.join("\t")).join("\n");
      try{await navigator.clipboard.writeText(tsv);toast("已复制","success")}catch{host.querySelector("[data-paste-input]").value=tsv;toast("已填入文本框，请手动复制","success")}
    };
    host.querySelector("[data-apply-paste]").onclick=async()=>{
      if(!canEdit())return;
      try{const ops=parseGridPaste(host.querySelector("[data-paste-input]").value,getItems(),period());
        if(!ops.length)return toast("没有有效数据");
        if(!await confirmAction("应用粘贴数据？","将设置 "+ops.length+" 个日期格的三种活动。可以撤销。"))return;
        mutate(()=>{for(const op of ops){const item=byKey(op.key);for(const k of ["draw","reflect","challenge"])setActivity(item,op.date,k,op[k]);if(op.challenge){item.challenge_xp_overrides||={};if(op.xp===DEFAULT_CHALLENGE_XP)delete item.challenge_xp_overrides[op.date];else item.challenge_xp_overrides[op.date]=op.xp}}});
        host.querySelector("[data-import]").hidden=true;
      }catch(e){toast(e.message)}
    };
    host.querySelector("[data-grid]").onclick=e=>{
      const person=e.target.closest("[data-person]");if(person){selected=person.dataset.person;view="member";anchor=null;renderGrid();return}
      const button=e.target.closest("[data-cell]");if(!button||!canEdit())return;
      const target={key:button.dataset.cell,date:button.dataset.date,kind:button.dataset.kind};
      const item=byKey(target.key);if(!item)return;
      const keys=filtered().map(itemKey),useRange=e.shiftKey&&anchor&&anchor.kind===target.kind;
      const cells=useRange?rangeCells(anchor,target,keys,period()):[target];
      const on=useRange&&cells.length>1?anchor.on:!hasActivity(item,target.date,target.kind);
      mutate(()=>{for(const cell of cells)setActivity(byKey(cell.key),cell.date,cell.kind,on)});
      if(!useRange||cells.length===1)anchor={...target,on};
    };
    host.querySelector("[data-grid]").onchange=e=>{
      if(e.target.matches("[data-person-select]")){selected=e.target.value;anchor=null;renderGrid();return}
      if(!e.target.matches("[data-points]")||!canEdit())return;
      const input=e.target,item=byKey(input.dataset.points),date=input.dataset.date,n=Number(input.value);
      if(!item||!input.value.trim()||!Number.isInteger(n)||n<0||n>1000){toast("单次挑战 XP 必须是 0～1000 的整数");renderGrid();return}
      mutate(()=>{item.challenge_xp_overrides||={};if(n===DEFAULT_CHALLENGE_XP)delete item.challenge_xp_overrides[date];else item.challenge_xp_overrides[date]=n});
    };
    host.dailyCleanup?.();
    const keyboard=e=>{
      if(!host.isConnected||host.dataset.dailyLoad!==loadId||document.querySelector(".modal-bg,.ar-overlay"))return;
      if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==="z"&&!e.target?.closest?.("input,textarea,select,[contenteditable]")){e.preventDefault();undoLast();return}
      if(allowsIndexKey(e)){const letter=e.key.toUpperCase();if(filtered().some(i=>memberInitial(i.display_name)===letter)){e.preventDefault();jumpInitial(letter)}}
    };
    document.addEventListener("keydown",keyboard);host.dailyCleanup=()=>document.removeEventListener("keydown",keyboard);
    host.querySelector("[data-save]").onclick=save;
  }
  async function save(){
    if(busy||conflict)return;
    if(!period().length)return toast("日期范围不正确");
    if(!pending)pending=dailyPayload(report,version,baseRows);
    if(!pending.p_changes.length){pending=null;dirty=false;clearDailyDraft(userId,start,end);return status("没有需要保存的变更")}
    if(!persist()){pending=null;return toast("无法保存本机草稿；请先导出，再检查浏览器存储。")}
    busy=true;renderGrid();status("正在提交数据库事务…");
    try{
      const result=await commitDailyWorkspace(sb,pending);
      snapshot=result;report=dailyReport(result);version=result.version;baseRows=result.rows;pending=null;dirty=false;undo=[];anchor=null;conflict=false;
      clearDailyDraft(userId,start,end);addRoster();if(!host.isConnected||host.dataset.dailyLoad!==loadId)return;render();status("云端保存成功 · "+new Date().toLocaleTimeString());toast("全部数据保存成功","success");
    }catch(error){
      if(error.conflict){pending=null;conflict=true}else if(error.definite){pending=null}
      // Unknown network/validation errors retain the EXACT request, so retries are idempotent.
      persist();status(error.message,true);toast(error.message);
    }finally{busy=false;renderGrid()}
  }
  render();
}
