import {annualWeekday} from "./annual_recap_data.js";

export const ANNUAL_WIDTH=1120;
export const escAnnual=v=>String(v??"").replace(/[&<>"']/g,x=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[x]));
const fmt=n=>Number(n).toLocaleString("zh-CN");
const imgUrl=v=>/^(https?:\/\/|blob:https?:\/\/)/i.test(String(v||""))?escAnnual(v):"";
function metric(label,value,unit=""){return '<div class="ar-metric"><span>'+label+'</span><strong>'+value+'<small>'+unit+'</small></strong></div>';}
function calendar(m){
  const leading=Array.from({length:annualWeekday(m.start)},()=>'<span class="ar-day blank"></span>').join("");
  const dates=m.dates.map(d=>{
    const cls="ar-day"+(d.eligible?"":" outside")+(d.beforeStats?" before-stats":d.beforeJoin?" before-join":"")+(d.checkin?" drawn":"")+(d.future?" future":"");
    const dots=(d.reflection?'<i class="reflect"></i>':"")+(d.hasChallenge?'<i class="challenge"></i>':"");
    return '<span class="'+cls+'" title="'+d.date+(d.beforeStats?' · 统计启用前':d.beforeJoin?' · 入群前':"")+'"><b>'+Number(d.date.slice(-2))+'</b><span>'+dots+'</span></span>';
  }).join("");
  return '<div class="ar-month"><div class="ar-month-title"><b>'+m.month+'月</b><span>'+(m.dates.every(d=>d.beforeStats)?"未启用":m.eligible?m.draw+'天':"—")+'</span></div><div class="ar-weekdays">'+["一","二","三","四","五","六","日"].map(x=>'<span>'+x+'</span>').join("")+'</div><div class="ar-calendar">'+leading+dates+'</div></div>';
}
function trend(d){
  return '<div class="ar-trend">'+d.months.map(m=>
    '<div class="ar-trend-item"><div class="ar-trend-value">'+(m.eligible?m.draw:"—")+'</div><div class="ar-trend-track">'+
    '<div class="ar-trend-bar'+(d.peak.includes(m.month)?" peak":"")+'" style="height:'+m.draw/31*100+'%"></div></div><span>'+m.month+'月</span></div>').join("")+'</div>';
}
function achievements(d){
  return '<div class="ar-achievements">'+d.achievements.map(a=>
    '<div class="ar-achievement" style="--ar-medal:'+a.color+'"><div class="ar-medal"><b>'+escAnnual(a.value)+'</b></div><strong>'+escAnnual(a.name)+'</strong><small>'+escAnnual(a.desc)+'</small></div>'
  ).join("")+'</div>';
}
function weeklyBadges(d){
  return '<div class="ar-weekly-badges">'+[
    ["🎨","调色盘","单周打卡7天",d.badges.palette,"#8056BC"],
    ["🔥","火焰","单周打卡5–6天",d.badges.fire,"#D94F56"],
    ["⭐","星星","单周打卡3–4天",d.badges.star,"#A87D12"]
  ].map(([e,n,desc,v,c])=>'<div class="ar-week-badge"><span class="ar-week-icon">'+e+'</span><div><strong style="color:'+c+'">× '+v+'</strong><b>'+n+'</b><small>'+desc+'</small></div></div>').join("")+'</div>';
}
function comparisonSlot(side,url,date,editing){
  const src=imgUrl(url),label=side==="first"?"第一次打卡":"最后一次打卡";
  const dateText=date?escAnnual(date.replaceAll("-",".")):"暂无打卡日期";
  const body=src?'<img src="'+src+'" alt="'+label+'" draggable="false">':
    '<span class="ar-art-empty">'+(editing?"点击上传作品":"未上传作品")+'</span>';
  const attrs=editing?' data-ar-art="'+side+'" role="button" tabindex="0" aria-label="上传或更换'+label+'作品"':"";
  return '<div class="ar-comparison-slot"><div class="ar-art-frame'+(src?" has-image":"")+'"'+attrs+'>'+body+'</div>'+
    '<div class="ar-art-caption"><b>'+label+'</b><span>'+dateText+'</span></div></div>';
}
export function annualPoster(d,images={},options={}){
  const editing=Boolean(options.editing);
  const firstDate=d.draw[0]?.date||"",lastDate=d.draw[d.draw.length-1]?.date||"";
  const hasImages=Boolean(imgUrl(images.first)||imgUrl(images.last));
  const dates=d.joinDate?"入群 "+escAnnual(d.joinDate)+" · 截至本期在群 "+d.joinedDays+" 天": "入群日期未填写";
  const period=d.periodDays?escAnnual(d.effective)+" — "+escAnnual(d.end):"暂无可统计周期";
  const note=d.joinConflict?"设置的统计或入群日期晚于历史记录；已保留早期记录。":d.estimated?"入群日期未知，个人统计起点按最早记录估算。":"";
  const peak=d.peak.length?d.peak.map(x=>x+"月").join(" / "):"—";
  const weekdays=d.favoriteWeekdays.map(i=>"星期"+"一二三四五六日"[i]).join(" / ")||"—";
  const parts=[["打卡",d.scoreParts.draw,"#0CC0DF"],["反思",d.scoreParts.reflection,"#398CE6"],["挑战",d.scoreParts.challenge,"#ED5555"]];
  const hero='<header class="ar-hero ar-square'+(!hasImages&&!editing?' ar-square-no-art':'')+'">'+
    '<div class="ar-brand">不画画真的要完了 <span>ANNUAL CREATIVE RECAP</span></div>'+
    '<div class="ar-year">'+d.year+'<span>CREATIVE<br>RECAP.</span></div>'+
    '<div class="ar-person-info"><h1>'+escAnnual(d.name)+'</h1><p>'+dates+'</p></div>'+
    ((!hasImages&&!editing)?
      '<div class="ar-center-fallback"><div><strong>'+fmt(d.draw.length)+'</strong><span>年度打卡 · DAYS</span></div><div><strong>'+fmt(d.xp)+'</strong><span>累计经验值 · XP</span></div></div>'+
      '<div class="ar-fallback-dates"><span>首次打卡 '+escAnnual(firstDate||"—")+'</span><span>末次打卡 '+escAnnual(lastDate||"—")+'</span></div>':
      '<div class="ar-comparison">'+comparisonSlot("first",images.first,firstDate,editing)+
      '<div class="ar-comparison-arrow" aria-hidden="true">→</div>'+comparisonSlot("last",images.last,lastDate,editing)+'</div>')+
    '<div class="ar-center-footer">SEE YOU IN '+(d.year+1)+'.</div></header>';
  return '<article class="ar-paper">'+
    '<div class="ar-content ar-panel ar-top">'+
    '<div class="ar-panel-group">'+
    '<div class="ar-metrics">'+metric("年度打卡",fmt(d.draw.length),"天")+metric("有效反思",fmt(d.reflect.length),"天")+metric("主题挑战",fmt(d.challenge.length),"次")+metric("累计经验值",fmt(d.xp),"XP")+'</div>'+
    '</div><div class="ar-panel-group">'+
    '<div class="ar-section-head"><h2>全年创作足迹</h2><span>'+period+'</span></div>'+
    (d.statsStart?'<div class="ar-start-caption"><b>社群打卡统计自 '+escAnnual(d.statsStart.replaceAll("-","."))+' 起</b><span>此前日期不视为缺卡</span></div>':"")+
    '<div class="ar-calendars">'+d.months.map(calendar).join("")+'</div>'+
    '<div class="ar-legend"><span><i class="draw"></i>打卡</span><span><i class="reflect"></i>反思</span><span><i class="challenge"></i>挑战</span><span><i class="before-join"></i>入群前</span><span><i class="before-stats"></i>统计启用前</span><span><i class="outside"></i>其他统计期外</span></div>'+
    '</div><div class="ar-panel-group">'+
    '<div class="ar-section-head"><h2>月度创作趋势</h2><span>每月打卡天数</span></div>'+trend(d)+
    '</div></div>'+hero+
    '<div class="ar-content ar-panel ar-bottom"><div class="ar-panel-group">'+
    '<div class="ar-records">'+metric("年度创作高峰",escAnnual(peak),d.maxDraw?" · "+d.maxDraw+"天":"")+metric("最长连续打卡",d.longest,"天")+metric("统计期打卡率",d.periodDays?(d.rate*100).toFixed(0):"—",d.periodDays?"%":"")+metric("最常打卡",escAnnual(weekdays))+'</div>'+
    '<div class="ar-xp"><div class="ar-section-head"><h2>经验值构成</h2><span>'+fmt(d.xp)+' XP</span></div><div class="ar-xp-track">'+parts.map(([n,v,c])=>'<i style="width:'+(d.xp?v/d.xp*100:0)+'%;background:'+c+'"></i>').join("")+'</div>'+
    '<div class="ar-xp-legend">'+parts.map(([n,v,c])=>'<span><i style="background:'+c+'"></i>'+n+' <b>'+fmt(v)+'</b></span>').join("")+'</div></div>'+
    '</div><div class="ar-panel-group">'+
    '<div class="ar-section-head"><h2>年度徽章收藏</h2><span>按自然周去重</span></div>'+weeklyBadges(d)+
    '</div><div class="ar-panel-group">'+
    '<div class="ar-section-head"><h2>年度成就图鉴</h2><span>已解锁 '+d.achievements.length+' 项</span></div>'+
    (d.achievements.length?achievements(d):'<p class="ar-no-ach">本年度暂无已解锁成就</p>')+
    (note?'<p class="ar-footnote">'+note+'</p>':"")+
    '</div></div></article>';
}

// Explicit sizing ensures the center crop remains exact in both previews and html2canvas.
export function balanceAnnualPoster(paper){
  const top=paper.querySelector(".ar-top"),bottom=paper.querySelector(".ar-bottom"),square=paper.querySelector(".ar-square");
  if(!top||!bottom||!square)throw new Error("年度海报结构异常");
  const name=square.querySelector(".ar-person-info h1");
  if(name){
    name.style.fontSize="";
    // Keep very long member nicknames from pushing the artwork/footer out of the square.
    for(let size=78;size>=20;size-=2){
      name.style.fontSize=size+"px";
      if(name.scrollHeight<=name.clientHeight&&name.scrollWidth<=name.clientWidth)break;
    }
  }
  top.style.height="auto";bottom.style.height="auto";
  // An even integer height also preserves the center when exporting at 0.5x.
  const height=Math.ceil(Math.max(top.offsetHeight,bottom.offsetHeight,top.scrollHeight||0,bottom.scrollHeight||0)/2)*2;
  top.style.height=height+"px";bottom.style.height=height+"px";
  return {sideHeight:height,width:ANNUAL_WIDTH,height:ANNUAL_WIDTH+2*height};
}
export function fitAnnualArtwork(img){
  if(!img.naturalWidth||!img.naturalHeight)return;
  const frame=img.parentElement;
  const ratio=Math.min(frame.clientWidth/img.naturalWidth,frame.clientHeight/img.naturalHeight);
  // Explicit dimensions keep the full artwork and avoid html2canvas object-fit discrepancies.
  img.style.width=Math.max(1,Math.floor(img.naturalWidth*ratio))+"px";
  img.style.height=Math.max(1,Math.floor(img.naturalHeight*ratio))+"px";
}
