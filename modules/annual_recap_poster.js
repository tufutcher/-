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
// Shared inline vector shapes: render identically in the wall and PNG export.
const medalPaths={
  shield:"M50 5 L90 19 L87 57 Q83 78 50 95 Q17 78 13 57 L10 19 Z",
  diamond:"M50 4 L96 50 L50 96 L4 50 Z",
  star:"M50 4 L64 21 L86 17 L83 40 L96 50 L83 65 L86 85 L64 81 L50 96 L36 81 L14 85 L17 65 L4 50 L17 40 L14 17 L36 21 Z",
  crown:"M8 25 L29 40 L50 8 L71 40 L92 25 L83 82 L17 82 Z",
  ticket:"M12 10 H88 V33 Q73 50 88 67 V90 H12 V67 Q27 50 12 33 Z"
};
const levelAccents=["#9D8170","#8395A8","#598D81","#4787BE","#B28A29","#8964C0","#CB7950","#BA9024"];
function collectorIcon(icon,color,cy){
  const paths={
    star:'<path d="M50 23 L56 38 L73 39 L60 50 L64 66 L50 57 L36 66 L40 50 L27 39 L44 38 Z" fill="'+color+'"/>',
    fire:'<path d="M51 23 C59 36 69 40 69 53 C69 65 61 71 50 71 C39 71 31 63 31 53 C31 44 36 38 41 33 C40 44 44 44 46 38 Z" fill="'+color+'"/><path d="M51 48 C55 54 59 58 56 64 Q50 70 44 64 Q41 59 51 48Z" fill="white" fill-opacity=".8"/>',
    palette:'<path d="M51 25 C67 25 76 36 73 49 C71 57 60 55 57 61 C55 67 52 72 44 69 C28 66 24 52 30 39 C34 31 42 25 51 25 Z" fill="'+color+'"/><circle cx="42" cy="36" r="4" fill="white"/><circle cx="55" cy="34" r="4" fill="white"/><circle cx="65" cy="43" r="4" fill="white"/><circle cx="37" cy="49" r="4" fill="white"/><circle cx="46" cy="59" r="4" fill="white"/>'
  };
  return paths[icon]?'<g transform="translate(50 '+cy+') scale(.63) translate(-50 -47)">'+paths[icon]+'</g>':"";
}
export function annualMedalMarkup(a){
  const color=/^#[0-9a-f]{6}$/i.test(a.color||"")?a.color:"#65707c";
  const graded=Array.isArray(a.thresholds),level=Number(a.level)||0,accent=levelAccents[Math.max(0,Math.min(levelAccents.length-1,level-1))];
  const path=medalPaths[a.shape],v=String(a.value);
  const stroke=graded&&level>=5?3:2.5;
  const shape=path?'<path d="'+path+'" fill="'+color+'" fill-opacity=".09" stroke="'+color+'" stroke-width="'+stroke+'"/><path d="'+path+'" transform="translate(50 50) scale(.79) translate(-50 -50)" stroke="'+color+'" stroke-opacity=".65" stroke-width="1.25" fill="none"/>':
    '<circle cx="50" cy="50" r="44" fill="'+color+'" fill-opacity=".07" stroke="'+color+'" stroke-width="'+stroke+'"/>'+(graded&&level===1?"":'<circle cx="50" cy="50" r="36" stroke="'+color+'" stroke-opacity=".65" stroke-width="1.3" fill="none"/>');
  const ornament=graded&&level>=5?'<circle cx="50" cy="50" r="31" stroke="'+accent+'" stroke-width="1" fill="none" stroke-opacity=".8"/>':"";
  const size=v.length>=5?19:v.length>=4?23:v.length>=3?27:34;
  const center=a.icon?collectorIcon(a.icon,color,a.shape==="crown"?49:43)+
    '<text x="50" y="'+(a.shape==="crown"?72:70)+'" text-anchor="middle" font-family="Arial, sans-serif" font-size="20" font-weight="900" fill="'+color+'">'+escAnnual(v)+'</text>':
    '<text x="50" y="'+(a.shape==="crown"?61:56)+'" text-anchor="middle" font-family="Arial, sans-serif" font-weight="900" font-size="'+size+'" fill="'+color+'">'+escAnnual(v)+'</text>';
  const levelTag=graded&&level?'<rect x="25" y="86" width="50" height="22" rx="5" fill="'+accent+'"/><text x="50" y="101.5" font-family="Arial, sans-serif" text-anchor="middle" font-size="14" font-weight="900" fill="white">Lv.'+level+'</text>':"";
  return '<svg class="ar-medal-svg'+(graded?' ar-medal-level':'')+'" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 '+(graded?'112':'100')+'" width="72" height="'+(graded?'81':'72')+'" aria-hidden="true">'+shape+ornament+center+levelTag+'</svg>';
}
function achievements(d){
  return '<div class="ar-achievements">'+d.achievements.map(a=>
    '<div class="ar-achievement">'+annualMedalMarkup(a)+'<strong>'+escAnnual(a.name)+'</strong><small>'+escAnnual(a.desc)+'</small></div>'
  ).join("")+'</div>';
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
    '<div class="ar-panel-group" data-ar-flow="metrics">'+
    '<div class="ar-metrics">'+metric("年度打卡",fmt(d.draw.length),"天")+metric("有效反思",fmt(d.reflect.length),"天")+metric("主题挑战",fmt(d.challenge.length),"次")+metric("累计经验值",fmt(d.xp),"XP")+'</div>'+
    '</div><div class="ar-panel-group" data-ar-flow="calendar">'+
    '<div class="ar-section-head"><h2>全年创作足迹</h2><span>'+period+'</span></div>'+
    '<div class="ar-calendars">'+d.months.map(calendar).join("")+'</div>'+
    '<div class="ar-legend"><span><i class="draw"></i>打卡</span><span><i class="reflect"></i>反思</span><span><i class="challenge"></i>挑战</span><span><i class="before-join"></i>入群前</span><span><i class="before-stats"></i>统计启用前</span><span><i class="outside"></i>其他统计期外</span></div>'+
    '</div><div class="ar-panel-group" data-ar-flow="trend">'+
    '<div class="ar-section-head"><h2>月度创作趋势</h2><span>每月打卡天数</span></div>'+trend(d)+
    '</div></div>'+hero+
    '<div class="ar-content ar-panel ar-bottom"><div class="ar-panel-group" data-ar-flow="records">'+
    '<div class="ar-records">'+metric("年度创作高峰",escAnnual(peak),d.maxDraw?" · "+d.maxDraw+"天":"")+metric("最长连续打卡",d.longest,"天")+metric("统计期打卡率",d.periodDays?(d.rate*100).toFixed(0):"—",d.periodDays?"%":"")+metric("最常打卡",escAnnual(weekdays))+'</div>'+
    '</div><div class="ar-panel-group" data-ar-flow="xp">'+
    '<div class="ar-xp"><div class="ar-section-head"><h2>经验值构成</h2><span>'+fmt(d.xp)+' XP</span></div><div class="ar-xp-track">'+parts.map(([n,v,c])=>'<i style="width:'+(d.xp?v/d.xp*100:0)+'%;background:'+c+'"></i>').join("")+'</div>'+
    '<div class="ar-xp-legend">'+parts.map(([n,v,c])=>'<span><i style="background:'+c+'"></i>'+n+' <b>'+fmt(v)+'</b></span>').join("")+'</div></div>'+
    '</div><div class="ar-panel-group" data-ar-flow="achievements">'+
    '<div class="ar-section-head"><h2>年度成就图鉴</h2><span>已解锁 '+d.achievements.length+' 项</span></div>'+
    (d.achievements.length?achievements(d):'<p class="ar-no-ach">本年度暂无已解锁成就</p>')+
    (note?'<p class="ar-footnote">'+note+'</p>':"")+
    '</div></div></article>';
}

// Balance whole blocks first; only split the achievement grid at a six-card row
// boundary if it materially shortens the poster. Every measurement is made at
// the real 1120px layout width (offsetHeight is unaffected by preview scaling).
export function flowAnnualPanels(paper,top,bottom){
  const get=key=>paper.querySelector('[data-ar-flow="'+key+'"]');
  const fixed=["metrics","calendar","trend"].map(get);
  const movable=["records","xp"].map(get);
  const achievementGroup=get("achievements");
  if([...fixed,...movable,achievementGroup].some(x=>!x))throw new Error("年度数据模块结构异常");

  const lowerGrid=achievementGroup.querySelector(".ar-achievements");
  // On remeasurement (e.g. fonts ready), preserve the original ordering:
  // the preceding fragment is always before the lower fragment in the DOM.
  const cards=[...paper.querySelectorAll(".ar-achievement")];
  const total=cards.length;
  const doc=paper.ownerDocument;
  const upperGroup=paper.querySelector("[data-ar-flow-fragment]")||doc.createElement("div");
  upperGroup.className="ar-panel-group";
  upperGroup.setAttribute("data-ar-flow-fragment","achievements");
  if(!upperGroup.querySelector(".ar-achievements")){
    upperGroup.innerHTML='<div class="ar-section-head"><h2>年度成就图鉴</h2><span></span></div><div class="ar-achievements"></div>';
  }
  const upperGrid=upperGroup.querySelector(".ar-achievements");
  const upperCount=upperGroup.querySelector(".ar-section-head span");
  const lowerTitle=achievementGroup.querySelector(".ar-section-head h2");
  const lowerCount=achievementGroup.querySelector(".ar-section-head span");
  let split=-1;
  function setSplit(k){
    if(split===k)return;
    split=k;
    upperGrid.replaceChildren(...cards.slice(0,k));
    if(lowerGrid)lowerGrid.replaceChildren(...cards.slice(k));
    upperCount.textContent="已解锁 "+total+" 项 · 前 "+k+" 项";
    lowerTitle.textContent=k?"年度成就图鉴（续）":"年度成就图鉴";
    lowerCount.textContent=k?"第 "+(k+1)+"–"+total+" 项 / 共 "+total+" 项":"已解锁 "+total+" 项";
  }
  function place(mask,k){
    setSplit(k);
    top.replaceChildren(...fixed,...movable.filter((_,i)=>mask&(1<<i)),...(k?[upperGroup]:[]));
    bottom.replaceChildren(...movable.filter((_,i)=>!(mask&(1<<i))),achievementGroup);
  }
  function measure(mask,k){
    place(mask,k);
    const a=Math.max(top.offsetHeight,top.scrollHeight||0);
    const b=Math.max(bottom.offsetHeight,bottom.scrollHeight||0);
    return {mask,k,a,b,height:Math.ceil(Math.max(a,b)/2)*2,difference:Math.abs(a-b)};
  }
  function better(a,b){
    if(!b)return true;
    // Tie breaks keep the original order and prioritize records, then XP.
    return a.height<b.height||(a.height===b.height&&(a.difference<b.difference||
      (a.difference===b.difference&&(a.k<b.k||(a.k===b.k&&a.mask<b.mask)))));
  }

  top.style.height="auto";bottom.style.height="auto";
  let best=null;
  for(let mask=0;mask<(1<<movable.length);mask++){
    const candidate=measure(mask,0);
    if(better(candidate,best))best=candidate;
  }
  const whole=best;
  // Avoid duplicating headings merely to save a few pixels of whitespace.
  // Split candidates are still evaluated across every movable-block combination.
  if(total>6&&whole.difference>64){
    let splitBest=null;
    for(let k=6;k<total;k+=6){
      for(let mask=0;mask<(1<<movable.length);mask++){
        const candidate=measure(mask,k);
        if(better(candidate,splitBest))splitBest=candidate;
      }
    }
    if(splitBest&&splitBest.height+24<whole.height)best=splitBest;
  }
  place(best.mask,best.k);
  // Read the final layout again rather than trusting an estimate.
  const a=Math.max(top.offsetHeight,top.scrollHeight||0);
  const b=Math.max(bottom.offsetHeight,bottom.scrollHeight||0);
  return {height:Math.ceil(Math.max(a,b)/2)*2,moved:movable.filter((_,i)=>best.mask&(1<<i)).map(x=>x.dataset.arFlow),splitCount:best.k,naturalTop:a,naturalBottom:b};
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
  const flow=flowAnnualPanels(paper,top,bottom);
  // Even integer panel height preserves exact centering at the supported export scales.
  const height=flow.height;
  top.style.height=height+"px";bottom.style.height=height+"px";
  return {sideHeight:height,width:ANNUAL_WIDTH,height:ANNUAL_WIDTH+2*height,moved:flow.moved,splitCount:flow.splitCount,naturalTop:flow.naturalTop,naturalBottom:flow.naturalBottom};
}
export function fitAnnualArtwork(img){
  if(!img.naturalWidth||!img.naturalHeight)return;
  const frame=img.parentElement;
  const ratio=Math.min(frame.clientWidth/img.naturalWidth,frame.clientHeight/img.naturalHeight);
  // Explicit dimensions keep the full artwork and avoid html2canvas object-fit discrepancies.
  img.style.width=Math.max(1,Math.floor(img.naturalWidth*ratio))+"px";
  img.style.height=Math.max(1,Math.floor(img.naturalHeight*ratio))+"px";
}
