import { isDrawclubOwner, requireOwnerPassword } from "../api/admin_security.js";

const TABLE_LABELS = {
  profiles: "账号资料",
  members: "成员档案",
  checkins: "打卡记录",
  checkin_images: "作品图片记录",
  daily_activities: "每日活动",
  weekly_reports: "历史海报",
  weekly_report_items: "周报成员记录",
  annual_recap_art: "年度回顾配图",
  annual_recap_settings: "年度回顾设置"
};

const ACTION_LABELS = {INSERT:"新增",UPDATE:"修改",DELETE:"删除",RESTORE:"恢复"};

function escapeHtml(value){
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}
function formatTime(value){
  if(!value)return "时间未知";
  const date=new Date(value);
  return Number.isNaN(date.getTime())?"时间未知":date.toLocaleString("zh-CN",{hour12:false});
}
function operationGroups(rows){
  const groups=new Map();
  for(const row of rows||[]){
    if(!groups.has(row.operation_id)){
      groups.set(row.operation_id,{id:row.operation_id,created_at:row.created_at,actor_name:row.actor_name||"管理员",rows:[]});
    }
    const group=groups.get(row.operation_id);
    group.rows.push(row);
    if(new Date(row.created_at)<new Date(group.created_at))group.created_at=row.created_at;
  }
  return [...groups.values()].sort((a,b)=>new Date(b.created_at)-new Date(a.created_at));
}

export async function openAdminRecovery(){
  if(!isDrawclubOwner()){
    window.showToast?.("只有最高权限管理员可以查看操作日志和回收站。","权限不足","error");
    return;
  }
  document.getElementById("drawclub-admin-recovery")?.remove();

  const modal=document.createElement("div");
  modal.id="drawclub-admin-recovery";
  modal.className="modal-bg detail-viewer-bg";
  modal.style.zIndex="10020";
  modal.innerHTML=[
    '<div class="detail-viewer-card drawclub-recovery-card">',
      '<div class="detail-viewer-head"><div><div class="detail-author">操作日志 / 回收站</div>',
      '<div class="detail-date">删除的数据保留 30 天，可恢复数据库记录及原图片引用。</div></div>',
      '<div class="drawclub-recovery-actions"><button id="drawclub-recovery-refresh" type="button">刷新</button><button id="drawclub-recovery-close" class="secondary" type="button">关闭</button></div></div>',
      '<div class="drawclub-recovery-note">图片文件在回收期内不会从 Storage 物理删除。恢复不会删除或重建 Supabase Authentication 登录账号。</div>',
      '<div id="drawclub-recovery-status" class="detail-date">正在读取记录…</div>',
      '<section class="drawclub-recovery-section"><h3>回收站</h3><div id="drawclub-recycle-list"></div></section>',
      '<section class="drawclub-recovery-section"><h3>最近操作</h3><div id="drawclub-audit-list"></div></section>',
    '</div>'
  ].join("");

  const styleId="drawclub-admin-recovery-style";
  if(!document.getElementById(styleId)){
    const style=document.createElement("style");
    style.id=styleId;
    style.textContent=[
      ".drawclub-recovery-card{width:min(900px,calc(100% - 28px));max-height:88vh;overflow:auto}",
      ".drawclub-recovery-card .detail-viewer-head{display:flex;gap:12px;align-items:center;justify-content:space-between}",
      ".drawclub-recovery-actions{display:flex;gap:8px;flex-wrap:wrap}",
      ".drawclub-recovery-note{margin:12px 0;padding:10px 12px;border-radius:10px;background:rgba(120,120,120,.09);font-size:13px;line-height:1.55}",
      ".drawclub-recovery-section{margin-top:20px}",
      ".drawclub-recovery-section h3{margin:0 0 10px;font-size:15px}",
      ".drawclub-recovery-row{display:flex;gap:14px;align-items:center;justify-content:space-between;padding:12px 0;border-bottom:1px solid var(--line,#ddd)}",
      ".drawclub-recovery-row:last-child{border-bottom:0}",
      ".drawclub-recovery-main{min-width:0;flex:1}",
      ".drawclub-recovery-main strong{display:block;font-size:14px}",
      ".drawclub-recovery-main p{margin:4px 0 0;color:var(--muted,#777);font-size:12px;line-height:1.5;overflow-wrap:anywhere}",
      ".drawclub-recovery-row button{flex:none}",
      ".drawclub-recovery-empty{padding:14px 0;color:var(--muted,#777);font-size:13px}",
      "@media(max-width:600px){.drawclub-recovery-card .detail-viewer-head{align-items:flex-start;flex-direction:column}.drawclub-recovery-row{align-items:flex-start;flex-direction:column}}"
    ].join("");
    document.head.appendChild(style);
  }
  document.body.appendChild(modal);

  const status=modal.querySelector("#drawclub-recovery-status");
  const recycleList=modal.querySelector("#drawclub-recycle-list");
  const auditList=modal.querySelector("#drawclub-audit-list");
  let busy=false;

  const close=()=>{if(!busy)modal.remove();};
  modal.querySelector("#drawclub-recovery-close").onclick=close;
  modal.querySelector("#drawclub-recovery-refresh").onclick=load;
  modal.onclick=e=>{if(e.target===modal)close();};

  async function load(){
    if(busy)return;
    busy=true;
    status.textContent="正在读取记录…";
    recycleList.innerHTML="";
    auditList.innerHTML="";
    try{
      const sb=window.__sb;
      const [recycleResult,auditResult]=await Promise.all([
        sb.from("admin_recycle_bin").select("id,operation_id,table_name,record_id,actor_name,created_at,expires_at,restored_at").order("created_at",{ascending:false}).limit(250),
        sb.from("admin_audit_log").select("operation_id,actor_name,action,table_name,record_id,created_at").order("created_at",{ascending:false}).limit(100)
      ]);
      if(recycleResult.error)throw new Error("回收站读取失败："+recycleResult.error.message);
      if(auditResult.error)throw new Error("操作日志读取失败："+auditResult.error.message);

      const groups=operationGroups(recycleResult.data||[]);
      if(!groups.length){
        recycleList.innerHTML='<div class="drawclub-recovery-empty">暂无可恢复记录。</div>';
      }else{
        recycleList.innerHTML=groups.map(group=>{
          const pending=group.rows.filter(row=>!row.restored_at);
          const expired=pending.length>0&&pending.every(row=>new Date(row.expires_at)<=new Date());
          const restored=pending.length===0;
          const counts={};
          group.rows.forEach(row=>{counts[row.table_name]=(counts[row.table_name]||0)+1;});
          const summary=Object.entries(counts).map(([table,count])=>(TABLE_LABELS[table]||table)+" "+count+" 条").join("、");
          const state=restored?"已恢复":expired?"已过期":pending.length+" 条可恢复";
          const button=restored||expired?"":'<button type="button" data-restore="'+escapeHtml(group.id)+'">恢复这组数据</button>';
          return '<div class="drawclub-recovery-row"><div class="drawclub-recovery-main"><strong>'+escapeHtml(state)+' · '+escapeHtml(summary)+'</strong><p>'+escapeHtml(formatTime(group.created_at))+' · 操作者：'+escapeHtml(group.actor_name)+'<br>操作编号：'+escapeHtml(group.id)+'</p></div>'+button+'</div>';
        }).join("");
      }

      const audit=auditResult.data||[];
      auditList.innerHTML=audit.length?audit.map(row=>{
        const action=ACTION_LABELS[row.action]||row.action;
        const table=TABLE_LABELS[row.table_name]||row.table_name;
        return '<div class="drawclub-recovery-row"><div class="drawclub-recovery-main"><strong>'+escapeHtml(action)+' · '+escapeHtml(table)+'</strong><p>'+escapeHtml(formatTime(row.created_at))+' · '+escapeHtml(row.actor_name||"管理员")+(row.record_id?" · 记录 "+escapeHtml(row.record_id):"")+'</p></div></div>';
      }).join(""):'<div class="drawclub-recovery-empty">暂无操作日志。</div>';

      status.textContent="回收站 "+groups.length+" 组 · 操作日志 "+audit.length+" 条（最多显示最近 100 条）。";
      recycleList.querySelectorAll("[data-restore]").forEach(button=>{
        button.onclick=()=>restore(button.dataset.restore);
      });
    }catch(error){
      status.textContent=error.message||"读取失败";
    }finally{
      busy=false;
    }
  }

  async function restore(operationId){
    if(busy)return;
    const {data:rows,error:readError}=await window.__sb.from("admin_recycle_bin")
      .select("id,operation_id,table_name,record_id,actor_name,created_at,expires_at,restored_at")
      .eq("operation_id",operationId);
    if(readError){
      window.showToast?.("读取待恢复记录失败："+readError.message,"回收站","error");
      return;
    }
    const count=(rows||[]).filter(row=>!row.restored_at&&new Date(row.expires_at)>new Date()).length;
    if(!count){
      window.showToast?.("这组记录已恢复或超过 30 天恢复期限。","无法恢复","error");
      await load();
      return;
    }
    const ok=await window.showConfirm?.({
      title:"恢复这组数据？",
      message:"将尝试恢复 "+count+" 条数据库记录及其原图片引用。若主键已被新记录占用，该条记录会跳过。",
      confirmText:"恢复",
      cancelText:"取消"
    });
    if(!ok)return;
    if(!await requireOwnerPassword(window.__sb,"恢复回收站数据"))return;

    busy=true;
    status.textContent="正在恢复…";
    try{
      const {data,error}=await window.__sb.rpc("restore_drawclub_recycle_operation",{p_operation_id:operationId});
      if(error)throw error;
      window.showToast?.("恢复完成：恢复 "+(data?.restored||0)+" 条，跳过 "+(data?.skipped||0)+" 条。","回收站","success");
    }catch(error){
      status.textContent="恢复失败："+(error?.message||"未知错误");
    }finally{
      busy=false;
    }
    await load();
  }

  await load();
}
