import {mountOwnerIdentity,mountIdentityHistory} from "./identity.js";
import {isDrawclubAdmin,isDrawclubOwner,requireOwnerPassword} from "../api/admin_security.js";
import {exportAllProfilesCSV,exportAllProfilesJSON,openAdminCheckinManager,openAdminPurgeUserModal} from "./admin.js";
import {openDailyWorkspace} from "./weekly_workspace.js";
import {findOrCreateMember} from "../api/weekly_report.js";
import {openWeeklyReportManager} from "./weekly_report.js";
import {openWeeklyXpOverview} from "./weekly_xp.js";
import {openAdminRecovery} from "./admin_recovery.js";
import {loadAnnualRecapSource} from "../api/annual_recap.js";
import {annualDay,annualWeek,buildAnnualRoster,annualMemberData,knownStatsStart} from "./annual_recap_data.js";
import {openAnnualBadgeWall} from "./annual_badge_wall.js";

const esc=v=>String(v??"").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;").replaceAll("'","&#039;");
const msg=(text,type="error")=>window.showToast?.(text,type==="error"?"未完成":"完成",type);
const confirmAction=(title,message)=>window.showConfirm?.({title,message,confirmText:"确认",cancelText:"取消"})??Promise.resolve(window.confirm(message));
const tools=[
  {key:"entry",label:"数据录入",icon:"▦",desc:"批量打卡、反思与挑战"},
  {key:"members",label:"成员管理",icon:"◎",desc:"成员名册与入群时间"},
  {key:"checkins",label:"打卡与作品",icon:"▧",desc:"查看和筛选作品记录"},
  {key:"week",label:"周度排行榜",icon:"↗",desc:"经验值汇总与导出"},
  {key:"month",label:"月度排行榜",icon:"▥",desc:"月度经验值汇总"},
  {key:"achievements",label:"成就展柜",icon:"◇",desc:"查看年度成就分布"},
  {key:"annual",label:"年度回顾",icon:"▤",desc:"历史年报与作品"},
  {key:"legacy",label:"历史海报档案",icon:"▨",desc:"代表图、总结和传统海报编辑器"},
  {key:"roles",label:"管理员权限",icon:"⊙",desc:"Owner 专属角色设置",owner:true},
  {key:"recovery",label:"操作日志与回收站",icon:"↶",desc:"Owner 专属恢复与审计",owner:true},
  {key:"exports",label:"数据导出",icon:"↓",desc:"CSV / JSON"}
];
export function openAdminWorkspace(state=window.state){
  if(!isDrawclubAdmin(state?.profile))return msg("需要管理员账号");
  const existing=document.getElementById("dc-admin-workspace");if(existing)return;
  const owner=isDrawclubOwner(state.profile),allowed=tools.filter(x=>!x.owner||owner);
  const root=document.createElement("section");root.id="dc-admin-workspace";root.className="dc-workspace";
  root.innerHTML='<aside class="dc-sidebar"><div class="dc-brand"><span>DRAWCLUB</span><strong>管理工作台</strong><small>'+esc(state.profile.username)+' · '+(owner?"Owner":"Admin")+'</small></div><nav><button data-nav="home" class="active">概览</button><small>日常管理</small>'+allowed.slice(0,3).map(nav).join("")+'<small>统计与报告</small>'+allowed.filter(x=>["week","month","achievements","annual","legacy"].includes(x.key)).map(nav).join("")+'<small>系统管理</small>'+allowed.filter(x=>["roles","recovery","exports"].includes(x.key)).map(nav).join("")+'</nav><button class="dc-exit" data-close>返回个人主页</button></aside><main class="dc-main"><div class="dc-mobile-top"><strong>管理工作台</strong><button data-mobile-home>概览</button><button data-close>退出</button></div><div class="dc-content"></div></main>';
  function nav(t){return '<button data-nav="'+t.key+'"><span aria-hidden="true">'+t.icon+'</span> '+t.label+'</button>'}
  document.body.appendChild(root);
  const main=root.querySelector(".dc-main");
  function newHost(){
    // Detach prior page completely. A late response cannot overwrite another view.
    const old=main.querySelector(".dc-content"),host=document.createElement("div");
    host.className="dc-content";old.dailyCleanup?.();old.replaceWith(host);main.scrollTop=0;return host;
  }
  const close=()=>{main.querySelector(".dc-content")?.dailyCleanup?.();root.remove()};
  root.querySelectorAll("[data-close]").forEach(btn=>btn.onclick=close);
  root.querySelector("[data-mobile-home]").onclick=()=>go("home");
  root.querySelector("nav").onclick=e=>{const btn=e.target.closest("[data-nav]");if(btn)go(btn.dataset.nav)};
  function home(host){
    const live=window.state||state,checkins=live.checkins||[],profiles=live.profiles||[],start=annualWeek(annualDay(new Date()));
    const recent=checkins.filter(c=>annualDay(c.created_at)>=start),images=checkins.reduce((n,c)=>n+(c.checkin_images?.length||0),0);
    host.innerHTML='<div class="dc-pagehead"><div><h2>管理工作台</h2><p>你好，'+esc(live.profile?.username)+'。</p></div></div><div class="dc-stat-grid"><div><small>已注册账号</small><strong>'+profiles.length+'</strong></div><div><small>本周打卡记录</small><strong>'+recent.length+'</strong></div><div><small>已载入作品</small><strong>'+images+'</strong></div></div>'+[
      ["日常管理",["entry","members","checkins"]],
      ["统计与报告",["week","month","achievements","annual","legacy"]],
      ["系统管理",["roles","recovery","exports"]]
    ].map(([heading,keys])=>'<h3>'+heading+'</h3><div class="dc-tile-grid">'+allowed.filter(t=>keys.includes(t.key)).map(t=>'<button class="dc-tile" data-go="'+t.key+'"><span class="dc-tile-icon" aria-hidden="true">'+t.icon+'</span><strong>'+t.label+'</strong><small>'+t.desc+'</small><span class="dc-arrow">›</span></button>').join("")+'</div>').join("");
    host.onclick=e=>{const btn=e.target.closest("[data-go]");if(btn)go(btn.dataset.go)};
  }
  async function go(key){
    if(key!=="home"&&!allowed.some(t=>t.key===key))return;
    root.querySelectorAll("[data-nav]").forEach(b=>b.classList.toggle("active",b.dataset.nav===key));
    const host=newHost();
    if(key==="home")return home(host);
    if(key==="entry")return openDailyWorkspace(host);
    if(key==="members")return membersPage(host);
    if(key==="roles")return rolesPage(host);
    if(key==="exports"){
      host.innerHTML='<div class="dc-pagehead"><div><h2>数据导出</h2><p>导出当前加载的成员与打卡统计。本功能不是完整数据库或图片备份。</p></div></div><div class="dc-tile-grid"><button class="dc-tile" data-csv><strong>成员统计 CSV</strong><small>适合 Excel</small></button><button class="dc-tile" data-json><strong>成员记录 JSON</strong><small>包含加载的打卡数据</small></button></div>';
      host.querySelector("[data-csv]").onclick=()=>exportAllProfilesCSV(window.state||state);
      host.querySelector("[data-json]").onclick=()=>exportAllProfilesJSON(window.state||state);return;
    }
    const t=allowed.find(x=>x.key===key);
    host.innerHTML='<div class="dc-pagehead"><div><h2>'+t.label+'</h2><p>'+t.desc+'</p></div></div><div class="dc-module-mount"></div>';
    const open=async()=>{
      try{
        if(key==="checkins")openAdminCheckinManager(window.state||state);
        if(key==="week"||key==="month")await openWeeklyXpOverview(key);
        if(key==="legacy")await openWeeklyReportManager();
        if(key==="recovery")await openAdminRecovery();
        if(key==="annual"){const m=await import("./annual_recap.js");await m.openAnnualRecapManager()}
        if(key==="achievements"){
          const {ensureCss}=await import("./annual_recap.js");await ensureCss();
          const source=await loadAnnualRecapSource(window.__sb);if(!host.isConnected)return;
          const year=Number(host.querySelector("[data-year]")?.value||annualDay(new Date()).slice(0,4));
          const roster=buildAnnualRoster(source),statsStart=source.settings.find(x=>x.year===year)?.stats_start||knownStatsStart(year);
          openAnnualBadgeWall(roster.map(member=>annualMemberData(member,year,{statsStart})),year);
        }
      }catch(e){msg(e.message)}
    };
    if(key==="achievements"){
      const y=Number(annualDay(new Date()).slice(0,4));host.querySelector(".dc-pagehead").insertAdjacentHTML("beforeend",'<label>年份 <input type="number" data-year min="2026" max="'+y+'" value="'+y+'"></label>');
    }
    if(key==="achievements"||key==="annual"){await open();return;}
    await open();
  }
  home(main.querySelector(".dc-content"));
}

async function membersPage(host){
  host.innerHTML='<div class="dc-pagehead"><div><h2>成员管理</h2><p>修改入群日期、管理账号与打卡 Member 的身份关联。</p></div><div class="dc-toolbar"><button data-new-member>＋ 新成员</button><button data-refresh>刷新</button>'+(isDrawclubOwner()?'<button data-identity-history>身份操作历史</button>':'')+'</div></div><input type="search" data-search placeholder="搜索成员或用户名"><div data-identity-panel hidden></div><div data-members class="dc-list">读取中…</div>';
  const box=host.querySelector("[data-members]"),identityHost=host.querySelector("[data-identity-panel]");let source,query="";
  async function load(){
    box.textContent="读取成员名册…";
    try{
      async function pages(table,columns){
        const rows=[];for(let offset=0;;offset+=500){
          const {data,error}=await window.__sb.from(table).select(columns).order("id").range(offset,offset+499);
          if(error)throw new Error(error.message);rows.push(...(data||[]));if((data||[]).length<500)return rows;
        }
      }
      const [members,profiles]=await Promise.all([pages("members","id,display_name,join_date"),pages("profiles","id,username,member_id,join_date,is_admin,admin_role")]);
      source={members,profiles};render()
    }catch(e){box.textContent=e.message}
  }
  function render(){
    if(!source||!host.isConnected)return;
    const rows=buildAnnualRoster(source).filter(r=>r.targetId&&(r.name.toLowerCase().includes(query.toLowerCase())||source.profiles.some(p=>(p.id===r.targetId||p.member_id===r.targetId)&&p.username.toLowerCase().includes(query.toLowerCase()))));
    box.innerHTML=rows.map(r=>{
      const accounts=source.profiles.filter(p=>r.targetType==="profile"?p.id===r.targetId:p.member_id===r.targetId),account=accounts[0];
      return '<div class="dc-member-row"><div><strong>'+esc(r.name)+'</strong><small>'+(account?(r.targetType==="profile"?"待关联":"已注册")+" · "+accounts.map(p=>esc(p.username)+" ("+esc(p.admin_role||"member")+")").join(" / "):"名册成员")+'</small></div><label>入群日期 <input type="date" max="'+annualDay(new Date())+'" data-date-for="'+esc(r.key)+'" value="'+esc(r.joinDate)+'"></label><button data-join="'+esc(r.key)+'">保存日期</button>'+(isDrawclubOwner()?accounts.map(p=>'<button data-identity-user="'+esc(p.id)+'">身份管理'+(accounts.length>1?' · '+esc(p.username):'')+'</button>').join(''):'')+(isDrawclubOwner()&&account&&!account.is_admin?'<button class="dc-danger" data-purge="'+esc(account.id)+'">清理记录</button>':'')+'</div>'
    }).join("")||'<p class="dc-empty">没有匹配成员</p>';
    box.onclick=async e=>{
      const join=e.target.closest("[data-join]"),purge=e.target.closest("[data-purge]"),identity=e.target.closest("[data-identity-user]");
      if(identity){
        const p=source.profiles.find(p=>p.id===identity.dataset.identityUser);
        if(p)mountOwnerIdentity(identityHost,p,source,async()=>{identityHost.hidden=true;identityHost.replaceChildren();await load()});
        return;
      }
      if(join){
        const r=rows.find(x=>x.key===join.dataset.join),input=[...box.querySelectorAll("[data-date-for]")].find(x=>x.dataset.dateFor===r.key);
        if(!input)return;
        if(!input.value&&r.joinDate&&!await confirmAction("清空入群日期？","将移除该成员已设置的入群时间。"))return;
        join.disabled=true;
        try{const {error}=await window.__sb.rpc("drawclub_set_join_date",{p_id:r.targetId,p_type:r.targetType,p_date:input.value||null,p_expected:r.joinDate||null});
          if(error)throw new Error(error.message);msg("入群日期已保存","success");await load()}
        catch(error){msg(error.message);join.disabled=false}
      }
      if(purge){
        // Reuse the existing Owner-only confirmation, password and recovery flow;
        // preselect this exact user, never delete on a row click.
        openAdminPurgeUserModal(window.state);
        const select=document.getElementById("admin-purge-user-select");
        if(select)select.value=purge.dataset.purge;
      }
    };
  }
  host.querySelector("[data-new-member]").onclick=async e=>{
    const name=prompt("请输入新成员昵称");if(!name?.trim())return;
    if(!await confirmAction("新增名册成员","添加「"+name.trim()+"」到成员名册？"))return;
    e.target.disabled=true;try{const member=await findOrCreateMember(window.__sb,name.trim());if(!member)throw new Error("无法新增成员");msg("成员已在名册中","success");await load()}catch(error){msg(error.message)}finally{e.target.disabled=false}
  };
  host.querySelector("[data-refresh]").onclick=load;
  host.querySelector("[data-identity-history]")?.addEventListener("click",()=>mountIdentityHistory(identityHost));
  host.querySelector("[data-search]").oninput=e=>{query=e.target.value;render()};
  await load();
}
async function rolesPage(host){
  if(!isDrawclubOwner())return;
  host.innerHTML='<div class="dc-pagehead"><div><h2>管理员权限</h2><p>只有 Owner 可变更普通管理员身份。Owner 不可转移或降级。</p></div><button data-refresh>刷新</button></div><div data-roles class="dc-list">读取中…</div>';
  const box=host.querySelector("[data-roles]");
  async function load(){
    box.textContent="读取账号…";
    const {data,error}=await window.__sb.from("profiles").select("id,username,admin_role,is_admin").order("username");
    if(error){box.textContent=error.message;return}
    if(!host.isConnected)return;
    box.innerHTML=(data||[]).map(p=>'<div class="dc-role-row"><div><strong>'+esc(p.username)+'</strong><small>'+esc(p.admin_role)+'</small></div>'+(p.admin_role==="owner"?'<span class="dc-role-badge">Owner · 已保护</span>':'<select data-role="'+esc(p.id)+'"><option value="member" '+(p.admin_role==="member"?'selected':'')+'>成员</option><option value="admin" '+(p.admin_role==="admin"?'selected':'')+'>管理员</option></select><button data-role-save="'+esc(p.id)+'">应用</button>')+'</div>').join("");
    box.onclick=async e=>{
      const btn=e.target.closest("[data-role-save]");if(!btn)return;
      const p=data.find(x=>x.id===btn.dataset.roleSave),select=[...box.querySelectorAll("[data-role]")].find(x=>x.dataset.role===p.id);
      if(!select||select.value===p.admin_role)return;
      const role=select.value;
      if(!await confirmAction("更改管理员权限","将「"+p.username+"」设为 "+(role==="admin"?"普通管理员":"普通成员")+"。"))return;
      btn.disabled=true;
      try{
        if(!await requireOwnerPassword(window.__sb,"变更管理员身份"))return;
        const {error}=await window.__sb.rpc("drawclub_set_admin_role",{p_user_id:p.id,p_role:role});if(error)throw new Error(error.message);
        msg("管理员权限已更新","success");await load();
      }catch(err){msg(err.message)}finally{btn.disabled=false}
    };
  }
  host.querySelector("[data-refresh]").onclick=load;await load();
}
