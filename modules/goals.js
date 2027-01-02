import {annualDay} from "./annual_recap_data.js";
import {getTagCategories} from "./checkin_modal.js";
import {goalMetrics,goalPeriods,goalUnit,goalTitle,goalRange,goalOccurrences,evaluateGoal,isActiveGoal,buildGoalDataset} from "./goal_data.js";
import {listMemberGoals,loadGoalDataset,saveMemberGoal,stopMemberGoal} from "../api/goals.js";
import {loadDailyActivityReports} from "../api/daily_activity.js";

const esc=v=>String(v??"").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;").replaceAll("'","&#39;");
const dateLabel=g=>g.start+" – "+g.end;
const options=(entries,value)=>Object.entries(entries).map(([k,v])=>'<option value="'+esc(k)+'" '+(value===k?"selected":"")+'>'+esc(v)+'</option>').join("");
function progressCard(g,d,today,editable=false){
  const p=evaluateGoal(g,d,today),unit=goalUnit(g.metric);
  const delta=p.delta===null?"周期内最长连续记录":p.delta===0?"符合计划":p.delta>0?"领先计划 "+p.delta+" "+unit:"落后计划 "+(-p.delta)+" "+unit;
  return '<article class="cg-goal"><div class="cg-goal-head"><div><h4>'+esc(goalTitle(g))+'</h4><small>'+esc(dateLabel(g))+(g.repeats?" · 循环":"")+(editable?(g.is_public?" · 公开":" · 私密"):"")+'</small></div><span class="cg-status '+p.tone+'">'+esc(p.status)+'</span></div>'+
    '<div class="cg-progress-row"><strong>'+p.actual+'<span> / '+g.target+' '+unit+'</span></strong><b>'+p.pct+'%</b></div>'+
    '<div class="cg-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="'+Math.min(100,p.pct)+'" aria-label="'+esc(goalTitle(g))+'"><i style="width:'+Math.min(100,p.pct)+'%"></i>'+(p.expected!==null&&!g.stopped?'<em style="left:'+Math.min(100,p.expected/g.target*100)+'%" title="计划进度"></em>':'')+'</div>'+
    '<div class="cg-caption"><span>'+esc(p.remaining?"还差 "+p.remaining+" "+unit:p.actual>g.target?"超出 "+(p.actual-g.target)+" "+unit:"已达成")+'</span><span>'+esc(g.stopped?"已保留历史":delta)+'</span></div>'+
    (editable?'<div class="cg-actions"><button type="button" data-goal-edit="'+esc(g.id)+'">编辑</button><button type="button" data-goal-stop="'+esc(g.id)+'">停止</button></div>':'')+'</article>';
}
function formMarkup(goal,today,categories){
  const period=goal?.period||"month",metric=goal?.metric||"draw",range=goalRange(period,today);
  const known=new Set(Object.values(categories).flat());
  const extras=(goal?.tags||[]).filter(t=>!known.has(t));
  if(extras.length)categories={...categories,"其他":extras};
  return '<form class="cg-form"><h4>'+(goal?"修改目标":"新建目标")+'</h4>'+
    '<label>目标周期<select name="period">'+options(goalPeriods,period)+'</select></label>'+
    '<div class="cg-date-row" data-custom><label>开始日期<input name="start" type="date" value="'+esc(goal?.start_date||range[0])+'"></label><label>结束日期<input name="end" type="date" value="'+esc(goal?.end_date||range[1])+'"></label></div>'+
    '<label>统计对象<select name="metric">'+options(goalMetrics,metric)+'</select></label>'+
    '<div data-tag-area>'+Object.entries(categories).map(([group,tagList])=>'<fieldset><legend>'+esc(group)+'</legend><div class="cg-tag-list">'+tagList.map(t=>'<label><input type="checkbox" name="tag" value="'+esc(t)+'" '+(goal?.tags?.includes(t)?"checked":"")+'><span>'+esc(t)+'</span></label>').join("")+'</div></fieldset>').join("")+'<small>选择 1–3 个标签，作品的同一阶段必须同时符合全部标签。</small></div>'+
    '<label>目标数量<span class="cg-quantity"><input name="target" type="number" min="1" max="100000" step="1" required value="'+esc(goal?.target||5)+'"><span data-unit></span></span></label>'+
    '<label class="cg-check"><input name="repeat" type="checkbox" '+(goal?.repeats?"checked":"")+'>周期结束后自动延续</label>'+
    '<label class="cg-check"><input name="public" type="checkbox" '+(goal?.is_public?"checked":"")+'>公开本期目标进度</label>'+
    (goal?'<small>修改将停止旧版本并保留历史，新版本按所选周期统计。</small>':'')+
    '<p class="cg-error" role="status" data-form-error></p><div class="cg-actions"><button type="submit" class="cg-primary">保存目标</button><button type="button" data-cancel>取消</button></div></form>';
}
// One isolated mount per profile render; late responses never paint a different page.
export async function mountProfileGoals(host,{profile,readonly=false,mode="month",checkins=[]}={}){
  if(!host||!profile?.id||profile.virtual_member)return;
  const sb=window.__sb,today=annualDay(new Date());
  const editable=!readonly&&window.state?.user?.id===profile.id;
  if(!sb)return;
  let goals=[],dataset=null,manage=false,history=false,historyLimit=12,editing=null,formOpen=false,busy=false,pending=null;
  const alive=()=>host.isConnected;
  async function refresh(){
    const loaded=await listMemberGoals(sb,profile.id);
    const data=loaded.length?await loadGoalDataset(sb,profile):buildGoalDataset(checkins,[],profile);
    if(!alive())return;
    goals=loaded;dataset=data;
    if(!editable&&!goals.length){host.hidden=true;return}
    host.hidden=false;render();
  }
  function render(){
    if(!alive())return;
    const active=goals.filter(g=>isActiveGoal(g,today)&& (editable||g.is_public));
    const current=active.flatMap(g=>goalOccurrences(g,today,1));
    const selected=mode==="all"||manage?current:current.filter(g=>g.period===mode||g.period==="custom"&&g.start<=goalRange(mode,today)[1]&&g.end>=goalRange(mode,today)[0]);
    const other=current.filter(g=>!selected.includes(g));
    const old=goals.flatMap(g=>goalOccurrences(g,today,historyLimit+1)).filter(g=>g.stopped||g.end<today).sort((a,b)=>b.end.localeCompare(a.end)||b.created_at.localeCompare(a.created_at));
    host.innerHTML='<div class="cg-heading"><h3>'+(editable?"我的创作目标":"创作目标")+'</h3><div class="cg-actions">'+(editable?'<button type="button" data-manage>'+(manage?"收起管理":"管理目标")+'</button>':'')+'</div></div>'+
      (selected.length?'<div class="cg-list">'+selected.map(g=>progressCard(g,dataset,today,editable&&manage)).join("")+'</div>':'<p class="cg-empty">'+(active.length?"这个时间范围暂无目标":editable?"设定一个创作目标，系统会自动记录进度。":"暂无公开目标")+'</p>')+
      (other.length?'<details class="cg-other"><summary>其他周期目标（'+other.length+'）</summary><div class="cg-list">'+other.map(g=>progressCard(g,dataset,today)).join("")+'</div></details>':'')+
      (editable?'<div class="cg-footer"><button type="button" data-new '+(active.length>=3?"disabled":"")+' class="cg-primary">＋ 设置目标</button><small>'+active.length+'/3 个已启用</small><button type="button" data-history>'+(history?"收起历史":"目标历史")+'</button></div>':'')+
      (editable&&history?'<section class="cg-history"><h4>历史目标</h4>'+(old.length?old.slice(0,historyLimit).map(g=>progressCard(g,dataset,today)).join(""):'<p class="cg-empty">暂无已结束目标</p>')+(old.length>historyLimit?'<button type="button" data-more>查看更多</button>':'')+'</section>':'')+
      '<div data-goal-form></div><p data-goal-message class="cg-error" role="status"></p>';
    if(!editable)return;
    host.querySelector("[data-manage]").onclick=()=>{if(!busy&&!formOpen){manage=!manage;render()}};
    host.querySelector("[data-new]").onclick=()=>{if(!busy&&!formOpen){formOpen=true;editing=null;showForm()}};
    host.querySelector("[data-history]").onclick=()=>{if(!busy&&!formOpen){history=!history;render()}};
    host.querySelector("[data-more]")?.addEventListener("click",()=>{historyLimit+=12;render()});
    host.querySelectorAll("[data-goal-edit]").forEach(b=>b.onclick=()=>{if(!busy&&!formOpen){editing=goals.find(g=>g.id===b.dataset.goalEdit);formOpen=true;showForm()}});
    host.querySelectorAll("[data-goal-stop]").forEach(b=>b.onclick=async()=>{
      if(busy||formOpen)return;
      const ok=window.showConfirm?await window.showConfirm({title:"停止目标",message:"旧版本和已经结束的周期会保留在历史记录中。",confirmText:"停止",cancelText:"取消"}):window.confirm("停止目标？");
      if(!ok||!alive())return;
      busy=true;b.disabled=true;
      try{await stopMemberGoal(sb,b.dataset.goalStop);await refresh()}
      catch(e){if(alive())host.querySelector("[data-goal-message]").textContent=e.message}
      finally{busy=false;b.disabled=false}
    });
  }
  function showForm(){
    const mount=host.querySelector("[data-goal-form]");
    const categories=getTagCategories(),known=new Set(Object.values(categories).flat()),other=new Set();
    for(const stages of dataset.artworks.values())for(const stage of stages)for(const tag of stage.tags)if(!known.has(tag)&&tag)other.add(tag);
    if(other.size)categories["已有标签"]=[...other].sort((a,b)=>a.localeCompare(b,"zh-CN"));
    mount.innerHTML=formMarkup(editing,today,categories);
    const form=mount.querySelector("form"),f=form.elements,err=form.querySelector("[data-form-error]");
    function sync(){
      const custom=f.period.value==="custom";
      form.querySelector("[data-custom]").hidden=!custom;f.start.required=custom;f.end.required=custom;
      f.repeat.disabled=custom;if(custom)f.repeat.checked=false;
      form.querySelector("[data-tag-area]").hidden=f.metric.value!=="tags";
      form.querySelector("[data-unit]").textContent=goalUnit(f.metric.value);
      const [start,end]=custom?[f.start.value,f.end.value]:goalRange(f.period.value,today);
      const days=Math.round((Date.parse(end)-Date.parse(start))/86400000)+1;
      f.target.max=["artwork","tags"].includes(f.metric.value)?100000:Math.max(1,Number.isFinite(days)?days:366);
      if(f.repeat.checked&&!["artwork","tags"].includes(f.metric.value))f.target.max=Math.min(Number(f.target.max),f.period.value==="month"?28:f.period.value==="year"?365:7);
    }
    form.onchange=e=>{
      if(e.target.name==="tag"&&e.target.checked&&form.querySelectorAll('[name="tag"]:checked').length>3)e.target.checked=false;
      sync();
    };
    form.querySelector("[data-cancel]").onclick=()=>{
      if(busy||pending){err.textContent="提交结果尚未确认，请先重试保存或重新进入主页核对。";return}
      formOpen=false;editing=null;mount.replaceChildren();
    };
    form.onsubmit=async e=>{
      e.preventDefault();if(busy)return;
      const tags=f.metric.value==="tags"?[...form.querySelectorAll('[name="tag"]:checked')].map(x=>x.value):[];
      if(!pending&&f.metric.value==="tags"&&!tags.length){err.textContent="请至少选择一个标签。";return}
      const params=pending||{p_id:crypto.randomUUID(),p_replace:editing?.id||null,p_period:f.period.value,p_metric:f.metric.value,p_tags:tags,p_target:Number(f.target.value),p_start:f.period.value==="custom"?f.start.value:null,p_end:f.period.value==="custom"?f.end.value:null,p_repeats:f.repeat.checked,p_public:f.public.checked};
      pending=params;busy=true;err.textContent="正在保存…";
      for(const el of form.elements)el.disabled=true;
      let saved=false;
      try{await saveMemberGoal(sb,params);saved=true;pending=null;formOpen=false;editing=null;manage=true;await refresh();window.showToast?.("目标已保存","完成","success")}
      catch(e){
        if(!alive())return;
        // Keep the exact id/payload on ambiguous transport failures. Definite server validation errors allow editing.
        if(saved){formOpen=false;host.querySelector("[data-goal-message]").textContent="目标已保存，但刷新失败，请重新进入主页。";mount.replaceChildren();return}
        const uncertain=e.uncertain===true;
        if(!uncertain)pending=null;
        err.textContent=e.message+(uncertain?"（重试将使用同一请求，不会创建重复目标。）":"");
        for(const el of form.elements)el.disabled=uncertain;
        form.querySelector('[type="submit"]').disabled=false;
        if(!uncertain)sync();
      }finally{busy=false}
    };
    sync();mount.scrollIntoView({block:"nearest",behavior:"smooth"});
  }
  host.innerHTML='<div class="cg-heading"><h3>创作目标</h3></div><p class="cg-empty">正在读取目标…</p>';
  try{await refresh()}catch(e){if(alive()){host.innerHTML='<div class="cg-heading"><h3>创作目标</h3></div><p class="cg-error">'+esc(e.message)+'</p><button type="button" data-retry>重试</button>';host.querySelector("[data-retry]").onclick=()=>mountProfileGoals(host,{profile,readonly,mode,checkins})}}
}

// Public wall: no private goals are downloaded through the RLS policy.
// A signed-in user can read their own private definitions, so explicitly filter them out too.
export async function mountWallGoals(host,profiles,checkins,openProfile){
  if(!host)return;
  host.innerHTML='<p class="cg-empty">正在读取公开目标…</p>';
  const today=annualDay(new Date());
  try{
    const [rows,reports]=await Promise.all([listMemberGoals(window.__sb),loadDailyActivityReports(window.__sb,{requireEffective:true})]);
    if(!host.isConnected)return;
    const goals=rows.filter(g=>g.is_public&&g.start_date<=today&&isActiveGoal(g,today));
    const byUser=new Map(),byProfile=new Map(profiles.map(p=>[p.id,p]));
    for(const g of goals){if(!byProfile.has(g.user_id))continue;if(!byUser.has(g.user_id))byUser.set(g.user_id,[]);byUser.get(g.user_id).push(g)}
    const people=[...byUser.keys()].map(id=>byProfile.get(id)).sort((a,b)=>String(a.username).localeCompare(String(b.username),"zh-CN"));
    if(!people.length){host.innerHTML='<p class="cg-empty">暂无公开创作目标</p>';return}
    host.innerHTML='<div class="cg-wall"><p class="cg-empty">公开目标 · 不按完成率排名</p>'+people.map(p=>{
      const mine=checkins.filter(c=>c.user_id===p.id||p.member_id&&c.member_id===p.member_id);
      const dataset=buildGoalDataset(mine,reports,p);
      return '<section class="card cg-wall-person"><button type="button" class="cg-person" data-profile="'+esc(p.id)+'">'+esc(p.username)+'</button><div class="cg-list">'+byUser.get(p.id).flatMap(g=>goalOccurrences(g,today,1)).map(g=>progressCard(g,dataset,today)).join("")+'</div></section>';
    }).join("")+'</div>';
    host.querySelectorAll("[data-profile]").forEach(b=>b.onclick=()=>openProfile(b.dataset.profile));
  }catch(e){if(host.isConnected)host.innerHTML='<p class="cg-error">'+esc(e.message)+'</p>'}
}
