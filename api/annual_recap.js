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
