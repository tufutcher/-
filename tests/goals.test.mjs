import test from "node:test";
import assert from "node:assert/strict";
import {goalRange,goalOccurrences,buildGoalDataset,evaluateGoal,isActiveGoal} from "../modules/goal_data.js";
import {dailyRowsAsReports} from "../api/daily_activity.js";
import {summarizeXp} from "../modules/weekly_xp.js";
import {buildAnnualRoster} from "../modules/annual_recap_data.js";
const member={id:"u1",member_id:"m1"};
const make=(day,extra={})=>({id:"c"+day,user_id:"u1",member_id:"m1",created_at:day+"T12:00:00+08:00",...extra});
const records=[
 make("2027-01-01",{note:"  练习透视 ",checkin_images:[{id:"i1",artwork_id:"a",tags:["人物","草稿"]},{id:"i2",artwork_id:"b",tags:["人物","设计","完成稿"]}]}),
 make("2027-01-01",{id:"second",note:"另一个反思"}),
 make("2027-01-02",{note:"\u3000\t",checkin_images:[{id:"i3",artwork_id:"a",tags:["人物","线稿"]}]}),
 make("2027-01-03",{user_id:null,source:"weekly_report",note:"代理文字",checkin_images:[]}),
 make("2027-01-04",{note:"反思",checkin_images:[{id:"i4",artwork_id:"a",tags:["人物","设计"]}]}),
 make("2027-02-01",{note:"下月",checkin_images:[{id:"i5",artwork_id:"c",tags:["人物","完成稿"]}]})
];
const reports=dailyRowsAsReports([{activity_key:"member:m1",member_id:"m1",display_name:"成员",day:"2027-01-01",draw:true,reflect:true,challenge_xp:0},{activity_key:"member:m1",member_id:"m1",display_name:"成员",day:"2027-01-05",draw:true,reflect:true,challenge_xp:8}]);
const data=buildGoalDataset(records,reports,member);
const goal=(metric,tags=[])=>({metric,tags,target:5,start:"2027-01-01",end:"2027-01-31"});
test("daily actual union: drawing, note reflections, manual reflections, challenge including zero XP",()=>{
  assert.equal(evaluateGoal(goal("draw"),data,"2027-01-05").actual,5);
  assert.equal(evaluateGoal(goal("reflect"),data,"2027-01-05").actual,3);
  assert.equal(evaluateGoal(goal("challenge"),data,"2027-01-05").actual,2);
});
test("unique artwork and same-stage tag match; future records excluded",()=>{
  assert.equal(evaluateGoal(goal("artwork"),data,"2027-01-05").actual,2);
  assert.equal(evaluateGoal(goal("tags",["人物","设计"]),data,"2027-01-02").actual,1);
  assert.equal(evaluateGoal(goal("tags",["设计","线稿"]),data,"2027-01-05").actual,0);
  assert.equal(evaluateGoal(goal("tags",["人物","设计","完成稿"]),data,"2027-01-05").actual,1);
});
test("streak uses longest run in the period, no pace marker",()=>{
  const p=evaluateGoal(goal("streak"),data,"2027-01-05");assert.equal(p.actual,5);assert.equal(p.expected,null);
});
test("calendar boundaries and recurring histories",()=>{
  assert.deepEqual(goalRange("week","2027-01-03"),["2026-12-28","2027-01-03"]);
  assert.deepEqual(goalRange("month","2028-02-17"),["2028-02-01","2028-02-29"]);
  const g={id:"g",period:"month",start_date:"2026-12-01",end_date:"2026-12-31",repeats:true};
  assert.deepEqual(goalOccurrences(g,"2027-02-05").map(x=>x.start),["2027-02-01","2027-01-01","2026-12-01"]);
  assert.equal(isActiveGoal(g,"2027-02-05"),true);
  const retired={...g,retired_on:"2027-01-09"};
  assert.equal(isActiveGoal(retired,"2027-02-05"),false);
  const r=goalOccurrences(retired,"2027-02-05");
  assert.equal(r[0].stopped,true);assert.equal(r[0].through,"2027-01-08");assert.equal(r[1].stopped,false);
});
test("pace ignores unfinished current day, stops, future and overachievement",()=>{
  const g={...goal("draw"),target:31};
  assert.equal(evaluateGoal(g,data,"2027-01-01").expected,0);
  assert.equal(evaluateGoal({...g,stopped:true,through:"2027-01-02"},data,"2027-01-05").actual,2);
  assert.equal(evaluateGoal({...g,start:"2027-02-01",end:"2027-02-28"},data,"2027-01-05").status,"尚未开始");
  assert.equal(evaluateGoal({...g,target:1},data,"2027-01-05").status,"超额达成");
});
test("unlinked profile reflection belongs to the registered profile, not legacy nickname",()=>{
  const report=dailyRowsAsReports([{activity_key:"profile:u1",profile_id:"u1",member_id:null,display_name:"A",day:"2027-01-01",draw:false,reflect:true,challenge_xp:null}]);
  assert.equal(summarizeXp(report,"2027-01-01","2027-01-02")[0].id,"profile:u1");
  const roster=buildAnnualRoster({profiles:[{id:"u1",username:"A"}],items:report[0].weekly_report_items});
  assert.equal(roster.length,1);assert.equal(roster[0].days.get("2027-01-01").reflection,10);
});
test("a note near midnight is counted on the Shanghai date",()=>{
  const d=buildGoalDataset([{id:"x",user_id:"u",created_at:"2027-01-01T17:00:00Z",note:"思考"}],[],{id:"u"});
  assert.deepEqual([...d.reflect],["2027-01-02"]);
});
