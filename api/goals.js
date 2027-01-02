import {loadProfileCheckins} from "./checkin.js";
import {loadDailyActivityReports} from "./daily_activity.js";
import {buildGoalDataset} from "../modules/goal_data.js";

export async function listMemberGoals(sb,userId){
  const rows=[];
  for(let offset=0;;offset+=500){
    let q=sb.from("member_goals").select("*");
    if(userId)q=q.eq("user_id",userId);
    const {data,error}=await q.order("created_at",{ascending:false}).order("id").range(offset,offset+499);
    if(error)throw goalError(error);
    rows.push(...(data||[]));if((data||[]).length<500)return rows;
  }
}
export async function loadGoalDataset(sb,profile){
  const [checkins,reports]=await Promise.all([
    loadProfileCheckins(sb,profile,{strict:true}),
    loadDailyActivityReports(sb,{...(profile.member_id?{memberId:profile.member_id}:{profileId:profile.id}),requireEffective:true})
  ]);
  return buildGoalDataset(checkins,reports,profile);
}
function goalError(error){
  const msg=String(error?.message||error);
  if(["42P01","PGRST205","PGRST202","42883"].includes(error?.code))return new Error("目标功能尚未启用：请管理员先完成数据库迁移。");
  const known={GOAL_LIMIT:"最多同时启用 3 个目标（含尚未开始的目标）。",GOAL_INVALID_RANGE:"请选择有效日期范围，最多 366 天。",GOAL_INVALID_TARGET:"目标数量超出本周期可完成的范围。循环月目标最多28天，循环年目标最多365天。",GOAL_INVALID_TAGS:"请选择 1–3 个不同标签。",GOAL_STALE:"目标已被修改或结束。请刷新后重试。",GOAL_LOGIN_REQUIRED:"请重新登录。"};
  return new Error(Object.entries(known).find(([k])=>msg.includes(k))?.[1]||msg);
}
export async function saveMemberGoal(sb,params){
  let result;
  try{result=await sb.rpc("save_member_goal",params)}catch(e){throw Object.assign(new Error(e.message||"网络错误"),{uncertain:true})}
  const {data,error}=result;
  if(error)throw Object.assign(goalError(error),{uncertain:!error.code||String(error.code).startsWith("08")||error.code==="PGRST000"});
  if(data!==params.p_id)throw Object.assign(new Error("保存结果未确认，请勿重复新建；刷新核对或重试原操作。"),{uncertain:true});
  return data;
}
export async function stopMemberGoal(sb,id){
  const {data,error}=await sb.rpc("stop_member_goal",{p_id:id});
  if(error)throw goalError(error);if(data!==true)throw new Error("停止失败，目标可能已结束。请刷新核对。");
}
