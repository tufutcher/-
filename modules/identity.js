import {isDrawclubOwner,requireOwnerPassword} from "../api/admin_security.js";
import {normalizeIdentityName,validateIdentityName,memberChoice,suggestMember,renameSelf,previewIdentity,commitIdentity,identityHistory,identityBackup} from "../api/identity.js";

const esc=v=>String(v??"").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;").replaceAll("'","&#39;");
const notify=(message,type="error")=>window.showToast?.(message,type==="error"?"未完成":"完成",type);
const labels={self_rename:"用户自主改名",rename:"仅修改用户名",bind:"重新关联账号",merge:"合并重复 Member"};
function downloadJson(data,name){
  const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:"application/json"}));
  const a=document.createElement("a");a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}

export function mountSelfRename(host,profile){
  if(!host||!profile?.id||window.state?.user?.id!==profile.id)return;
  host.innerHTML='<button class="identity-self-link" type="button" data-open-rename>修改用户名</button><div data-self-rename hidden></div>';
  const box=host.querySelector("[data-self-rename]");
  host.querySelector("[data-open-rename]").onclick=()=>{
    if(!box.hidden){box.hidden=true;return}
    box.hidden=false;
    box.innerHTML='<form class="identity-self-form"><label for="identity-self-name">新用户名</label><input id="identity-self-name" type="text" autocomplete="username" maxlength="96" required value="'+esc(profile.username)+'"><small>修改后用新用户名登录；密码、Member 关联和历史数据不变。</small><p data-error role="status"></p><div class="identity-actions"><button type="submit">保存</button><button type="button" data-cancel>取消</button></div></form>';
    const form=box.querySelector("form"),input=form.querySelector("input"),button=form.querySelector('[type="submit"]'),err=form.querySelector("[data-error]");
    form.querySelector("[data-cancel]").onclick=()=>{if(!button.disabled)box.hidden=true};
    input.focus();
    form.onsubmit=async e=>{
      e.preventDefault();if(button.disabled)return;
      const n=normalizeIdentityName(input.value),invalid=validateIdentityName(n);
      if(invalid){err.textContent=invalid;return}
      if(n===profile.username){box.hidden=true;return}
      button.disabled=true;input.disabled=true;err.textContent="保存中…";
      let saved=false;
      try{
        await renameSelf(window.__sb,profile.username,n);saved=true;
        await window.refreshDrawclubIdentity?.();
        notify("用户名已修改，下次请使用新用户名登录。","success");
      }catch(e){
        if(host.isConnected)err.textContent=saved?"用户名已保存，页面刷新失败，请重新加载网站。":e.message;
      }finally{button.disabled=false;input.disabled=false}
    };
  };
}

export function mountOwnerIdentity(host,account,source,onSaved){
  if(!host||!isDrawclubOwner())return;
  if(host.identityCanReplace?.()===false){notify("请先完成或核对正在进行的身份操作。");return}
  const token=crypto.randomUUID();host.dataset.identityMount=token;
  const alive=()=>host.isConnected&&host.dataset.identityMount===token;
  const old=source.members.find(m=>m.id===account.member_id);
  host.hidden=false;
  host.innerHTML='<section class="identity-panel"><div class="identity-heading"><div><h3>成员身份管理</h3><p>'+esc(account.username)+' · '+esc(old?.display_name||"未关联 Member")+'</p></div><button data-close type="button">关闭</button></div>'+
    '<form data-identity-form><label>网站用户名<input name="username" maxlength="96" required value="'+esc(account.username)+'"></label>'+
    '<label>操作方式<select name="mode"><option value="rename">仅修改用户名（不改变 Member）</option><option value="bind">关联 / 更换 Member（仅移动账号自己的打卡）</option>'+(old?'<option value="merge">合并旧 Member 的全部历史到另一 Member</option>':'')+'</select></label>'+
    '<div data-target-fields hidden><label>搜索名册<input name="query" type="search" placeholder="搜索对应成员"></label><label>目标 Member<select name="member"></select></label><button type="button" data-suggest>推荐同名成员</button><p data-member-hint></p></div>'+
    '<p data-mode-hint></p><div class="identity-actions"><button type="submit" class="dc-primary" data-preview>预览操作</button></div></form>'+
    '<section data-plan hidden></section><p data-status role="status"></p></section>';
  const form=host.querySelector("form"),f=form.elements,section=host.querySelector("[data-plan]"),status=host.querySelector("[data-status]");
  let plan=null,requestId=null,busy=false,pending=false;
  host.identityCanReplace=()=>!busy&&!pending;
  function showTargets(preferred){
    const mode=f.mode.value,q=f.query.value.toLowerCase().trim(),candidate=preferred??f.member.value;
    const rows=source.members.filter(m=>mode!=="merge"||m.id!==account.member_id).filter(m=>m.display_name.toLowerCase().includes(q)||m.id===candidate)
      .sort((a,b)=>a.display_name.localeCompare(b.display_name,"zh-CN"));
    f.member.innerHTML='<option value="">请选择 Member</option>'+rows.map(m=>{
      const choice=memberChoice(m,source.profiles,account.id);
      return '<option value="'+esc(m.id)+'" '+(choice.occupied?"disabled":"")+'>'+esc(m.display_name+(choice.occupied?" · 已绑定 "+choice.accounts.join(" / "):m.id===account.member_id?" · 当前关联":" · 未绑定"))+'</option>';
    }).join("");
    if(rows.some(m=>m.id===candidate&&!memberChoice(m,source.profiles,account.id).occupied))f.member.value=candidate;
    const chosen=source.members.find(m=>m.id===f.member.value);
    host.querySelector("[data-member-hint]").textContent=chosen?"目标名册："+chosen.display_name:"请明确选定目标，不会自动关联。";
  }
  function resetPreview(){
    if(pending)return;
    plan=null;requestId=null;section.hidden=true;section.replaceChildren();status.textContent="";
  }
  function sync(){
    host.querySelector("[data-target-fields]").hidden=f.mode.value==="rename";
    f.member.required=f.mode.value!=="rename";
    host.querySelector("[data-mode-hint]").textContent={
      rename:"新用户名将用于登录，旧名仅保留给该账号；不修改打卡成员。",
      bind:"只移动此账号自己发布的打卡到目标 Member；旧 Member 的手动打卡、历史海报和配图不移动。",
      merge:"仅用于两份档案确实属于同一人。旧 Member 会从名册移除，所有历史记录并入目标；同日活动去重，图片不删除。请先让管理员保存或导出未提交的录入草稿。"
    }[f.mode.value];
    showTargets();
  }
  form.oninput=e=>{if(pending||busy)return;resetPreview();if(e.target===f.query)showTargets()};
  form.onchange=()=>{if(!pending&&!busy){resetPreview();sync()}};
  host.querySelector("[data-suggest]").onclick=()=>{
    if(busy||pending)return;
    resetPreview();const m=suggestMember(f.username.value,source.members,source.profiles,account.id);
    if(m&&(f.mode.value!=="merge"||m.id!==account.member_id)){f.query.value="";showTargets(m.id);status.textContent="找到同名的未占用成员，请核对后预览。"}
    else status.textContent="没有唯一可用同名成员，请手动搜索。";
  };
  host.querySelector("[data-close]").onclick=()=>{
    if(busy||pending){status.textContent="提交结果尚未确认；请重试或刷新核对后再关闭。";return}
    host.hidden=true;host.replaceChildren();delete host.identityCanReplace;delete host.dataset.identityMount;
  };
  form.onsubmit=async e=>{
    e.preventDefault();if(busy||pending)return;
    const invalid=validateIdentityName(f.username.value);
    if(invalid){status.textContent=invalid;return}
    if(f.mode.value!=="rename"&&!f.member.value){status.textContent="请选择目标 Member。";return}
    busy=true;form.querySelector("[data-preview]").disabled=true;status.textContent="正在核对数据库…";
    try{
      plan=await previewIdentity(window.__sb,{userId:account.id,memberId:f.member.value||null,mode:f.mode.value,username:f.username.value});
      if(!alive())return;
      requestId=crypto.randomUUID();const p=plan.preview;
      section.hidden=false;
      section.innerHTML='<h4>确认影响范围</h4><dl><dt>登录名</dt><dd>'+esc(p.old_username)+' → '+esc(p.username)+'</dd>'+
        '<dt>操作</dt><dd>'+esc(labels[p.mode])+'</dd>'+
        (p.mode!=="rename"?'<dt>目标 Member</dt><dd>'+esc(p.target_name)+'</dd><dt>移动打卡</dt><dd>'+p.moved_checkins+' 条</dd><dt>目标已有绘画 / 反思</dt><dd>'+p.target_draw_days+' 天 / '+p.target_reflect_days+' 天</dd><dt>旧档案每日记录 / 重叠日期</dt><dd>'+p.source_activity_rows+' 条 / '+p.overlap_days+' 天</dd><dt>移动历史海报 / 年报配图</dt><dd>'+p.source_archives+' / '+p.moved_art+'</dd>':'')+'</dl>'+
        (p.mode==="merge"?'<p class="identity-warning">旧名册将移除。完整变更前快照可在身份操作历史下载；不能使用普通回收站单条恢复。</p>':'')+
        '<button class="dc-primary" type="button" data-submit>验证 Owner 密码并提交</button>';
      section.querySelector("[data-submit]").onclick=commit;
      status.textContent="请确认以上与预期一致。";
    }catch(e){if(alive())status.textContent=e.message}
    finally{busy=false;form.querySelector("[data-preview]").disabled=false}
  };
  async function commit(){
    if(!plan||busy)return;
    const btn=section.querySelector("[data-submit]");busy=true;btn.disabled=true;
    try{
      if(!await requireOwnerPassword(window.__sb,"修改成员身份："+labels[plan.preview.mode]))return;
      if(!alive())return;
      pending=true;for(const el of form.elements)el.disabled=true;
      status.textContent="正在提交原子事务…";
      let result;
      try{result=await commitIdentity(window.__sb,plan,requestId)}
      catch(e){
        if(!e.uncertain){pending=false;for(const el of form.elements)el.disabled=false;resetPreview();status.textContent=e.message}
        else{status.textContent=e.message+" 请使用同一操作重试，避免重复写入。";btn.textContent="重试同一次提交"}
        return;
      }
      pending=false;status.textContent="身份事务已完成。";
      notify("成员身份已更新","success");
      // The RPC has committed; an unsuccessful page refresh must not retry a new write.
      try{await window.refreshDrawclubIdentity?.();if(alive()){delete host.identityCanReplace;await onSaved?.(result)}}
      catch(e){status.textContent="已经提交成功；页面刷新失败，请手动刷新网站。"}
    }catch(e){status.textContent=e.message}
    finally{busy=false;btn.disabled=false}
  }
  sync();host.scrollIntoView({block:"nearest",behavior:"smooth"});
}

export async function mountIdentityHistory(host){
  if(!host||!isDrawclubOwner())return;
  if(host.identityCanReplace?.()===false){notify("请先完成或核对正在进行的身份操作。");return}
  delete host.identityCanReplace;delete host.dataset.identityMount;
  host.hidden=false;host.innerHTML='<section class="identity-panel"><div class="identity-heading"><h3>身份操作历史</h3><button data-close>关闭</button></div><p data-records>读取中…</p></section>';
  host.querySelector("[data-close]").onclick=()=>{host.hidden=true;host.replaceChildren()};
  const records=host.querySelector("[data-records]");
  try{
    const rows=await identityHistory(window.__sb);if(!records.isConnected)return;
    records.innerHTML=rows.length?rows.map(r=>'<div class="identity-history-row"><div><b>'+esc(r.result?.old_username)+' → '+esc(r.result?.username)+'</b><small>'+esc(labels[r.mode]||r.mode)+' · '+esc(new Date(r.created_at).toLocaleString())+'</small></div><button data-backup="'+esc(r.id)+'">下载变更前快照</button></div>').join(""):'暂无操作记录';
    records.querySelectorAll("[data-backup]").forEach(b=>b.onclick=async()=>{
      b.disabled=true;try{
        if(!await requireOwnerPassword(window.__sb,"导出成员身份变更快照"))return;
        const data=await identityBackup(window.__sb,b.dataset.backup);
        downloadJson(data,"identity-"+b.dataset.backup+".json");
      }catch(e){notify(e.message)}finally{b.disabled=false}
    });
  }catch(e){records.textContent=e.message}
}
