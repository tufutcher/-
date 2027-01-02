import test from "node:test";
import assert from "node:assert/strict";
import {validateIdentityName,memberChoice,suggestMember,previewIdentity,commitIdentity,renameSelf} from "../api/identity.js";
import {signIn,signUp} from "../api/auth.js";

test("Unicode nicknames and emoji allowed, hidden/HTML/control names rejected",()=>{
  assert.equal(validateIdentityName("  人体苦手🐱 #01  "),"");
  for(const n of ["","\u3000\u200b","<script>","A&B","a\tb","a".repeat(49)])assert.ok(validateIdentityName(n),n);
});
test("same-name suggestions do not attach an occupied member; manual target remains separate",()=>{
  const members=[{id:"m1",display_name:"小 砍"},{id:"m2",display_name:"另一个人"}];
  assert.equal(suggestMember("小砍",members,[],"u").id,"m1");
  assert.equal(suggestMember("怪名字🐱",members,[],"u"),null);
  assert.equal(suggestMember("小砍",members,[{id:"other",member_id:"m1",username:"other"}],"u"),null);
  assert.equal(memberChoice(members[1],[{id:"u",member_id:"m2",username:"u"}],"u").occupied,false);
});
test("new username resolves stable synthetic address; no deterministic fallback",async()=>{
  const calls=[],sb={rpc:async(name,args)=>{calls.push([name,args]);return {data:"stable123@drawclub.app"}},auth:{signInWithPassword:async payload=>{calls.push(payload);return {data:{user:{id:"same"}}}}}};
  const r=await signIn(sb,"新名字🐱","password");
  assert.equal(r.user.id,"same");
  assert.deepEqual(calls[0],["drawclub_resolve_login",{p_username:"新名字🐱"}]);
  assert.equal(calls[1].email,"stable123@drawclub.app");
  const denied=await signIn({rpc:async()=>({data:null}),auth:{signInWithPassword:()=>{throw Error("must not call")}}},"旧名","password");
  assert.equal(denied.user,null);
});
test("owner preview pins mode and member; retry uses same request id",async()=>{
  const calls=[],sb={rpc:async(name,args)=>{calls.push([name,args]);return name==="drawclub_preview_identity"?{data:{user:"u",mode:"merge",version:"v"}}:{data:{completed:true,operation_id:args.p_request}}}};
  const plan=await previewIdentity(sb,{userId:"u",memberId:"m",mode:"merge",username:"昵称"});
  await commitIdentity(sb,plan,"same-request");await commitIdentity(sb,plan,"same-request");
  assert.deepEqual(calls[1],calls[2]);
  assert.equal(calls[1][1].p_target,"m");assert.equal(calls[1][1].p_expected,"v");
});
test("self rename cannot submit a Member identity",async()=>{
  let args;
  const sb={rpc:async(n,p)=>{assert.equal(n,"drawclub_rename_self");args=p;return {data:"新名"}}};
  assert.equal(await renameSelf(sb,"旧名","新名"),"新名");assert.deepEqual(args,{p_expected:"旧名",p_username:"新名"});
});
test("fresh registration generates synthetic address and uses transactional registration RPC",async()=>{
  const calls=[];let email;
  const query={select(){return this},eq(){return this},maybeSingle:async()=>({data:{active:true,max_uses:1,used_count:0}})};
  const sb={from(table){assert.equal(table,"invite_codes");return query},
    rpc:async(n,p)=>{calls.push([n,p]);return {data:n==="drawclub_username_available"?true:"u"}},
    auth:{getSession:async()=>({data:{session:null}}),signUp:async p=>{email=p.email;return {data:{user:{id:"u"},session:{}}}}}};
  const result=await signUp(sb,"奇怪用户名🐱","pass","invite");
  assert.equal(result.user.id,"u");assert.match(email,/^[a-f0-9]{32}@drawclub\.app$/);
  assert.deepEqual(calls[1],["drawclub_register_profile",{p_username:"奇怪用户名🐱",p_invite:"invite"}]);
});
test("uncertain server response retains explicit request identity",async()=>{
  const plan={params:{p_user:"u"},preview:{version:"v"}};
  await assert.rejects(commitIdentity({rpc:async()=>({data:null,error:{message:"network"}})},plan,"r"),e=>e.uncertain===true);
});
