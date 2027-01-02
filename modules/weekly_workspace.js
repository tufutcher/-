import {isDrawclubAdmin, isDrawclubOwner, requireOwnerPassword} from "../api/admin_security.js";
import {getChallengeXpForDate, getReflectionDates, DEFAULT_CHALLENGE_XP} from "./xp_rules.js";
import {clone,dateRange,blankItem,hasActivity,setActivity,rangeCells,itemKey,hasData,savePayload,loadWeeklyWorkspace,commitWeeklyWorkspace,workspaceReport,readDraft,writeDraft,clearDraft,downloadDraft,cellText,parseGridPaste} from "../api/weekly_workspace.js";
import {findOrCreateMember,createWeeklyReport} from "../api/weekly_report.js";
import {annualDay,annualWeek,addAnnualDays} from "./annual_recap_data.js";

const esc=v=>String(v??"").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;").replaceAll("'","&#039;");
const toast=(message,type="error")=>window.showToast?.(message,type==="error"?"未完成":"完成",type);
const confirmAction=(title,message)=>window.showConfirm?.({title,message,confirmText:"确认",cancelText:"取消"})??Promise.resolve(window.confirm(message));
const shortDay=d=>d.slice(5);
const weekdays=["日","一","二","三","四","五","六"];
const weekDay=d=>weekdays[new Date(d+"T00:00:00Z").getUTCDay()];

export async function openWeeklyWorkspaceList(host){
  const sb=window.__sb;
  host.innerHTML='<div class="dc-pagehead"><div><h2>创作数据录入</h2><p>从已有报告继续统计，或建立新的日期区间。</p></div><button class="dc-primary" data-new>＋ 创建报告</button></div><div class="dc-new-report" hidden><label>开始 <input type="date" data-start></label><label>结束 <input type="date" data-end></label><button data-create>创建并录入</button><button data-cancel>取消</button></div><div data-list>正在读取…</div>';
  const list=host.querySelector("[data-list]"),form=host.querySelector(".dc-new-report");
  const today=annualDay(new Date()),start=annualWeek(today);
  form.querySelector("[data-start]").value=start;form.querySelector("[data-end]").value=addAnnualDays(start,6);
  host.querySelector("[data-new]").onclick=()=>{form.hidden=!form.hidden};
  form.querySelector("[data-cancel]").onclick=()=>{form.hidden=true};
  form.querySelector("[data-create]").onclick=async e=>{
    const a=form.querySelector("[data-start]").value,b=form.querySelector("[data-end]").value;
    if(!dateRange(a,b).length){toast("请选择有效日期范围（最长366天）");return}
    const overlaps=reports.filter(r=>r.start_date<=b&&r.end_date>=a);
    if(overlaps.length&&!await confirmAction("日期重叠","新报告与已有 "+overlaps.length+" 份报告重叠。请优先继续已有报告；是否仍需创建？"))return;
    e.target.disabled=true;
    try{
      const result=await createWeeklyReport(sb,{title:"创作记录 "+a+" 至 "+b,start_date:a,end_date:b,challenge_xp:5});
      if(result.error||!result.data)throw new Error(result.error?.message||"创建失败");
      await openWeeklyWorkspace(host,result.data.id);
    }catch(error){toast(error.message);e.target.disabled=false}
  };
  let reports=[];
  try{
    // This view deliberately does not load every historical member record.
    for(let offset=0;;offset+=500){
      const {data,error}=await sb.from("weekly_reports").select("id,title,start_date,end_date").order("start_date",{ascending:false}).order("id").range(offset,offset+499);
      if(error)throw new Error(error.message);reports.push(...(data||[]));if((data||[]).length<500)break;
    }
    const userId=window.state?.user?.id||"";
    list.innerHTML=reports.map(r=>'<div class="dc-report-row"><div><strong>'+esc(r.title)+'</strong><small>'+esc(r.start_date)+' — '+esc(r.end_date)+(readDraft(userId,r.id)?" · 本机草稿":"")+'</small></div><button data-report="'+esc(r.id)+'">继续录入</button></div>').join("")||'<p class="dc-empty">尚无报告。创建一份开始统计。</p>';
    list.onclick=e=>{const btn=e.target.closest("[data-report]");if(btn)openWeeklyWorkspace(host,btn.dataset.report)};
  }catch(error){list.textContent="读取失败："+error.message}
}

export async function openWeeklyWorkspace(host,reportId){
  if(!isDrawclubAdmin())return toast("需要管理员权限");
  const sb=window.__sb,userId=window.state?.user?.id||"";
  if(!userId)return toast("请重新登录");
  host.innerHTML='<div class="dc-pagehead"><h2>数据录入</h2><button data-back>返回列表</button></div><p data-loading>正在加载完整报告…</p>';
  host.querySelector("[data-back]").onclick=()=>openWeeklyWorkspaceList(host);
  let snapshot;
  try{snapshot=await loadWeeklyWorkspace(sb,reportId)}catch(e){if(host.querySelector("[data-loading]"))host.querySelector("[data-loading]").textContent=e.message;return}
  if(!host.isConnected||!host.querySelector("[data-loading]"))return;
  let report=workspaceReport(snapshot),version=snapshot.version,removeIds=[],pending=null,dirty=false,busy=false,anchor=null,undo=[],view=innerWidth<700?"member":"table",query="",selected="",conflict=false;
  const saved=readDraft(userId,reportId);
  if(saved){report=clone(saved.report);version=saved.version;removeIds=saved.removeIds||[];pending=saved.pending||null;dirty=true;conflict=version!==snapshot.version&&!pending}
  function addRoster(){
    const list=report.weekly_report_items|| (report.weekly_report_items=[]),known=new Set([...list,...snapshot.items.filter(i=>removeIds.includes(i.id))].map(i=>i.member_id).filter(Boolean));
    for(const m of snapshot.members||[])if(!known.has(m.id))list.push(blankItem(m,list.length));
  }
  addRoster();
  const period=()=>dateRange(report.start_date,report.end_date);
  const getItems=()=>report.weekly_report_items;
  const filtered=()=>getItems().filter(item=>String(item.display_name||"").toLowerCase().includes(query.toLowerCase()));
  const byKey=key=>getItems().find(i=>itemKey(i)===key);
  const stateData=()=>({report,version,removeIds,pending});
  function persist(){dirty=true;const ok=writeDraft(userId,reportId,stateData());status(ok?(pending?"本机草稿已保存 · 待确认提交":"本机草稿已保存"):"浏览器存储不可用，请立即导出草稿",!ok);return ok}
  function status(text,warning=false){const e=host.querySelector("[data-status]");if(e){e.textContent=text;e.classList.toggle("dc-warning",warning)}}
  function recordUndo(){undo.push(clone(report));if(undo.length>30)undo.shift()}
  function canEdit(){return !busy&&!pending&&!conflict}
  function mutate(fn){if(!canEdit())return;recordUndo();fn();persist();renderGrid();host.tabIndex=-1;host.focus({preventScroll:true})}
  function undoLast(){if(!canEdit()||!undo.length)return;report=undo.pop();anchor=null;persist();renderGrid()}
  function summary(item){const p=new Set(period()),draw=(item.checkin_dates||[]).filter(d=>p.has(d)).length,reflect=getReflectionDates(item).filter(d=>p.has(d)).length,challenge=(item.challenge_dates||[]).filter(d=>p.has(d));
    return {draw,reflect,challenge:challenge.length,xp:draw*10+reflect*10+challenge.reduce((sum,d)=>sum+getChallengeXpForDate(item,d,report),0)}}
  let websiteDays=new Set();
  function dateCell(item,date){
    const key=esc(itemKey(item)),d=esc(date),draw=hasActivity(item,date,"draw"),ref=hasActivity(item,date,"reflect"),ch=hasActivity(item,date,"challenge");
    const real=websiteDays.has(item.member_id+"|"+date);
    return '<div class="dc-day'+(real?' dc-website':'')+'" title="'+(real?'网站已有正式打卡':'')+'"><button type="button" data-cell="'+key+'" data-date="'+d+'" data-kind="draw" aria-pressed="'+draw+'" class="dc-draw '+(draw?'on':'')+'" title="'+d+' 绘画打卡"><span>'+shortDay(date)+'</span><b>'+(draw?'✓':'·')+'</b></button><div class="dc-subcell"><button type="button" data-cell="'+key+'" data-date="'+d+'" data-kind="reflect" aria-pressed="'+ref+'" class="dc-ref '+(ref?'on':'')+'" title="'+d+' 有效反思">反</button><button type="button" data-cell="'+key+'" data-date="'+d+'" data-kind="challenge" aria-pressed="'+ch+'" class="dc-ch '+(ch?'on':'')+'" title="'+d+' 主题挑战">挑</button></div>'+(ch?'<label class="dc-xp-edit">+<input type="number" min="0" max="1000" step="1" data-points="'+key+'" data-date="'+d+'" value="'+getChallengeXpForDate(item,date,report)+'" aria-label="'+d+' 挑战经验值"></label>':'')+'</div>';
  }
  function renderGrid(){
    const root=host.querySelector("[data-grid]");if(!root)return;
    websiteDays=new Set((snapshot.website_days||[]).map(x=>x.member_id+"|"+x.day));
    const rows=filtered(),days=period(),prev=root.querySelector(".dc-grid-scroll"),scrollLeft=prev?.scrollLeft||0,scrollTop=prev?.scrollTop||0;
    const totals=rows.reduce((a,i)=>{const s=summary(i);return {draw:a.draw+s.draw,reflect:a.reflect+s.reflect,challenge:a.challenge+s.challenge,xp:a.xp+s.xp}},{draw:0,reflect:0,challenge:0,xp:0});
    const importButton=host.querySelector("[data-import-web]");
    if(importButton)importButton.textContent="合并网站打卡 ("+(snapshot.website_days||[]).filter(d=>getItems().some(i=>i.member_id===d.member_id&&!hasActivity(i,d.day,"draw"))).length+")";
    host.querySelector("[data-totals]").textContent=rows.length+" 人 · 打卡 "+totals.draw+" · 反思 "+totals.reflect+" · 挑战 "+totals.challenge+" · "+totals.xp+" XP";
    if(view==="table"){
      root.innerHTML='<div class="dc-grid-scroll"><table class="dc-grid"><thead><tr><th class="dc-sticky">成员</th>'+days.map(d=>'<th><span>'+shortDay(d)+'</span><small>周'+weekDay(d)+'</small></th>').join("")+'<th>打卡 / 反思 / 挑战</th><th>XP</th></tr></thead><tbody>'+rows.map(item=>{const s=summary(item);return '<tr><th class="dc-sticky"><button class="dc-member-link" data-person="'+esc(itemKey(item))+'">'+esc(item.display_name)+'</button></th>'+days.map(d=>'<td>'+dateCell(item,d)+'</td>').join("")+'<td class="dc-count">'+s.draw+' / '+s.reflect+' / '+s.challenge+'</td><td class="dc-xp-total">'+s.xp+'</td></tr>'}).join("")+'</tbody></table></div>';
      const box=root.querySelector(".dc-grid-scroll");box.scrollLeft=scrollLeft;box.scrollTop=scrollTop;
    }else{
      if(!rows.some(i=>itemKey(i)===selected))selected=rows[0]?itemKey(rows[0]):"";
      const item=byKey(selected),s=item?summary(item):null;
      root.innerHTML='<div class="dc-person-head"><label>成员 <select data-person-select>'+rows.map(i=>'<option value="'+esc(itemKey(i))+'" '+(itemKey(i)===selected?'selected':'')+'>'+esc(i.display_name)+'</option>').join("")+'</select></label>'+(s?'<strong>'+s.xp+' XP · '+s.draw+' 打卡 / '+s.reflect+' 反思 / '+s.challenge+' 挑战</strong>':'')+'</div><div class="dc-person-days">'+(item?days.map(d=>dateCell(item,d)).join(""):"暂无成员")+'</div>';
    }
    if(!days.length)root.innerHTML='<p class="dc-empty">日期范围无效或超过366天。</p>';
    host.querySelector("[data-undo]").disabled=!undo.length||!canEdit();
    host.querySelector("[data-save]").disabled=busy||conflict;
    for(const el of host.querySelectorAll("[data-cell],[data-points],[data-import-web],[data-add-member],[data-apply-paste]"))el.disabled=!canEdit();
    host.querySelector("[data-save]").textContent=busy?"提交中…":pending?"重试同一次提交":"保存全部";
    host.querySelector("[data-view]").textContent=view==="table"?"成员视图":"表格视图";
  }
  function render(){
    host.innerHTML='<div class="dc-pagehead"><div><h2>'+esc(report.title||"创作数据录入")+'</h2><p>'+esc(report.start_date)+' — '+esc(report.end_date)+'</p></div><button data-back>返回列表</button></div><div class="dc-toolbar"><input type="search" data-search placeholder="搜索成员" value="'+esc(query)+'"><button data-view>成员视图</button><button data-add-member>＋ 新成员</button><button data-import-web>合并网站打卡</button><button data-paste>粘贴表格 / 复制数据</button><button data-undo>撤销 ⌘Z</button><button data-export>导出草稿</button><button data-reload>放弃草稿 / 刷新</button></div><p class="dc-help">点击日期、反、挑分别切换。先点起点，再 Shift + 点击终点；同一成员连续日期或同一日期连续成员都会按起点状态批量修改。带描边日期为网站已有打卡。</p><div class="dc-import" data-import hidden><p>首行：成员 + 日期列（YYYY-MM-DD）。使用 D（打卡）、R（反思）、C:5（挑战），组合 D+R+C:5；- 清空本格，空白保留。须与现有成员名称完全匹配。</p><button data-copy-template>复制当前表格</button><textarea data-paste-input rows="5" placeholder="在这里粘贴 Excel / 腾讯文档的制表符表格"></textarea><button data-apply-paste>检查并应用</button><button data-cancel-paste>取消</button></div><div data-totals class="dc-totals"></div><div data-grid></div><div class="dc-savebar"><span data-status role="status"></span><button class="dc-primary" data-save>保存全部</button></div>';
    renderGrid();
    status(conflict?"云端版本已变化，本机草稿已保留。导出草稿后刷新核对。":pending?"上次提交尚未收到确认，原样重试可防止重复提交。":dirty?"已恢复本机草稿":"云端数据已加载",conflict);
    host.querySelector("[data-back]").onclick=async()=>{if(busy)return;if(dirty&&!persist()){if(!await confirmAction("草稿未写入本机","请先导出草稿。仍然返回列表？"))return}openWeeklyWorkspaceList(host)};
    host.querySelector("[data-search]").oninput=e=>{query=e.target.value;anchor=null;renderGrid()};
    host.querySelector("[data-view]").onclick=()=>{view=view==="table"?"member":"table";anchor=null;renderGrid()};
    host.querySelector("[data-undo]").onclick=undoLast;
    host.querySelector("[data-export]").onclick=()=>downloadDraft(stateData(),"weekly-"+reportId+".json");
    host.querySelector("[data-reload]").onclick=async()=>{if(busy)return;if(!await confirmAction("重新读取云端？","将丢弃本机未提交草稿，请先导出备份。"))return;clearDraft(userId,reportId);openWeeklyWorkspace(host,reportId)};
    host.querySelector("[data-add-member]").onclick=async()=>{
      if(!canEdit())return;const name=prompt("新成员昵称");if(!name?.trim())return;
      if(!await confirmAction("新增成员","将在成员名册中新增或查找「"+name.trim()+"」。"))return;
      busy=true;renderGrid();
      try{const member=await findOrCreateMember(sb,name.trim());if(!member)throw new Error("成员创建失败");if(!getItems().some(i=>i.member_id===member.id)){recordUndo();getItems().push(blankItem(member,getItems().length));persist()}}
      catch(e){toast(e.message)}finally{busy=false;renderGrid()}
    };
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
    host.onkeydown=e=>{if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==="z"&&!e.target.matches("input,textarea")){e.preventDefault();undoLast()}};
    host.querySelector("[data-save]").onclick=save;
  }
  async function save(){
    if(busy||conflict)return;
    if(!period().length)return toast("日期范围不正确");
    if(removeIds.length){busy=true;renderGrid();let verified=false;try{verified=await requireOwnerPassword(sb,"删除周报成员记录")}finally{busy=false;renderGrid()}if(!verified)return}
    if(!pending)pending=savePayload(report,version,removeIds);
    if(!persist()){pending=null;return toast("无法保存本机草稿；请先导出，再检查浏览器存储。")}
    busy=true;renderGrid();status("正在提交数据库事务…");
    try{
      const result=await commitWeeklyWorkspace(sb,pending);
      snapshot=result;report=workspaceReport(result);version=result.version;pending=null;removeIds=[];dirty=false;undo=[];anchor=null;conflict=false;
      clearDraft(userId,reportId);addRoster();if(!host.isConnected)return;render();status("云端保存成功 · "+new Date().toLocaleTimeString());toast("全部数据保存成功","success");
    }catch(error){
      if(error.conflict){pending=null;conflict=true}else if(error.definite){pending=null}
      // Unknown network/validation errors retain the EXACT request, so retries are idempotent.
      persist();status(error.message,true);toast(error.message);
    }finally{busy=false;renderGrid()}
  }
  render();
}
