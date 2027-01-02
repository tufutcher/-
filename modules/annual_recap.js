import { requireOwnerPassword, isDrawclubOwner } from "../api/admin_security.js";
import {loadAnnualRecapSource,saveAnnualRecapSettings,previewAnnualMemberPurge,purgeAnnualMember} from "../api/annual_recap.js";
import {annualDay,buildAnnualRoster,annualMemberData,knownStatsStart,COMMUNITY_STATS_START} from "./annual_recap_data.js";
import {annualPoster,ANNUAL_WIDTH,escAnnual,balanceAnnualPoster,fitAnnualArtwork} from "./annual_recap_poster.js";
import {makeAnnualZip} from "./annual_recap_zip.js";
import {openAnnualBadgeWall} from "./annual_badge_wall.js";
import {loadReportUploads,saveReportUploads} from "./personal_report_uploads.js";
import {cloudArtRows,cloudArtReady,loadCloudArtItem,writeCloudArt} from "../api/annual_cloud_art.js";

// Export eligibility is a management preference, never a change to participation statistics.
export const DEFAULT_ANNUAL_ELIGIBILITY=Object.freeze({days:10,months:2,exceptionDays:20,exceptionEnabled:true});
export function normalizeAnnualEligibility(value={}){
  const int=(v,fallback,max)=>v===null||v===undefined||v===""||!Number.isInteger(Number(v))?fallback:Math.min(max,Math.max(1,Number(v)));
  return {
    days:int(value.days,10,366),
    months:int(value.months,2,12),
    exceptionDays:int(value.exceptionDays,20,366),
    exceptionEnabled:typeof value.exceptionEnabled==="boolean"?value.exceptionEnabled:true
  };
}
export function annualEligibility(d,rules=DEFAULT_ANNUAL_ELIGIBILITY){
  const days=d.draw.length,months=d.months.filter(m=>m.draw>0).length;
  const normal=d.hasData&&days>=rules.days&&months>=rules.months;
  const exception=d.hasData&&rules.exceptionEnabled&&days>=rules.exceptionDays;
  return {days,months,qualified:Boolean(normal||exception),reason:normal?"normal":exception?"exception":d.hasData?"below":"empty"};
}
function eligibilityStorageKey(year,userId){return "annual-recap:eligibility:v1:"+String(userId||"admin")+":"+year;}
export function loadAnnualEligibility(year,userId,storage){
  try{return normalizeAnnualEligibility(JSON.parse(storage.getItem(eligibilityStorageKey(year,userId))||"{}")||{});}
  catch{return {...DEFAULT_ANNUAL_ELIGIBILITY};}
}
export function saveAnnualEligibility(year,userId,rules,storage){
  try{storage.setItem(eligibilityStorageKey(year,userId),JSON.stringify(normalizeAnnualEligibility(rules)));return true;}
  catch{return false;}
}
export function eligibleAnnualRows(rows,rules){
  return rows.filter(d=>annualEligibility(d,rules).qualified);
}
export function filterAnnualRows(rows,rules,{query="",missing=false,qualification="all"}={}){
  return rows.filter(d=>{
    const e=annualEligibility(d,rules);
    return d.name.toLowerCase().includes(query.toLowerCase())&&(!missing||!d.joinDate)&&(
      qualification==="all"||
      qualification==="qualified"&&e.qualified||
      qualification==="below"&&d.hasData&&!e.qualified||
      qualification==="empty"&&!d.hasData
    );
  });
}

const maxYear=()=>Number(annualDay(new Date()).slice(0,4));
const defaultYear=()=>Math.min(2026,maxYear());
const artKey=(d,side)=>"annual-recap:"+d.key+":"+d.year+":art:"+side;
const ART_SIDES=["first","last"];
const filename=d=>d.year+"_"+d.name.replace(/[\\/:*?"<>|\u0000-\u001f]/g,"_").slice(0,90)+"_"+d.key.replace(/[^a-z0-9]/gi,"").slice(-8)+".png";
export function ensureCss(){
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
const adminCloud=()=>window.state?.profile?.is_admin===true;
async function readLocalArt(d,side){return (await loadReportUploads(artKey(d,side)))[0]||null;}
async function readAnnualArt(d,{thumbnail=false,localOnly=false}={}){
  const cloud=adminCloud()&&!localOnly;
  const rows=cloud?await cloudArtRows(window.__sb,d):{};
  const items=await Promise.all(ART_SIDES.map(async side=>{
    // A server-side removal marker is authoritative, even if an old local backup exists.
    if(rows[side])return loadCloudArtItem(window.__sb,rows[side],{thumbnail});
    if(!cloud)return readLocalArt(d,side);
    try{const local=await readLocalArt(d,side);return local?{...local,pendingSync:true}:null;}
    catch(e){console.warn("annual local backup unavailable",e);return null;}
  }));
  return {first:items[0],last:items[1],versions:Object.fromEntries(ART_SIDES.map(side=>[side,rows[side]?.revision||null]))};
}
function makeArtUrls(items){
  return Object.fromEntries(ART_SIDES.map(side=>[side,items[side]?(items[side].url||URL.createObjectURL(items[side].blob)):""]));
}
function releaseArtUrls(urls){for(const url of Object.values(urls||{}))if(url?.startsWith("blob:"))URL.revokeObjectURL(url);}
function reportCloudWarning(warning){if(warning)window.showToast?.(warning,"作品历史版本已保留","success");}

async function waitImage(img){
  if(img.complete)return img.naturalWidth>0;
  return new Promise(resolve=>{
    let done=false;const finish=ok=>{if(done)return;done=true;clearTimeout(timer);img.removeEventListener("load",loaded);img.removeEventListener("error",failed);resolve(ok);};
    const loaded=()=>finish(img.naturalWidth>0),failed=()=>finish(false),timer=setTimeout(failed,12000);
    img.addEventListener("load",loaded);img.addEventListener("error",failed);
    if(img.complete)finish(img.naturalWidth>0);
  });
}
// Both the list and the poster editor use the identical storage keys and validation.
export async function saveAnnualArtFile(d,side,file,expectedRevision=undefined){
  if(!ART_SIDES.includes(side))throw new Error("未知作品位置");
  if(!file||!file.type.startsWith("image/")||file.size>20*1024*1024)throw new Error("请选择不超过20MB的图片");
  const url=URL.createObjectURL(file),img=new Image();
  try{img.src=url;if(!await waitImage(img))throw new Error("无法读取该图片");}
  finally{URL.revokeObjectURL(url);}
  const item={id:"annual-"+side+"-"+Date.now(),name:file.name,blob:file};
  if(adminCloud()){
    const result=await writeCloudArt(window.__sb,d,side,item,{expectedRevision});
    reportCloudWarning(result.warning);return result.item;
  }
  await saveReportUploads(artKey(d,side),[item]);
  return item;
}
export async function removeAnnualArt(d,side,expectedRevision=undefined){
  if(!ART_SIDES.includes(side))throw new Error("未知作品位置");
  if(adminCloud()){
    if(!await requireOwnerPassword(window.__sb,"移除年度回顾作品"))throw new Error("已取消操作");
    const result=await writeCloudArt(window.__sb,d,side,null,{expectedRevision});
    reportCloudWarning(result.warning);
    try{await saveReportUploads(artKey(d,side),[]);}catch(e){console.warn("local backup cleanup",e);}
    return result;
  }
  await saveReportUploads(artKey(d,side),[]);
  return {};
}
export async function renderAnnualPng(d){
  await ensureCss();
  if(typeof window.html2canvas!=="function")throw new Error("图片导出组件未加载，请刷新重试");
  const art=await readAnnualArt(d),urls=makeArtUrls(art);
  const stage=document.createElement("div");stage.className="ar-export-stage";
  try{
    stage.innerHTML=annualPoster(d,urls);document.body.appendChild(stage);
    const paper=stage.querySelector(".ar-paper");
    if(document.fonts?.ready)await document.fonts.ready;
    await Promise.all([...paper.querySelectorAll("img")].map(async img=>{
      if(!await waitImage(img))throw new Error(img.alt+"图片无法读取，请更换图片");
    }));
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const layout=balanceAnnualPoster(paper);
    paper.querySelectorAll(".ar-art-frame img").forEach(fitAnnualArtwork);
    const {height}=layout;
    const square=paper.querySelector(".ar-square"),top=paper.querySelector(".ar-top"),bottom=paper.querySelector(".ar-bottom");
    if(paper.offsetHeight!==height||square.offsetHeight!==ANNUAL_WIDTH||square.offsetWidth!==ANNUAL_WIDTH||
      top.offsetHeight!==bottom.offsetHeight||Math.abs(square.getBoundingClientRect().top-paper.getBoundingClientRect().top-layout.sideHeight)>.5)
      throw new Error("年度海报中心尺寸异常");
    // Use an integer or half-integer scale so the exported square is also exact.
    const limit=Math.min(2,16000/height,Math.sqrt(40000000/(ANNUAL_WIDTH*height)));
    const scale=limit>=2?2:limit>=1?1:limit>=.5?.5:0;
    if(!scale)throw new Error("海报过长，无法安全导出");
    const canvas=await window.html2canvas(paper,{backgroundColor:"#fff",scale,width:ANNUAL_WIDTH,height,windowWidth:1400,windowHeight:height+40,scrollX:0,scrollY:0,useCORS:true,logging:false});
    try{
      if(canvas.width!==ANNUAL_WIDTH*scale||canvas.height!==height*scale)throw new Error("导出尺寸不符合中心裁切要求");
      return await new Promise((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(new Error("PNG 编码失败")),"image/png"));
    }finally{canvas.width=0;canvas.height=0;}
  }finally{stage.remove();releaseArtUrls(urls);}
}
function statStart(source,year){
  const saved=source.settings.find(s=>Number(s.year)===year)?.stats_start||"";
  const floor=knownStatsStart(year);
  return floor&&saved<floor?floor:saved;
}
function inferredStatsStart(roster,year){
  if(knownStatsStart(year))return knownStatsStart(year);
  let first="";
  for(const member of roster)for(const date of member.days.keys())if(date>=COMMUNITY_STATS_START&&(!first||date<first))first=date;
  return first&&first>year+"-01-01"?first:year+"-01-01";
}
function validYear(year){return Number.isInteger(year)&&year>=1900&&year<=maxYear();}
function yearOptions(roster,chosen){
  let low=chosen;
  for(const m of roster)for(const date of m.days.keys()){const y=Number(date.slice(0,4));if(validYear(y)&&y<low)low=y;}
  return Array.from({length:maxYear()-low+1},(_,i)=>maxYear()-i).map(y=>'<option value="'+y+'"'+(y===chosen?' selected':'')+'>'+y+' 年</option>').join("");
}
async function openPreview(d,{yearChange=null,yearOptionsHtml="",onArtChange=null}={}){
  await ensureCss();
  const canRemoveArt = !adminCloud() || isDrawclubOwner();
  const old=document.getElementById("annual-recap-preview");
  if(old){if(old.__close)old.__close();if(old.isConnected)return;}
  const modal=document.createElement("div");
  modal.id="annual-recap-preview";modal.className="ar-overlay ar-preview-overlay";
  modal.innerHTML='<div class="ar-dialog ar-preview-dialog"><div class="ar-toolbar"><h2>年度回顾 · '+escAnnual(d.name)+'</h2>'+
    '<div class="ar-tools">'+(yearChange?'<select id="ar-preview-year" aria-label="回顾年份">'+yearOptionsHtml+'</select>':"")+
    '<button type="button" id="ar-view-square" aria-pressed="false">QQ 方形预览</button><button type="button" id="ar-preview-refresh">刷新作品</button>'+
    '<button type="button" data-ar-upload="first">上传首次作品</button>'+(canRemoveArt?'<button type="button" data-ar-remove="first" hidden>移除首次</button>':"")+
    '<button type="button" data-ar-upload="last">上传末次作品</button>'+(canRemoveArt?'<button type="button" data-ar-remove="last" hidden>移除末次</button>':"")+
    '<input type="file" id="ar-art-file" accept="image/*" hidden><button type="button" id="ar-export-one" class="ar-primary">导出 PNG</button><button type="button" id="ar-preview-close">关闭</button></div></div>'+
    '<div id="ar-preview-dimensions" class="ar-status"></div><div class="ar-preview-scroll"></div></div>';
  document.body.appendChild(modal);
  const scroll=modal.querySelector(".ar-preview-scroll");
  const input=modal.querySelector("#ar-art-file");
  let art={first:null,last:null},urls={},closed=false,busy=false,observer=null,squareMode=false,pendingSide="first",layout=null,artReadable=false;
  function scale(){
    const wrap=scroll.querySelector(".ar-paper-wrap"),paper=wrap?.querySelector(".ar-paper");if(!paper||!layout)return;
    const factor=Math.min(1,Math.max(.2,(scroll.clientWidth-28)/ANNUAL_WIDTH));
    const translate=squareMode?-layout.sideHeight*factor:0;
    paper.style.transform="translateY("+translate+"px) scale("+factor+")";
    wrap.style.width=Math.ceil(ANNUAL_WIDTH*factor)+"px";
    wrap.style.height=Math.ceil((squareMode?ANNUAL_WIDTH:layout.height)*factor)+"px";
    modal.querySelector("#ar-preview-dimensions").textContent=
      "海报 "+ANNUAL_WIDTH+" × "+layout.height+" px · 上下各 "+layout.sideHeight+" px · 中心 "+ANNUAL_WIDTH+" × "+ANNUAL_WIDTH+" px";
  }
  function measure(){
    const paper=scroll.querySelector(".ar-paper");if(!paper||closed)return;
    layout=balanceAnnualPoster(paper);
    paper.querySelectorAll(".ar-art-frame img").forEach(fitAnnualArtwork);
    scale();
  }
  function redraw(){
    releaseArtUrls(urls);urls=makeArtUrls(art);
    ART_SIDES.forEach(side=>{const remove=modal.querySelector('[data-ar-remove="'+side+'"]');if(remove)remove.hidden=!canRemoveArt||!art[side];});
    scroll.classList.toggle("ar-square-preview",squareMode);
    const toggle=modal.querySelector("#ar-view-square");
    toggle.textContent=squareMode?"完整海报预览":"QQ 方形预览";
    toggle.setAttribute("aria-pressed",String(squareMode));
    scroll.innerHTML='<div class="ar-paper-wrap">'+annualPoster(d,urls,{editing:!squareMode})+'</div>';
    // Use natural unscaled dimensions, not viewport measurements, for the geometry.
    measure();
    const paper=scroll.querySelector(".ar-paper");
    paper.querySelectorAll("img").forEach(img=>{
      if(img.complete)fitAnnualArtwork(img);
      else img.addEventListener("load",()=>{if(!closed&&img.isConnected)fitAnnualArtwork(img);},{once:true});
    });
    observer?.disconnect();
    if(typeof ResizeObserver!=="undefined"){observer=new ResizeObserver(scale);observer.observe(scroll);}
    if(document.fonts?.ready)document.fonts.ready.then(()=>{if(!closed&&paper.isConnected)measure();});
    scroll.scrollTop=0;requestAnimationFrame(scale);
  }
  function close(){
    if(busy)return;
    closed=true;observer?.disconnect();releaseArtUrls(urls);modal.remove();
  }
  modal.__close=close;
  function lock(v){
    busy=v;modal.querySelectorAll("button,input,select").forEach(el=>el.disabled=v);if(!v&&!artReadable)modal.querySelectorAll("[data-ar-upload],[data-ar-remove],#ar-export-one").forEach(el=>el.disabled=true);
  }
  function choose(side){if(busy||!artReadable||!ART_SIDES.includes(side))return;pendingSide=side;input.click();}
  modal.querySelector("#ar-preview-close").onclick=close;
  modal.onclick=e=>{if(e.target===modal)close();};
  modal.querySelector("#ar-view-square").onclick=()=>{squareMode=!squareMode;redraw();};
  modal.querySelector("#ar-preview-refresh").onclick=async()=>{
    if(busy)return;lock(true);
    try{art=await readAnnualArt(d);artReadable=true;onArtChange?.(d);redraw();}
    catch(e){notify("作品读取失败："+e.message);}
    finally{lock(false);}
  };
  modal.querySelectorAll("[data-ar-upload]").forEach(b=>b.onclick=()=>choose(b.dataset.arUpload));
  scroll.addEventListener("click",e=>{const hit=e.target.closest("[data-ar-art]");if(hit)choose(hit.dataset.arArt);});
  scroll.addEventListener("keydown",e=>{const hit=e.target.closest("[data-ar-art]");if(hit&&(e.key==="Enter"||e.key===" ")){e.preventDefault();choose(hit.dataset.arArt);}});
  const yearInput=modal.querySelector("#ar-preview-year");
  if(yearInput)yearInput.onchange=async()=>{
    lock(true);
    try{
      const next=yearChange(Number(yearInput.value)),nextArt=await readAnnualArt(next);
      d=next;art=nextArt;artReadable=true;redraw();
    }catch(e){yearInput.value=String(d.year);notify("读取年度作品失败："+e.message);}finally{lock(false);}
  };
  input.onchange=async()=>{
    const file=input.files?.[0],side=pendingSide;input.value="";if(!file)return;
    lock(true);
    try{
      art[side]=await saveAnnualArtFile(d,side,file,art.versions?.[side]);if(art.versions)art.versions[side]=art[side]?.revision||null;onArtChange?.(d);redraw();
    }catch(e){notify("作品保存失败："+e.message);}finally{lock(false);}
  };
  modal.querySelectorAll("[data-ar-remove]").forEach(b=>b.onclick=async()=>{
    const side=b.dataset.arRemove;
    lock(true);try{const result=await removeAnnualArt(d,side,art.versions?.[side]);art[side]=null;if(art.versions)art.versions[side]=result.revision||null;onArtChange?.(d);redraw();}catch(e){notify(e.message);}finally{lock(false);}
  });
  modal.querySelector("#ar-export-one").onclick=async()=>{
    lock(true);try{download(await renderAnnualPng(d),filename(d));}catch(e){notify("导出失败："+e.message);}finally{lock(false);}
  };
  lock(true);
  try{art=await readAnnualArt(d);artReadable=true;if(!closed)redraw();}
  catch(e){notify("作品读取失败："+e.message);redraw();}
  finally{lock(false);}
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
export async function openAnnualRecapManager(initialYear=defaultYear(),{mount=null}={}){
  if(!window.state?.profile?.is_admin){notify("请使用管理员账号打开年度回顾管理");return;}
  try{await ensureCss();}catch(e){notify(e.message);return;}
  const existing=document.getElementById("annual-recap-manager");if(existing)return;
  const modal=document.createElement("section");modal.id="annual-recap-manager";modal.className=mount?"ar-embedded-manager":"ar-overlay";
  modal.innerHTML='<div class="ar-dialog"><div class="ar-toolbar"><h2>年度回顾管理</h2><div class="ar-tools"><button id="ar-refresh-shared" type="button">刷新共享数据</button><button id="ar-badge-wall" type="button">年度徽章墙</button><button id="ar-manager-close" type="button">关闭</button></div></div>'+
    '<div class="ar-tools"><label>回顾年份 <select id="ar-year"></select></label><label>全群统计起点 <input id="ar-start" type="date" title="2026年3月30日为最早可统计日期；此前记录不计入年度统计"></label><button id="ar-save" class="ar-primary" type="button">保存日期设置</button></div>'+
    '<section class="ar-eligibility"><div class="ar-eligibility-head"><strong>年报资格门槛</strong><span id="ar-rule-save-note">按年份保存在当前浏览器</span></div>'+
    '<div class="ar-tools ar-rule-controls"><label>累计打卡 ≥ <input id="ar-min-days" type="number" min="1" max="366" step="1" value="10" aria-label="最低打卡天数"> 天</label><span class="ar-rule-join">且</span>'+
    '<label>活跃月份 ≥ <input id="ar-min-months" type="number" min="1" max="12" step="1" value="2" aria-label="最少活跃月份"> 月</label>'+
    '<label class="ar-rule-exception"><input id="ar-exception-enabled" type="checkbox" checked> 或累计打卡 ≥ <input id="ar-exception-days" type="number" min="1" max="366" step="1" value="20" aria-label="集中创作最低打卡天数"> 天（不限月份）</label>'+
    '<button id="ar-rule-reset" type="button">恢复默认</button></div>'+
    '<div class="ar-rule-hint">列表可直接上传或更换首次、末次作品，管理员之间云端共享。活跃月份指至少有一天有效打卡的月份。调整门槛会重新勾选达标成员；不影响原始数据、经验值及徽章墙。未达标成员仍可手动勾选导出。</div></section>'+
    '<div id="ar-manager-stats" class="ar-manager-stats ar-eligibility-stats"></div><div class="ar-tools">'+
    '<label><input id="ar-select-all" type="checkbox"> 全选当前列表有数据成员</label><button id="ar-select-qualified" type="button">仅勾选达标成员</button>'+
    '<select id="ar-qualification" aria-label="年报资格筛选"><option value="all">全部成员</option><option value="qualified">符合资格</option><option value="below">未达门槛</option><option value="empty">无年度数据</option></select>'+
    '<input id="ar-search" placeholder="搜索成员" aria-label="搜索成员"><label><input type="checkbox" id="ar-missing"> 仅未填入群日期</label>'+
    '<select id="ar-sort" aria-label="排序"><option value="name">姓名排序</option><option value="draw">打卡天数</option><option value="months">活跃月份</option><option value="xp">经验值</option><option value="ach">成就数量</option></select>'+
    '<button id="ar-export" type="button" class="ar-primary">批量导出 ZIP</button><button id="ar-retry" type="button" hidden>重试失败成员</button></div>'+
    '<div class="ar-tools ar-cloud-tools"><span id="ar-cloud-state" role="status">正在检查云端配图…</span><button id="ar-sync-local-art" type="button">同步本机旧配图</button><span class="ar-cloud-note">只补充从未设置过的云端位置，不覆盖其他管理员作品。</span></div>'+
    '<div id="ar-selection-note" class="ar-selection-note" aria-live="polite"></div>'+
    '<progress class="ar-progress" id="ar-progress" value="0" max="1" hidden></progress><div class="ar-status" id="ar-status" role="status">正在读取历年记录…</div>'+
    '<div class="ar-table-wrap"><table class="ar-table"><thead><tr><th>选择</th><th>成员 / 点击预览</th><th>入群日期</th><th>打卡</th><th>活跃月</th><th>年报资格</th><th>反思</th><th>挑战</th><th>经验值</th><th>成就</th><th>首次作品</th><th>末次作品</th><th>操作</th></tr></thead><tbody id="ar-rows"></tbody></table></div><input type="file" id="ar-list-art-file" accept="image/*" hidden></div>';
  (mount||document.body).appendChild(modal);
  const $=id=>modal.querySelector("#"+id);
  let source=null,roster=[],year=validYear(Number(initialYear))?Number(initialYear):defaultYear(),selected=new Set(),changed=new Map(),startDirty=false,busy=false,failed=[],closed=false;
  let start="",originalStart="",inferredStart="";
  // Only the currently selected year's visible rows are hydrated, with bounded reads.
  const artCache=new Map();
  let artGeneration=0,pendingArt=null,cloudReady=false;
  const artInput=$("ar-list-art-file");
  function dropArt(key){
    const entry=artCache.get(key);
    if(entry)releaseArtUrls(entry.urls);
    artCache.delete(key);
  }
  function clearArtCache(){
    artGeneration++;
    for(const key of artCache.keys())dropArt(key);
    pendingArt=null;
  }
  function artCell(d,side){
    const entry=artCache.get(d.key),item=entry?.art?.[side],url=entry?.urls?.[side],owner=isDrawclubOwner();
    const label=side==="first"?"首次作品":"末次作品";
    const date=(side==="first"?d.draw[0]:d.draw[d.draw.length-1])?.date||"";
    const title=d.name+" · "+label+(date?" · "+date:"")+(item?" · "+item.name:"")+(entry?.error?" · "+entry.error.message:"");
    const state=entry?.error?"读取失败":entry?.art?"＋ 上传":"读取中…";
    const disabled=busy||!cloudReady||!entry?.art||Boolean(entry?.error);
    return '<div class="ar-list-art-slot"><button type="button" class="ar-list-art-pick'+(url?' has-art':'')+'" data-list-art="'+side+'" title="'+escAnnual(title+(url?" · 点击更换":" · 点击上传"))+'" aria-label="'+escAnnual(title+(url?" 更换":" 上传"))+'" '+(disabled?"disabled":"")+'>'+
      (url?'<img loading="lazy" decoding="async" src="'+escAnnual(url)+'" alt="'+escAnnual(label)+'"><span class="ar-list-art-replace">更换</span>':'<span>'+state+'</span>')+'</button>'+
      (url&&owner?'<button class="ar-list-art-remove" type="button" data-list-remove="'+side+'" title="移除'+label+'" aria-label="'+escAnnual(d.name+" 移除"+label)+'" '+(disabled?"disabled":"")+'>×</button>':"")+'</div>'+
      (item?'<span class="ar-cloud-mark '+(item.cloud?'is-cloud':'')+'">'+(item.cloud?"云端":"本机待同步")+'</span>':"")+
      (date?'<span class="ar-list-art-date">'+escAnnual(date.slice(5))+'</span>':"")+(entry?.error?'<span class="ar-cloud-error" title="'+escAnnual(entry.error.message)+'">'+escAnnual(entry.error.message)+'</span>':"");
  }
  async function getListArt(d){
    let entry=artCache.get(d.key);
    if(entry)return entry.promise;
    entry={art:null,urls:{},error:null,promise:null};
    artCache.set(d.key,entry);
    entry.promise=(async()=>{
      try{
        const art=await readAnnualArt(d,{thumbnail:true,localOnly:!cloudReady});
        if(closed||d.year!==year||artCache.get(d.key)!==entry)return null;
        entry.art=art;entry.urls=makeArtUrls(art);
      }catch(e){entry.error=e;}
      return entry;
    })();
    return entry.promise;
  }
  function hydrateArt(shown){
    const generation=++artGeneration,items=[...shown];
    const domRows=new Map([...$("ar-rows").querySelectorAll("[data-key]")].map(row=>[row.dataset.key,row]));
    async function worker(){
      while(items.length&&generation===artGeneration&&!closed){
        const d=items.shift();
        const entry=await getListArt(d);
        if(!entry||generation!==artGeneration||closed||d.year!==year)continue;
        const row=domRows.get(d.key);
        if(!row?.isConnected)continue;
        for(const side of ART_SIDES){
          const cell=row.querySelector('[data-list-art-cell="'+side+'"]');
          if(cell)cell.innerHTML=artCell(d,side);
        }
      }
    }
    const workerCount=Math.min(4,items.length);for(let i=0;i<workerCount;i++)worker().catch(e=>console.error("annual artwork list",e));
  }
  function chooseListArt(member,side){
    if(busy||!cloudReady||!ART_SIDES.includes(side))return;
    const entry=artCache.get(member.key);if(!entry?.art||entry.error)return;
    pendingArt={key:member.key,year,side,expectedRevision:entry.art.versions?.[side]||null};artInput.value="";artInput.click();
  }
  artInput.onchange=async()=>{
    const file=artInput.files?.[0],target=pendingArt;
    artInput.value="";pendingArt=null;
    if(!file||!target||busy||target.year!==year||closed)return;
    const member=roster.find(m=>m.key===target.key);if(!member)return;
    lock(true);
    try{
      await saveAnnualArtFile(dataFor(member),target.side,file,target.expectedRevision);
      dropArt(member.key);
      status("「"+member.name+"」"+(target.side==="first"?"首次":"末次")+"作品已同步至云端，可在其他管理员设备导出。");await checkCloud();
    }catch(e){dropArt(member.key);status("作品保存失败："+e.message,true);}
    finally{lock(false);}
  };
  async function clearListArt(member,side){
    if(busy||!cloudReady||!isDrawclubOwner()||!ART_SIDES.includes(side))return;
    const entry=artCache.get(member.key);if(!entry?.art||entry.error)return;
    const label=side==="first"?"首次作品":"末次作品";
    if(!window.confirm("移除「"+member.name+"」的"+label+"？仅移除年报配图，不影响打卡墙。"))return;
    lock(true);
    try{await removeAnnualArt(dataFor(member),side,entry.art.versions?.[side]||null);dropArt(member.key);status("「"+member.name+"」"+label+"已移除。");await checkCloud();}
    catch(e){dropArt(member.key);status("移除失败："+e.message,true);}
    finally{lock(false);}
  }
  let rules={...DEFAULT_ANNUAL_ELIGIBILITY},ruleStorage=null;
  try{ruleStorage=window.localStorage;}catch{}
  const ruleUser=window.state?.user?.id;
  function syncRules(){
    $("ar-min-days").value=String(rules.days);$("ar-min-months").value=String(rules.months);
    $("ar-exception-enabled").checked=rules.exceptionEnabled;
    $("ar-exception-days").value=String(rules.exceptionDays);
    $("ar-exception-days").disabled=busy||!rules.exceptionEnabled;
  }
  function loadRules(){
    rules=loadAnnualEligibility(year,ruleUser,ruleStorage);
    $("ar-rule-save-note").textContent=ruleStorage?"按年份保存在当前浏览器":"仅本次页面有效（浏览器存储不可用）";
    syncRules();
  }
  function applyRules(next){
    rules=normalizeAnnualEligibility(next);syncRules();
    const saved=saveAnnualEligibility(year,ruleUser,rules,ruleStorage);
    $("ar-rule-save-note").textContent=saved?"已保存到当前浏览器 · "+year+"年":"仅本次页面有效（无法保存）";
    defaultSelection();render();
  }
  function status(message,error=false){$("ar-status").textContent=message;$("ar-status").classList.toggle("error",error);}
  function close(){
    if(busy)return;
    if((changed.size||startDirty)&&!window.confirm("日期设置尚未保存，确定关闭？"))return;
    closed=true;clearArtCache();modal.remove();
  }
  $("ar-manager-close").onclick=close;
  if(mount){$("ar-manager-close").textContent="返回工作台";}else modal.onclick=e=>{if(e.target===modal)close();};
  function dataFor(member){return annualMemberData(member,year,{statsStart:start||inferredStart});}
  function rows(){return roster.map(dataFor);}
  function protectedMember(member){
    if(!member)return true;
    const own=window.state?.user?.id;
    const profiles=source?.profiles||[];
    return profiles.some(p=>(p.id===own||p.is_admin===true)&&
      (member.key==="profile:"+p.id||p.member_id&&member.key==="member:"+p.member_id))||
      member.key==="profile:"+own;
  }
  async function clearMember(member){
    if(busy||!source||protectedMember(member)||!isDrawclubOwner())return;
    if(changed.size||startDirty){notify("请先保存日期设置，再执行清理。");return;}
    lock(true);
    let committed=false;
    try{
      status("正在核对「"+member.name+"」的全部关联记录…");
      const plan=await previewAnnualMemberPurge(window.__sb,member.key);
      const message="将把「"+member.name+"」的所有年份网站记录移入回收站：\n\n"+
        "成员档案 "+plan.members.length+" 条、个人资料 "+plan.profiles.length+" 条\n"+
        "打卡 "+plan.checkins.length+" 条、每日活动 "+(plan.activities?.length||0)+" 条、历史周报成员记录 "+plan.items.length+" 条、作品图片 "+plan.images.length+" 张。\n\n"+
        "相关经验值和徽章将重新计算；不会删除整份周报或 Supabase Authentication 登录账号。数据可在 30 天内恢复。";
      // Native confirmation is above the annual overlay and cannot be obscured.
      if(!window.confirm(message)){showReady();return;}
      const typed=window.prompt("为防止误删，请输入完整成员昵称以确认清理：");
      if(typed!==member.name){status("已取消清理，未删除任何记录。");return;}
      status("正在清理「"+member.name+"」…");
      const result=await purgeAnnualMember(window.__sb,plan);
      committed=true;
      const ids=k=>new Set(result[k]||[]);
      const members=ids("members"),profiles=ids("profiles"),checkins=ids("checkins"),items=ids("items"),images=ids("images");
      // Immediately remove confirmed DB deletions even if the next network read fails.
      source={...source,members:source.members.filter(x=>!members.has(x.id)),profiles:source.profiles.filter(x=>!profiles.has(x.id)),checkins:source.checkins.filter(x=>!checkins.has(x.id)),items:source.items.filter(x=>!items.has(x.id))};
      roster=buildAnnualRoster(source);roster.forEach(m=>m.originalJoin=m.joinDate);
      selected.delete(member.key);failed=failed.filter(k=>k!==member.key);dropArt(member.key);
      inferredStart=inferredStatsStart(roster,year);
      const app=window.state;
      if(window.setState&&app){
        window.setState({
          profiles:(app.profiles||[]).filter(p=>!profiles.has(p.id)),
          checkins:(app.checkins||[]).filter(c=>!checkins.has(c.id)).map(c=>({...c,checkin_images:(c.checkin_images||[]).filter(i=>!images.has(i.id))})),
          ...(profiles.has(app.viewUserId)?{view:"wall",viewUserId:null}:{})
        });
      }
      const warnings=[...(result.warnings||[])];
      try{
        source=await loadAnnualRecapSource(window.__sb);
        roster=buildAnnualRoster(source);roster.forEach(m=>m.originalJoin=m.joinDate);
        inferredStart=inferredStatsStart(roster,year);
      }catch(e){warnings.push("重新读取数据库失败，请刷新核对："+e.message);}
      document.getElementById("annual-badge-wall")?.remove();
      status("「"+member.name+"」的数据已移入回收站，年度经验值及徽章墙已更新。"+(result.retained_file_count?"\n相关图片文件已保留，可随数据恢复。":"")+(warnings.length?"\n部分文件或刷新需核对：\n"+warnings.join("\n"):"")+(plan.profiles.length?"\n登录账号未删除，仍可在 Supabase Authentication 中管理。":""),warnings.length>0);
    }catch(e){status((committed?"数据库已清理，后续更新失败：":"清理未确认完成：")+e.message,true);}
    finally{lock(false);}
  }
  async function checkCloud(){
    try{const info=await cloudArtReady(window.__sb,year);cloudReady=true;$("ar-cloud-state").textContent="云端配图已连接 · "+info.username+" · "+year+"年云端 "+info.total+" 张"+(info.total===0?"（本机旧图需点击同步）":"");$("ar-cloud-state").classList.remove("error");}
    catch(e){cloudReady=false;$("ar-cloud-state").textContent="云端不可用："+e.message;$("ar-cloud-state").classList.add("error");}
  }
  $("ar-refresh-shared").onclick=async()=>{
    if(busy||!source)return;
    if(changed.size||startDirty){notify("请先保存日期设置，再刷新共享数据。");return;}
    lock(true);status("正在刷新其他管理员的录入…");
    try{
      const fresh=await loadAnnualRecapSource(window.__sb);
      source=fresh;roster=buildAnnualRoster(source);roster.forEach(m=>m.originalJoin=m.joinDate);
      start=originalStart=statStart(source,year);inferredStart=inferredStatsStart(roster,year);$("ar-start").value=start;
      clearArtCache();await checkCloud();showReady();
    }catch(e){status("刷新失败："+e.message,true);}
    finally{lock(false);}
  };
  $("ar-sync-local-art").onclick=async()=>{
    if(busy||!cloudReady||!source)return;
    if(!window.confirm("将当前年份所有成员尚未设置过云端位置的本机旧配图同步到云端？已有云端作品及已移除的位置不会被覆盖。"))return;
    lock(true);let synced=0,skipped=0;const failures=[];
    try{
      for(const d of rows()){
        for(const side of ART_SIDES){
          try{
            const item=await readLocalArt(d,side);if(!item)continue;
            status("正在同步旧配图："+d.name+" · "+(side==="first"?"首次":"末次")+"（已同步 "+synced+"）");
            const result=await writeCloudArt(window.__sb,d,side,item,{onlyMissing:true});
            if(result.skipped)skipped++;else{synced++;reportCloudWarning(result.warning);}
          }catch(e){failures.push(d.name+" "+side+"："+e.message);}
        }
      }
      clearArtCache();await checkCloud();status("本机旧配图同步完成：新增 "+synced+" 张，跳过已有云端记录 "+skipped+" 张，失败 "+failures.length+" 张。"+(failures.length?"\n"+failures.join("\n"):""),failures.length>0);
    }finally{lock(false);}
  };
  $("ar-badge-wall").onclick=()=>{if(!source||busy)return;openAnnualBadgeWall(rows(),year,{unsaved:Boolean(changed.size||startDirty)});};
  function lock(v){busy=v;modal.querySelectorAll("button,input,select").forEach(x=>x.disabled=v);if(!v)render();}
  function controls(){
    const ready=Boolean(source?.schemaReady);
    $("ar-save").disabled=busy||!ready||(!changed.size&&!startDirty);
    $("ar-export").disabled=busy||!cloudReady||selected.size===0;
    $("ar-retry").hidden=failed.length===0;$("ar-retry").disabled=busy||!cloudReady||failed.length===0;
    $("ar-exception-days").disabled=busy||!rules.exceptionEnabled;
    $("ar-select-qualified").disabled=busy||!source;
    $("ar-sync-local-art").disabled=busy||!cloudReady||!source;
    $("ar-refresh-shared").disabled=busy||!source;
  }
  function defaultSelection(){selected=new Set(eligibleAnnualRows(rows(),rules).map(d=>d.key));failed=[];}
  function shownRows(all){
    return filterAnnualRows(all,rules,{query:$("ar-search").value.trim(),missing:$("ar-missing").checked,qualification:$("ar-qualification").value});
  }
  function render(){
    if(!source||closed)return;
    const all=rows(),available=all.filter(d=>d.hasData),qualified=eligibleAnnualRows(all,rules),qualifiedKeys=new Set(qualified.map(d=>d.key));
    const availableKeys=new Set(available.map(d=>d.key));selected=new Set([...selected].filter(k=>availableKeys.has(k)));
    const shown=shownRows(all),visible=shown.filter(d=>d.hasData),visibleSelected=visible.filter(d=>selected.has(d.key)).length;
    const hiddenSelected=selected.size-visibleSelected,manualCount=[...selected].filter(k=>!qualifiedKeys.has(k)).length;
    $("ar-select-all").checked=visible.length>0&&visibleSelected===visible.length;
    $("ar-select-all").indeterminate=visibleSelected>0&&visibleSelected<visible.length;
    $("ar-select-all").disabled=busy||!visible.length;
    $("ar-manager-stats").innerHTML='<div>成员档案<strong>'+all.length+'</strong></div><div>有数据成员<strong>'+available.length+'</strong></div><div class="ar-qualified-stat">符合资格<strong>'+qualified.length+'</strong></div><div>未达门槛<strong>'+(available.length-qualified.length)+'</strong></div><div>未填入群日期<strong>'+all.filter(d=>!d.joinDate).length+'</strong></div>';
    $("ar-export").textContent="批量导出 ZIP（"+selected.size+"人）";
    $("ar-selection-note").textContent="当前显示 "+shown.length+" 人 · 已选 "+selected.size+" 人"+(manualCount?"（含 "+manualCount+" 名手动豁免）":"")+(hiddenSelected?" · 其中 "+hiddenSelected+" 人不在当前筛选结果中，仍会导出":"");
    const sort=$("ar-sort").value;
    const sorters={draw:d=>d.draw.length,months:d=>annualEligibility(d,rules).months,xp:d=>d.xp,ach:d=>d.achievements.length};
    shown.sort((a,b)=>(sorters[sort]?sorters[sort](b)-sorters[sort](a):0)||a.name.localeCompare(b.name,"zh-CN")||a.key.localeCompare(b.key));
    $("ar-rows").innerHTML=shown.map(d=>{const e=annualEligibility(d,rules);return '<tr class="ar-row" data-key="'+escAnnual(d.key)+'">'+
      '<td><input type="checkbox" data-check '+(selected.has(d.key)?"checked ":"")+(d.hasData?"":"disabled ")+'aria-label="选择 '+escAnnual(d.name)+'"></td>'+
      '<td><button class="ar-name" type="button" data-preview title="预览 '+escAnnual(d.name)+'">'+escAnnual(d.name)+'</button></td>'+
      '<td><input type="date" data-join aria-label="'+escAnnual(d.name)+'入群日期" max="'+annualDay(new Date())+'" value="'+escAnnual(d.joinDate)+'" '+(d.targetId?"":"disabled")+'>'+
      (d.joinConflict?'<span class="ar-warn" title="入群日期晚于统计期内的实际记录，仍保留这些记录">日期冲突</span>':!d.joinDate&&d.firstInYear?'<span class="ar-warn" title="按最早可用记录估算">估算</span>':"")+'</td>'+
      '<td>'+d.draw.length+'</td><td>'+e.months+'</td><td><span class="ar-qualification '+(e.qualified?'is-qualified':'')+'">'+(e.reason==="normal"?"达标":e.reason==="exception"?"集中创作":e.reason==="empty"?"无数据":selected.has(d.key)?"手动豁免":"未达标")+'</span></td><td>'+d.reflect.length+'</td><td>'+d.challenge.length+'</td><td>'+d.xp+'</td><td>'+d.achievements.length+'</td>'+
      '<td class="ar-list-art-cell" data-list-art-cell="first">'+artCell(d,"first")+'</td><td class="ar-list-art-cell" data-list-art-cell="last">'+artCell(d,"last")+'</td>'+
      '<td>'+(protectedMember(d)?'<span class="ar-protected">受保护</span>':isDrawclubOwner()?'<button type="button" class="ar-purge" data-purge title="移入回收站，30天内可恢复">清理痕迹</button>':'<span class="ar-protected">仅 Owner 可清理</span>')+'</td></tr>';}).join("")||
      '<tr><td colspan="13">没有符合筛选条件的成员。</td></tr>';
    controls();hydrateArt(shown);
  }
  function showReady(){
    if(!source.schemaReady)status("数据库尚未升级：请先在 Supabase SQL Editor 执行 supabase-annual-recap-migration.sql。当前可以预览和导出，日期修改仅本次页面有效。",true);
    else if(changed.size||startDirty)status("有尚未保存的日期设置。预览和导出将使用当前填写的值。");
    else status("已读取历年记录。全群统计起点："+(start||inferredStart)+(start===knownStatsStart(year)&&start?"（社群统计启用日）":start?"（手动设置）":"（由最早记录推算）")+"。统计起点前的记录不计入年度统计；未填写入群日期时按最早有效记录估算，社群时长成就仅依据手动确认日期。");
  }
  $("ar-year").onchange=async()=>{
    if(startDirty&&!window.confirm("本年度统计起点尚未保存，是否放弃该修改并切换年份？")){$("ar-year").value=String(year);return;}
    clearArtCache();year=Number($("ar-year").value);start=originalStart=statStart(source,year);inferredStart=inferredStatsStart(roster,year);startDirty=false;loadRules();
    $("ar-start").min=knownStatsStart(year)||year+"-01-01";$("ar-start").max=year===maxYear()?annualDay(new Date()):year+"-12-31";$("ar-start").value=start;defaultSelection();lock(true);try{await checkCloud();showReady();}finally{lock(false);}
  };
  $("ar-start").onchange=()=>{
    const v=$("ar-start").value||knownStatsStart(year);
    $("ar-start").value=v;
    if(v&&(v.slice(0,4)!==String(year)||v<(knownStatsStart(year)||year+"-01-01")||v>annualDay(new Date()))){$("ar-start").value=start;status("统计起点必须在选定年度、不能早于社群启用日或晚于今天。",true);return;}
    start=v;startDirty=start!==originalStart;defaultSelection();render();showReady();
  };
  $("ar-select-all").onchange=e=>{
    for(const d of shownRows(rows()).filter(d=>d.hasData)){if(e.target.checked)selected.add(d.key);else selected.delete(d.key);}
    render();
  };
  $("ar-select-qualified").onclick=()=>{if(!busy&&source){defaultSelection();render();}};
  function readRules(){
    applyRules({days:$("ar-min-days").value,months:$("ar-min-months").value,exceptionDays:$("ar-exception-days").value,exceptionEnabled:$("ar-exception-enabled").checked});
  }
  for(const id of ["ar-min-days","ar-min-months","ar-exception-days","ar-exception-enabled"])$(id).onchange=readRules;
  $("ar-rule-reset").onclick=()=>applyRules(DEFAULT_ANNUAL_ELIGIBILITY);
  $("ar-qualification").onchange=render;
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
    const b=e.target.closest("[data-preview],[data-purge],[data-list-art],[data-list-remove]");if(!b||busy)return;
    const member=roster.find(m=>m.key===b.closest("[data-key]").dataset.key);if(!member)return;
    if(b.matches("[data-purge]")){clearMember(member);return;}
    if(b.matches("[data-list-art]")){chooseListArt(member,b.dataset.listArt);return;}
    if(b.matches("[data-list-remove]")){clearListArt(member,b.dataset.listRemove);return;}
    openPreview(dataFor(member),{onArtChange:d=>{if(!closed&&d.year===year){dropArt(d.key);render();checkCloud().then(()=>{if(!closed&&!busy)render();});}}}).catch(e=>notify(e.message));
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
    if(!cloudReady){notify("请先完成云端配图迁移并刷新共享数据，再批量导出。");return;}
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
    start=originalStart=statStart(source,year);inferredStart=inferredStatsStart(roster,year);$("ar-start").min=knownStatsStart(year)||year+"-01-01";$("ar-start").max=year===maxYear()?annualDay(new Date()):year+"-12-31";$("ar-start").value=start;
    loadRules();await checkCloud();defaultSelection();showReady();
  }catch(e){status("读取数据失败，未生成报告："+e.message,true);}
  finally{lock(false);if(!source)modal.querySelectorAll("button,input,select").forEach(el=>{if(el.id!=="ar-manager-close")el.disabled=true;});}
}
