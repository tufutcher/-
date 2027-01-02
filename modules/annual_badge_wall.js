import {annualAchievements,achievementLevelVisual} from "./annual_achievements.js";
import {annualMemberData} from "./annual_recap_data.js";
import {annualMedalMarkup,escAnnual} from "./annual_recap_poster.js";

export const badgeGroups={draw:"累计打卡",streak:"持续创作",reflect:"有效反思",challenge:"主题挑战",fun:"年度趣味",community:"社群纪念",collect:"徽章收藏"};
export function buildBadgeWall(rows,year){
  const active=[...new Map(rows.filter(d=>d.hasData).map(d=>[d.key,d])).values()];
  const sample=annualMemberData({key:"catalog",name:"",joinDate:"",days:new Map()},year);
  const catalog=annualAchievements(sample,{includeLocked:true});
  const map=new Map(catalog.map((a,order)=>[a.id,{...a,order,owners:[]}]));
  for(const member of active){
    for(const a of new Map(member.achievements.map(x=>[x.id,x])).values()){
      const entry=map.get(a.id);
      if(entry&&a.unlocked!==false)entry.owners.push({key:member.key,name:member.name,level:a.level||0,actual:a.actual??null});
    }
  }
  const total=active.length;
  const entries=[...map.values()].map(a=>{
    a.owners.sort((x,y)=>y.level-x.level||x.name.localeCompare(y.name,"zh-CN")||x.key.localeCompare(y.key));
    const count=a.owners.length;
    const levels=Array.isArray(a.thresholds)?a.thresholds.map((threshold,i)=>{
      const level=i+1,exact=a.owners.filter(o=>o.level===level),reached=a.owners.filter(o=>o.level>=level).length;
      return {level,threshold,exact,reached,rate:total?reached/total:0,visual:achievementLevelVisual(a,level)};
    }):null;
    return {...a,count,rate:total?count/total:0,levels,desc:a.condition||a.desc};
  }).sort((a,b)=>Number(!a.count)-Number(!b.count)||a.count-b.count||a.name.localeCompare(b.name,"zh-CN")||a.id.localeCompare(b.id));
  return {total,entries,unlocked:entries.filter(a=>a.count>0).length};
}
function percentage(count,total){
  if(!total)return "—";
  const p=count/total*100;
  return p>0&&p<.1?"<0.1%":p.toFixed(1).replace(/\.0$/,"")+"%";
}
function ownerMarkup(o,a,showLevel=true){
  return '<span class="ar-wall-owner" title="'+escAnnual(o.name)+'">'+escAnnual(o.name)+
    (showLevel&&o.level?' <b>Lv.'+o.level+'</b>':"")+
    (o.actual!==null?' <b>'+escAnnual(o.actual+a.unit)+'</b>':"")+'</span>';
}
function levelRows(a,total){
  if(!a.levels)return "";
  return '<details class="ar-wall-levels"><summary>查看 '+a.levels.length+' 个等级的解锁率及拥有者</summary>'+
    '<div class="ar-wall-level-list">'+[...a.levels].reverse().map(l=>
      '<div class="ar-wall-level-row'+(!l.reached?' is-locked':'')+'"><div class="ar-wall-level-art">'+annualMedalMarkup(l.visual)+'</div>'+
      '<div class="ar-wall-level-main"><div class="ar-wall-level-head"><b>Lv.'+l.level+'</b><span>'+escAnnual(a.label+" "+l.threshold+a.unit)+'</span><span>最高等级为此级：'+l.exact.length+' 人</span></div>'+
      '<div class="ar-wall-track"><i style="width:'+l.rate*100+'%"></i></div>'+
      '<div class="ar-wall-owners">'+(l.exact.length?l.exact.map(o=>ownerMarkup(o,a,false)).join(""):'<span class="ar-wall-empty">暂无该等级成员</span>')+'</div></div>'+
      '<div class="ar-wall-level-rate"><strong>'+escAnnual(percentage(l.reached,total))+'</strong><span>'+l.reached+' / '+total+' 人达到</span></div></div>'
    ).join("")+'</div></details>';
}
function wallRow(a,total){
  const art=annualMedalMarkup(a);
  const owners=a.owners.map(o=>ownerMarkup(o,a)).join("");
  return '<article class="ar-wall-row'+(!a.count?' is-locked':'')+'">'+
    '<div class="ar-wall-art">'+art+'</div><div class="ar-wall-info"><div class="ar-wall-title"><strong>'+escAnnual(a.name)+'</strong><span>'+escAnnual(badgeGroups[a.group])+'</span></div>'+
    '<p>'+escAnnual(a.desc)+(a.levels?' · '+a.levels.length+' 个等级':"")+'</p><div class="ar-wall-owners">'+(owners||'<span class="ar-wall-empty">尚无人解锁</span>')+'</div>'+levelRows(a,total)+'</div>'+
    '<div class="ar-wall-rarity"><strong>'+escAnnual(percentage(a.count,total))+'</strong><span>'+a.count+' / '+total+' 人拥有</span>'+
    '<div class="ar-wall-track"><i style="width:'+a.rate*100+'%"></i></div></div></article>';
}

const groupInfo={
  draw:{color:"#009db6",desc:"每一次落笔，都是年度积累。"},
  streak:{color:"#C86A42",desc:"持续投入、保持节奏，以及重新拿起画笔。"},
  reflect:{color:"#398CE6",desc:"记录观察、复盘过程，在创作中认识自己。"},
  challenge:{color:"#D94F56",desc:"在共同主题中尝试不同的创作方向。"},
  fun:{color:"#388E79",desc:"值得纪念的创作瞬间与年度小纪录。"},
  community:{color:"#8056BC",desc:"与社群同行的日子，和共同经历的里程碑。"},
  collect:{color:"#A87D12",desc:"一枚枚周度徽章与不断累积的经验值。"}
};
export function filterBadgeEntries(data,{group="",status="all",query="",sort="default"}={}){
  const q=query.trim().toLowerCase();
  const entries=data.entries.filter(a=>(!group||a.group===group)&&
    (status==="all"||(status==="unlocked"?a.count>0:a.count===0))&&
    (!q||[a.name,a.desc,badgeGroups[a.group],...(a.levels||[]).map(l=>a.label+" "+l.threshold+a.unit),...a.owners.map(o=>o.name)].some(v=>String(v).toLowerCase().includes(q))));
  const rare=(a,b)=>Number(!a.count)-Number(!b.count)||a.count-b.count||a.order-b.order;
  return entries.sort(sort==="rare"?rare:sort==="common"?(a,b)=>b.count-a.count||a.order-b.order:(a,b)=>a.order-b.order);
}
function showOwners(a,owners,enabled,withLevel=true,emptyText="尚无人解锁"){
  if(!enabled)return "";
  return '<div class="ar-show-owners">'+(owners.length?owners.map(o=>ownerMarkup(o,a,withLevel)).join(""):'<span class="ar-wall-empty">'+escAnnual(emptyText)+'</span>')+'</div>';
}
function rateMarkup(count,total,color){
  return '<div class="ar-show-rate"><strong>'+count+' <small>人</small></strong><span>'+escAnnual(percentage(count,total))+'</span></div>'+
    '<div class="ar-wall-track"><i style="width:'+(total?count/total*100:0)+'%;background:'+color+'"></i></div>';
}
function showMedal(a){
  const achieved=a.levels?.filter(l=>l.reached>0).at(-1);
  return annualMedalMarkup(achieved?achieved.visual:a);
}
function showCard(a,total,owners){
  const color=groupInfo[a.group].color;
  return '<article class="ar-show-card'+(!a.count?' is-locked':'')+'" style="--ar-accent:'+color+'">'+
    '<button class="ar-show-card-link" type="button" data-show-detail="'+escAnnual(a.id)+'" aria-label="查看 '+escAnnual(a.name)+' 详情">'+
    '<div class="ar-show-medal">'+showMedal(a)+'</div><strong>'+escAnnual(a.name)+'</strong><span>'+escAnnual(a.desc)+'</span>'+
    (a.levels?'<small>'+a.levels.length+' 个等级 · 最高已达 '+(a.levels.filter(l=>l.reached).at(-1)?'Lv.'+a.levels.filter(l=>l.reached).at(-1).level:'—')+'</small>':"")+'</button>'+
    rateMarkup(a.count,total,color)+showOwners(a,a.owners,owners)+'</article>';
}
function showHeader(title,subtitle,year,stats){
  return '<header class="ar-show-hero"><div class="ar-show-kicker">不画画真的要完了 · ACHIEVEMENT SHOWCASE</div><h2>'+escAnnual(year)+' '+escAnnual(title)+'</h2><p>'+escAnnual(subtitle)+'</p>'+
    '<div class="ar-show-stats">'+stats.map(s=>'<div><span>'+escAnnual(s[0])+'</span><strong>'+escAnnual(s[1])+'</strong></div>').join("")+'</div></header>';
}
function showFooter(data,year,unsaved,detail=false){
  return '<footer class="ar-show-footer"><div><b>不画画真的要完了 · '+escAnnual(year)+'</b><span>SEE YOU IN '+(Number(year)+1)+'</span></div>'+
    '<p>解锁率以 '+data.total+' 位有年度打卡、反思或挑战记录的成员为基数。'+(detail?'等级人数为达到该级及以上的累计人数；名单按每人最高等级展示。':'系列成就每人仅计一次，卡片展示最高已达等级。')+(unsaved?' 当前使用尚未保存的日期设置。':'')+'</p></footer>';
}
export function showcaseMarkup(data,year,opts={}){
  const {group="",status="all",query="",sort="default",owners=true,unsaved=false}=opts;
  const entries=filterBadgeEntries(data,{group,status,query,sort});
  const displayedGroups=group?[group]:Object.keys(badgeGroups);
  const shownGroups=displayedGroups.filter(g=>entries.some(a=>a.group===g));
  const hero=showHeader(group?badgeGroups[group]:"年度成就展柜",group?groupInfo[group].desc:"一起收藏这一年的创作轨迹。",year,[
    ["有记录成员",data.total],["已解锁成就",entries.filter(a=>a.count).length+" / "+entries.length],["成就分类",shownGroups.length]
  ]);
  const overview=!group?'<nav class="ar-show-overview" aria-label="分类概览">'+Object.keys(badgeGroups).map(g=>{
    const list=data.entries.filter(a=>a.group===g),shown=list.filter(a=>a.count);
    return '<button type="button" data-show-group="'+g+'" style="--ar-accent:'+groupInfo[g].color+'"><strong>'+badgeGroups[g]+'</strong><span>'+shown.length+' / '+list.length+' 类已解锁</span><div class="ar-wall-track"><i style="width:'+(list.length?shown.length/list.length*100:0)+'%;background:'+groupInfo[g].color+'"></i></div></button>';
  }).join("")+'</nav>':"";
  const sections=shownGroups.map(g=>{
    const list=entries.filter(a=>a.group===g);
    return '<section class="ar-show-section" style="--ar-accent:'+groupInfo[g].color+'">'+
      (!group?'<div class="ar-show-section-head"><button type="button" data-show-group="'+g+'">'+badgeGroups[g]+'</button><span>'+list.filter(a=>a.count).length+' / '+list.length+' 类已解锁</span></div>':"")+
      '<div class="ar-show-grid'+(list.length===1?' is-single':'')+'">'+list.map(a=>showCard(a,data.total,owners)).join("")+'</div></section>';
  }).join("");
  return '<article class="ar-show-paper">'+hero+overview+(sections||'<p class="ar-show-empty">没有符合条件的成就。</p>')+showFooter(data,year,unsaved)+'</article>';
}
export function badgeDetailMarkup(data,a,year,{owners=true,unsaved=false}={}){
  const color=groupInfo[a.group].color;
  const levels=a.levels?'<div class="ar-show-detail-levels">'+a.levels.map(l=>
    '<article class="ar-show-level'+(!l.reached?' is-locked':'')+'" style="--ar-accent:'+color+'"><div class="ar-show-medal">'+annualMedalMarkup(l.visual)+'</div>'+
    '<strong>Lv.'+l.level+' · '+escAnnual(l.threshold+a.unit)+'</strong>'+rateMarkup(l.reached,data.total,color)+
    (owners?'<div class="ar-show-exact">最高等级为此级 · '+l.exact.length+' 人</div>'+showOwners(a,l.exact,true,false,"暂无以此级为最高等级的成员"):"")+'</article>'
  ).join("")+'</div>':'<div class="ar-show-detail-single'+(!a.count?' is-locked':'')+'" style="--ar-accent:'+color+'"><div class="ar-show-medal">'+annualMedalMarkup(a)+'</div>'+rateMarkup(a.count,data.total,color)+showOwners(a,a.owners,owners,false)+'</div>';
  return '<article class="ar-show-paper ar-show-detail">'+showHeader(a.name,a.desc,year,[["成就分类",badgeGroups[a.group]],["拥有者",a.count+" / "+data.total],["解锁率",percentage(a.count,data.total)]])+
    (a.levels?'<div class="ar-show-level-note">完整等级陈列 · '+a.levels.length+' 个等级</div>':"")+levels+showFooter(data,year,unsaved,true)+'</article>';
}
async function exportShowcasePng(markup,filename){
  if(typeof window.html2canvas!=="function")throw new Error("图片导出组件未加载，请刷新网页");
  const stage=document.createElement("div");stage.className="ar-export-stage ar-show-export";
  let canvas;
  try{
    stage.innerHTML=markup;document.body.appendChild(stage);
    if(document.fonts?.ready)await document.fonts.ready;
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const paper=stage.querySelector(".ar-show-paper"),width=paper.offsetWidth,height=paper.offsetHeight;
    if(!width||!height)throw new Error("无法读取展柜尺寸");
    const limit=Math.min(2,16000/Math.max(width,height),Math.sqrt(40000000/(width*height)));
    const scale=limit>=2?2:limit>=1?1:limit>=.5?.5:0;
    if(!scale)throw new Error("全部展柜太长，请选择单独分类或隐藏名单再导出");
    canvas=await window.html2canvas(paper,{backgroundColor:"#ffffff",width,height,scale,windowWidth:1200,windowHeight:height+40,scrollX:0,scrollY:0,logging:false});
    if(!canvas.width||!canvas.height)throw new Error("导出图片为空");
    const blob=await new Promise((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(new Error("PNG 编码失败")),"image/png"));
    const url=URL.createObjectURL(blob),link=document.createElement("a");link.href=url;link.download=filename;document.body.appendChild(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);
  }finally{if(canvas){canvas.width=0;canvas.height=0;}stage.remove();}
}
export function openAnnualBadgeWall(rows,year,{unsaved=false,mount=null}={}){
  document.getElementById("annual-badge-wall")?.remove();
  const data=buildBadgeWall(rows,year);
  const modal=document.createElement(mount?"section":"div");
  modal.id="annual-badge-wall";modal.className=mount?"ar-embedded-wall":"ar-overlay ar-wall-overlay";
  modal.innerHTML='<div class="ar-dialog ar-wall-dialog ar-show-dialog">'+
    '<div class="ar-toolbar ar-show-toolbar"><div><h2>'+year+' 年度成就展柜</h2><p class="ar-wall-subtitle">查看分类、等级与拥有者，或导出跨年分享图。</p></div>'+
    '<div class="ar-tools"><button id="ar-show-share" type="button">分享模式</button><button id="ar-show-export" class="ar-primary" type="button">导出 PNG</button><button type="button" id="ar-wall-close">关闭</button></div></div>'+
    '<div class="ar-show-controls"><div class="ar-tools ar-show-modes"><button data-wall-mode="show" type="button" aria-pressed="true">成就展柜</button><button data-wall-mode="list" type="button" aria-pressed="false">详细榜单</button></div>'+
    '<nav id="ar-show-tabs" class="ar-show-tabs" aria-label="成就分类"></nav>'+
    '<div class="ar-tools ar-show-filters"><input id="ar-wall-search" placeholder="搜索徽章、条件或拥有者" aria-label="搜索徽章、条件或拥有者">'+
    '<select id="ar-wall-sort" aria-label="排序"><option value="default">默认顺序</option><option value="rare">最稀有</option><option value="common">最普遍</option></select>'+
    '<select id="ar-wall-status" aria-label="解锁状态"><option value="all">全部成就</option><option value="unlocked">已有成员解锁</option><option value="locked">尚无人解锁</option></select>'+
    '<label><input type="checkbox" id="ar-show-owners" checked> 显示拥有者</label></div>'+
    '<p class="ar-status">解锁率以本年度有记录的全部成员为基数，不受年报导出资格影响。等级解锁率按达到该级及以上累计计算，名单按每人最高等级分组。'+(unsaved?" 当前使用尚未保存的日期设置。":"")+'</p></div>'+
    '<div id="ar-show-detail-nav" class="ar-tools" hidden><button id="ar-show-back" type="button">返回分类展柜</button></div>'+
    '<div id="ar-show-status" class="ar-status" role="status" hidden></div>'+
    '<div id="ar-wall-list" class="ar-wall-list"></div></div>'+
    '<div class="ar-show-share-actions ar-tools" hidden><button id="ar-share-exit" type="button">退出分享模式</button><button id="ar-share-export" type="button">导出 PNG</button></div>';
  (mount||document.body).appendChild(modal);
  const $=id=>modal.querySelector("#"+id),list=$("ar-wall-list");
  let group="",mode="show",detail=null,sharing=false,exporting=false;
  const close=()=>{if(!exporting)modal.remove();};
  $("ar-wall-close").onclick=close;if(mount)$("ar-wall-close").textContent="返回工作台";else modal.onclick=e=>{if(e.target===modal&&!sharing)close();};
  function options(){return {group,status:$("ar-wall-status").value,query:$("ar-wall-search").value,sort:$("ar-wall-sort").value,owners:$("ar-show-owners").checked,unsaved};}
  function currentMarkup(){return detail?badgeDetailMarkup(data,detail,year,options()):showcaseMarkup(data,year,options());}
  function setGroup(g){if(g&&!Object.hasOwn(badgeGroups,g))return;group=g;detail=null;render();}
  function render(){
    const opts=options();
    $("ar-show-tabs").innerHTML=[["","全部"],...Object.entries(badgeGroups)].map(([g,name])=>'<button type="button" data-show-group="'+g+'" aria-pressed="'+String(g===group)+'">'+name+' <small>'+(g?data.entries.filter(a=>a.group===g).length:data.entries.length)+'</small></button>').join("");
    modal.querySelectorAll("[data-wall-mode]").forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.wallMode===mode)));
    $("ar-show-detail-nav").hidden=!detail;
    modal.classList.toggle("ar-show-is-detail",Boolean(detail));
    list.classList.toggle("ar-show-list",mode==="show"||Boolean(detail));
    if(detail||mode==="show"){list.innerHTML=currentMarkup();return;}
    const entries=filterBadgeEntries(data,opts),unlocked=entries.filter(a=>a.count),locked=entries.filter(a=>!a.count);
    list.innerHTML='<div class="ar-manager-stats"><div>有数据成员<strong>'+data.total+'</strong></div><div>已解锁成就<strong>'+data.unlocked+'</strong></div><div>全部成就<strong>'+data.entries.length+'</strong></div></div>'+
      ((unlocked.length?'<div class="ar-wall-section-label">已解锁</div>'+unlocked.map(a=>wallRow(a,data.total)).join(""):"")+
      (locked.length?'<div class="ar-wall-section-label">尚无人解锁</div>'+locked.map(a=>wallRow(a,data.total)).join(""):"")||'<p class="ar-wall-empty">没有符合条件的成就。</p>');
    if(!opts.owners)list.querySelectorAll(".ar-wall-owners").forEach(el=>el.hidden=true);
  }
  function share(v){
    sharing=v;if(v&&mode!=="show"){mode="show";render();}
    modal.classList.toggle("ar-show-sharing",v);modal.querySelector(".ar-show-share-actions").hidden=!v;
  }
  function message(s,error=false){const el=$("ar-show-status");el.hidden=!s;el.textContent=s;el.classList.toggle("error",error);}
  async function exportCurrent(){
    if(exporting)return;
    exporting=true;
    const buttons=[$("ar-show-export"),$("ar-share-export"),$("ar-wall-close"),$("ar-share-exit")];buttons.forEach(b=>b.disabled=true);
    message("正在生成分享图片…");
    try{
      const title=detail?detail.name:group?badgeGroups[group]:"全部成就展柜";
      await exportShowcasePng(currentMarkup(),year+"_"+title.replace(/[\\/:*?"<>|]/g,"_")+".png");
      message("PNG 已生成。");
    }catch(e){message("导出失败："+e.message,true);if(sharing)window.showToast?.(e.message,"成就展柜导出失败","error");}
    finally{exporting=false;buttons.forEach(b=>b.disabled=false);}
  }
  modal.addEventListener("click",e=>{
    if(exporting)return;
    const g=e.target.closest("[data-show-group]");if(g){if(!sharing)setGroup(g.dataset.showGroup);return;}
    const b=e.target.closest("[data-wall-mode]");if(b){mode=b.dataset.wallMode;detail=null;$("ar-wall-sort").value=mode==="list"?"rare":"default";render();return;}
    const a=e.target.closest("[data-show-detail]");if(a&&!sharing){detail=data.entries.find(x=>x.id===a.dataset.showDetail)||null;render();modal.querySelector(".ar-dialog").scrollTop=0;}
  });
  $("ar-show-back").onclick=()=>{detail=null;render();};
  $("ar-wall-search").oninput=()=>{detail=null;render();};
  for(const id of ["ar-wall-sort","ar-wall-status","ar-show-owners"])$(id).onchange=render;
  $("ar-show-share").onclick=()=>share(true);$("ar-share-exit").onclick=()=>share(false);
  $("ar-show-export").onclick=exportCurrent;$("ar-share-export").onclick=exportCurrent;
  modal.addEventListener("keydown",e=>{if(e.key==="Escape"&&!exporting){if(sharing)share(false);else if(detail){detail=null;render();}else close();}});
  render();
}
