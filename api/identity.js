const errors={
 IDENTITY_INVALID_NAME:"用户名需为 1–48 个字符，可用中文、英文、数字和表情；不能含控制字符或 HTML 标记字符。",
 IDENTITY_NAME_TAKEN:"这个用户名已被占用或是其他账号曾使用的登录名。",
 IDENTITY_LOGIN_REQUIRED:"请登录后重试。",
 IDENTITY_ALREADY_REGISTERED:"当前登录账号已有个人档案。",
 IDENTITY_INVITE_INVALID:"邀请码无效、已用完或刚被其他人使用。",
 IDENTITY_STALE:"资料或历史记录已经变化，请重新预览后确认。",
 IDENTITY_PROFILE_MISSING:"账号档案不存在，请刷新。",
 IDENTITY_MEMBER_MISSING:"名册成员不存在，请刷新。",
 IDENTITY_MEMBER_OCCUPIED:"该成员已被其他账号绑定或已有其他账号的打卡，不能接管。",
 IDENTITY_SOURCE_SHARED:"旧成员包含另一个账号的关联记录，请先人工核对。",
 IDENTITY_CHECKIN_CONFLICT:"该账号有第三个 Member 的打卡，请先人工核对。",
 IDENTITY_CLAIMED_PROXY_CONFLICT:"账号有已认领的历史代录，不能直接重新关联。仅在确认是同一人时选择合并历史。",
 IDENTITY_ARCHIVE_CONFLICT:"两份成员在同一历史海报中有各自的记录，或历史引用冲突；为保留图片和总结，暂不合并。",
 IDENTITY_ANNUAL_ART_CONFLICT:"两份档案有同年度、同位置的年报图片，需先确认保留哪张。",
 IDENTITY_UNKNOWN_MEMBER_REFERENCE:"发现额外的成员关联表，未执行合并，需要人工核对。",
 IDENTITY_NO_DUPLICATE:"没有可合并的旧名册；请选择仅关联。",
 IDENTITY_SELECT_MEMBER:"请选择要关联的名册成员。",
 IDENTITY_REQUEST_CONFLICT:"请求已被其他操作使用，请刷新核对。",
};
export function identityError(err){
  const message=String(err?.message||err||"未知错误");
  const known=Object.entries(errors).find(([key])=>message.includes(key));
  const missing=["PGRST202","42883","PGRST205","42P01"].includes(err?.code);
  return Object.assign(new Error(missing?"成员身份功能尚未部署，请先完成身份数据库迁移。":known?.[1]||message),{code:err?.code,uncertain:!err?.code||String(err.code).startsWith("08")||err.code==="PGRST000"});
}
export function normalizeIdentityName(name){return String(name??"").trim()}
export function rosterMatchName(name){return normalizeIdentityName(name).replace(/\s+/g,"").toLowerCase()}
export function validateIdentityName(value){
  const n=normalizeIdentityName(value);
  if([...n].length<1||[...n].length>48||/[<>&"'`\x00-\x1f\x7f]/.test(n)||!n.replace(/[\s\u200b\ufeff]/g,""))return errors.IDENTITY_INVALID_NAME;
  return "";
}
export function memberChoice(member,profiles,userId){
  const others=profiles.filter(p=>p.member_id===member.id&&p.id!==userId);
  return {id:member.id,label:member.display_name,occupied:others.length>0,accounts:others.map(p=>p.username)};
}
export function suggestMember(username,members,profiles,userId){
  const normalized=rosterMatchName(username);
  const matches=members.filter(m=>rosterMatchName(m.display_name)===normalized&&!memberChoice(m,profiles,userId).occupied);
  return matches.length===1?matches[0]:null;
}
async function rpc(sb,name,args){
  try{const {data,error}=await sb.rpc(name,args);if(error)throw identityError(error);return data}
  catch(e){if(e?.uncertain!==undefined)throw e;throw identityError(e)}
}
export async function renameSelf(sb,expected,username){
  const n=normalizeIdentityName(username);
  const validation=validateIdentityName(n);if(validation)throw new Error(validation);
  const data=await rpc(sb,"drawclub_rename_self",{p_expected:expected,p_username:n});
  if(data!==n)throw Object.assign(new Error("改名结果尚未确认，请刷新核对。"),{uncertain:true});
  return data;
}
export async function previewIdentity(sb,{userId,memberId,mode,username}){
  const params={p_user:userId,p_target:mode==="rename"?null:memberId,p_mode:mode,p_username:normalizeIdentityName(username)};
  const preview=await rpc(sb,"drawclub_preview_identity",params);
  if(!preview?.version||preview.user!==userId||preview.mode!==mode)throw new Error("预览数据异常，未执行修改。");
  return {params,preview};
}
export async function commitIdentity(sb,planned,requestId){
  const result=await rpc(sb,"drawclub_commit_identity",{...planned.params,p_expected:planned.preview.version,p_request:requestId});
  if(result?.operation_id!==requestId||result.completed!==true)throw Object.assign(new Error("提交结果未确认，请使用同一次请求重试。"),{uncertain:true});
  return result;
}
export async function identityHistory(sb){
  const {data,error}=await sb.from("drawclub_identity_operations").select("id,user_id,mode,result,created_at").order("created_at",{ascending:false}).limit(50);
  if(error)throw identityError(error);return data||[];
}
export async function identityBackup(sb,id){
  const {data,error}=await sb.from("drawclub_identity_operations").select("*").eq("id",id).single();
  if(error)throw identityError(error);return data;
}
