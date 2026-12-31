// Annual achievements are computed from existing records; they never award XP.
const colors={draw:"#009db6",streak:"#C86A42",reflect:"#398CE6",challenge:"#D94F56",fun:"#388E79",community:"#8056BC",collect:"#A87D12"};
const nextDay=(d,n)=>new Date(Date.parse(d+"T00:00:00Z")+n*86400000).toISOString().slice(0,10);
const week=d=>nextDay(d,-(new Date(d+"T00:00:00Z").getUTCDay()+6)%7);
function longestRun(values,step=7){
  const sorted=[...new Set(values)].sort();let longest=0,run=0,last="";
  for(const value of sorted){run=last&&nextDay(last,step)===value?run+1:1;longest=Math.max(longest,run);last=value;}
  return longest;
}
const series=[
  {id:"creator",name:"创作者",group:"draw",thresholds:[1,7,30,50,100,200,250,300],unit:"天",label:"累计打卡",read:d=>d.draw.length},
  {id:"streak",name:"创作惯性",group:"streak",thresholds:[7,14,30,60,100],unit:"天",label:"最长连续打卡",read:d=>d.longest},
  {id:"observer",name:"自我观察者",group:"reflect",thresholds:[10,30,50,100],unit:"天",label:"累计反思",read:d=>d.reflect.length},
  {id:"explorer",name:"探索者",group:"challenge",thresholds:[1,10,30,50],unit:"次",label:"参与主题挑战",read:d=>d.challenge.length},
  {id:"companion",name:"社群同行者",group:"community",thresholds:[30,100,183,365],unit:"天",label:"入群满",read:d=>d.estimated?0:d.joinedDays},
  {id:"starCollector",name:"星辰收藏家",group:"collect",thresholds:[1,5,10,20],unit:"枚",label:"累计获得星星",icon:"star",color:"#A87D12",read:d=>d.badges.star},
  {id:"fireCollector",name:"火焰收藏家",group:"collect",thresholds:[1,5,10,20],unit:"枚",label:"累计获得火焰",icon:"fire",color:"#D94F56",read:d=>d.badges.fire},
  {id:"paletteCollector",name:"调色盘收藏家",group:"collect",thresholds:[1,5,10,20],unit:"枚",label:"累计获得调色盘",icon:"palette",color:"#8056BC",read:d=>d.badges.palette},
  {id:"badgeCollector",name:"徽章收藏家",group:"collect",thresholds:[10,20,30,40],unit:"枚",label:"年度累计周度徽章",read:d=>Object.values(d.badges).reduce((a,b)=>a+b,0)},
  {id:"badgeStreak",name:"星火相传",group:"collect",thresholds:[4,8,12,20],unit:"周",label:"连续获得周度徽章",read:(d,w)=>longestRun([...w].filter(x=>x[1]>=3).map(x=>x[0]))},
  {id:"fullmoon",name:"满月纪念",group:"fun",thresholds:[1,3,6,9],unit:"个月",label:"累计完整自然月全勤",read:d=>d.months.filter(m=>m.full&&m.rate===1).length},
  {id:"steadyMonths",name:"持续创作",group:"streak",thresholds:[3,6,9,12],unit:"个月",label:"有打卡记录",read:d=>d.months.filter(m=>m.draw>0).length},
  {id:"xpTrail",name:"经验值足迹",group:"collect",thresholds:[50,150,300,500,1000,2000,3000,5000],unit:" XP",label:"年度累计",read:d=>d.xp}
];
function levelShape(level,max){
  if(level<=1)return "round";
  if(level===max)return "crown";
  if(level>=Math.ceil(max*.65))return "star";
  return "shield";
}
export function achievementLevelVisual(a,level){
  const threshold=a.thresholds[level-1];
  return {...a,level,value:a.icon?String(threshold):a.id==="xpTrail"&&threshold>=1000?threshold/1000+"K":String(threshold),shape:levelShape(level,a.thresholds.length)};
}
export function annualAchievements(d,{includeLocked=false}={}){
  const a=[],weekly=new Map();
  for(const x of d.draw){const w=week(x.date);weekly.set(w,(weekly.get(w)||0)+1);}
  for(const s of series){
    const actual=s.read(d,weekly)||0;
    const level=s.thresholds.filter(t=>actual>=t).length;
    if(!level&&!includeLocked)continue;
    const {read,...meta}=s;
    const base={...meta,color:s.color||colors[s.group],actual,level,unlocked:level>0,desc:s.label+" "+actual+s.unit,condition:s.label+" "+s.thresholds[0]+s.unit+"起"};
    a.push({...achievementLevelVisual(base,level||1),level,unlocked:level>0});
  }
  function add(ok,id,name,value,desc,group,shape="round"){
    if(ok||includeLocked)a.push({id,name,value:String(value),desc,group,color:colors[group],shape,unlocked:Boolean(ok)});
  }
  const n=d.draw.length;
  const triples=d.months.slice(2).map((m,i)=>[d.months[i],d.months[i+1],m]).filter(t=>t.every(m=>m.full));
  const inWindow=(start,end)=>d.draw.some(x=>x.date>=start&&x.date<=end);
  // Founding-period participation or a confirmed join date in the same inclusive window.
  if(Number(d.year)===2026){
    const start="2026-03-30",end="2026-04-30";
    add(inWindow(start,end)||(!d.estimated&&d.joinDate>=start&&d.joinDate<=end&&d.hasData),"founders","第一批同行者","Ⅰ","2026.03.30–04.30期间入群或打卡","community","crown");
  }
  add(!d.estimated&&Boolean(d.joinDate)&&d.drawSet.has(nextDay(d.joinDate,99)),"joinDay100","百日之约","100","入群第100天完成打卡","community","diamond");
  add(!d.estimated&&d.joinDate.startsWith(d.year+"-12-")&&d.draw.some(x=>x.date>=d.joinDate),"decJoin","岁末相遇","12","12月加入社群并完成打卡","community","ticket");
  add(!d.estimated&&d.drawSet.has(d.joinDate)&&d.draw[0]?.date===d.joinDate,"welcome","见面礼","01","入群当天首次打卡","community","diamond");
  add(!d.estimated&&d.joinDate.startsWith(String(d.year))&&nextDay(d.joinDate,6)<=d.end&&Array.from({length:7},(_,i)=>nextDay(d.joinDate,i)).filter(x=>d.drawSet.has(x)).length>=5,"firstweek","初来乍到","5","入群首7天至少打卡5天","community","shield");
  add(d.drawSet.has(d.year+"-01-01"),"newyear","开年第一笔","01.01","1月1日完成打卡","fun","star");
  add(d.drawSet.has(d.year+"-05-01"),"laborDay","劳动最光荣","05.01","5月1日完成打卡","fun","ticket");
  add(inWindow(d.year+"-10-01",d.year+"-10-07"),"nationalDay","与国同庆","10.01","10月1日至7日至少打卡1天","fun","star");
  add(d.drawSet.has(d.year+"-10-31"),"halloween","万圣不眠夜","10.31","10月31日完成打卡","fun","ticket");
  add(d.drawSet.has(d.year+"-12-24")||d.drawSet.has(d.year+"-12-25"),"christmas","圣诞纪念","12.25","12月24日或25日完成打卡","fun","star");
  add(d.drawSet.has(d.year+"-12-31"),"lastday","最后一笔","12.31","12月31日完成打卡","fun","star");
  add(d.returned,"return","重拾画笔","↻","间隔至少14个未打卡日后再次打卡","streak","diamond");
  add(n>=20&&d.overlap/n>=.5,"reflectratio","画有所思","50%","至少半数打卡日有反思（打卡≥20天）","reflect");
  add(longestRun(d.challenge.map(x=>week(x.date)))>=4,"challenge4w","挑战连载","4","连续4个自然周参与主题挑战","challenge","shield");
  add(triples.some(t=>t[0].rate<t[1].rate&&t[1].rate<t[2].rate),"growth","渐入佳境","↗","连续3个完整月打卡率上升","fun","diamond");
  add(d.months.some((m,i)=>m.full&&m.draw>=20&&i>0&&d.months.slice(0,i).some(p=>p.full&&p.draw>0)&&m.draw>Math.max(...d.months.slice(0,i).map(p=>p.draw))),"newrecord","全新的纪录","↑","单月打卡≥20天并超越此前纪录","fun","diamond");
  add(triples.some(t=>t.every(m=>m.rate>=.7)),"stable","稳定输出","70%","连续3个完整月打卡率≥70%","fun","shield");
  add(d.weekdayCounts[5]+d.weekdayCounts[6]>=30,"weekend","周末不休息","30","周六、周日累计打卡30天","fun");
  const seasons=[[3,4,5],[6,7,8],[9,10,11],[12,1,2]];
  add(seasons.every(s=>d.months.some(m=>s.includes(m.month)&&m.draw>0)),"seasons","四季留痕","4","春夏秋冬均有打卡","fun","shield");
  add(Object.values(d.badges).every(v=>v>0),"allcolors","全色收藏","∞","集齐三种周度徽章","collect","star");
  add(longestRun([...weekly].filter(x=>x[1]===7).map(x=>x[0]))>=4,"paletteStreak","调色盘连击","4","连续4周获得调色盘","collect","shield");
  add(longestRun([...weekly].filter(x=>x[1]>=5&&x[1]<=6).map(x=>x[0]))>=4,"fireStreak","燃烧的一个月","4","连续4周获得火焰","collect","shield");
  return a;
}
