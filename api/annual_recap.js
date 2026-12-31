// Read all pages rather than relying on the default Supabase 1000-row limit.
async function pages(sb,table,columns="*"){
  const result=[];
  for(let offset=0;;offset+=500){
    const {data,error}=await sb.from(table).select(columns).order("id",{ascending:true}).range(offset,offset+499);
    if(error)throw new Error(table+"："+error.message);
    result.push(...(data||[]));if((data||[]).length<500)return result;
  }
}
export async function loadAnnualRecapSource(sb){
  if(!sb)throw new Error("数据库尚未连接");
  const [members,profiles,checkins,reports,items,settings]=await Promise.all([
    pages(sb,"members"),
    pages(sb,"profiles","*"),
    pages(sb,"checkins","id,user_id,member_id,username,created_at"),
    pages(sb,"weekly_reports"),
    pages(sb,"weekly_report_items"),
    sb.from("annual_recap_settings").select("year,stats_start")
  ]);
  const schemaReady=!settings.error&&members.every(x=>Object.prototype.hasOwnProperty.call(x,"join_date"))&&profiles.every(x=>Object.prototype.hasOwnProperty.call(x,"join_date"));
  if(settings.error&&!["42P01","PGRST205","PGRST204"].includes(settings.error.code))throw new Error("读取年度设置失败："+settings.error.message);
  return {members,profiles,checkins,reports,items,settings:settings.data||[],schemaReady};
}
export async function saveAnnualRecapSettings(sb,year,statsStart,changes){
  const {error}=await sb.rpc("save_annual_recap_settings",{p_year:year,p_start:statsStart||null,p_changes:changes});
  if(error)throw new Error(error.message);
}


// Preview and execute the same server-side identity resolution. No deletion before confirmation.
export async function previewAnnualMemberPurge(sb,key){
  const {data,error}=await sb.rpc("admin_purge_annual_member",{p_key:key,p_expected:null});
  if(error){
    if(["PGRST202","42883"].includes(error.code))throw new Error("请先在 Supabase SQL Editor 执行 supabase-annual-member-purge-migration.sql。");
    throw new Error(error.message);
  }
  if(!data||data.key!==key||!["members","profiles","checkins","items","images"].every(k=>Array.isArray(data[k])))throw new Error("清理预览返回异常，未执行删除");
  return data;
}
export async function purgeAnnualMember(sb,plan){
  const {data,error}=await sb.rpc("admin_purge_annual_member",{p_key:plan.key,p_expected:plan});
  if(error)throw new Error(error.message);
  if(!data||data.key!==plan.key)throw new Error("清理结果无法确认，请刷新核对数据库");
  // Storage is deliberately handled after the atomic public-table deletion.
  // Failure to remove a physical file must not misreport the committed DB deletion.
  const warnings=[];
  for(const [bucket,paths] of [["art",data.art_paths],["avatars",data.avatar_paths]]){
    const unique=[...new Set((Array.isArray(paths)?paths:[]).filter(Boolean))];
    for(let i=0;i<unique.length;i+=100){
      const batch=unique.slice(i,i+100);
      try{
        const result=await sb.storage.from(bucket).remove(batch);
        if(result.error)throw new Error(result.error.message);
        const removed=new Set((result.data||[]).map(x=>x.name));
        const missing=batch.filter(path=>!removed.has(path));
        if(missing.length)warnings.push(bucket+"：未确认删除 "+missing.join("、"));
      }catch(e){warnings.push(bucket+"："+e.message+"；待核对文件："+batch.join("、"));}
    }
  }
  return {...data,warnings};
}
