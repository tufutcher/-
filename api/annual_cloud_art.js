// Private shared annual artwork. No service-role key is used in the browser.
const BUCKET="annual-recap";
const missingSchema=e=>["42P01","PGRST205","PGRST204","PGRST202","42883"].includes(e?.code);
const migrationMessage="请先在 Supabase SQL Editor 执行 supabase-annual-cloud-art-migration.sql。";
export async function cloudArtRows(sb,d){
  const {data,error}=await sb.from("annual_recap_art").select("*").eq("year",d.year).eq("member_key",d.key);
  if(error){if(missingSchema(error))throw new Error(migrationMessage);throw new Error(error.message);}
  return Object.fromEntries((data||[]).map(r=>[r.side,r]));
}
export async function cloudArtReady(sb,year){
  if(!sb)throw new Error("数据库连接不存在，请刷新网页");
  const session=await sb.auth.getUser();
  if(session.error||!session.data?.user)throw new Error("登录会话无效，请重新登录："+(session.error?.message||"未登录"));
  const {data:profile,error:profileError}=await sb.from("profiles").select("id,username,is_admin").eq("id",session.data.user.id).maybeSingle();
  if(profileError)throw new Error("管理员资料读取失败："+profileError.message);
  if(profile?.is_admin!==true)throw new Error("当前登录账号没有数据库管理员权限，请检查 profiles.is_admin");
  let query=sb.from("annual_recap_art").select("object_path",{count:"exact"}).not("object_path","is",null);
  if(year)query=query.eq("year",year);
  const {data,error,count}=await query.limit(1);
  if(error){if(missingSchema(error))throw new Error(migrationMessage);throw new Error("云端记录查询失败："+error.message);}
  const total=count??(data||[]).length;
  // Verify an existing object can actually be read, not only that its metadata is visible.
  if(data?.[0]?.object_path){
    const {data:signed,error:signError}=await sb.storage.from(BUCKET).createSignedUrl(data[0].object_path,60);
    if(signError||!signed?.signedUrl)throw new Error("可见 "+total+" 张云端记录，但存储读取失败："+(signError?.message||"无法生成访问链接"));
  }
  return {username:profile.username||"管理员",total};
}
export async function loadCloudArtItem(sb,row,{thumbnail=false}={}){
  if(!row?.object_path)return null;
  const storage=sb.storage.from(BUCKET);
  const item={id:row.revision,name:row.filename||"作品",cloud:true,revision:row.revision};
  if(thumbnail){
    const {data,error}=await storage.createSignedUrl(row.object_path,3600);
    if(error||!data?.signedUrl)throw new Error(error?.message||"无法读取云端缩略图");
    return {...item,url:data.signedUrl};
  }
  const {data,error}=await storage.download(row.object_path);
  if(error||!data)throw new Error(error?.message||"无法下载云端作品");
  return {...item,blob:data};
}
async function removeUnreferenced(storage,path){
  if(!path)return "";
  try{const {error}=await storage.remove([path]);return error?"旧文件清理失败："+error.message:"";}
  catch(e){return "旧文件清理失败："+e.message;}
}
export async function writeCloudArt(sb,d,side,item,{onlyMissing=false,expectedRevision=undefined}={}){
  if(!["first","last"].includes(side))throw new Error("未知作品位置");
  const current=(await cloudArtRows(sb,d))[side];
  if(onlyMissing&&current)return {skipped:true};
  if(expectedRevision!==undefined&&(current?.revision||null)!==expectedRevision)throw new Error("该作品已被其他管理员修改，请刷新作品后重试");
  const storage=sb.storage.from(BUCKET);
  let path=null;
  if(item){
    path=d.year+"/"+crypto.randomUUID();
    const {error}=await storage.upload(path,item.blob,{upsert:false,contentType:item.blob.type||"application/octet-stream"});
    if(error)throw new Error("云端上传失败："+error.message);
  }
  let response;
  try{
    response=await sb.rpc("set_annual_recap_art",{p_year:d.year,p_key:d.key,p_side:side,p_path:path,p_filename:item?.name||null,p_expected:current?.revision||null});
  }catch(e){
    // On uncertain network outcome keep the new object; deleting it might break a committed pointer.
    throw new Error("保存结果未确认，请刷新作品核对："+e.message);
  }
  if(response.error){
    // DB conflict / explicit server rejection means the pointer was not committed.
    if(response.error.code==="40001"||missingSchema(response.error)){
      await removeUnreferenced(storage,path);
    }
    throw new Error(response.error.code==="40001"?"其他管理员已修改此作品，请刷新后重试":missingSchema(response.error)?migrationMessage:response.error.message);
  }
  if(!response.data?.row)throw new Error("保存结果未确认，请刷新作品核对");
  // Keep the previous immutable object: the database audit/recycle snapshot points to it.
  const warning=response.data.previous_path?"旧版本图片已保留，可在操作记录 / 回收站中恢复。":"";
  return {item:item?{...item,cloud:true,revision:response.data.row.revision}:null,revision:response.data.row.revision,warning};
}
