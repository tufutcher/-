// Pure goal calculations; Shanghai calendar dates, one activity per day, one artwork per period.
import {annualDay,annualWeek,addAnnualDays,countAnnualDays} from "./annual_recap_data.js";
import {getReflectionDates} from "./xp_rules.js";
export const goalMetrics={draw:"绘画打卡",artwork:"作品数量",tags:"指定标签作品",streak:"连续打卡",reflect:"有效反思",challenge:"主题挑战"};
export const goalPeriods={week:"本周",month:"本月",year:"本年",custom:"自定义"};
export const goalUnit=metric=>["draw","streak","reflect"].includes(metric)?"天":metric==="challenge"?"次":"张";
export const goalTitle=g=>g.metric==="tags"?(g.tags||[]).join(" · "):goalMetrics[g.metric]||"目标";
export function goalRange(period,today=annualDay(new Date())){
  if(period==="week"){const start=annualWeek(today);return [start,addAnnualDays(start,6)]}
  if(period==="month"){const start=today.slice(0,7)+"-01",d=new Date(start+"T00:00:00Z");d.setUTCMonth(d.getUTCMonth()+1);return [start,addAnnualDays(d.toISOString().slice(0,10),-1)]}
  if(period==="year")return [today.slice(0,4)+"-01-01",today.slice(0,4)+"-12-31"];
  return [today,today];
}
export const isActiveGoal=(g,today)=>!g.retired_on&&(g.repeats||g.end_date>=today);
export function goalOccurrences(goal,today=annualDay(new Date()),limit=24){
  const out=[],retired=goal.retired_on||"",stop=retired||today;
  if(!goal.repeats){
    return [{...goal,start:goal.start_date,end:goal.end_date,stopped:!!retired&&retired<=goal.end_date,through:retired&&retired<=goal.end_date?addAnnualDays(retired,-1):goal.end_date}];
  }
  // Work backwards, so displaying recent history is bounded even for long-running recurring goals.
  let [start,end]=goalRange(goal.period,stop<goal.start_date?goal.start_date:stop);
  while(start>=goal.start_date&&out.length<limit){
    // If stopped at a period boundary, there is no new occurrence in that period.
    if(!(retired&&retired===start&&start!==goal.start_date)){
      const stopped=!!retired&&retired<=end;
      out.push({...goal,start,end,stopped,through:stopped?addAnnualDays(retired,-1):end});
    }
    [start,end]=goalRange(goal.period,addAnnualDays(start,-1));
  }
  return out;
}
export function buildGoalDataset(checkins=[],reports=[],profile={}){
  const draw=new Set(),reflect=new Set(),challenge=new Set(),artworks=new Map();
  for(const c of checkins){
    const day=annualDay(c.created_at);if(!day)continue;
    draw.add(day);
    // Note reflections also work for unlinked accounts. Exclude administrator proxies.
    if(c.user_id&&String(c.note||"").replace(/[\s\u200b\ufeff]/g,""))reflect.add(day);
    for(const [i,img] of (c.checkin_images||[]).entries()){
      const id=String(img.artwork_id||img.id||c.id+":"+i);
      if(!artworks.has(id))artworks.set(id,[]);
      artworks.get(id).push({day,tags:new Set(Array.isArray(img.tags)?img.tags:[])});
    }
  }
  for(const r of reports)for(const it of r.weekly_report_items||[]){
    if(profile.member_id?it.member_id!==profile.member_id:it.profile_id!==profile.id)continue;
    for(const d of it.checkin_dates||[])draw.add(d);
    for(const d of getReflectionDates(it))reflect.add(d);
    for(const d of it.challenge_dates||[])challenge.add(d);
  }
  return {draw,reflect,challenge,artworks};
}
export function longestGoalStreak(days){
  let best=0,previous="",run=0;
  for(const d of [...new Set(days)].sort()){
    run=previous&&addAnnualDays(previous,1)===d?run+1:1;
    best=Math.max(best,run);previous=d;
  }
  return best;
}
export function evaluateGoal(g,dataset,today=annualDay(new Date())){
  const from=g.start,to=[g.end,g.through||g.end,today].sort()[0];
  const inPeriod=d=>d>=from&&d<=to;
  let actual=0;
  if(g.metric==="streak")actual=longestGoalStreak([...dataset.draw].filter(inPeriod));
  else if(g.metric==="artwork"||g.metric==="tags"){
    for(const stages of dataset.artworks.values()){
      if(stages.some(s=>inPeriod(s.day)&&(g.metric==="artwork"||(g.tags||[]).every(t=>s.tags.has(t)))))actual++;
    }
  }else actual=[...(dataset[g.metric]||[])].filter(inPeriod).length;
  const total=countAnnualDays(from,g.end),elapsed=countAnnualDays(from,to);
  // Today's full day hasn't passed yet; don't mark users behind in the morning.
  const completedDays=countAnnualDays(from,[addAnnualDays(today,-1),to].sort()[0]);
  const expected=g.metric==="streak"?null:Math.floor(g.target*completedDays/Math.max(total,1));
  const pct=Math.round(actual/g.target*100),remaining=Math.max(0,g.target-actual);
  const left=countAnnualDays([today,from].sort().pop(),g.end);
  const dayBased=["draw","reflect","challenge"].includes(g.metric);
  const future=from>today,ended=g.end<today;
  let status,tone;
  if(g.stopped){status="已停止";tone="muted"}
  else if(future){status="尚未开始";tone="muted"}
  else if(actual>g.target){status="超额达成";tone="good"}
  else if(actual===g.target){status="目标达成";tone="good"}
  else if(ended){status="未达成";tone="muted"}
  else if(dayBased&&remaining>left){status="剩余时间不足";tone="warn"}
  else if(expected!==null&&actual<expected){status="进度落后";tone="warn"}
  else if(expected!==null&&actual>expected){status="超前进度";tone="good"}
  else{status=g.metric==="streak"?"挑战进行中":"正常推进";tone="neutral"}
  return {actual,pct,remaining,expected,elapsed,total,left,status,tone,delta:expected===null?null:actual-expected};
}
