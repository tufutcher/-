import {getReflectionDates,getChallengeXpForDate} from "./xp_rules.js";
import {annualAchievements} from "./annual_achievements.js";

const dateFormat=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Shanghai",year:"numeric",month:"2-digit",day:"2-digit"});
export function annualDay(value){
  if(typeof value==="string" && /^\d{4}-\d{2}-\d{2}$/.test(value))return value;
  if(!value)return "";
  const d=new Date(value);if(!Number.isFinite(d.getTime()))return "";
  const p=Object.fromEntries(dateFormat.formatToParts(d).map(x=>[x.type,x.value]));
  return p.year+"-"+p.month+"-"+p.day;
}
export const COMMUNITY_STATS_START="2026-03-30";
export const knownStatsStart=year=>Number(year)===2026?COMMUNITY_STATS_START:"";
const dayMs=86400000;
export function addAnnualDays(d,n){return new Date(Date.parse(d+"T00:00:00Z")+n*dayMs).toISOString().slice(0,10);}
export function countAnnualDays(a,b){return a&&b&&a<=b?Math.round((Date.parse(b)-Date.parse(a))/dayMs)+1:0;}
export function annualRange(a,b){return Array.from({length:countAnnualDays(a,b)},(_,i)=>addAnnualDays(a,i));}
export function annualWeekday(d){return (new Date(d+"T00:00:00Z").getUTCDay()+6)%7;}
export function annualWeek(d){return addAnnualDays(d,-annualWeekday(d));}
const dateList=a=>Array.isArray(a)?a.map(annualDay).filter(Boolean):[];
const minDate=(...ds)=>ds.filter(Boolean).sort()[0]||"";
const maxDate=(...ds)=>ds.filter(Boolean).sort().pop()||"";
export function annualBadgeCounts(days){
  const weeks=new Map();
  for(const day of days)if(day.checkin){const w=annualWeek(day.date);weeks.set(w,(weeks.get(w)||0)+1);}
  const b={palette:0,fire:0,star:0};
  for(const n of weeks.values()){if(n===7)b.palette++;else if(n>=5)b.fire++;else if(n>=3)b.star++;}
  return b;
}
export function buildAnnualRoster({members=[],profiles=[],checkins=[],reports=[],items=[]}){
  const roster=new Map(),userToKey=new Map(),reportById=new Map(reports.map(r=>[String(r.id),r]));
  function ensure(key,base={}){
    if(!roster.has(key))roster.set(key,{key,name:base.name||"匿名成员",avatarUrl:base.avatarUrl||"",joinDate:base.joinDate||"",targetType:base.targetType||"",targetId:base.targetId||"",days:new Map()});
    return roster.get(key);
  }
  for(const m of members)ensure("member:"+m.id,{name:m.display_name,joinDate:m.join_date,targetType:"member",targetId:m.id});
  for(const p of profiles){
    const key=p.member_id?"member:"+p.member_id:"profile:"+p.id;
    const member=ensure(key,{name:p.username,joinDate:p.join_date,targetType:p.member_id?"member":"profile",targetId:p.member_id||p.id});
    if(p.avatar_url)member.avatarUrl=p.avatar_url;
    userToKey.set(String(p.id),key);
  }
  function write(key,name,date,action){
    if(!date||!key)return;
    const member=ensure(key,{name});
    const row=member.days.get(date)||{date,checkin:false,reflection:0,challenge:0,hasChallenge:false};
    action(row);member.days.set(date,row);
  }
  for(const c of checkins){
    const key=c.member_id?"member:"+c.member_id:c.user_id?(userToKey.get(String(c.user_id))||"profile:"+c.user_id):"orphan-checkin:"+c.id;
    if(!roster.has(key))ensure(key,{name:c.username,targetType:c.member_id?"member":c.user_id?"profile":"",targetId:c.member_id||c.user_id||""});
    write(key,c.username,annualDay(c.created_at),d=>{d.checkin=true;});
  }
  for(const item of items){
    const key=item.member_id?"member:"+item.member_id:item.profile_id?"profile:"+item.profile_id:"legacy:"+String(item.display_name||item.id);
    const name=item.display_name;
    if(!roster.has(key))ensure(key,{name,targetType:item.member_id?"member":item.profile_id?"profile":"",targetId:item.member_id||item.profile_id||""});
    for(const date of dateList(item.checkin_dates))write(key,name,date,d=>{d.checkin=true;});
    for(const date of getReflectionDates(item))write(key,name,date,d=>{d.reflection=10;});
    const report=reportById.get(String(item.report_id));
    for(const date of dateList(item.challenge_dates))write(key,name,date,d=>{
      d.hasChallenge=true;d.challenge=Math.max(d.challenge,getChallengeXpForDate(item,date,report));
    });
  }
  return [...roster.values()].sort((a,b)=>a.name.localeCompare(b.name,"zh-CN")||a.key.localeCompare(b.key));
}
export function annualMemberData(member,year,{today=annualDay(new Date()),statsStart=knownStatsStart(year)}={}){
  const start=year+"-01-01",end=minDate(year+"-12-31",today);
  // Community launch is a hard boundary, even when a stored setting predates it.
  // A later configured annual start is also respected for that year.
  statsStart=maxDate(start,COMMUNITY_STATS_START,statsStart);
  const all=[...member.days.values()].filter(d=>d.date>=COMMUNITY_STATS_START&&d.date<=end&&(d.date<start||d.date>=statsStart)).sort((a,b)=>a.date.localeCompare(b.date));
  const rows=all.filter(d=>d.date>=statsStart);
  const first=all[0]?.date||"",firstInYear=rows[0]?.date||"";
  const join=member.joinDate||"";
  const requested=maxDate(start,join||first,statsStart);
  // Keep in-period records even when the manually entered personal join date conflicts.
  const effective=firstInYear&&firstInYear<requested?firstInYear:requested;
  const estimated=!join;
  const periodDays=(join||first)?countAnnualDays(effective,end):0;
  const draw=rows.filter(d=>d.checkin),reflect=rows.filter(d=>d.reflection>0),challenge=rows.filter(d=>d.hasChallenge);
  const scoreParts={draw:draw.length*10,reflection:reflect.length*10,challenge:challenge.reduce((a,d)=>a+d.challenge,0)};
  const xp=Object.values(scoreParts).reduce((a,b)=>a+b,0);
  const drawSet=new Set(draw.map(d=>d.date));
  const recordMap=new Map(rows.map(d=>[d.date,d]));
  let longest=0,run=0,last="",streakStart="",bestStart="",bestEnd="",returned=false;
  for(const {date} of draw){
    if(last&&countAnnualDays(last,date)>=16)returned=true;
    if(last&&addAnnualDays(last,1)===date)run++;else{run=1;streakStart=date;}
    if(run>longest){longest=run;bestStart=streakStart;bestEnd=date;}last=date;
  }
  const months=Array.from({length:12},(_,i)=>{
    const m=String(i+1).padStart(2,"0"),a=year+"-"+m+"-01",b=new Date(Date.UTC(year,i+1,0)).toISOString().slice(0,10);
    const dates=annualRange(a,b).map(date=>{
      const eligible=periodDays>0&&date>=effective&&date<=end;
      return {...recordMap.get(date),date,eligible,future:date>end,beforeJoin:!eligible&&Boolean(join)&&date<join,beforeStats:!eligible&&date<=end&&Boolean(statsStart)&&date<statsStart};
    });
    const eligible=dates.filter(d=>d.eligible).length,n=dates.filter(d=>d.checkin).length;
    return {month:i+1,start:a,end:b,dates,eligible,draw:n,reflect:dates.filter(d=>d.reflection).length,challenge:dates.filter(d=>d.hasChallenge).length,full:eligible===dates.length,rate:eligible?n/eligible:0};
  });
  const maxDraw=Math.max(0,...months.map(m=>m.draw));
  const peak=months.filter(m=>maxDraw>0&&m.draw===maxDraw).map(m=>m.month);
  const weekdayCounts=Array(7).fill(0);draw.forEach(d=>weekdayCounts[annualWeekday(d.date)]++);
  const weekdayMax=Math.max(...weekdayCounts),favoriteWeekdays=weekdayCounts.map((v,i)=>v&&v===weekdayMax?i:-1).filter(i=>i>=0);
  const badges=annualBadgeCounts(rows),lifetimeBadges=annualBadgeCounts(all);
  const joinedDays=join?countAnnualDays(join,end):0;
  const d={...member,year,start,end,statsStart,effective,periodDays,estimated,joinConflict:Boolean(firstInYear&&firstInYear<requested),firstInYear,rows,draw,reflect,challenge,drawSet,months,scoreParts,xp,longest,bestStart,bestEnd,returned,peak,maxDraw,badges,lifetimeBadges,joinedDays,weekdayCounts,favoriteWeekdays,overlap:reflect.filter(d=>d.checkin).length,rate:periodDays?draw.length/periodDays:0,hasData:rows.length>0};
  d.achievements=annualAchievements(d);
  return d;
}
