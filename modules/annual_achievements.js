// Annual milestones are commemorative only. No XP is awarded.
const colors={draw:"#009db6",streak:"#C86A42",reflect:"#398CE6",challenge:"#D94F56",fun:"#388E79",community:"#8056BC",collect:"#A87D12"};
const nextDay=(d,n)=>new Date(Date.parse(d+"T00:00:00Z")+n*86400000).toISOString().slice(0,10);
const week=d=>nextDay(d,-(new Date(d+"T00:00:00Z").getUTCDay()+6)%7);
function hasConsecutive(values,n,step=7){
  const set=new Set(values);return values.some(v=>Array.from({length:n},(_,i)=>nextDay(v,i*step)).every(x=>set.has(x)));
}
export function annualAchievements(d){
  const a=[];
  function add(ok,id,name,value,desc,group){if(ok)a.push({id,name,value:String(value),desc,group,color:colors[group]});}
  const n=d.draw.length,r=d.reflect.length,c=d.challenge.length,full=d.months.filter(m=>m.full);
  for(const [v,id,name] of [[1,"first","初露锋芒"],[7,"draw7","创作启程"],[30,"draw30","三十日刻印"],[100,"draw100","百日创作者"],[183,"draw183","半年之笔"],[300,"draw300","三百日旅程"]])
    add(n>=v,id,name,v,v===1?"年度首次打卡":"累计打卡 "+v+" 天","draw");
  add(d.periodDays>=7&&!d.estimated&&n===d.periodDays&&!d.joinConflict,"perfect","全勤创作者","100%","统计周期每天打卡","draw");
  for(const [v,id,name] of [[7,"streak7","一周不辍"],[14,"streak14","创作惯性"],[30,"streak30","不间断的热爱"],[100,"streak100","百日接力"]])
    add(d.longest>=v,id,name,v,"连续打卡 "+v+" 天","streak");
  add(full.length>=3&&full.every(m=>m.draw>0),"allmonths","月月有迹",full.length,"每个完整统计月都有打卡","streak");
  add(d.returned,"return","重拾画笔","↻","间隔至少14天后再次打卡","streak");
  add(d.end===d.year+"-12-31"&&Array.from({length:7},(_,i)=>d.year+"-12-"+(25+i)).every(x=>d.drawSet.has(x)),"lastweek","年末不停笔",7,"12月最后7天连续打卡","streak");
  for(const [v,id,name] of [[10,"reflect10","自我观察者"],[30,"reflect30","习惯性复盘"],[100,"reflect100","思考的轨迹"]])
    add(r>=v,id,name,v,"累计反思 "+v+" 天","reflect");
  add(n>=20&&d.overlap/n>=.5,"reflectratio","画有所思","50%","至少半数打卡日有反思（≥20天）","reflect");
  add(d.overlap>=30,"both30","创作与思考",30,"同日打卡并反思累计30天","reflect");
  for(const [v,id,name] of [[1,"challenge1","挑战初体验"],[10,"challenge10","探索者"],[30,"challenge30","不止于熟悉"],[50,"challenge50","挑战收藏家"]])
    add(c>=v,id,name,v,v===1?"首次主题挑战":"参与 "+v+" 次主题挑战","challenge");
  add(hasConsecutive([...new Set(d.challenge.map(x=>week(x.date)))],4),"challenge4w","挑战连载",4,"连续4个自然周参与挑战","challenge");
  const triples=d.months.slice(2).map((m,i)=>[d.months[i],d.months[i+1],m]).filter(t=>t.every(m=>m.full));
  add(triples.some(t=>t[0].rate<t[1].rate&&t[1].rate<t[2].rate),"growth","渐入佳境","↗","连续3个完整月打卡率上升","fun");
  add(d.months.some((m,i)=>m.full&&m.draw>=20&&i>0&&d.months.slice(0,i).some(p=>p.full&&p.draw>0)&&m.draw>Math.max(...d.months.slice(0,i).map(p=>p.draw))),"newrecord","全新的纪录","↑","单月打卡≥20天并超越此前纪录","fun");
  add(full.some(m=>m.rate>=.9),"peak90","高峰时刻","90%","完整月打卡率达到90%","fun");
  add(d.end===d.year+"-12-31"&&d.peak.includes(12)&&d.maxDraw>=15,"december","压轴登场","12","12月为最活跃月份且打卡≥15天","fun");
  add(triples.some(t=>t.every(m=>m.rate>=.7)),"stable","稳定输出","70%","连续3个完整月打卡率≥70%","fun");
  add(d.drawSet.has(d.year+"-01-01"),"newyear","开年第一笔","01","1月1日打卡","fun");
  add(d.drawSet.has(d.year+"-12-31"),"lastday","年终最后一笔","31","12月31日打卡","fun");
  add(d.weekdayCounts[5]+d.weekdayCounts[6]>=30,"weekend","周末画家",30,"周六、周日累计打卡30天","fun");
  add(d.weekdayCounts.slice(0,5).reduce((a,b)=>a+b,0)>=100,"weekday","工作日创作者",100,"工作日累计打卡100天","fun");
  add(d.weekdayCounts.every(v=>v>0),"seven","七日巡礼",7,"星期一至日均有打卡","fun");
  add(full.some(m=>m.rate===1),"fullmoon","满月纪念","100%","一个完整自然月全勤","fun");
  const seasons=[ [3,4,5],[6,7,8],[9,10,11],[12,1,2] ];
  add(seasons.every(s=>d.months.some(m=>s.includes(m.month)&&m.draw>0)),"seasons","四季留痕",4,"春夏秋冬均有打卡","fun");
  add(triples.some(t=>t.every(m=>m.rate===1)),"quarter","季度满勤",3,"连续3个完整自然月全勤","fun");
  add(d.months.filter(m=>m.draw>0).length>=6,"sixmonths","不止一季",6,"至少6个月留下打卡","fun");
  const halves=[d.months.slice(0,6),d.months.slice(6)].map(ms=>({n:ms.reduce((a,m)=>a+m.draw,0),days:ms.reduce((a,m)=>a+m.eligible,0)}));
  add(halves.every(h=>h.days>=60)&&halves[1].n/halves[1].days>halves[0].n/halves[0].days,"half","半程纪录","↗","上下半年各统计≥60天，后半年打卡率更高","fun");
  add(!d.estimated&&d.joinDate.startsWith(String(d.year))&&n>0,"cohort",d.year+"届创作者",d.year,"本年度加入且完成打卡","community");
  for(const [v,id,name,desc] of [[30,"join30","一月之约","加入社群满30天"],[100,"join100","相伴百日","加入社群满100天"],[183,"join183","半年同行","加入社群满半年"],[365,"join365","周年纪念","加入社群满365天"]])
    add(!d.estimated&&d.joinedDays>=v,id,name,v,desc,"community");
  add(!d.estimated&&d.drawSet.has(d.joinDate)&&d.draw[0]?.date===d.joinDate,"welcome","见面礼","01","入群当天首次打卡","community");
  add(!d.estimated&&d.joinDate.startsWith(String(d.year))&&nextDay(d.joinDate,6)<=d.end&&Array.from({length:7},(_,i)=>nextDay(d.joinDate,i)).filter(x=>d.drawSet.has(x)).length>=5,"firstweek","初来乍到",5,"入群后首7天打卡至少5天","community");
  const firstFull=d.months.find(m=>m.start>=d.joinDate&&m.full);
  add(!d.estimated&&d.joinDate.startsWith(String(d.year))&&firstFull?.rate===1,"opening","开局满勤","100%","入群后首个完整自然月全勤","community");
  add(!d.estimated&&!d.joinConflict&&d.periodDays>=30&&d.rate>=.8,"together80","创作同行","80%","统计周期≥30天且打卡率≥80%","community");
  const weekly=new Map();for(const x of d.draw){const w=week(x.date);weekly.set(w,(weekly.get(w)||0)+1);}
  add(hasConsecutive([...weekly].filter(x=>x[1]>=3).map(x=>x[0]),4),"fourweeks","四周接力",4,"连续4个自然周获得打卡徽章","collect");
  for(const [k,id,name,desc] of [["palette","palette10","调色盘收藏家","获得10枚调色盘"],["fire","fire10","火焰收藏家","获得10枚火焰"],["star","star10","星辰收藏家","获得10枚星星"]])
    add(d.badges[k]>=10,id,name,10,desc,"collect");
  add(Object.values(d.badges).every(v=>v>0),"allcolors","全色收藏","∞","集齐三种周度徽章","collect");
  add(Object.values(d.lifetimeBadges).reduce((a,b)=>a+b,0)>=100,"hundredbadges","百枚收藏",100,"历年累计获得100枚周度徽章","collect");
  for(const [v,id,name] of [[1000,"xp1k","千点足迹"],[3000,"xp3k","三千点足迹"],[5000,"xp5k","五千点足迹"]])
    add(d.xp>=v,id,name,(v/1000)+"K","年度累计 "+v+" 经验值","collect");
  return a;
}
