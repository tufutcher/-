import {annualAchievements,achievementLevelVisual} from "./annual_achievements.js";
import {annualMemberData} from "./annual_recap_data.js";
import {annualMedalMarkup,escAnnual} from "./annual_recap_poster.js";

export const badgeGroups={draw:"累计打卡",streak:"持续创作",reflect:"有效反思",challenge:"主题挑战",fun:"年度趣味",community:"社群纪念",collect:"徽章收藏"};
export function buildBadgeWall(rows,year){
  const active=[...new Map(rows.filter(d=>d.hasData).map(d=>[d.key,d])).values()];
  const sample=annualMemberData({key:"catalog",name:"",joinDate:"",days:new Map()},year);
  const catalog=annualAchievements(sample,{includeLocked:true});
  const map=new Map(catalog.map(a=>[a.id,{...a,owners:[]}]));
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
export function openAnnualBadgeWall(rows,year,{unsaved=false}={}){
  document.getElementById("annual-badge-wall")?.remove();
  const data=buildBadgeWall(rows,year);
  const modal=document.createElement("div");
  modal.id="annual-badge-wall";modal.className="ar-overlay ar-wall-overlay";
  modal.innerHTML='<div class="ar-dialog ar-wall-dialog"><div class="ar-toolbar"><div><h2>'+year+' 年度徽章墙</h2><p class="ar-wall-subtitle">从最稀有到最普遍 · '+data.total+' 位有年度记录的成员</p></div>'+
    '<div class="ar-tools"><button type="button" id="ar-wall-close">关闭</button></div></div>'+
    '<div class="ar-manager-stats"><div>有数据成员<strong>'+data.total+'</strong></div><div>已有解锁的徽章种类<strong>'+data.unlocked+'</strong></div><div>全部徽章种类<strong>'+data.entries.length+'</strong></div></div>'+
    '<div class="ar-tools"><input id="ar-wall-search" placeholder="搜索徽章、条件或拥有者" aria-label="搜索徽章、条件或拥有者">'+
    '<select id="ar-wall-group" aria-label="成就分类"><option value="">全部分类</option>'+Object.entries(badgeGroups).map(([k,v])=>'<option value="'+k+'">'+v+'</option>').join("")+'</select>'+
    '<select id="ar-wall-status" aria-label="解锁状态"><option value="all">全部徽章</option><option value="unlocked">已有成员解锁</option><option value="locked">尚无人解锁</option></select></div>'+
    '<p class="ar-status">解锁率 = 拥有者人数 ÷ 本年度有打卡、反思或挑战记录的成员数。未注册成员同样计入；等级解锁率按达到该级及以上累计计算；名单按每人最高等级分组。入群日期判定只使用已确认日期。'+(unsaved?" 当前使用尚未保存的日期设置。":"")+'</p>'+
    '<div id="ar-wall-list" class="ar-wall-list"></div></div>';
  document.body.appendChild(modal);
  const $=id=>modal.querySelector("#"+id);
  const close=()=>modal.remove();
  $("ar-wall-close").onclick=close;modal.onclick=e=>{if(e.target===modal)close();};
  function render(){
    const q=$("ar-wall-search").value.trim().toLowerCase(),group=$("ar-wall-group").value,status=$("ar-wall-status").value;
    const filtered=data.entries.filter(a=>(!group||a.group===group)&&
      (status==="all"||(status==="unlocked"?a.count>0:a.count===0))&&
      (!q||[a.name,a.desc,badgeGroups[a.group],...(a.levels||[]).map(l=>a.label+" "+l.threshold+a.unit),...a.owners.map(o=>o.name)].some(v=>String(v).toLowerCase().includes(q))));
    const unlocked=filtered.filter(a=>a.count),locked=filtered.filter(a=>!a.count);
    $("ar-wall-list").innerHTML=(unlocked.length?'<div class="ar-wall-section-label">已解锁 · 按稀有度排序</div>'+unlocked.map(a=>wallRow(a,data.total)).join(""):"")+
      (locked.length?'<div class="ar-wall-section-label">尚无人解锁</div>'+locked.map(a=>wallRow(a,data.total)).join(""):"")||
      '<p class="ar-wall-empty">没有符合条件的徽章。</p>';
  }
  $("ar-wall-search").oninput=render;$("ar-wall-group").onchange=render;$("ar-wall-status").onchange=render;render();
}
