// Canonical date-based activity data. Compatibility adapter supplies the proven
// ranking / personal / achievement reducers, never reads archived report rows.
import {blankItem,dates,hasActivity,dateRange,writeDraft,readDraft,clearDraft} from "./weekly_workspace.js";
import {DEFAULT_CHALLENGE_XP} from "../modules/xp_rules.js";

export const dayKey=(start,end)=>"daily:"+start+":"+end;
export function dailyRowsAsReports(rows=[]){
  const grouped=new Map();
  for(const row of rows){
    if(!row.draw&&!row.reflect&&row.challenge_xp===null)continue;
    const key=row.activity_key;
    if(!grouped.has(key)){
      const item=blankItem({id:row.member_id,display_name:row.display_name||""});
      if(row.profile_id){item.profile_id=row.profile_id;item.id="profile:"+row.profile_id;}
      else if(!row.member_id)item.id=key.slice(7);
      grouped.set(key,item);
    }
    const item=grouped.get(key),day=row.day;
    if(row.draw)item.checkin_dates.push(day);
    if(row.reflect)item.reflection_dates.push(day);
    if(row.challenge_xp!==null){item.challenge_dates.push(day);if(row.challenge_xp!==DEFAULT_CHALLENGE_XP)item.challenge_xp_overrides[day]=row.challenge_xp}
  }
  for(const i of grouped.values()){i.checkin_dates=dates(i.checkin_dates);i.reflection_dates=dates(i.reflection_dates);i.challenge_dates=dates(i.challenge_dates)}
  return [{id:"daily-activity-data",challenge_xp:DEFAULT_CHALLENGE_XP,weekly_report_items:[...grouped.values()]}];
}
export async function loadDailyActivityReports(sb,{memberId,profileId,start,end,requireEffective=false}={}){
  // Read the derived union, never write an automatic note reflection into the manual grid.
  async function read(effective){
    const rows=[],size=500;
    for(let offset=0;;offset+=size){
      let q=sb.from(effective?"drawclub_effective_daily_activities":"daily_activities")
        .select(effective?"activity_key,member_id,profile_id,display_name,day,draw,reflect,challenge_xp":"activity_key,member_id,display_name,day,draw,reflect,challenge_xp");
      if(memberId)q=/^[0-9a-f-]{36}$/i.test(memberId)?q.eq("member_id",memberId):q.eq("activity_key","legacy:"+memberId);
      else if(profileId)q=q.eq("activity_key","profile:"+profileId);
      if(start)q=q.gte("day",start);
      if(end)q=q.lte("day",end);
      const {data,error}=await q.order("activity_key",{ascending:true}).order("day",{ascending:true}).range(offset,offset+size-1);
      if(error)throw Object.assign(new Error("每日活动数据读取失败："+error.message),{code:error.code});
      rows.push(...(data||[]));if((data||[]).length<size)return dailyRowsAsReports(rows);
    }
  }
  try{return await read(true)}catch(e){
    if(!requireEffective&&["42P01","PGRST205"].includes(e.code))return await read(false);
    throw e;
  }
}
export async function loadNoteReflectionDays(sb,start,end){
  const rows=[];
  for(let offset=0;;offset+=500){
    const {data,error}=await sb.from("drawclub_note_reflections").select("member_id,day,activity_key")
      .gte("day",start).lte("day",end).order("activity_key").order("day").range(offset,offset+499);
    if(error)throw new Error("网站反思读取失败："+error.message);
    rows.push(...(data||[]));if((data||[]).length<500)return rows;
  }
}
export function dailyReport(snapshot){
  const archived=dailyRowsAsReports(snapshot.rows)[0].weekly_report_items;
  const byId=new Map(archived.filter(x=>x.member_id).map(x=>[x.member_id,x]));
  return {id:dayKey(snapshot.start_date,snapshot.end_date),title:"创作数据录入",start_date:snapshot.start_date,end_date:snapshot.end_date,
    weekly_report_items:(snapshot.members||[]).map((member,index)=>({...blankItem(member,index),...(byId.get(member.id)||{}),display_name:member.display_name}))};
}
export function buildDailyChanges(report,baseRows=[]){
  const period=dateRange(report.start_date,report.end_date),base=new Map(baseRows.filter(r=>r.member_id).map(r=>[r.member_id+"|"+r.day,r]));
  const changes=[];
  for(const item of report.weekly_report_items||[]){
    if(!item.member_id)continue;
    for(const day of period){
      const old=base.get(item.member_id+"|"+day),draw=hasActivity(item,day,"draw"),reflect=hasActivity(item,day,"reflect"),
        challenge_xp=hasActivity(item,day,"challenge")?Number(item.challenge_xp_overrides?.[day]??DEFAULT_CHALLENGE_XP):null;
      if(draw!==Boolean(old?.draw)||reflect!==Boolean(old?.reflect)||challenge_xp!==(old?.challenge_xp??null))
        changes.push({member_id:item.member_id,day,draw,reflect,challenge_xp});
    }
  }
  return changes;
}
export function dailyPayload(report,version,baseRows){
  return {p_start:report.start_date,p_end:report.end_date,p_expected:version,p_request_id:crypto.randomUUID(),p_changes:buildDailyChanges(report,baseRows)};
}
function rpcError(error){
  const msg=String(error?.message||error||"未知错误");
  if(["PGRST202","42883"].includes(error?.code))return Object.assign(new Error("请先执行 supabase-daily-activity-migration.sql。"),{definite:true});
  if(error?.code==="40001"||msg.includes("WEEKLY_CONFLICT"))return Object.assign(new Error("这个日期范围已被其他管理员修改，草稿已保留。请复制数据后刷新核对。"),{conflict:true});
  return Object.assign(new Error(msg),{definite:/^[0-9A-Z]{5}$/.test(error?.code||"")&&!String(error.code).startsWith("08")});
}
function validate(snapshot,start,end){
  if(!snapshot?.version||snapshot.start_date!==start||snapshot.end_date!==end||!Array.isArray(snapshot.rows)||!Array.isArray(snapshot.members))throw new Error("数据库未返回完整日期区间，请保留草稿重试。");
  return snapshot;
}
export async function loadDailyWorkspace(sb,start,end){
  const {data,error}=await sb.rpc("get_drawclub_daily_workspace",{p_start:start,p_end:end});if(error)throw rpcError(error);
  return validate(data,start,end);
}
export async function commitDailyWorkspace(sb,payload){
  const {data,error}=await sb.rpc("save_drawclub_daily_workspace",payload);if(error)throw rpcError(error);
  return validate(data,payload.p_start,payload.p_end);
}
export const readDailyDraft=(user,start,end,storage=localStorage)=>readDraft(user,dayKey(start,end),storage);
export const writeDailyDraft=(user,start,end,data,storage=localStorage)=>writeDraft(user,dayKey(start,end),data,storage);
export const clearDailyDraft=(user,start,end,storage=localStorage)=>clearDraft(user,dayKey(start,end),storage);
export function listOldWeeklyDrafts(user,storage=localStorage){
  const prefix="drawclub:weekly-draft:v2:"+user+":";
  const out=[];
  try{for(let i=0;i<storage.length;i++){
    const k=storage.key(i);if(!k?.startsWith(prefix)||k.slice(prefix.length).startsWith("daily:"))continue;
    const draft=JSON.parse(storage.getItem(k)||"null");if(draft?.report?.id)out.push(draft);
  }}catch{}
  return out;
}
export function listDailyDrafts(user,storage=localStorage){
  const prefix="drawclub:weekly-draft:v2:"+user+":daily:";
  const out=[];
  try{for(let i=0;i<storage.length;i++){
    const k=storage.key(i);if(!k?.startsWith(prefix))continue;
    const draft=JSON.parse(storage.getItem(k)||"null");if(draft?.report?.start_date&&draft.report.end_date)out.push(draft);
  }}catch{}
  return out.sort((a,b)=>(b.updatedAt||0)-(a.updatedAt||0));
}
