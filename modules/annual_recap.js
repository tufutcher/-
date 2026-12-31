import {loadAnnualRecapSource,saveAnnualRecapSettings} from "../api/annual_recap.js";
import {annualDay,buildAnnualRoster,annualMemberData,knownStatsStart} from "./annual_recap_data.js";
import {annualPoster,ANNUAL_WIDTH,escAnnual} from "./annual_recap_poster.js";
import {makeAnnualZip} from "./annual_recap_zip.js";
import {loadReportUploads,saveReportUploads} from "./personal_report_uploads.js";

const maxYear=()=>Number(annualDay(new Date()).slice(0,4));
const defaultYear=()=>Math.min(2026,maxYear());
const coverKey=d=>"annual-recap:"+d.key+":"+d.year+":cover";
const filename=d=>d.year+"_"+d.name.replace(/[\\/:*?"<>|\u0000-\u001f]/g,"_").slice(0,90)+"_"+d.key.replace(/[^a-z0-9]/gi,"").slice(-8)+".png";
function ensureCss(){
  let el=document.getElementById("annual-recap-styles");
  if(el?.sheet)return Promise.resolve();
  if(el?.__ready)return el.__ready;
  if(!el){el=document.createElement("link");el.id="annual-recap-styles";el.rel="stylesheet";el.href="styles/annual_recap.css";}
  const link=el;
  link.__ready=new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error("年度样式加载超时，请刷新重试")),12000);
    link.onload=()=>{clearTimeout(timer);resolve();};
    link.onerror=()=>{clearTimeout(timer);reject(new Error("年度样式加载失败"));};
  }).catch(err=>{link.remove();throw err;});
  if(!link.isConnected)document.head.appendChild(link);
  return link.__ready;
}
function notify(message){if(window.showToast)window.showToast(message,"年度回顾","error");else alert(message);}
function download(blob,name){
  const url=URL.createObjectURL(blob),a=document.createElement("a");
  a.href=url;a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);
}
async function readCover(d){try{return (await loadReportUploads(coverKey(d)))[0]||null;}catch(e){console.warn("annual cover storage",e);return null;}}
async function waitImage(img){
  if(img.complete)return img.naturalWidth>0;
  return new Promise(resolve=>{
    let done=false;const finish=ok=>{if(done)return;done=true;clearTimeout(timer);img.removeEventListener("load",loaded);img.removeEventListener("error",failed);resolve(ok);};
    const loaded=()=>finish(img.naturalWidth>0),failed=()=>finish(false),timer=setTimeout(failed,12000);
    img.addEventListener("load",loaded);img.addEventListener("error",failed);
    if(img.complete)finish(img.naturalWidth>0);
  });
}
export async function renderAnnualPng(d){
  await ensureCss();
  if(typeof window.html2canvas!=="function")throw new Error("图片导出组件未加载，请刷新重试");
  const cover=await readCover(d),url=cover?URL.createObjectURL(cover.blob):"";
  const stage=document.createElement("div");stage.className="ar-export-stage";
  try{
    stage.innerHTML=annualPoster(d,url);document.body.appendChild(stage);
    const paper=stage.querySelector(".ar-paper");
    for(const img of paper.querySelectorAll("img")){
      const loaded=await waitImage(img);
      if(!loaded){
        if(img.closest(".ar-cover"))throw new Error("横图无法读取，请更换图片");
        const avatar=img.parentElement;avatar.textContent=Array.from(d.name)[0]||"·";
      }
    }
    if(document.fonts?.ready)await document.fonts.ready;
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const height=Math.ceil(paper.getBoundingClientRect().height);
    if(height<300)throw new Error("年度海报尺寸异常");
    const scale=Math.min(2,16000/height,Math.sqrt(40000000/(ANNUAL_WIDTH*height)));
    const canvas=await window.html2canvas(paper,{backgroundColor:"#fff",scale,width:ANNUAL_WIDTH,height,windowWidth:1400,windowHeight:height+40,scrollX:0,scrollY:0,useCORS:true,logging:false});
    try{return await new Promise((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(new Error("PNG 编码失败")),"image/png"));}
    finally{canvas.width=0;canvas.height=0;}
  }finally{stage.remove();if(url)URL.revokeObjectURL(url);}
}
function statStart(source,year){
  return source.settings.find(s=>Number(s.year)===year)?.stats_start||knownStatsStart(year);
}
function inferredStatsStart(roster,year){
  if(knownStatsStart(year))return knownStatsStart(year);
  let first="";
  for(const member of roster)for(const date of member.days.keys())if(!first||date<first)first=date;
  return first&&first>year+"-01-01"?first:year+"-01-01";
}
function validYear(year){return Number.isInteger(year)&&year>=1900&&year<=maxYear();}
function yearOptions(roster,chosen){
  let low=chosen;
  for(const m of roster)for(const date of m.days.keys()){const y=Number(date.slice(0,4));if(validYear(y)&&y<low)low=y;}
  return Array.from({length:maxYear()-low+1},(_,i)=>maxYear()-i).map(y=>'<option value="'+y+'"'+(y===chosen?' selected':'')+'>'+y+' 年</option>').join("");
}
async function openPreview(d,{yearChange=null,yearOptionsHtml=""}={}){
  await ensureCss();
  document.getElementById("annual-recap-preview")?.remove();
  const modal=document.createElement("div");
  modal.id="annual-recap-preview";modal.className="ar-overlay ar-preview-overlay";
  modal.innerHTML='<div class="ar-dialog ar-preview-dialog"><div class="ar-toolbar"><h2>年度回顾 · '+escAnnual(d.name)+'</h2>'+
    '<div class="ar-tools">'+(yearChange?'<select id="ar-preview-year" aria-label="回顾年份">'+yearOptionsHtml+'</select>':"")+
    '<button type="button" id="ar-cover-add">上传年度横图</button><button type="button" id="ar-cover-remove" hidden>移除横图</button>'+
    '<input type="file" id="ar-cover-file" accept="image/*" hidden><button type="button" id="ar-export-one" class="ar-primary">导出 PNG</button><button type="button" id="ar-preview-close">关闭</button></div></div>'+
    '<div class="ar-preview-scroll"></div></div>';
  document.body.appendChild(modal);
  const scroll=modal.querySelector(".ar-preview-scroll");
  let cover=null,url="",closed=false,busy=false,observer=null,version=0;
  function scale(){
    const wrap=scroll.querySelector(".ar-paper-wrap"),paper=wrap?.querySelector(".ar-paper");if(!paper)return;
    const factor=Math.min(1,Math.max(.2,(scroll.clientWidth-28)/ANNUAL_WIDTH));
    paper.style.transform="scale("+factor+")";wrap.style.width=Math.ceil(ANNUAL_WIDTH*factor)+"px";wrap.style.height=Math.ceil(paper.offsetHeight*factor)+"px";
  }
  function redraw(){
    if(url)URL.revokeObjectURL(url);url=cover?URL.createObjectURL(cover.blob):"";
    modal.querySelector("#ar-cover-remove").hidden=!cover;
    scroll.innerHTML='<div class="ar-paper-wrap">'+annualPoster(d,url)+'</div>';
    observer?.disconnect();
    if(typeof ResizeObserver!=="undefined"){observer=new ResizeObserver(scale);observer.observe(scroll);observer.observe(scroll.querySelector(".ar-paper"));}
    requestAnimationFrame(scale);
  }
  function close(){
    if(busy)return;
    closed=true;observer?.disconnect();if(url)URL.revokeObjectURL(url);modal.remove();
  }
  function lock(v){
    busy=v;modal.querySelectorAll("button,input,select").forEach(el=>el.disabled=v);
  }
  modal.querySelector("#ar-preview-close").onclick=close;
  modal.onclick=e=>{if(e.target===modal)close();};
  const yearInput=modal.querySelector("#ar-preview-year");
  if(yearInput)yearInput.onchange=async()=>{
    const ticket=++version;lock(true);
    try{d=yearChange(Number(yearInput.value));cover=await readCover(d);if(!closed&&ticket===version)redraw();}
    catch(e){notify(e.message);}finally{lock(false);}
  };
  const input=modal.querySelector("#ar-cover-file");
  modal.querySelector("#ar-cover-add").onclick=()=>input.click();
  input.onchange=async()=>{
    const file=input.files?.[0];input.value="";if(!file)return;
    if(!file.type.startsWith("image/")||file.size>20*1024*1024){notify("请选择不超过20MB的图片");return;}
    lock(true);
    try{
      const testUrl=URL.createObjectURL(file),testImg=new Image();testImg.src=testUrl;
      let ok;try{ok=await waitImage(testImg);}finally{URL.revokeObjectURL(testUrl);}
      if(!ok)throw new Error("无法读取该图片");
      const item={id:"annual-cover-"+Date.now(),name:file.name,blob:file};
      await saveReportUploads(coverKey(d),[item]);cover=item;redraw();
    }catch(e){notify("横图保存失败："+e.message);}finally{lock(false);}
  };
  modal.querySelector("#ar-cover-remove").onclick=async()=>{
    lock(true);try{await saveReportUploads(coverKey(d),[]);cover=null;redraw();}catch(e){notify(e.message);}finally{lock(false);}
  };
  modal.querySelector("#ar-export-one").onclick=async()=>{
    lock(true);try{download(await renderAnnualPng(d),filename(d));}catch(e){notify("导出失败："+e.message);}finally{lock(false);}
  };
  cover=await readCover(d);if(!closed)redraw();
}
export async function openAnnualRecapForProfile(profile,year=defaultYear()){
  try{
    await ensureCss();
    const source=await loadAnnualRecapSource(window.__sb),roster=buildAnnualRoster(source);
    const key=profile.member_id?"member:"+profile.member_id:"profile:"+profile.id;
    const member=roster.find(x=>x.key===key);
    if(!member)throw new Error("没有找到对应成员档案");
    const build=y=>annualMemberData(member,y,{statsStart:statStart(source,y)||inferredStatsStart(roster,y)});
    const selected=validYear(Number(year))?Number(year):defaultYear();
    await openPreview(build(selected),{yearChange:build,yearOptionsHtml:yearOptions(roster,selected)});
  }catch(e){notify("无法打开年度回顾："+e.message);}
}
export async function openAnnualRecapManager(initialYear=defaultYear()){
  if(!window.state?.profile?.is_admin){notify("请使用管理员账号打开年度回顾管理");return;}
  try{await ensureCss();}catch(e){notify(e.message);return;}
  const existing=document.getElementById("annual-recap-manager");if(existing)return;
  const modal=document.createElement("div");modal.id="annual-recap-manager";modal.className="ar-overlay";
  modal.innerHTML='<div class="ar-dialog"><div class="ar-toolbar"><h2>年度回顾管理</h2><div class="ar-tools"><button id="ar-manager-close" type="button">关闭</button></div></div>'+
    '<div class="ar-tools"><label>回顾年份 <select id="ar-year"></select></label><label>全群统计起点 <input id="ar-start" type="date" title="2026年默认3月30日；其他年度留空时使用最早可用记录估算"></label><button id="ar-save" class="ar-primary" type="button">保存日期设置</button></div>'+
    '<div id="ar-manager-stats" class="ar-manager-stats"></div><div class="ar-tools">'+
    '<label><input id="ar-select-all" type="checkbox"> 全选有数据成员</label><input id="ar-search" placeholder="搜索成员" aria-label="搜索成员"><label><input type="checkbox" id="ar-missing"> 仅未填入群日期</label>'+
    '<select id="ar-sort" aria-label="排序"><option value="name">姓名排序</option><option value="draw">打卡天数</option><option value="xp">经验值</option><option value="ach">成就数量</option></select>'+
    '<button id="ar-export" type="button" class="ar-primary">批量导出 ZIP</button><button id="ar-retry" type="button" hidden>重试失败成员</button></div>'+
    '<progress class="ar-progress" id="ar-progress" value="0" max="1" hidden></progress><div class="ar-status" id="ar-status" role="status">正在读取历年记录…</div>'+
    '<div class="ar-table-wrap"><table class="ar-table"><thead><tr><th>选择</th><th>成员 / 点击预览</th><th>入群日期</th><th>打卡</th><th>反思</th><th>挑战</th><th>经验值</th><th>成就</th></tr></thead><tbody id="ar-rows"></tbody></table></div></div>';
  document.body.appendChild(modal);
  const $=id=>modal.querySelector("#"+id);
  let source=null,roster=[],year=validYear(Number(initialYear))?Number(initialYear):defaultYear(),selected=new Set(),changed=new Map(),startDirty=false,busy=false,failed=[],closed=false;
  let start="",originalStart="",inferredStart="";
  function status(message,error=false){$("ar-status").textContent=message;$("ar-status").classList.toggle("error",error);}
  function close(){
    if(busy)return;
    if((changed.size||startDirty)&&!window.confirm("日期设置尚未保存，确定关闭？"))return;
    closed=true;modal.remove();
  }
  $("ar-manager-close").onclick=close;
  modal.onclick=e=>{if(e.target===modal)close();};
  function dataFor(member){return annualMemberData(member,year,{statsStart:start||inferredStart});}
  function rows(){return roster.map(dataFor);}
  function lock(v){busy=v;modal.querySelectorAll("button,input,select").forEach(x=>x.disabled=v);if(!v)render();}
  function controls(){
    const ready=Boolean(source?.schemaReady);
    $("ar-save").disabled=busy||!ready||(!changed.size&&!startDirty);
    $("ar-export").disabled=busy||selected.size===0;
    $("ar-retry").hidden=failed.length===0;$("ar-retry").disabled=busy||failed.length===0;
  }
  function defaultSelection(){selected=new Set(rows().filter(d=>d.hasData).map(d=>d.key));failed=[];}
  function render(){
    if(!source||closed)return;
    const all=rows(),eligible=all.filter(d=>d.hasData);
    selected=new Set([...selected].filter(k=>eligible.some(d=>d.key===k)));
    $("ar-select-all").checked=eligible.length>0&&selected.size===eligible.length;
    $("ar-select-all").indeterminate=selected.size>0&&selected.size<eligible.length;
    $("ar-manager-stats").innerHTML='<div>成员档案<strong>'+all.length+'</strong></div><div>有数据成员<strong>'+eligible.length+'</strong></div><div>未填入群日期<strong>'+all.filter(d=>!d.joinDate).length+'</strong></div>';
    $("ar-export").textContent="批量导出 ZIP（"+selected.size+"人）";
    const q=$("ar-search").value.trim().toLowerCase(),sort=$("ar-sort").value;
    const shown=all.filter(d=>d.name.toLowerCase().includes(q)&&(!$("ar-missing").checked||!d.joinDate));
    const sorters={draw:d=>d.draw.length,xp:d=>d.xp,ach:d=>d.achievements.length};
    shown.sort((a,b)=>(sorters[sort]?sorters[sort](b)-sorters[sort](a):0)||a.name.localeCompare(b.name,"zh-CN")||a.key.localeCompare(b.key));
    $("ar-rows").innerHTML=shown.map(d=>'<tr class="ar-row" data-key="'+escAnnual(d.key)+'">'+
      '<td><input type="checkbox" data-check '+(selected.has(d.key)?"checked ":"")+(d.hasData?"":"disabled ")+'aria-label="选择 '+escAnnual(d.name)+'"></td>'+
      '<td><button class="ar-name" type="button" data-preview title="预览 '+escAnnual(d.name)+'">'+escAnnual(d.name)+'</button></td>'+
      '<td><input type="date" data-join aria-label="'+escAnnual(d.name)+'入群日期" max="'+annualDay(new Date())+'" value="'+escAnnual(d.joinDate)+'" '+(d.targetId?"":"disabled")+'>'+
      (d.joinConflict?'<span class="ar-warn" title="填写日期晚于历史记录，早期数据仍计入">日期冲突</span>':!d.joinDate&&d.firstInYear?'<span class="ar-warn" title="按最早可用记录估算">估算</span>':"")+'</td>'+
      '<td>'+d.draw.length+'</td><td>'+d.reflect.length+'</td><td>'+d.challenge.length+'</td><td>'+d.xp+'</td><td>'+d.achievements.length+'</td></tr>').join("")||
      '<tr><td colspan="8">没有符合筛选条件的成员。</td></tr>';
    controls();
  }
  function showReady(){
    if(!source.schemaReady)status("数据库尚未升级：请先在 Supabase SQL Editor 执行 supabase-annual-recap-migration.sql。当前可以预览和导出，日期修改仅本次页面有效。",true);
    else if(changed.size||startDirty)status("有尚未保存的日期设置。预览和导出将使用当前填写的值。");
    else status("已读取历年记录。全群统计起点："+(start||inferredStart)+(start===knownStatsStart(year)&&start?"（社群统计启用日）":start?"（手动设置）":"（由最早记录推算）")+"。未填写入群日期时按最早记录估算；社群时长成就仅依据手动确认日期。");
  }
  $("ar-year").onchange=()=>{
    if(startDirty&&!window.confirm("本年度统计起点尚未保存，是否放弃该修改并切换年份？")){$("ar-year").value=String(year);return;}
    year=Number($("ar-year").value);start=originalStart=statStart(source,year);inferredStart=inferredStatsStart(roster,year);startDirty=false;
    $("ar-start").min=year+"-01-01";$("ar-start").max=year===maxYear()?annualDay(new Date()):year+"-12-31";$("ar-start").value=start;defaultSelection();render();showReady();
  };
  $("ar-start").onchange=()=>{
    const v=$("ar-start").value||knownStatsStart(year);
    $("ar-start").value=v;
    if(v&&(v.slice(0,4)!==String(year)||v>annualDay(new Date()))){$("ar-start").value=start;status("统计起点必须在选定年度且不能是未来日期。",true);return;}
    start=v;startDirty=start!==originalStart;render();showReady();
  };
  $("ar-select-all").onchange=e=>{selected=e.target.checked?new Set(rows().filter(d=>d.hasData).map(d=>d.key)):new Set();render();};
  $("ar-search").oninput=render;$("ar-missing").onchange=render;$("ar-sort").onchange=render;
  $("ar-rows").onchange=e=>{
    const row=e.target.closest("[data-key]");if(!row)return;
    const member=roster.find(m=>m.key===row.dataset.key);if(!member)return;
    if(e.target.matches("[data-check]")){if(e.target.checked)selected.add(member.key);else selected.delete(member.key);}
    if(e.target.matches("[data-join]")){
      const v=e.target.value;if(v&&v>annualDay(new Date())){e.target.value=member.joinDate;status("入群日期不能晚于今天。",true);return;}
      member.joinDate=v;
      if(v===member.originalJoin)changed.delete(member.key);
      else changed.set(member.key,{type:member.targetType,id:member.targetId,date:v||null});
      showReady();
    }
    render();
  };
  $("ar-rows").onclick=e=>{
    const b=e.target.closest("[data-preview]");if(!b||busy)return;
    const member=roster.find(m=>m.key===b.closest("[data-key]").dataset.key);if(member)openPreview(dataFor(member)).catch(e=>notify(e.message));
  };
  $("ar-save").onclick=async()=>{
    lock(true);status("正在保存日期设置…");
    try{
      await saveAnnualRecapSettings(window.__sb,year,start,[...changed.values()]);
      for(const member of roster)member.originalJoin=member.joinDate;
      changed.clear();startDirty=false;originalStart=start;
      const previous=source.settings.find(s=>Number(s.year)===year);if(previous)previous.stats_start=start||null;else source.settings.push({year,stats_start:start||null});
      status("日期设置已保存。");
    }catch(e){status("保存失败："+e.message,true);}finally{lock(false);}
  };
  async function exportMany(keys,retry=false){
    if(busy)return;
    const chosen=rows().filter(d=>keys.has(d.key)&&d.hasData);
    if(!chosen.length)return;
    lock(true);failed=[];const files=[],errors=[],progress=$("ar-progress");progress.hidden=false;progress.max=chosen.length;progress.value=0;
    try{
      for(let i=0;i<chosen.length;i++){
        const d=chosen[i];status("正在生成 "+(i+1)+"/"+chosen.length+"："+d.name+"（成功 "+files.length+"，失败 "+errors.length+"）");
        try{files.push({name:filename(d),blob:await renderAnnualPng(d)});}catch(e){failed.push(d.key);errors.push(d.name+"："+e.message);}
        progress.value=i+1;await new Promise(resolve=>setTimeout(resolve,0));
      }
      if(files.length){
        status("正在打包 "+files.length+" 张 PNG…");
        const blob=await makeAnnualZip(files);download(blob,year+"年度创作回顾"+(retry?"_重试":"")+".zip");
      }
      status("已生成 "+files.length+" 张，失败 "+errors.length+" 张。"+(errors.length?"\n"+errors.join("\n"):"")+(changed.size||startDirty?"\n本次使用尚未保存的日期设置。":""),errors.length>0);
    }catch(e){failed=chosen.map(d=>d.key);status("打包失败："+e.message+"；可重试或减少勾选数量。",true);}
    finally{lock(false);}
  }
  $("ar-export").onclick=()=>exportMany(new Set(selected));
  $("ar-retry").onclick=()=>exportMany(new Set(failed),true);
  lock(true);
  try{
    source=await loadAnnualRecapSource(window.__sb);if(closed)return;
    roster=buildAnnualRoster(source);roster.forEach(m=>m.originalJoin=m.joinDate);
    $("ar-year").innerHTML=yearOptions(roster,year);
    start=originalStart=statStart(source,year);inferredStart=inferredStatsStart(roster,year);$("ar-start").min=year+"-01-01";$("ar-start").max=year===maxYear()?annualDay(new Date()):year+"-12-31";$("ar-start").value=start;
    defaultSelection();showReady();
  }catch(e){status("读取数据失败，未生成报告："+e.message,true);}
  finally{lock(false);if(!source)modal.querySelectorAll("button,input,select").forEach(el=>{if(el.id!=="ar-manager-close")el.disabled=true;});}
}
