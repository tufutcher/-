import { getReflectionDates, DEFAULT_CHALLENGE_XP } from "../modules/xp_rules.js";

const datePattern=/^\d{4}-\d{2}-\d{2}$/;
export const clone=value=>JSON.parse(JSON.stringify(value));
export const dates=values=>[...new Set((Array.isArray(values)?values:[]).map(v=>String(v).slice(0,10)).filter(v=>datePattern.test(v)))].sort();
export function dateRange(start,end){
  if(!datePattern.test(start||"")||!datePattern.test(end||""))return [];
  const a=Date.parse(start+"T00:00:00Z"),b=Date.parse(end+"T00:00:00Z"),n=(b-a)/86400000+1;
  return Number.isInteger(n)&&n>0&&n<=366?Array.from({length:n},(_,i)=>new Date(a+i*86400000).toISOString().slice(0,10)):[];
}
export function blankItem(member,order=0){
  return {member_id:member.id,display_name:member.display_name,checkin_dates:[],reflection_dates:[],
    challenge_dates:[],challenge_xp_overrides:{},cover_image_url:"",cover_storage_path:"",summary:"",nickname_title:"",sort_order:order};
}
export function normalizeItem(item){
  const challenge=dates(item.challenge_dates), overrides={};
  for(const date of challenge){
    const raw=item.challenge_xp_overrides?.[date];
    if(raw!==undefined&&raw!==null&&raw!==""&&Number.isInteger(Number(raw))&&Number(raw)>=0&&Number(raw)<=1000&&Number(raw)!==DEFAULT_CHALLENGE_XP)overrides[date]=Number(raw);
  }
  return {id:item.id||null,member_id:item.member_id||null,display_name:item.display_name||"",
    checkin_dates:dates(item.checkin_dates),reflection_dates:getReflectionDates(item),challenge_dates:challenge,
    challenge_xp_overrides:overrides,cover_image_url:item.cover_image_url??"",cover_storage_path:item.cover_storage_path??"",
    summary:item.summary??"",nickname_title:item.nickname_title??"",sort_order:Number.isFinite(Number(item.sort_order))?Number(item.sort_order):0};
}
export const activityFields={draw:"checkin_dates",reflect:"reflection_dates",challenge:"challenge_dates"};
export function hasActivity(item,date,kind){
  return (kind==="reflect"?getReflectionDates(item):item[activityFields[kind]]||[]).includes(date);
}
export function setActivity(item,date,kind,on){
  const field=activityFields[kind];if(!field||!datePattern.test(date))return;
  const list=new Set(kind==="reflect"?getReflectionDates(item):dates(item[field]));
  if(on)list.add(date);else list.delete(date);
  item[field]=[...list].sort();
  if(kind==="reflect")item.deep_reflection_dates=[];
  if(kind==="challenge"&&!on&&item.challenge_xp_overrides)delete item.challenge_xp_overrides[date];
}
// Same action + same member gives a date range; same date gives a member range.
// Diagonal endpoints intentionally affect only the last cell (no surprise rectangle).
export function rangeCells(anchor,target,visibleRows,visibleDates){
  if(!anchor||anchor.kind!==target.kind)return [target];
  if(anchor.key===target.key){
    const a=visibleDates.indexOf(anchor.date),b=visibleDates.indexOf(target.date);
    if(a>=0&&b>=0)return visibleDates.slice(Math.min(a,b),Math.max(a,b)+1).map(date=>({...target,date}));
  }
  if(anchor.date===target.date){
    const a=visibleRows.indexOf(anchor.key),b=visibleRows.indexOf(target.key);
    if(a>=0&&b>=0)return visibleRows.slice(Math.min(a,b),Math.max(a,b)+1).map(key=>({...target,key}));
  }
  return [target];
}
export function itemKey(item){return item.id?"item:"+item.id:"member:"+item.member_id}
export const hasData=item=>Boolean(item.id||item.include_empty||item.checkin_dates?.length||getReflectionDates(item).length||item.challenge_dates?.length||item.summary||item.cover_image_url||item.nickname_title);
const patchFields=["title","start_date","end_date","theme_color","event_notes","contributors","poster_columns","poster_name_font","poster_card_font","poster_event_font","hide_member_text"];
export function savePayload(report,version,removeIds=[]){
  const patch={};for(const key of patchFields)if(report[key]!==undefined)patch[key]=report[key];
  return {p_report_id:report.id,p_expected:version,p_request_id:crypto.randomUUID(),
    p_patch:patch,p_items:(report.weekly_report_items||[]).filter(hasData).map(normalizeItem),p_remove_ids:[...new Set(removeIds)]};
}
function rpcError(error){
  const msg=String(error?.message||error||"未知错误");
  if(["PGRST202","42883"].includes(error?.code))return Object.assign(new Error("请先执行 supabase-weekly-workspace-migration.sql，旧版保存已停用。"),{definite:true});
  if(error?.code==="40001"||msg.includes("WEEKLY_CONFLICT"))return Object.assign(new Error("云端记录已被其他管理员修改。你的草稿仍在本机，请导出草稿并重新载入后核对。"),{conflict:true});
  return Object.assign(new Error(msg),{definite:/^[0-9A-Z]{5}$/.test(error?.code||"") && !String(error.code).startsWith("08")});
}
export async function loadWeeklyWorkspace(sb,id){
  const {data,error}=await sb.rpc("get_drawclub_weekly_workspace",{p_report_id:id});
  if(error)throw rpcError(error);
  if(!data?.report?.id||!data.version||!Array.isArray(data.items))throw new Error("数据库未返回完整报告");
  return data;
}
export async function commitWeeklyWorkspace(sb,payload){
  const {data,error}=await sb.rpc("save_drawclub_weekly_workspace",payload);
  if(error)throw rpcError(error);
  if(!data?.report?.id||!data.version||!Array.isArray(data.items))throw new Error("结果未确认，请原样重试；不要清除草稿。");
  return data;
}
export const workspaceReport=snapshot=>({...clone(snapshot.report),weekly_report_items:clone(snapshot.items)});
// Account + report scoped; both editing views use the same draft.
const draftKey=(userId,reportId)=>"drawclub:weekly-draft:v2:"+userId+":"+reportId;
export function readDraft(userId,reportId,storage=localStorage){
  try{const draft=JSON.parse(storage.getItem(draftKey(userId,reportId))||"null");
    return draft?.report?.id===reportId&&typeof draft.version==="string"?draft:null;
  }catch{return null}
}
export function writeDraft(userId,reportId,draft,storage=localStorage){
  try{storage.setItem(draftKey(userId,reportId),JSON.stringify({...draft,updatedAt:Date.now()}));return true}catch{return false}
}
export function clearDraft(userId,reportId,storage=localStorage){
  try{storage.removeItem(draftKey(userId,reportId));return true}catch{return false}
}
export function downloadDraft(data,filename="weekly-draft.json"){
  const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:"application/json"}));
  const link=document.createElement("a");link.href=url;link.download=filename;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
export function cellText(item,date,report){
  const code=[];if(hasActivity(item,date,"draw"))code.push("D");if(hasActivity(item,date,"reflect"))code.push("R");
  if(hasActivity(item,date,"challenge"))code.push("C:"+Number(item.challenge_xp_overrides?.[date]??DEFAULT_CHALLENGE_XP));
  return code.join("+")||"-";
}
// Date headers and named members are mandatory; blank cells mean unchanged.
export function parseGridPaste(input,items,period){
  const rows=String(input).trimEnd().split(/\r?\n/).map(row=>row.split("\t"));
  const headers=rows.shift()||[],days=headers.slice(1).map(x=>x.trim());
  if(!days.length||new Set(days).size!==days.length||days.some(d=>!period.includes(d)))throw new Error("首行应为「成员」及本期完整日期（YYYY-MM-DD），列不可重复。");
  const ops=[],seen=new Set();
  for(const row of rows){
    const name=(row[0]||"").trim();if(!name)continue;
    const matches=items.filter(item=>item.display_name===name);
    if(matches.length!==1||seen.has(name)||row.length>headers.length)throw new Error("成员名称不存在、重复或列数错误："+name);
    seen.add(name);
    for(let i=0;i<days.length;i++){
      const raw=(row[i+1]||"").trim().toUpperCase();
      if(!raw)continue;
      const tokens=raw==="-"?[]:raw.split("+");
      if(tokens.some(t=>!(/^(D|R|C(?::(?:0|[1-9]\d{0,2}|1000))?)$/.test(t)))||new Set(tokens.map(t=>t[0])).size!==tokens.length)throw new Error(name+" "+days[i]+"：使用 D、R、C:5 或 -");
      const c=tokens.find(t=>t[0]==="C");
      ops.push({key:itemKey(matches[0]),date:days[i],draw:tokens.includes("D"),reflect:tokens.includes("R"),challenge:!!c,xp:c?.includes(":")?Number(c.split(":")[1]):DEFAULT_CHALLENGE_XP});
    }
  }
  return ops;
}
