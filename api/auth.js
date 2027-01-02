import { checkInvite } from "./invite.js";
import {normalizeIdentityName,validateIdentityName,identityError} from "./identity.js";

// Login directory resolves only synthetic Drawclub addresses. Auth id and password never change on rename.
export async function signIn(sb, username, password){
  try{
    const {data:email,error:resolveError}=await sb.rpc("drawclub_resolve_login",{p_username:normalizeIdentityName(username)});
    if(resolveError)return {user:null,error:identityError(resolveError).message};
    if(typeof email!=="string"||!email)return {user:null,error:"用户名或密码不正确。若刚改名，请使用新的用户名。"};
    const result=await sb.auth.signInWithPassword({email,password});
    if(result.error)return {user:null,error:"用户名或密码不正确。"};
    return {user:result.data.user,error:null};
  }catch(e){return {user:null,error:e.message||"登录失败，请重试。"}}
}

export async function signUp(sb, username, password, invite){
  username=normalizeIdentityName(username);
  const invalid=validateIdentityName(username);
  if(invalid)return {user:null,error:invalid};
  try{
    // If signup created an Auth session but the registration transaction failed,
    // resume it on this browser instead of creating another random Auth account.
    let current=(await sb.auth.getSession()).data?.session?.user||null;
    if(current){
      const {data:profile,error}=await sb.from("profiles").select("id,username").eq("id",current.id).maybeSingle();
      if(error)return {user:null,error:"无法确认已有账号："+error.message};
      if(profile){
        if(profile.username===username)return {user:current,error:null};
        return {user:null,error:"当前账号已注册，请使用登录。"};
      }
      if(!current.email||!/^[a-z0-9]+@drawclub\.app$/i.test(current.email))return {user:null,error:"已有未完成的账号，请联系管理员。"};
      // Reconfirm the pending session's password rather than silently changing account ownership.
      const confirmed=await sb.auth.signInWithPassword({email:current.email,password});
      if(confirmed.error||confirmed.data?.user?.id!==current.id)return {user:null,error:"此前注册尚未完成，请输入当时设置的密码继续。"};
      current=confirmed.data.user;
    }
    const available=await sb.rpc("drawclub_username_available",{p_username:username});
    if(available.error)return {user:null,error:identityError(available.error).message};
    if(available.data!==true)return {user:null,error:"用户名已被占用，请换一个。"};
    const inviteCheck=await checkInvite(sb,invite);
    if(!inviteCheck.ok)return {user:null,error:inviteCheck.error||"邀请码不正确"};
    if(!current){
      // The synthetic address is permanent and independent of any user-visible name.
      const email=crypto.randomUUID().replaceAll("-","")+"@drawclub.app";
      const result=await sb.auth.signUp({email,password});
      if(result.error)return {user:null,error:result.error.message};
      current=result.data.user;
      if(!current||!result.data.session)return {user:null,error:"注册需要即时登录会话，请管理员检查 Supabase 邮箱确认设置。"};
    }
    const {data,error}=await sb.rpc("drawclub_register_profile",{p_username:username,p_invite:invite});
    if(error||data!==current.id)return {user:null,error:(error?identityError(error).message:"注册结果待确认")+"。可在当前浏览器重试注册，不必重新创建账号。"};
    return {user:current,error:null};
  }catch(e){return {user:null,error:e.message||"注册失败，请在当前浏览器重试。"}}
}

export async function getCurrentUser(sb){
  const result=await sb.auth.getUser();
  return result.data?.user||null;
}
